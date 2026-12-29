//! Live Windows System/User Registry environment variable sync so desktop-spawned
//! runtimes and query workers observe newly added, updated, or removed environment
//! variables without requiring an OS logout or full desktop restart.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap};
use std::hash::{Hash, Hasher};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const CACHE_TTL: Duration = Duration::from_secs(2);

#[cfg(windows)]
const MACHINE_ENV_SUBKEY: &str =
    r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
#[cfg(windows)]
const USER_ENV_SUBKEY: &str = r"Environment";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RegistryEnvSnapshot {
    /// Non-PATH entries merged from HKLM (Machine) overlaid case-insensitively by HKCU (User).
    pub merged: Vec<(String, String)>,
    pub machine_path: Option<String>,
    pub user_path: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EnvPatch {
    pub set: Vec<(String, String)>,
    pub remove: Vec<String>,
    pub fingerprint: u64,
}

static INITIAL_BASELINE: OnceLock<RegistryEnvSnapshot> = OnceLock::new();
static REGISTRY_CACHE: OnceLock<Mutex<Option<(Instant, RegistryEnvSnapshot)>>> = OnceLock::new();

pub fn is_desktop_reserved_dda_key(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "DDA_PLATFORM"
            | "DDA_RELEASE_CHANNEL"
            | "DDA_BAKED_RELEASE_CHANNEL"
            | "DDA_APP_VERSION"
            | "DDA_RESIDENT_KERNEL"
            | "DDA_KERNEL_SANDBOX"
            | "DDA_KERNEL_EFFECT_JOURNAL"
            | "DDA_KERNEL_SESSION_STORE"
            | "DDA_HOST_INJECTED_SECRET_ENVS"
            | "DDA_DISABLE_SYSTEM_PROXY"
            | "DDA_DISABLE_SYSTEM_ENV_REFRESH"
            | "DDA_NODE"
            | "DDA_MODEL_CONFIG"
            | "DDA_DATA_DIR"
    ) {
        return true;
    }
    crate::CELLS_ENV_KEYS
        .iter()
        .any(|key| key.eq_ignore_ascii_case(name))
}

pub fn expand_windows_env_placeholders<F>(input: &str, lookup: F) -> String
where
    F: Fn(&str) -> Option<String>,
{
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let end = i + 1 + rel_end;
                if end > i + 1 {
                    let var_name: String = chars[i + 1..end].iter().collect();
                    if let Some(val) = lookup(&var_name) {
                        out.push_str(&val);
                        i = end + 1;
                        continue;
                    }
                    out.push('%');
                    out.push_str(&var_name);
                    out.push('%');
                    i = end + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn normalize_path_segment_key(segment: &str) -> String {
    let trimmed = segment.trim().replace('/', "\\");
    let stripped = trimmed.trim_end_matches('\\');
    if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
        format!("{}\\", stripped.to_ascii_lowercase())
    } else {
        stripped.to_ascii_lowercase()
    }
}

pub fn merge_windows_path(
    process_path: Option<&str>,
    machine_path: Option<&str>,
    user_path: Option<&str>,
) -> Option<String> {
    let mut seen = BTreeSet::new();
    let mut segments = Vec::new();
    for source in [process_path, machine_path, user_path] {
        let Some(raw) = source else {
            continue;
        };
        for part in raw.split(';') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = normalize_path_segment_key(trimmed);
            if key.is_empty() {
                continue;
            }
            if seen.insert(key) {
                segments.push(trimmed.to_string());
            }
        }
    }
    if segments.is_empty() {
        None
    } else {
        Some(segments.join(";"))
    }
}

