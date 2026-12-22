//! Give a second concurrent task its own git worktree so it does not share
//! the workspace lease of a task already running in the same directory.
//! The first task keeps the checkout the user opened. A worktree with no
//! edits and no new commits is removed when that task exits.

use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskWorktree {
    pub path: PathBuf,
    pub workspace: PathBuf,
    pub branch: String,
    pub primary: PathBuf,
    pub base_commit: String,
    pub primary_dirty_count: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum WorktreeDisposition {
    Removed,
    Kept { reason: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorktreeReadiness {
    Ready,
    NotGitWorktree,
    UnbornRepository,
}

impl WorktreeReadiness {
    pub fn unavailable_reason(self) -> Option<&'static str> {
        match self {
            Self::Ready => None,
            Self::NotGitWorktree => Some(
                "这个目录已有任务在运行，而且它不是 git 工作区，无法另开 worktree。请等当前任务结束。",
            ),
            Self::UnbornRepository => Some(
                "这个 git 仓库还没有提交，无法为并行任务创建 worktree。请等当前任务结束，或先提交一次。",
            ),
        }
    }
}

/// Lightweight check for whether `requested` can allocate a linked git worktree
/// right now. Intended for startup preflight when the directory is already
/// occupied (or strict isolation is requested) so failures happen before model
/// inference.
pub fn check_worktree_readiness(requested: &Path) -> WorktreeReadiness {
    let requested_clean = strip_windows_verbatim_prefix(requested);
    let requested = requested_clean.as_path();
    let inside = git(requested, &["rev-parse", "--is-inside-work-tree"]).unwrap_or_default();
    if inside.trim() != "true" {
        return WorktreeReadiness::NotGitWorktree;
    }
    let head = git(requested, &["rev-parse", "HEAD"]).unwrap_or_default();
    if head.trim().is_empty() {
        return WorktreeReadiness::UnbornRepository;
    }
    WorktreeReadiness::Ready
}

static WORKTREE_ALLOC_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && rest.len() < 248 {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

pub fn strict_worktree_isolation_requested() -> bool {
    std::env::var("DDA_ISOLATE_ALL_TASKS").as_deref() == Ok("1")
}

pub fn directory_key(path: &Path) -> Option<String> {
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let mut text = canonical.to_string_lossy().replace('/', "\\");
    if let Some(rest) = text.strip_prefix("\\\\?\\UNC\\") {
        text = format!("\\\\{rest}");
    } else if let Some(rest) = text.strip_prefix("\\\\?\\") {
        text = rest.to_string();
    }
    let text = text.trim_end_matches('\\').to_string();
    if text.is_empty() {
        return None;
    }
    Some(if cfg!(windows) { text.to_lowercase() } else { text })
}

pub fn directory_is_occupied(requested: &Path, occupied: &[PathBuf]) -> bool {
    let Some(requested_key) = directory_key(requested) else {
        return false;
    };
    occupied.iter().any(|path| directory_key(path).as_deref() == Some(requested_key.as_str()))
}

/// Decide whether a task should be isolated in its own git worktree.
/// Isolates whenever the directory is already occupied by another running task
/// OR when strict per-task isolation is requested (`always_isolate = true` or
/// `DDA_ISOLATE_ALL_TASKS=1`).
pub fn should_isolate_in_worktree(
    requested: &Path,
    occupied: &[PathBuf],
    always_isolate: bool,
) -> bool {
    if directory_is_occupied(requested, occupied) {
        return true;
    }
    always_isolate || strict_worktree_isolation_requested()
}

/// Remove leftover clean `dda/*` managed worktrees whose HEAD has no unique
/// commits relative to the primary checkout's current HEAD and that are not
/// currently occupied by an active task.
pub fn prune_stale_clean_worktrees(repo: &Path, occupied: &[PathBuf]) -> usize {
    let Ok(primary) = primary_worktree(repo) else {
        return 0;
    };
    let Ok(primary_head) = git(&primary, &["rev-parse", "HEAD"]) else {
        return 0;
    };
    let primary_head = primary_head.trim().to_string();
    let Ok(listing) = git(&primary, &["worktree", "list", "--porcelain"]) else {
        return 0;
    };
    let mut removed = 0usize;
    let mut current_path: Option<PathBuf> = None;
    let mut current_branch: Option<String> = None;
    let mut current_head: Option<String> = None;
    let flush = |path: &mut Option<PathBuf>,
                 branch: &mut Option<String>,
                 head: &mut Option<String>,
                 removed: &mut usize| {
        let Some(wt_path) = path.take() else {
            branch.take();
            head.take();
            return;
        };
        let wt_branch = branch.take();
        let wt_head = head.take();
        let Some(ref full_ref) = wt_branch else {
            return;
        };
        let Some(short_branch) = full_ref.strip_prefix("refs/heads/") else {
            return;
        };
        if !short_branch.starts_with("dda/") {
            return;
        }
        if directory_key(&wt_path) == directory_key(&primary)
            || directory_is_occupied(&wt_path, occupied)
        {
            return;
        }
        if wt_head.as_deref() != Some(primary_head.as_str()) {
            return;
        }
        let Ok(status) = git(
            &wt_path,
            &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"],
        ) else {
            return;
        };
        if !status.trim().is_empty() {
            return;
        }
        if git(&primary, &["worktree", "remove", &wt_path.to_string_lossy()]).is_ok() {
            let _ = git(&primary, &["update-ref", "-d", full_ref, &primary_head]);
            *removed += 1;
        }
    };

    for line in listing.lines() {
        if line.trim().is_empty() {
            flush(&mut current_path, &mut current_branch, &mut current_head, &mut removed);
            continue;
        }
        if let Some(rest) = line.strip_prefix("worktree ") {
            current_path = Some(PathBuf::from(unquote_git_path(rest)));
        } else if let Some(rest) = line.strip_prefix("HEAD ") {
            current_head = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("branch ") {
            current_branch = Some(rest.trim().to_string());
        }
    }
    flush(&mut current_path, &mut current_branch, &mut current_head, &mut removed);
    removed
}

pub fn allocate_worktree(requested: &Path, session_id: &str) -> Result<TaskWorktree, String> {
    let requested_clean = strip_windows_verbatim_prefix(requested);
    let requested = requested_clean.as_path();
    let inside = git(requested, &["rev-parse", "--is-inside-work-tree"]).unwrap_or_default();
    if inside.trim() != "true" {
        return Err(WorktreeReadiness::NotGitWorktree.unavailable_reason().unwrap().to_string());
    }
    let base_commit = git(requested, &["rev-parse", "HEAD"])
        .map_err(|_| WorktreeReadiness::UnbornRepository.unavailable_reason().unwrap().to_string())?;
    let base_commit = base_commit.trim().to_string();
    if base_commit.is_empty() {
        return Err(WorktreeReadiness::UnbornRepository.unavailable_reason().unwrap().to_string());
    }
    let primary = strip_windows_verbatim_prefix(&primary_worktree(requested)?);
    let primary_dirty_count = git(&primary, &["status", "--porcelain"])
        .unwrap_or_default()
        .lines()
        .filter(|line| !line.trim().is_empty())
        .count();
    let branch = unique_branch(&primary, session_id)?;
    let checkout = strip_windows_verbatim_prefix(&PathBuf::from(git(requested, &["rev-parse", "--show-toplevel"])?));
    let prefix = git(requested, &["rev-parse", "--show-prefix"])?;
    let path = unique_destination(&checkout, session_id)?;
    let workspace = path.join(prefix);
    if let Err(error) = git(&primary, &["worktree", "add", "-b", &branch, &path.to_string_lossy(), &base_commit]) {
        let _ = git(&primary, &["branch", "-D", &branch]);
        return Err(format!("无法创建 worktree: {error}"));
    }
    let worktree = TaskWorktree {
        path,
        workspace,
        branch,
        primary,
        base_commit,
        primary_dirty_count,
    };
    if !worktree.workspace.is_dir() {
        release_worktree_if_unchanged(&worktree);
        return Err("所选子目录不存在于当前提交，无法创建并行工作区。".into());
    }
    Ok(worktree)
}

pub fn release_worktree_if_unchanged(worktree: &TaskWorktree) -> WorktreeDisposition {
    let branch_ref = format!("refs/heads/{}", worktree.branch);
    if git(&worktree.path, &["symbolic-ref", "-q", "HEAD"]).as_deref() != Ok(branch_ref.as_str()) {
        return WorktreeDisposition::Kept { reason: "工作树已移动或切换分支，保留原分支".into() };
    }
    let status = match git(&worktree.path, &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]) {
        Ok(value) => value,
        Err(error) => return WorktreeDisposition::Kept { reason: format!("无法检查 worktree 状态: {error}") },
    };
    if !status.trim().is_empty() {
        return WorktreeDisposition::Kept { reason: "worktree 里有未提交的改动".to_string() };
    }
    let head = match git(&worktree.path, &["rev-parse", "HEAD"]) {
        Ok(value) => value.trim().to_string(),
        Err(error) => return WorktreeDisposition::Kept { reason: format!("无法读取 worktree 提交: {error}") },
    };
    if head != worktree.base_commit {
        return WorktreeDisposition::Kept { reason: "worktree 上有新的提交".to_string() };
    }
    if let Err(error) = git(&worktree.primary, &["worktree", "remove", &worktree.path.to_string_lossy()]) {
        return WorktreeDisposition::Kept { reason: format!("无法移除 worktree: {error}") };
    }
    if let Err(error) = git(&worktree.primary, &["update-ref", "-d", &branch_ref, &worktree.base_commit]) {
        return WorktreeDisposition::Kept { reason: format!("无法删除原分支: {error}") };
    }
    WorktreeDisposition::Removed
}

fn primary_worktree(repo: &Path) -> Result<PathBuf, String> {
    let listing = git(repo, &["worktree", "list", "--porcelain"])?;
    let path = listing.lines().find_map(|line| line.strip_prefix("worktree "))
        .map(unquote_git_path)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "无法定位主工作区，不能创建 worktree。".to_string())?;
    Ok(PathBuf::from(path))
}

fn unique_branch(primary: &Path, session_id: &str) -> Result<String, String> {
    let base = format!("dda/{}", sanitize_id(session_id));
    let mut candidate = base.clone();
    for _ in 0..12 {
        let exists = git(primary, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{candidate}")]);
        if exists.is_err() {
            return Ok(candidate);
        }
        let seq = WORKTREE_ALLOC_SEQ.fetch_add(1, Ordering::Relaxed);
        candidate = format!("{base}-{}-{seq}", unix_millis());
    }
    Err("无法分配 worktree 分支名。".to_string())
}

fn ensure_writable_worktree_root(root: &Path) -> bool {
    if fs::create_dir_all(root).is_err() {
        return false;
    }
    let seq = WORKTREE_ALLOC_SEQ.fetch_add(1, Ordering::Relaxed);
    let probe = root.join(format!(".dda-write-probe-{}-{seq}", std::process::id()));
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn fallback_worktree_roots(checkout: &Path, repo_name: &str) -> Vec<PathBuf> {
    let key = directory_key(checkout).unwrap_or_else(|| checkout.to_string_lossy().into_owned());
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let short_hash = &digest[..10];
    let folder = format!("{repo_name}-{short_hash}.worktrees");
    let mut roots = Vec::with_capacity(2);
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        if !home.is_empty() {
            roots.push(PathBuf::from(home).join(".dda-worktrees").join(&folder));
        }
    }
    roots.push(std::env::temp_dir().join("dda-worktrees").join(folder));
    roots
}

fn select_worktree_root(checkout: &Path) -> Result<PathBuf, String> {
    let repo_name = checkout
        .file_name()
        .and_then(|name| name.to_str())
        .map(sanitize_id)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "workspace".to_string());
    if checkout.file_name().is_some() {
        if let Some(parent) = checkout.parent().filter(|p| !p.as_os_str().is_empty() && *p != checkout) {
            let raw_name = checkout.file_name().and_then(|n| n.to_str()).unwrap_or(&repo_name);
            let sibling_root = parent.join(format!("{raw_name}.worktrees"));
            if ensure_writable_worktree_root(&sibling_root) {
                return Ok(sibling_root);
            }
        }
    }
    for fallback in fallback_worktree_roots(checkout, &repo_name) {
        if ensure_writable_worktree_root(&fallback) {
            return Ok(fallback);
        }
    }
    Err("无法创建可写的 worktree 目录。".to_string())
}

fn unique_destination(primary: &Path, session_id: &str) -> Result<PathBuf, String> {
    let root = select_worktree_root(primary)?;
    let safe_session = sanitize_id(session_id);
    let mut path = root.join(&safe_session);
    while path.exists() {
        let seq = WORKTREE_ALLOC_SEQ.fetch_add(1, Ordering::Relaxed);
        path = root.join(format!("{safe_session}-{}-{seq}", unix_millis()));
    }
    Ok(path)
}

fn sanitize_id(value: &str) -> String {
    let mut safe: String = value.chars().map(|ch| {
        if ch.is_ascii_alphanumeric() || ch == '-' { ch } else { '-' }
    }).take(48).collect();
    while safe.starts_with('-') {
        safe.remove(0);
    }
    while safe.ends_with('-') || safe.ends_with('.') {
        safe.pop();
    }
    if safe.is_empty() { "task".to_string() } else { safe }
}

fn unquote_git_path(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].replace("\\\\", "\\")
    } else {
        trimmed.to_string()
    }
}