pub fn build_registry_snapshot(
    machine_entries: &[(String, String, bool)],
    user_entries: &[(String, String, bool)],
    process_env: &[(String, String)],
) -> RegistryEnvSnapshot {
    let mut raw_machine_path: Option<String> = None;
    let mut raw_user_path: Option<String> = None;
    let mut raw_map: HashMap<String, (String, String, bool)> = HashMap::new();

    for (name, value, expand) in machine_entries {
        if name.trim().is_empty() || name.contains('\0') || value.contains('\0') {
            continue;
        }
        if name.eq_ignore_ascii_case("PATH") {
            raw_machine_path = Some(value.clone());
            continue;
        }
        raw_map.insert(
            name.to_ascii_lowercase(),
            (name.clone(), value.clone(), *expand),
        );
    }

    for (name, value, expand) in user_entries {
        if name.trim().is_empty() || name.contains('\0') || value.contains('\0') {
            continue;
        }
        if name.eq_ignore_ascii_case("PATH") {
            raw_user_path = Some(value.clone());
            continue;
        }
        raw_map.insert(
            name.to_ascii_lowercase(),
            (name.clone(), value.clone(), *expand),
        );
    }

    let mut lookup_map: HashMap<String, String> = HashMap::new();
    for (k, v) in process_env {
        lookup_map.insert(k.to_ascii_lowercase(), v.clone());
    }
    for (lower, (_, v, _)) in &raw_map {
        lookup_map.insert(lower.clone(), v.clone());
    }

    let mut merged = Vec::with_capacity(raw_map.len());
    let mut updates = Vec::new();
    for (_, (name, value, expand)) in raw_map {
        let resolved = if expand {
            expand_windows_env_placeholders(&value, |var| {
                lookup_map.get(&var.to_ascii_lowercase()).cloned()
            })
        } else {
            value
        };
        updates.push((name.to_ascii_lowercase(), resolved.clone()));
        merged.push((name, resolved));
    }
    for (lower, resolved) in updates {
        lookup_map.insert(lower, resolved);
    }
    merged.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));

    let lookup_expanded = |var: &str| lookup_map.get(&var.to_ascii_lowercase()).cloned();
    let machine_path = raw_machine_path
        .as_deref()
        .map(|p| expand_windows_env_placeholders(p, lookup_expanded));
    let user_path = raw_user_path
        .as_deref()
        .map(|p| expand_windows_env_placeholders(p, lookup_expanded));

    RegistryEnvSnapshot {
        merged,
        machine_path,
        user_path,
    }
}

fn compute_patch_fingerprint(set: &[(String, String)], remove: &[String]) -> u64 {
    let mut set_sorted: Vec<(&str, &str)> = set
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    set_sorted.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
    let mut remove_sorted: Vec<&str> = remove.iter().map(String::as_str).collect();
    remove_sorted.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
    let mut hasher = DefaultHasher::new();
    set_sorted.hash(&mut hasher);
    remove_sorted.hash(&mut hasher);
    hasher.finish()
}

pub fn resolve_effective_env_patch(
    process_env: &[(String, String)],
    baseline: &RegistryEnvSnapshot,
    current: &RegistryEnvSnapshot,
) -> EnvPatch {
    let mut proc_by_lower: HashMap<String, (String, String)> = HashMap::new();
    for (k, v) in process_env {
        proc_by_lower.insert(k.to_ascii_lowercase(), (k.clone(), v.clone()));
    }

    let mut base_by_lower: HashMap<String, String> = HashMap::new();
    for (k, v) in &baseline.merged {
        base_by_lower.insert(k.to_ascii_lowercase(), v.clone());
    }

    let mut curr_by_lower: HashMap<String, (String, String)> = HashMap::new();
    for (k, v) in &current.merged {
        curr_by_lower.insert(k.to_ascii_lowercase(), (k.clone(), v.clone()));
    }

    let mut set = Vec::new();
    let mut remove = Vec::new();

    // Handle Path merge separately to preserve System32 and session Path entries.
    let proc_path_entry = proc_by_lower.get("path");
    let proc_path_val = proc_path_entry.map(|(_, v)| v.as_str());
    if let Some(merged_path) = merge_windows_path(
        proc_path_val,
        current.machine_path.as_deref(),
        current.user_path.as_deref(),
    ) {
        if proc_path_val != Some(merged_path.as_str()) {
            let path_key = proc_path_entry
                .map(|(k, _)| k.clone())
                .unwrap_or_else(|| "Path".to_string());
            set.push((path_key, merged_path));
        }
    }

    // Apply newly added or updated registry values without clobbering explicit caller overrides.
    for (lower, (curr_key, curr_val)) in &curr_by_lower {
        if is_desktop_reserved_dda_key(curr_key) {
            continue;
        }
        match proc_by_lower.get(lower) {
            None => {
                if !curr_val.is_empty() {
                    set.push((curr_key.clone(), curr_val.clone()));
                }
            }
            Some((proc_key, proc_val)) => {
                if proc_val.trim().is_empty() {
                    if !curr_val.is_empty() {
                        set.push((proc_key.clone(), curr_val.clone()));
                    }
                } else if base_by_lower
                    .get(lower)
                    .is_some_and(|base_val| base_val == proc_val)
                    && curr_val != proc_val
                {
                    set.push((proc_key.clone(), curr_val.clone()));
                }
            }
        }
    }

    // Propagate deletions for keys whose live process value still matches the initial registry baseline.
    for (lower, base_val) in &base_by_lower {
        if curr_by_lower.contains_key(lower) {
            continue;
        }
        if let Some((proc_key, proc_val)) = proc_by_lower.get(lower) {
            if is_desktop_reserved_dda_key(proc_key) {
                continue;
            }
            if proc_val == base_val {
                remove.push(proc_key.clone());
            }
        }
    }

    let fingerprint = compute_patch_fingerprint(&set, &remove);
    EnvPatch {
        set,
        remove,
        fingerprint,
    }
}

pub fn invalidate_windows_system_env_cache() {
    if let Some(cache) = REGISTRY_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
}

#[cfg(windows)]
mod win_reg {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::ptr::{null, null_mut};

    pub type HKEY = isize;
    pub const HKEY_LOCAL_MACHINE: HKEY = 0x8000_0002_u32 as i32 as isize;
    pub const HKEY_CURRENT_USER: HKEY = 0x8000_0001_u32 as i32 as isize;
    const KEY_READ: u32 = 0x0002_0019;
    const ERROR_SUCCESS: i32 = 0;
    const REG_SZ: u32 = 1;
    const REG_EXPAND_SZ: u32 = 2;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            h_key: HKEY,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut HKEY,
        ) -> i32;

        fn RegQueryInfoKeyW(
            h_key: HKEY,
            lp_class: *mut u16,
            lpc_ch_class: *mut u32,
            lp_reserved: *mut u32,
            lpc_sub_keys: *mut u32,
            lpcb_max_sub_key_len: *mut u32,
            lpcb_max_class_len: *mut u32,
            lpc_values: *mut u32,
            lpcb_max_value_name_len: *mut u32,
            lpcb_max_value_len: *mut u32,
            lpcb_security_descriptor: *mut u32,
            lpft_last_write_time: *mut u64,
        ) -> i32;

        fn RegEnumValueW(
            h_key: HKEY,
            dw_index: u32,
            lp_value_name: *mut u16,
            lpcch_value_name: *mut u32,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;

        fn RegCloseKey(h_key: HKEY) -> i32;
    }

    fn utf16_to_string_trim_nul(slice: &[u16]) -> String {
        let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        OsString::from_wide(&slice[..len])
            .to_string_lossy()
            .into_owned()
    }

    pub fn read_env_key(root: HKEY, subkey: &str) -> Vec<(String, String, bool)> {
        let mut wide_subkey: Vec<u16> = OsString::from(subkey).encode_wide().collect();
        wide_subkey.push(0);

        let mut hkey: HKEY = 0;
        let open_rc = unsafe { RegOpenKeyExW(root, wide_subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
        if open_rc != ERROR_SUCCESS || hkey == 0 {
            return Vec::new();
        }

        let mut value_count: u32 = 0;
        let mut max_name_len: u32 = 0;
        let mut max_data_len: u32 = 0;
        let info_rc = unsafe {
            RegQueryInfoKeyW(
                hkey,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                &mut value_count,
                &mut max_name_len,
                &mut max_data_len,
                null_mut(),
                null_mut(),
            )
        };
        if info_rc != ERROR_SUCCESS || value_count == 0 {
            let _ = unsafe { RegCloseKey(hkey) };
            return Vec::new();
        }

        let name_cap = max_name_len.saturating_add(2).max(256) as usize;
        let data_cap = max_data_len.saturating_add(4).max(512) as usize;
        let mut name_buf = vec![0u16; name_cap];
        let mut data_buf = vec![0u8; data_cap];
        let mut out = Vec::with_capacity(value_count as usize);

        for index in 0..value_count {
            let mut name_len = name_buf.len() as u32;
            let mut data_len = data_buf.len() as u32;
            let mut val_type: u32 = 0;
            let rc = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    null_mut(),
                    &mut val_type,
                    data_buf.as_mut_ptr(),
                    &mut data_len,
                )
            };
            if rc != ERROR_SUCCESS {
                continue;
            }
            if val_type != REG_SZ && val_type != REG_EXPAND_SZ {
                continue;
            }
            let name = utf16_to_string_trim_nul(&name_buf[..(name_len as usize).min(name_buf.len())]);
            if name.trim().is_empty() {
                continue;
            }
            let byte_len = (data_len as usize).min(data_buf.len());
            let word_count = byte_len / 2;
            let mut words = Vec::with_capacity(word_count);
            for chunk in data_buf[..word_count * 2].chunks_exact(2) {
                words.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
            let value = utf16_to_string_trim_nul(&words);
            out.push((name, value, val_type == REG_EXPAND_SZ));
        }

        let _ = unsafe { RegCloseKey(hkey) };
        let _ = null::<u16>();
        out
    }
}