fn unix_millis() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|value| value.as_millis()).unwrap_or(0)
}

fn git_binary_works(program: &OsStr) -> bool {
    let mut cmd = Command::new(program);
    cmd.arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.status().map_or(false, |status| status.success())
}

fn resolve_git_program() -> &'static OsStr {
    static GIT_BIN: OnceLock<OsString> = OnceLock::new();
    GIT_BIN
        .get_or_init(|| {
            if let Some(configured) = std::env::var_os("DDA_GIT") {
                if !configured.is_empty() && git_binary_works(&configured) {
                    return configured;
                }
            }
            let default = OsString::from("git");
            if git_binary_works(&default) {
                return default;
            }
            #[cfg(windows)]
            {
                let mut candidates = Vec::new();
                for env_key in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
                    if let Some(base) = std::env::var_os(env_key) {
                        let base = PathBuf::from(base);
                        candidates.push(base.join("Git").join("cmd").join("git.exe"));
                        candidates.push(base.join("Git").join("bin").join("git.exe"));
                    }
                }
                if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                    let local = PathBuf::from(local);
                    candidates.push(local.join("Programs").join("Git").join("cmd").join("git.exe"));
                    candidates.push(local.join("Programs").join("Git").join("bin").join("git.exe"));
                }
                candidates.push(PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"));
                for candidate in candidates {
                    if candidate.is_file() && git_binary_works(candidate.as_os_str()) {
                        return candidate.into_os_string();
                    }
                }
            }
            default
        })
        .as_os_str()
}

fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let clean_cwd = strip_windows_verbatim_prefix(cwd);
    let mut command = Command::new(resolve_git_program());
    command
        .arg("-c")
        .arg("core.quotepath=false")
        .arg("-c")
        .arg("core.longpaths=true");
    command.args(args);
    command.current_dir(&clean_cwd);
    command.env("GIT_TERMINAL_PROMPT", "0");
    command.stdin(std::process::Stdio::null());
    command.stdout(std::process::Stdio::piped());
    command.stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let output = command.output().map_err(|error| format!("无法运行 git: {error}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_string());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail = detail.trim();
    let detail = if detail.chars().count() > 400 {
        detail.chars().take(400).collect::<String>()
    } else {
        detail.to_string()
    };
    Err(if detail.is_empty() { format!("git 退出码 {}", output.status) } else { detail })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn git_ok(cwd: &Path, args: &[&str]) {
        git(cwd, args).unwrap_or_else(|error| panic!("git {} failed: {error}", args.join(" ")));
    }

    fn temp_repo(name: &str) -> PathBuf {
        let nanos = unix_millis();
        let root = std::env::temp_dir().join(format!("dda-worktree-{name}-{nanos}"));
        fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "dda-test@example.com"]);
        git_ok(&root, &["config", "user.name", "dda test"]);
        fs::write(root.join("readme.txt"), "hello\n").unwrap();
        git_ok(&root, &["add", "readme.txt"]);
        git_ok(&root, &["commit", "-m", "init"]);
        root
    }

    #[test]
    fn an_idle_directory_is_not_occupied() {
        let root = temp_repo("idle");
        assert!(!directory_is_occupied(&root, &[]));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_same_directory_is_occupied_regardless_of_slash_and_case() {
        let root = temp_repo("same");
        let other = PathBuf::from(root.to_string_lossy().replace('\\', "/"));
        assert!(directory_is_occupied(&root, &[other]));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_busy_checkout_gets_its_own_worktree_and_a_clean_one_is_removed() {
        let root = temp_repo("alloc");
        let worktree = allocate_worktree(&root, "session/busy").expect("worktree");
        assert_ne!(directory_key(&worktree.path), directory_key(&root));
        assert!(worktree.path.join("readme.txt").is_file());
        assert_eq!(worktree.branch, "dda/session-busy");
        assert!(directory_is_occupied(&root, &[root.clone()]));
        assert!(!directory_is_occupied(&worktree.path, &[root.clone()]));
        assert_eq!(release_worktree_if_unchanged(&worktree), WorktreeDisposition::Removed);
        assert!(!worktree.path.exists());
        if let Some(parent) = worktree.path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn task_keeps_the_selected_subdirectory() {
        let root = temp_repo("package");
        let package = root.join("package");
        fs::create_dir(&package).unwrap();
        fs::write(package.join("app.txt"), "a").unwrap();
        git_ok(&root, &["add", "package/app.txt"]);
        git_ok(&root, &["commit", "-m", "package"]);
        let w = allocate_worktree(&package, "nested").unwrap();
        assert!(w.workspace.join("app.txt").is_file());
        assert!(!w.workspace.join("readme.txt").exists());
        assert_eq!(release_worktree_if_unchanged(&w), WorktreeDisposition::Removed);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn switching_away_from_a_task_commit_preserves_its_branch() {
        let root = temp_repo("switched");
        let w = allocate_worktree(&root, "detached").unwrap();
        git_ok(&w.path, &["commit", "--allow-empty", "-m", "task result"]);
        let tip = git(&w.path, &["rev-parse", "HEAD"]).unwrap();
        git_ok(&w.path, &["switch", "--detach", &w.base_commit]);
        assert!(matches!(release_worktree_if_unchanged(&w), WorktreeDisposition::Kept { .. }));
        assert_eq!(git(&root, &["rev-parse", &w.branch]).unwrap(), tip);
        git_ok(&root, &["worktree", "remove", &w.path.to_string_lossy()]);
        assert!(matches!(release_worktree_if_unchanged(&w), WorktreeDisposition::Kept { .. }));
        assert_eq!(git(&root, &["rev-parse", &w.branch]).unwrap(), tip);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_worktree_with_edits_is_kept() {
        let root = temp_repo("dirty");
        let worktree = allocate_worktree(&root, "session-dirty").expect("worktree");
        fs::write(worktree.path.join("note.txt"), "keep\n").unwrap();
        match release_worktree_if_unchanged(&worktree) {
            WorktreeDisposition::Kept { reason } => assert!(reason.contains("未提交")),
            WorktreeDisposition::Removed => panic!("dirty worktree was removed"),
        }
        assert!(worktree.path.join("note.txt").is_file());
        git_ok(&worktree.primary, &["worktree", "remove", "--force", &worktree.path.to_string_lossy()]);
        git_ok(&worktree.primary, &["branch", "-D", &worktree.branch]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn allocate_worktree_records_primary_dirty_count() {
        let root = temp_repo("primary-dirty");
        let clean = allocate_worktree(&root, "session-clean").expect("clean worktree");
        assert_eq!(clean.primary_dirty_count, 0);
        assert_eq!(release_worktree_if_unchanged(&clean), WorktreeDisposition::Removed);

        fs::write(root.join("readme.txt"), "edited\n").unwrap();
        fs::write(root.join("extra.txt"), "untracked\n").unwrap();
        let dirty = allocate_worktree(&root, "session-dirty-primary").expect("dirty primary worktree");
        assert_eq!(dirty.primary_dirty_count, 2);
        assert_eq!(release_worktree_if_unchanged(&dirty), WorktreeDisposition::Removed);
        if let Some(parent) = dirty.path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_stale_clean_worktrees_removes_idle_clean_dda_worktrees_only() {
        let root = temp_repo("prune-stale");
        assert!(should_isolate_in_worktree(&root, &[], true));
        let clean = allocate_worktree(&root, "stale-clean").expect("clean");
        let dirty = allocate_worktree(&root, "stale-dirty").expect("dirty");
        fs::write(dirty.path.join("keep.txt"), "unsaved\n").unwrap();

        let pruned = prune_stale_clean_worktrees(&root, &[]);
        assert_eq!(pruned, 1);
        assert!(!clean.path.exists());
        assert!(dirty.path.exists());

        git_ok(&root, &["worktree", "remove", "--force", &dirty.path.to_string_lossy()]);
        git_ok(&root, &["branch", "-D", &dirty.branch]);
        if let Some(parent) = dirty.path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn strip_verbatim_prefix_and_allocate_multiple_concurrent_worktrees() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\Alice\repo")),
            PathBuf::from(r"C:\Users\Alice\repo")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\srv\share\repo")),
            PathBuf::from(r"\\srv\share\repo")
        );

        let root = temp_repo("multi-concurrent");
        let canonical = root.canonicalize().unwrap_or_else(|_| root.clone());
        let w1 = allocate_worktree(&canonical, "multi-1").expect("worktree 1");
        let w2 = allocate_worktree(&canonical, "multi-1").expect("worktree 2 with same base session");
        let w3 = allocate_worktree(&canonical, "multi-3").expect("worktree 3");
        assert_ne!(directory_key(&w1.path), directory_key(&w2.path));
        assert_ne!(directory_key(&w1.path), directory_key(&w3.path));
        assert_ne!(w1.branch, w2.branch);
        assert!(w1.workspace.is_dir());
        assert!(w2.workspace.is_dir());
        assert!(w3.workspace.is_dir());

        // Pruning while w1/w2/w3 are recorded as occupied must keep all three alive.
        let occupied = vec![root.clone(), w1.workspace.clone(), w2.workspace.clone(), w3.workspace.clone()];
        assert_eq!(prune_stale_clean_worktrees(&canonical, &occupied), 0);
        assert!(w1.workspace.is_dir());
        assert!(w2.workspace.is_dir());
        assert!(w3.workspace.is_dir());

        assert_eq!(release_worktree_if_unchanged(&w1), WorktreeDisposition::Removed);
        assert_eq!(release_worktree_if_unchanged(&w2), WorktreeDisposition::Removed);
        assert_eq!(release_worktree_if_unchanged(&w3), WorktreeDisposition::Removed);
        if let Some(parent) = w1.path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn check_worktree_readiness_distinguishes_non_git_unborn_and_committed_repos() {
        let non_git = std::env::temp_dir().join(format!("dda-readiness-nongit-{}", unix_millis()));
        fs::create_dir_all(&non_git).unwrap();
        assert_eq!(check_worktree_readiness(&non_git), WorktreeReadiness::NotGitWorktree);
        assert!(WorktreeReadiness::NotGitWorktree.unavailable_reason().unwrap().contains("不是 git 工作区"));
        let _ = fs::remove_dir_all(&non_git);

        let unborn = std::env::temp_dir().join(format!("dda-readiness-unborn-{}", unix_millis()));
        fs::create_dir_all(&unborn).unwrap();
        git_ok(&unborn, &["init", "-b", "main"]);
        assert_eq!(check_worktree_readiness(&unborn), WorktreeReadiness::UnbornRepository);
        assert!(WorktreeReadiness::UnbornRepository.unavailable_reason().unwrap().contains("还没有提交"));
        let _ = fs::remove_dir_all(&unborn);

        let committed = temp_repo("readiness-ready");
        assert_eq!(check_worktree_readiness(&committed), WorktreeReadiness::Ready);
        assert_eq!(WorktreeReadiness::Ready.unavailable_reason(), None);
        let _ = fs::remove_dir_all(&committed);
    }
}