fn current_process_env_pairs() -> Vec<(String, String)> {
    std::env::vars_os()
        .filter_map(|(k, v)| {
            let ks = k.to_str()?;
            let vs = v.to_str()?;
            Some((ks.to_string(), vs.to_string()))
        })
        .collect()
}

#[cfg(windows)]
fn read_live_registry_snapshot(process_env: &[(String, String)]) -> RegistryEnvSnapshot {
    let machine = win_reg::read_env_key(win_reg::HKEY_LOCAL_MACHINE, MACHINE_ENV_SUBKEY);
    let user = win_reg::read_env_key(win_reg::HKEY_CURRENT_USER, USER_ENV_SUBKEY);
    build_registry_snapshot(&machine, &user, process_env)
}

#[cfg(not(windows))]
fn read_live_registry_snapshot(_process_env: &[(String, String)]) -> RegistryEnvSnapshot {
    RegistryEnvSnapshot::default()
}

fn cached_registry_snapshot(process_env: &[(String, String)]) -> RegistryEnvSnapshot {
    let cache = REGISTRY_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((at, ref snapshot)) = *guard {
            if at.elapsed() < CACHE_TTL {
                return snapshot.clone();
            }
        }
    }
    let snapshot = read_live_registry_snapshot(process_env);
    let _ = INITIAL_BASELINE.get_or_init(|| snapshot.clone());
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), snapshot.clone()));
    }
    snapshot
}

fn resolve_live_env_patch() -> EnvPatch {
    #[cfg(not(windows))]
    {
        return EnvPatch::default();
    }
    #[cfg(windows)]
    {
        if std::env::var("DDA_DISABLE_SYSTEM_ENV_REFRESH").as_deref() == Ok("1") {
            return EnvPatch::default();
        }
        let process_env = current_process_env_pairs();
        let current = cached_registry_snapshot(&process_env);
        let baseline = INITIAL_BASELINE.get_or_init(|| current.clone());
        resolve_effective_env_patch(&process_env, baseline, &current)
    }
}

pub fn apply_windows_system_env(command: &mut Command) -> EnvPatch {
    let patch = resolve_live_env_patch();
    for key in &patch.remove {
        command.env_remove(key);
    }
    for (key, value) in &patch.set {
        command.env(key, value);
    }
    patch
}

pub fn effective_env_has_value(name: &str, patch: &EnvPatch) -> bool {
    if patch.remove.iter().any(|k| k.eq_ignore_ascii_case(name)) {
        return false;
    }
    if let Some((_, val)) = patch.set.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)) {
        return !val.trim().is_empty();
    }
    #[cfg(windows)]
    {
        std::env::vars_os().any(|(k, v)| {
            k.to_str().is_some_and(|ks| ks.eq_ignore_ascii_case(name))
                && !v.to_string_lossy().trim().is_empty()
        })
    }
    #[cfg(not(windows))]
    {
        std::env::var_os(name)
            .map(|v| !v.to_string_lossy().trim().is_empty())
            .unwrap_or(false)
    }
}

pub fn has_effective_system_env_var(name: &str) -> bool {
    let patch = resolve_live_env_patch();
    effective_env_has_value(name, &patch)
}

pub fn current_windows_env_fingerprint() -> u64 {
    resolve_live_env_patch().fingerprint
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_windows_placeholders_case_insensitively_without_recursion() {
        let lookup = |name: &str| match name.to_ascii_lowercase().as_str() {
            "userprofile" => Some(r"C:\Users\Alice".to_string()),
            "loop" => Some("%LOOP%".to_string()),
            _ => None,
        };
        assert_eq!(
            expand_windows_env_placeholders(r"%USERPROFILE%\bin;%UNKNOWN%\x;%loop%", lookup),
            r"C:\Users\Alice\bin;%UNKNOWN%\x;%LOOP%"
        );
    }

    #[test]
    fn merges_machine_and_user_registry_with_user_precedence_and_path_dedupe() {
        let process_env = vec![
            ("USERPROFILE".to_string(), r"C:\Users\Alice".to_string()),
            (
                "Path".to_string(),
                r"C:\Windows\System32;C:\Session\Bin".to_string(),
            ),
        ];
        let machine = vec![
            ("SHARED".to_string(), "machine".to_string(), false),
            ("ONLY_MACHINE".to_string(), "m1".to_string(), false),
            (
                "Path".to_string(),
                r"C:\Windows\System32\;C:\Tools\Machine".to_string(),
                true,
            ),
        ];
        let user = vec![
            ("shared".to_string(), "user".to_string(), false),
            (
                "CARGO_HOME".to_string(),
                r"%USERPROFILE%\.cargo".to_string(),
                true,
            ),
            (
                "Path".to_string(),
                r"%USERPROFILE%\.cargo\bin;C:\Tools\Machine".to_string(),
                true,
            ),
        ];
        let snap = build_registry_snapshot(&machine, &user, &process_env);
        assert!(snap
            .merged
            .contains(&("shared".to_string(), "user".to_string())));
        assert!(snap
            .merged
            .contains(&("ONLY_MACHINE".to_string(), "m1".to_string())));
        assert!(snap
            .merged
            .contains(&("CARGO_HOME".to_string(), r"C:\Users\Alice\.cargo".to_string())));
        let merged_path = merge_windows_path(
            Some(r"C:\Windows\System32;C:\Session\Bin"),
            snap.machine_path.as_deref(),
            snap.user_path.as_deref(),
        )
        .unwrap();
        assert_eq!(
            merged_path,
            r"C:\Windows\System32;C:\Session\Bin;C:\Tools\Machine;C:\Users\Alice\.cargo\bin"
        );
    }

    #[test]
    fn preserves_session_overrides_while_propagating_updates_deletions_and_skipping_reserved_dda_keys() {
        let baseline = RegistryEnvSnapshot {
            merged: vec![
                ("UNCHANGED".to_string(), "v1".to_string()),
                ("UPDATED".to_string(), "old".to_string()),
                ("DELETED".to_string(), "gone".to_string()),
                ("OVERRIDDEN".to_string(), "reg_old".to_string()),
                ("DDA_PLATFORM".to_string(), "bad".to_string()),
            ],
            machine_path: None,
            user_path: None,
        };
        let current = RegistryEnvSnapshot {
            merged: vec![
                ("UNCHANGED".to_string(), "v1".to_string()),
                ("UPDATED".to_string(), "new".to_string()),
                ("ADDED".to_string(), "fresh".to_string()),
                ("OVERRIDDEN".to_string(), "reg_new".to_string()),
                ("OPENCODE_GO_API_KEY".to_string(), "sk-live".to_string()),
                ("DDA_PLATFORM".to_string(), "evil".to_string()),
                ("DDA_IMAGE_API_KEY".to_string(), "img-key".to_string()),
            ],
            machine_path: Some(r"C:\Windows\System32".to_string()),
            user_path: Some(r"C:\NewTool\bin".to_string()),
        };
        let process_env = vec![
            ("UNCHANGED".to_string(), "v1".to_string()),
            ("UPDATED".to_string(), "old".to_string()),
            ("DELETED".to_string(), "gone".to_string()),
            ("OVERRIDDEN".to_string(), "session_custom".to_string()),
            ("DDA_PLATFORM".to_string(), "windows-desktop".to_string()),
            ("EMPTY_VAR".to_string(), "   ".to_string()),
        ];
        let patch = resolve_effective_env_patch(&process_env, &baseline, &current);
        assert!(patch
            .set
            .contains(&("UPDATED".to_string(), "new".to_string())));
        assert!(patch
            .set
            .contains(&("ADDED".to_string(), "fresh".to_string())));
        assert!(patch
            .set
            .contains(&("OPENCODE_GO_API_KEY".to_string(), "sk-live".to_string())));
        assert!(patch
            .set
            .contains(&("DDA_IMAGE_API_KEY".to_string(), "img-key".to_string())));
        assert!(patch.remove.contains(&"DELETED".to_string()));
        assert!(!patch.set.iter().any(|(k, _)| k == "OVERRIDDEN"));
        assert!(!patch.set.iter().any(|(k, _)| k == "DDA_PLATFORM"));
        assert!(patch
            .set
            .contains(&("Path".to_string(), r"C:\Windows\System32;C:\NewTool\bin".to_string())));
        assert!(effective_env_has_value("OPENCODE_GO_API_KEY", &patch));
        assert!(!effective_env_has_value("DELETED", &patch));
    }
}
