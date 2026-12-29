use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

/// Windows GUI 程序派生控制台子进程时必须隐藏新控制台窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    mpsc, Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

mod dream_maintenance;
mod notifications;
mod computer_access;
mod task_worktree;
mod windows_env;
mod windows_proxy;
use task_worktree::{
    allocate_worktree, check_worktree_readiness, prune_stale_clean_worktrees,
    release_worktree_if_unchanged, should_isolate_in_worktree, strict_worktree_isolation_requested,
    strip_windows_verbatim_prefix, TaskWorktree, WorktreeDisposition, WorktreeReadiness,
};
use dream_maintenance::{
    start as start_dream_maintenance_impl, status as dream_maintenance_status_impl,
    stop as stop_dream_maintenance_impl, DreamMaintenanceState, DreamMaintenanceStatus,
};

const DEFAULT_PREVIEW_BYTES: u64 = 256 * 1024;
const MAX_PREVIEW_BYTES: u64 = 12 * 1024 * 1024;
const MAX_MEDIA_PREVIEW_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES: usize = 200;
const RUNTIME_HEARTBEAT_TIMEOUT_MS: u64 = 30_000;
// Stdout heartbeats share the runtime main thread. A synchronous store flush
// or a large event serialization can pause them without the process being
// dead. Once the stderr process heartbeat is flowing, allow that pause before
// treating the event loop as stuck.
const RUNTIME_EVENT_LOOP_STALL_MS: u64 = 120_000;
// A terminal state is emitted before the runtime flushes durable stores and
// disposes provider fibers. Allow that final shutdown to finish while the
// process is heartbeating; only stop a stale process after this grace period.
const RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS: u64 = 120_000;
const RUNTIME_STARTUP_GRACE_MS: u64 = 120_000;
const RUNTIME_WATCHDOG_POLL_MS: u64 = 250;
// A watchdog poll normally blocks at most RUNTIME_WATCHDOG_POLL_MS. A multi-second
// gap means the OS/VM was suspended or starved, so extend watchdog deadlines on wake
// instead of killing live tasks before Node's event loop can emit its next heartbeat.
const RUNTIME_WATCHDOG_SUSPEND_GAP_MS: u64 = 5_000;

struct RuntimeTaskSlot {
    session_id: String,
    pid: Option<u32>,
    run_id: Option<String>,
    approval_request_ids: HashSet<String>,
    clarification_request_ids: HashSet<String>,
    stdin: Option<ChildStdin>,
    started_at_ms: Option<u64>,
    last_heartbeat_at_ms: Option<u64>,
    started_at: Option<Instant>,
    last_heartbeat_at: Option<Instant>,
    heartbeat_seen: bool,
    last_process_heartbeat_at_ms: Option<u64>,
    last_process_heartbeat_at: Option<Instant>,
    process_heartbeat_seen: bool,
    launching: bool,
    cancel_requested: bool,
    job_handle: Option<usize>,
    order: u64,
    /// Directory this task is executing in. Set before the process starts so a
    /// second launch can see that the checkout is already taken.
    workspace_root: Option<PathBuf>,
    /// Thread ID targeted by this task launch (for occupancy diagnostics).
    thread_id: Option<String>,
    /// Bounded single-line prompt summary shown to sibling launches when this
    /// slot occupies a shared or non-git workspace.
    prompt_preview: Option<String>,
    /// True when the task only inspects the workspace and should not force a
    /// concurrent task into a separate git worktree.
    read_only_workspace: bool,
    /// Present only when this task was moved to a linked git worktree.
    worktree: Option<TaskWorktree>,
}

const TASK_OUTPUT_TAIL_MAX_BYTES: usize = 256 * 1024;
const TASK_OUTPUT_TAIL_MAX_LINES: usize = 128;
const QUERY_WORKER_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone)]
struct BoundedLineTail {
    lines: VecDeque<String>,
    bytes: usize,
    max_bytes: usize,
    max_lines: usize,
}

impl BoundedLineTail {
    fn new(max_bytes: usize, max_lines: usize) -> Self {
        Self {
            lines: VecDeque::new(),
            bytes: 0,
            max_bytes,
            max_lines,
        }
    }

    fn push(&mut self, line: &str) {
        let owned = if line.len() > self.max_bytes {
            let mut start = line.len().saturating_sub(self.max_bytes);
            while start < line.len() && !line.is_char_boundary(start) {
                start += 1;
            }
            line[start..].to_string()
        } else {
            line.to_string()
        };
        self.bytes += owned.len();
        self.lines.push_back(owned);
        while self.lines.len() > self.max_lines || (self.bytes > self.max_bytes && self.lines.len() > 1) {
            if let Some(removed) = self.lines.pop_front() {
                self.bytes = self.bytes.saturating_sub(removed.len());
            } else {
                break;
            }
        }
    }

    fn into_string(self) -> String {
        let mut out = String::with_capacity(self.bytes);
        for line in self.lines {
            out.push_str(&line);
        }
        out
    }
}

struct BoundedTaskOutput {
    total_bytes: usize,
    total_lines: usize,
    last_non_empty_line: Option<String>,
    tail: BoundedLineTail,
}

impl BoundedTaskOutput {
    fn new() -> Self {
        Self {
            total_bytes: 0,
            total_lines: 0,
            last_non_empty_line: None,
            tail: BoundedLineTail::new(TASK_OUTPUT_TAIL_MAX_BYTES, TASK_OUTPUT_TAIL_MAX_LINES),
        }
    }

    fn push_line(&mut self, line: &str) {
        self.total_bytes = self.total_bytes.saturating_add(line.len());
        self.total_lines = self.total_lines.saturating_add(1);
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            self.last_non_empty_line = Some(trimmed.to_string());
        }
        self.tail.push(line);
    }

    /// 供监督器在进程已退出但 stdout 管道未关闭时提取终态错误文本。
    fn tail_text(&self) -> String {
        self.tail.clone().into_string()
    }
}

struct AppLifetimeJob {
    handle: Option<usize>,
}

impl Default for AppLifetimeJob {
    fn default() -> Self {
        #[cfg(windows)]
        {
            Self {
                handle: windows_job::create_kill_on_close_job(),
            }
        }
        #[cfg(not(windows))]
        {
            Self { handle: None }
        }
    }
}

impl AppLifetimeJob {
    fn assign_pid(&self, pid: u32) {
        #[cfg(windows)]
        if let Some(handle) = self.handle {
            let _ = windows_job::assign_pid(handle, pid);
        }
        #[cfg(not(windows))]
        let _ = pid;
    }
}

impl Drop for AppLifetimeJob {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take() {
            let _ = close_job_handle(handle);
        }
    }
}

struct RuntimeQueryWorker {
    runtime: PathBuf,
    worker_script: PathBuf,
    env_fingerprint: u64,
    child: Child,
    stdin: Option<ChildStdin>,
    stdout_rx: mpsc::Receiver<std::io::Result<String>>,
    next_id: u64,
}

impl Drop for RuntimeQueryWorker {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Clone, Default)]
struct AppState {
    workspace_root: Arc<Mutex<Option<PathBuf>>>,
    runtime_slots: Arc<Mutex<HashMap<String, RuntimeTaskSlot>>>,
    runtime_slot_seq: Arc<AtomicU64>,
    runtime_state_lock: Arc<Mutex<()>>,
    worktree_alloc_lock: Arc<Mutex<()>>,
    dream_maintenance: DreamMaintenanceState,
    history_worker: Arc<Mutex<Option<RuntimeQueryWorker>>>,
    query_worker: Arc<Mutex<Option<RuntimeQueryWorker>>>,
    wechat_worker: Arc<Mutex<Option<RuntimeQueryWorker>>>,
    app_job: Arc<AppLifetimeJob>,
}

impl AppState {
    fn assign_resident_pid(&self, pid: u32) {
        self.app_job.assign_pid(pid);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalContextStatus {
    enabled: bool,
    state: &'static str,
    managed: bool,
    running: bool,
    ready: bool,
    pid: Option<u32>,
    started_at_ms: Option<u64>,
    error_code: Option<String>,
}

fn local_context_status() -> LocalContextStatus {
    LocalContextStatus {
        enabled: true,
        state: "LOCAL",
        managed: false,
        running: true,
        ready: true,
        pid: None,
        started_at_ms: None,
        error_code: None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeSnapshot {
    release_channel: String,
    platform: &'static str,
    version: String,
    read_only: bool,
    workspace_read: bool,
    command_execution: bool,
    network_side_effects: bool,
    runtime_ready: bool,
    node_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    build_id: Option<String>,
    model: Option<RuntimeModelSummary>,
    config_loaded: bool,
    context_sidecar: LocalContextStatus,
    dream_maintenance: DreamMaintenanceStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    cells_availability: Option<CellsAvailability>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeModelSummary {
    provider: String,
    protocol: String,
    model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vision_model: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelProviderEntry {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default = "default_true")]
    enabled: bool,
    provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protocol: Option<String>,
    model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vision_model: Option<String>,
    #[serde(rename = "baseURL", default, skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_key_env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    headers: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasoning_effort: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct ModelConfig {
    schema_version: String,
    provider: String,
    protocol: String,
    model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vision_model: Option<String>,
    #[serde(rename = "baseURL", skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    endpoint: Option<String>,
    api_key_env: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_instructions: Option<String>,
    /// JEV decision-plane settings, including its HTTP 429 fallback route.
    #[serde(skip_serializing_if = "Option::is_none")]
    decision: Option<Value>,
    /// Optional image-generation model config for short-drama / visual production.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    image_generation: Option<Value>,
    /// 连续验证配置（runtime model-config.mjs 的 verifier 段）。保持原样双向透传，
    /// 具体取值由 runtime 侧 normalizeContinuousVerifierConfig 校验。
    #[serde(skip_serializing_if = "Option::is_none")]
    verifier: Option<Value>,
    /// 每个模型的上下文上限（token）。接近上限时 runtime 压缩较早的工具记录。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_context_limits: Option<std::collections::BTreeMap<String, u32>>,
    /// 每个模型绑定的默认推理强度（auto | off | low | medium | high | max）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_reasoning_efforts: Option<std::collections::BTreeMap<String, String>>,
    /// 多供应商模式下当前默认启用的供应商 ID。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    active_provider_id: Option<String>,
    /// 多供应商连接列表；未设置时保持旧版单供应商行为。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    providers: Option<Vec<ModelProviderEntry>>,
}

impl Default for ModelConfig {
    fn default() -> Self {
        default_model_config()
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct CatalogRemoteModel {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelConfigResponse {
    config: ModelConfig,
    config_path: String,
    exists: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeConfigSummary {
    loaded: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CellsAvailability {
    available: bool,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    sandbox_available: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeHealthResponse {
    ok: bool,
    runtime: Option<RuntimeHealthRuntime>,
    config: Option<RuntimeConfigSummary>,
    model: Option<RuntimeModelSummary>,
    error: Option<String>,
    /// Absent on health payloads that are not a windows-desktop / cells probe.
    #[serde(default)]
    cells_availability: Option<CellsAvailability>,
}

#[derive(Debug, Deserialize)]
struct RuntimeHealthRuntime {
    node: Option<String>,
    #[serde(rename = "buildId")]
    build_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceGrant {
    root_label: String,
    /// Absolute path of the workspace root, when it maps to a real directory.
    root_path: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum WorkspaceEntryKind {
    Directory,
    File,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceEntry {
    name: String,
    relative_path: String,
    kind: WorkspaceEntryKind,
    size_bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceFile {
    relative_path: String,
    content: String,
    content_digest: String,
    total_bytes: u64,
    truncated: bool,
    binary: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeTaskResponse {
    ok: bool,
    run_id: Option<String>,
    thread_id: Option<String>,
    thread: Option<Value>,
    roles: Option<Value>,
    text: Option<String>,
    reasoning_chars: Option<u64>,
    tool_rounds: Option<u32>,
    tool_call_count: Option<u32>,
    execution_mode: Option<String>,
    error: Option<String>,
    plugins: Option<Value>,
    tools: Option<Value>,
    workspace: Option<Value>,
    evolution: Option<Value>,
    model: Option<Value>,
    verification: Option<Value>,
    trajectory: Option<Value>,
    context: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeCancellation {
    cancelled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeProcessStatus {
    running: bool,
    pid: Option<u32>,
    started_at_ms: Option<u64>,
    last_heartbeat_at_ms: Option<u64>,
    healthy: bool,
}

fn unix_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().try_into().unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Authoritative OS wall clock in Unix epoch milliseconds. WebView2's
/// `Date.now()` extrapolates from a cached QPC baseline for up to ~60s after
/// Windows sleep/hibernate or VM clock steps, whereas `SystemTime::now()`
/// reads the OS wall clock directly.
#[tauri::command]
fn host_now_ms() -> u64 {
    unix_time_ms()
}

/// Resolve `%LOCALAPPDATA%\hmCodex\logs` (the same data root the runtime uses
/// for model-config.json / harness-events.json). Falls back to %APPDATA%.
fn desktop_log_dir() -> Option<PathBuf> {
    let root = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("APPDATA"))?;
    Some(PathBuf::from(root).join("hmCodex").join("logs"))
}

fn model_config_path() -> Result<PathBuf, String> {
    if let Ok(path) = std::env::var("DDA_MODEL_CONFIG") {
        let path = path.trim();
        if !path.is_empty() {
            return Ok(PathBuf::from(path));
        }
    }
    let root = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .ok_or_else(|| "无法确定模型配置目录".to_string())?;
    Ok(PathBuf::from(root)
        .join("hmCodex")
        .join("model-config.json"))
}

fn default_model_config() -> ModelConfig {
    ModelConfig {
        schema_version: "1.0".to_string(),
        provider: "openai-chat".to_string(),
        protocol: "chat-completions".to_string(),
        model: "mimo-v2.5-pro".to_string(),
        vision_model: None,
        base_url: Some("https://opencode.ai/zen/go/v1".to_string()),
        endpoint: None,
        api_key_env: "OPENCODE_GO_API_KEY".to_string(),
        session_header: Some("x-opencode-session".to_string()),
        reasoning_effort: None,
        custom_instructions: None,
        decision: None,
        image_generation: None,
        verifier: None,
        model_context_limits: None,
        model_reasoning_efforts: None,
        active_provider_id: None,
        providers: None,
    }
}

fn required_model_config_text(value: &str, field: &str, maximum: usize) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.len() > maximum || value.chars().any(char::is_control) {
        return Err(format!("模型配置字段无效: {field}"));
    }
    Ok(value.to_string())
}

fn optional_model_config_text(
    value: Option<String>,
    field: &str,
    maximum: usize,
) -> Result<Option<String>, String> {
    value
        .map(|value| required_model_config_text(&value, field, maximum))
        .transpose()
}

fn validate_model_config_url(value: Option<String>, field: &str) -> Result<Option<String>, String> {
    let value = optional_model_config_text(value, field, 2_000)?;
    if let Some(value) = &value {
        let url = url::Url::parse(value).map_err(|_| format!("模型配置地址无效: {field}"))?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(format!("模型配置地址无效: {field}"));
        }
    }
    Ok(value)
}

fn valid_context_model_id(value: &str) -> bool {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    if value.chars().count() > 240 {
        return false;
    }
    chars.all(|character| {
        character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '/' | '-')
    })
}

fn valid_provider_id(value: &str) -> bool {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    if value.chars().count() > 64 {
        return false;
    }
    chars.all(|character| {
        character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
    })
}

fn canonical_qualified_model_key(id: &str) -> String {
    if let Some((prefix, rest)) = id.split_once("::") {
        if !prefix.is_empty() && !rest.is_empty() && valid_provider_id(prefix) {
            let bare = rest.rsplit('/').next().unwrap_or(rest).to_ascii_lowercase();
            return format!("{}::{bare}", prefix.to_ascii_lowercase());
        }
    }
    let bare = id.rsplit('/').next().unwrap_or(id).to_ascii_lowercase();
    format!("::{bare}")
}

fn validate_model_context_limits(
    limits: Option<std::collections::BTreeMap<String, u32>>,
) -> Result<Option<std::collections::BTreeMap<String, u32>>, String> {
    let Some(limits) = limits else {
        return Ok(None);
    };
    if limits.is_empty() {
        return Ok(None);
    }
    if limits.len() > 256 {
        return Err("上下文上限最多 256 个模型".to_string());
    }
    let mut cleaned = std::collections::BTreeMap::new();
    let mut seen = std::collections::HashSet::new();
    for (model_id, tokens) in limits {
        let id = model_id.trim();
        if model_id != id
            || !valid_context_model_id(id)
            || !seen.insert(canonical_qualified_model_key(id))
        {
            return Err("上下文上限里的模型名无效".to_string());
        }
        if !(8_192..=2_000_000).contains(&tokens) {
            return Err("上下文上限需要是 8192 到 2000000 的整数 token".to_string());
        }
        cleaned.insert(id.to_string(), tokens);
    }
    Ok(Some(cleaned))
}

fn valid_api_key_env(value: &str) -> bool {
    let mut characters = value.chars();
    matches!(characters.next(), Some(character) if character.is_ascii_alphabetic() || character == '_')
        && characters.all(|character| character.is_ascii_alphanumeric() || character == '_')
}

fn normalize_reasoning_effort(
    value: Option<String>,
    allow_auto_value: bool,
) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match trimmed.as_str() {
        "auto" => Ok(if allow_auto_value {
            Some("auto".to_string())
        } else {
            None
        }),
        "none" | "off" => Ok(Some("off".to_string())),
        "low" | "medium" | "high" | "max" => Ok(Some(trimmed)),
        _ => Err("思考强度无效：仅支持 auto、off、low、medium、high、max".to_string()),
    }
}

fn validate_model_reasoning_efforts(
    efforts: Option<std::collections::BTreeMap<String, String>>,
) -> Result<Option<std::collections::BTreeMap<String, String>>, String> {
    let Some(efforts) = efforts else {
        return Ok(None);
    };
    if efforts.is_empty() {
        return Ok(None);
    }
    if efforts.len() > 256 {
        return Err("推理强度配置最多 256 个模型".to_string());
    }
    let mut cleaned = std::collections::BTreeMap::new();
    let mut seen = std::collections::HashSet::new();
    for (model_id, effort) in efforts {
        let id = model_id.trim();
        let canonical = canonical_qualified_model_key(id);
        if model_id != id || !valid_context_model_id(id) || !seen.insert(canonical) {
            return Err("推理强度配置里的模型名无效".to_string());
        }
        let normalized = normalize_reasoning_effort(Some(effort), true)?
            .ok_or_else(|| "推理强度无效：仅支持 auto、off、low、medium、high、max".to_string())?;
        cleaned.insert(id.to_string(), normalized);
    }
    Ok(Some(cleaned))
}

fn valid_header_name(header: &str) -> bool {
    !header.is_empty()
        && header.len() <= 120
        && header
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
        && ![
            "accept",
            "authorization",
            "content-length",
            "content-type",
            "host",
        ]
        .contains(&header.to_ascii_lowercase().as_str())
}

fn default_protocol_for_provider(provider: &str) -> &'static str {
    match provider {
        "deepseek" => "deepseek-harness",
        "anthropic" => "anthropic-messages",
        "openai-chat" | "compatible" => "chat-completions",
        _ => "responses",
    }
}

fn validate_provider_entries(
    providers: Option<Vec<ModelProviderEntry>>,
) -> Result<Option<Vec<ModelProviderEntry>>, String> {
    let Some(entries) = providers else {
        return Ok(None);
    };
    if entries.len() > 64 {
        return Err("模型供应商最多配置 64 个".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    let mut cleaned = Vec::with_capacity(entries.len());
    for mut entry in entries {
        entry.id = required_model_config_text(&entry.id, "providers.id", 64)?;
        if !valid_provider_id(&entry.id) || !seen.insert(entry.id.clone()) {
            return Err(format!("模型供应商 ID 无效或重复: {}", entry.id));
        }
        entry.name = optional_model_config_text(entry.name, "providers.name", 120)?;
        entry.provider = required_model_config_text(&entry.provider, "providers.provider", 80)?;
        if ![
            "openai",
            "openai-responses",
            "openai-chat",
            "compatible",
            "anthropic",
            "deepseek",
        ]
        .contains(&entry.provider.as_str())
        {
            return Err(format!("不支持的模型 Provider: {}", entry.provider));
        }
        let protocol = match entry.protocol {
            Some(p) => required_model_config_text(&p, "providers.protocol", 40)?,
            None => default_protocol_for_provider(&entry.provider).to_string(),
        };
        if ![
            "responses",
            "chat-completions",
            "anthropic-messages",
            "deepseek-harness",
        ]
        .contains(&protocol.as_str())
        {
            return Err(format!("不支持的模型协议: {protocol}"));
        }
        if entry.provider == "deepseek" && protocol != "deepseek-harness" {
            return Err("DeepSeek Provider 需要 deepseek-harness 协议".to_string());
        }
        if entry.provider == "anthropic" && protocol != "anthropic-messages" {
            return Err("Anthropic Provider 需要 anthropic-messages 协议".to_string());
        }
        entry.protocol = Some(protocol);
        entry.model = required_model_config_text(&entry.model, "providers.model", 200)?;
        entry.vision_model = match entry.vision_model {
            Some(value) => {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    None
                } else if trimmed.len() > 200
                    || trimmed.chars().any(char::is_control)
                    || !valid_context_model_id(trimmed)
                {
                    return Err("供应商视觉模型 ID 格式无效".to_string());
                } else {
                    Some(trimmed.to_string())
                }
            }
            None => None,
        };
        entry.base_url = validate_model_config_url(entry.base_url, "providers.baseURL")?;
        entry.endpoint = validate_model_config_url(entry.endpoint, "providers.endpoint")?;
        entry.api_key_env = match entry.api_key_env {
            Some(value) => {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    None
                } else if trimmed.len() > 120 || !valid_api_key_env(trimmed) {
                    return Err("供应商 API Key 环境变量名无效".to_string());
                } else {
                    Some(trimmed.to_string())
                }
            }
            None => None,
        };
        if let Some(headers) = &entry.headers {
            if headers.len() > 32 {
                return Err("供应商自定义 Header 最多 32 个".to_string());
            }
            for (name, val) in headers {
                if !valid_header_name(name)
                    || val.len() > 2000
                    || val.contains('\r')
                    || val.contains('\n')
                {
                    return Err(format!("供应商自定义 Header 无效: {name}"));
                }
            }
        }
        entry.session_header =
            optional_model_config_text(entry.session_header, "providers.sessionHeader", 120)?;
        if let Some(header) = &entry.session_header {
            if !valid_header_name(header) {
                return Err("供应商会话 Header 名称无效".to_string());
            }
        }
        entry.reasoning_effort = normalize_reasoning_effort(entry.reasoning_effort, false)?;
        cleaned.push(entry);
    }
    Ok(Some(cleaned))
}

fn validate_model_config(mut config: ModelConfig) -> Result<ModelConfig, String> {
    if config.schema_version != "1.0" {
        return Err("不支持的模型配置版本".to_string());
    }
    config.provider = required_model_config_text(&config.provider, "provider", 80)?;
    config.protocol = required_model_config_text(&config.protocol, "protocol", 40)?;
    config.model = required_model_config_text(&config.model, "model", 200)?;
    config.vision_model = match config.vision_model {
        Some(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.len() > 200 || trimmed.chars().any(char::is_control) || !valid_context_model_id(trimmed) {
                return Err("视觉模型 ID 格式无效".to_string());
            } else {
                Some(trimmed.to_string())
            }
        }
        None => None,
    };
    config.api_key_env = required_model_config_text(&config.api_key_env, "apiKeyEnv", 120)?;
    if ![
        "openai",
        "openai-responses",
        "openai-chat",
        "compatible",
        "anthropic",
        "deepseek",
    ]
    .contains(&config.provider.as_str())
    {
        return Err("不支持的模型 Provider".to_string());
    }
    if ![
        "responses",
        "chat-completions",
        "anthropic-messages",
        "deepseek-harness",
    ]
    .contains(&config.protocol.as_str())
    {
        return Err("不支持的模型协议".to_string());
    }
    if config.provider == "deepseek" && config.protocol != "deepseek-harness" {
        return Err("DeepSeek Provider 需要 deepseek-harness 协议".to_string());
    }
    if config.provider == "anthropic" && config.protocol != "anthropic-messages" {
        return Err("Anthropic Provider 需要 anthropic-messages 协议".to_string());
    }
    if !valid_api_key_env(&config.api_key_env) {
        return Err("API Key 环境变量名无效".to_string());
    }
    config.base_url = validate_model_config_url(config.base_url, "baseURL")?;
    config.endpoint = validate_model_config_url(config.endpoint, "endpoint")?;
    config.session_header =
        optional_model_config_text(config.session_header, "sessionHeader", 120)?;
    config.reasoning_effort = normalize_reasoning_effort(config.reasoning_effort, false)?;
    config.custom_instructions = match config.custom_instructions {
        Some(value) => {
            let text = value.trim();
            if text.encode_utf16().count() > 8_000
                || text.chars().any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
            {
                return Err("自定义指令无效：最多 8000 字符，不支持控制字符".to_string());
            }
            if text.is_empty() { None } else { Some(text.to_string()) }
        }
        None => None,
    };
    if let Some(decision) = &config.decision {
        if !decision.is_object() {
            return Err("Jev 决策配置必须是对象".to_string());
        }
    }
    if let Some(image_gen) = &config.image_generation {
        let obj = image_gen
            .as_object()
            .ok_or_else(|| "生图模型配置必须是对象".to_string())?;
        for url_field in ["baseURL", "endpoint"] {
            if let Some(val) = obj.get(url_field) {
                let text = val
                    .as_str()
                    .ok_or_else(|| format!("生图模型地址无效: {url_field}"))?;
                validate_model_config_url(Some(text.to_string()), url_field)?;
            }
        }
        if let Some(val) = obj.get("apiKeyEnv") {
            let text = val
                .as_str()
                .map(str::trim)
                .ok_or_else(|| "生图模型 API Key 环境变量名无效".to_string())?;
            if !text.is_empty() && (text.len() > 120 || !valid_api_key_env(text)) {
                return Err("生图模型 API Key 环境变量名无效".to_string());
            }
        }
        if let Some(val) = obj.get("model") {
            let text = val
                .as_str()
                .map(str::trim)
                .ok_or_else(|| "生图模型 ID 无效".to_string())?;
            if text.is_empty() || text.len() > 200 || text.chars().any(char::is_control) {
                return Err("生图模型 ID 无效".to_string());
            }
        }
    }
    if let Some(header) = &config.session_header {
        if !valid_header_name(header) {
            return Err("会话 Header 名称无效".to_string());
        }
    }
    config.model_context_limits = validate_model_context_limits(config.model_context_limits)?;
    config.model_reasoning_efforts = validate_model_reasoning_efforts(config.model_reasoning_efforts)?;
    config.providers = validate_provider_entries(config.providers)?;
    config.active_provider_id =
        optional_model_config_text(config.active_provider_id, "activeProviderId", 64)?;
    if let Some(active_id) = &config.active_provider_id {
        if !valid_provider_id(active_id) {
            return Err("默认供应商 ID 无效".to_string());
        }
        if let Some(providers) = &config.providers {
            if !providers.is_empty() && !providers.iter().any(|entry| &entry.id == active_id) {
                return Err("默认供应商 ID 不在供应商列表中".to_string());
            }
        }
    }
    Ok(config)
}

fn normalize_legacy_model_alias(mut config: ModelConfig) -> ModelConfig {
    if config.provider != "openai-chat" || config.model != "mimo-v2.6" {
        return config;
    }
    let is_open_code_go = config
        .base_url
        .as_deref()
        .or(config.endpoint.as_deref())
        .and_then(|value| url::Url::parse(value).ok())
        .map(|url| {
            url.origin().ascii_serialization() == "https://opencode.ai"
                && url.path().trim_end_matches('/').trim_end_matches("/chat/completions") == "/zen/go/v1"
        })
        .unwrap_or(false);
    if is_open_code_go {
        config.model = "mimo-v2.6-pro".to_string();
    }
    config
}

#[tauri::command]
fn model_config() -> Result<ModelConfigResponse, String> {
    let config_path = model_config_path()?;
    let exists = config_path.is_file();
    let config = if exists {
        let content = fs::read_to_string(&config_path)
            .map_err(|error| format!("读取模型配置失败: {error}"))?;
        let config = serde_json::from_str::<ModelConfig>(content.trim_start_matches('\u{feff}'))
            .map_err(|_| "模型配置不是有效 JSON".to_string())?;
        normalize_legacy_model_alias(validate_model_config(config)?)
    } else {
        default_model_config()
    };
    Ok(ModelConfigResponse {
        config,
        config_path: config_path.to_string_lossy().to_string(),
        exists,
    })
}

/// Read-only: model names the runtime config can actually route to (top-level
/// `model` plus active `models[]` entries, narrowed by the executor allowList
/// when one is set). Used by the desktop to vet a legacy pinned model before
/// migrating it into the Settings default.
fn configured_model_ids_from(document: &Value, primary: &str) -> Vec<String> {
    let allow: Option<Vec<String>> = document
        .pointer("/roleBindings/executor/allowList")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect());
    let mut ids = vec![primary.to_string()];
    if let Some(models) = document.get("models").and_then(Value::as_array) {
        for entry in models {
            let state = entry.get("state").and_then(Value::as_str).unwrap_or("ACTIVE");
            if state == "DISABLED" || state == "QUARANTINED" {
                continue;
            }
            let model_id = entry
                .get("modelId")
                .or_else(|| entry.get("id"))
                .and_then(Value::as_str);
            if let (Some(allow), Some(model_id)) = (&allow, model_id) {
                if !allow.iter().any(|item| item == model_id) {
                    continue;
                }
            }
            for key in ["model", "modelId", "id"] {
                if let Some(value) = entry.get(key).and_then(Value::as_str) {
                    if !ids.iter().any(|id| id == value) {
                        ids.push(value.to_string());
                    }
                }
            }
        }
    }
    let mut disabled_ids = std::collections::HashSet::new();
    if let Some(providers) = document.get("providers").and_then(Value::as_array) {
        for entry in providers {
            if entry.get("enabled").and_then(Value::as_bool) == Some(false) {
                if let Some(pid) = entry.get("id").and_then(Value::as_str) {
                    disabled_ids.insert(pid.to_string());
                }
                continue;
            }
            let pid = entry.get("id").and_then(Value::as_str).unwrap_or("");
            if let Some(model) = entry.get("model").and_then(Value::as_str) {
                if !ids.iter().any(|id| id == model) {
                    ids.push(model.to_string());
                }
                if !pid.is_empty() && valid_provider_id(pid) {
                    let qualified = format!("{pid}::{model}");
                    if !ids.iter().any(|id| id == &qualified) {
                        ids.push(qualified);
                    }
                }
            }
        }
    }
    if let Some(catalogs) = document.get("providerModelCatalogs").and_then(Value::as_array) {
        for catalog in catalogs {
            let pkey = catalog.get("providerKey").and_then(Value::as_str).unwrap_or("");
            if !pkey.is_empty() && disabled_ids.contains(pkey) {
                continue;
            }
            if let Some(models) = catalog.get("models").and_then(Value::as_array) {
                for item in models {
                    if let Some(mid) = item.get("id").and_then(Value::as_str) {
                        if !ids.iter().any(|id| id == mid) {
                            ids.push(mid.to_string());
                        }
                        if !pkey.is_empty() && valid_provider_id(pkey) {
                            let qualified = format!("{pkey}::{mid}");
                            if !ids.iter().any(|id| id == &qualified) {
                                ids.push(qualified);
                            }
                        }
                    }
                }
            }
        }
    }
    ids
}

#[tauri::command]
fn configured_model_ids() -> Result<Vec<String>, String> {
    let config_path = model_config_path()?;
    let response = model_config()?;
    if !config_path.is_file() {
        return Ok(vec![response.config.model]);
    }
    let content = fs::read_to_string(&config_path)
        .map_err(|error| format!("读取模型配置失败: {error}"))?;
    let document = serde_json::from_str::<Value>(content.trim_start_matches('\u{feff}'))
        .map_err(|_| "模型配置不是有效 JSON".to_string())?;
    Ok(configured_model_ids_from(&document, &response.config.model))
}

#[tauri::command]
fn save_model_config(config: ModelConfig) -> Result<ModelConfigResponse, String> {
    let config = normalize_legacy_model_alias(validate_model_config(config)?);
    let config_path = model_config_path()?;
    persist_model_config(&config_path, &config)?;
    Ok(ModelConfigResponse {
        config,
        config_path: config_path.to_string_lossy().to_string(),
        exists: true,
    })
}

fn provider_secrets_path() -> Result<PathBuf, String> {
    let config_path = model_config_path()?;
    let parent = config_path
        .parent()
        .ok_or_else(|| "无法确定凭据配置目录".to_string())?;
    Ok(parent.join("provider-secrets.json"))
}

fn load_provider_secrets_map() -> std::collections::BTreeMap<String, String> {
    let Ok(path) = provider_secrets_path() else {
        return std::collections::BTreeMap::new();
    };
    let Ok(content) = fs::read_to_string(&path) else {
        return std::collections::BTreeMap::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(content.trim_start_matches('\u{feff}')) else {
        return std::collections::BTreeMap::new();
    };
    let mut out = std::collections::BTreeMap::new();
    let map = parsed
        .get("secrets")
        .and_then(Value::as_object)
        .or_else(|| parsed.as_object());
    if let Some(entries) = map {
        for (key, value) in entries {
            if key == "schemaVersion" {
                continue;
            }
            if let Some(secret) = value.as_str() {
                let trimmed = secret.trim();
                if valid_api_key_env(key) && !trimmed.is_empty() && trimmed.len() <= 4096 {
                    out.insert(key.clone(), trimmed.to_string());
                }
            }
        }
    }
    out
}

#[tauri::command]
fn provider_secret_status(env_name: String) -> Result<bool, String> {
    let env_key = env_name.trim();
    if env_key.is_empty() || env_key.len() > 120 || !valid_api_key_env(env_key) {
        return Err("API Key 环境变量名无效".to_string());
    }
    let secrets = load_provider_secrets_map();
    Ok(secrets.get(env_key).is_some_and(|v| !v.trim().is_empty()))
}

#[tauri::command]
fn system_env_var_status(env_name: String) -> Result<bool, String> {
    let env_key = env_name.trim();
    if env_key.is_empty() || env_key.len() > 120 || !valid_api_key_env(env_key) {
        return Err("API Key 环境变量名无效".to_string());
    }
    Ok(windows_env::has_effective_system_env_var(env_key))
}

#[tauri::command]
fn save_provider_secret(env_name: String, secret: Option<String>) -> Result<bool, String> {
    use std::io::Write;
    let env_key = env_name.trim();
    if env_key.is_empty() || env_key.len() > 120 || !valid_api_key_env(env_key) {
        return Err("API Key 环境变量名无效".to_string());
    }
    let secrets_path = provider_secrets_path()?;
    let parent = secrets_path
        .parent()
        .ok_or_else(|| "凭据配置路径无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("创建凭据配置目录失败: {error}"))?;
    let mut secrets = load_provider_secrets_map();
    let cleaned_secret = secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let has_secret = if let Some(val) = cleaned_secret {
        if val.len() > 4096 || val.chars().any(char::is_control) {
            return Err("API Key 格式无效".to_string());
        }
        secrets.insert(env_key.to_string(), val);
        true
    } else {
        secrets.remove(env_key);
        false
    };
    let doc = serde_json::json!({
        "schemaVersion": "1.0",
        "secrets": secrets
    });
    let serialized = serde_json::to_vec_pretty(&doc)
        .map_err(|error| format!("序列化凭据配置失败: {error}"))?;
    if serialized.len() > 32 * 1024 {
        return Err("凭据配置超过 32 KB".to_string());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("创建凭据临时文件失败: {error}"))?;
    temporary
        .write_all(&serialized)
        .map_err(|error| format!("写入凭据配置失败: {error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("同步凭据配置失败: {error}"))?;
    temporary
        .persist(&secrets_path)
        .map_err(|error| format!("保存凭据配置失败: {error}"))?;
    Ok(has_secret)
}

fn redact_catalog_message(message: &str) -> String {
    let lower = message.to_ascii_lowercase();
    let credential_url = message.contains("://") && message.contains('@');
    if lower.contains("authorization") || lower.contains("bearer ") || credential_url {
        return "获取可用模型失败。".to_string();
    }
    message.chars().take(240).collect()
}

fn wait_child_output(mut child: std::process::Child, timeout: Duration) -> Result<std::process::Output, String> {
    const MAX_STDOUT_BYTES: u64 = 64 * 1024 * 1024;
    const MAX_STDERR_BYTES: u64 = 1024 * 1024;
    let stdout_reader = child.stdout.take().map(|pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.take(MAX_STDOUT_BYTES).read_to_end(&mut buf);
            buf
        })
    });
    let stderr_reader = child.stderr.take().map(|pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.take(MAX_STDERR_BYTES).read_to_end(&mut buf);
            buf
        })
    });
    let join_buf = |handle: Option<std::thread::JoinHandle<Vec<u8>>>| -> Vec<u8> {
        handle.and_then(|h| h.join().ok()).unwrap_or_default()
    };
    let started = Instant::now();
    loop {
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            let _ = join_buf(stdout_reader);
            let _ = join_buf(stderr_reader);
            return Err("获取可用模型超时。".to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let stdout = join_buf(stdout_reader);
                let stderr = join_buf(stderr_reader);
                return Ok(std::process::Output { status, stdout, stderr });
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = join_buf(stdout_reader);
                let _ = join_buf(stderr_reader);
                return Err("模型目录命令失败。".to_string());
            }
        }
    }
}

/// Fetch and catalog writes go through the runtime catalog CLI. They do not
/// call `save_model_config` / `persist_model_config`.
fn run_catalog_cli(
    app: &AppHandle,
    command: &str,
    stdin_payload: Option<String>,
    provider_id: Option<String>,
) -> Result<Value, String> {
    let entry = runtime_entrypoint(app)?;
    let cli = entry.with_file_name("provider-model-catalog-cli.mjs");
    if !cli.is_file() {
        return Err("找不到模型目录命令。".to_string());
    }
    let resource_dir = app.path().resource_dir().ok();
    let mut command_process = runtime_command(&cli, resource_dir.as_deref());
    if let Ok(config_path) = model_config_path() {
        command_process.env("DDA_MODEL_CONFIG", &config_path);
    }
    command_process.arg(&cli).arg(command);
    if let Some(pid) = provider_id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        if !valid_provider_id(pid) {
            return Err("供应商 ID 无效。".to_string());
        }
        command_process.arg("--provider-id").arg(pid);
    }
    command_process
        .stdin(if stdin_payload.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command_process
        .spawn()
        .map_err(|_| "无法启动模型目录命令。".to_string())?;
    if let Some(payload) = stdin_payload {
        if payload.len() > 256 * 1024 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("模型目录校验失败，未写入。".to_string());
        }
        if let Some(mut stdin) = child.stdin.take() {
            if stdin.write_all(payload.as_bytes()).is_err() {
                let _ = child.kill();
                let _ = child.wait();
                return Err("模型目录命令失败。".to_string());
            }
        }
    }
    let output = wait_child_output(child, Duration::from_secs(35))?;
    if !output.status.success() && output.stdout.is_empty() {
        return Err("模型目录命令失败。".to_string());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|value| !value.trim().is_empty())
        .unwrap_or("");
    let value = serde_json::from_str::<Value>(line).map_err(|_| "模型目录命令失败。".to_string())?;
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        let message = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("模型目录命令失败。");
        return Err(redact_catalog_message(message));
    }
    if !output.status.success() {
        return Err("模型目录命令失败。".to_string());
    }
    Ok(value)
}

#[tauri::command]
async fn provider_model_catalog(
    app: AppHandle,
    provider_id: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_catalog_cli(&app, "show", None, provider_id))
        .await
        .map_err(|_| "读取模型目录失败。".to_string())?
}

#[tauri::command]
async fn fetch_provider_models(
    app: AppHandle,
    provider_id: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_catalog_cli(&app, "fetch", None, provider_id))
        .await
        .map_err(|_| "获取可用模型失败。".to_string())?
}

#[tauri::command]
async fn save_provider_model_catalog(
    app: AppHandle,
    provider_key: String,
    checked_ids: Vec<String>,
    remote: Vec<CatalogRemoteModel>,
    provider_id: Option<String>,
) -> Result<Value, String> {
    if checked_ids.len() > 256 || remote.len() > 512 || provider_key.len() > 80 {
        return Err("模型目录校验失败，未写入。".to_string());
    }
    let payload = serde_json::to_string(&serde_json::json!({
        "providerKey": provider_key,
        "providerId": provider_id,
        "checkedIds": checked_ids,
        "remote": remote
    }))
    .map_err(|_| "模型目录校验失败，未写入。".to_string())?;
    tauri::async_runtime::spawn_blocking(move || run_catalog_cli(&app, "save", Some(payload), provider_id))
        .await
        .map_err(|_| "模型目录写入失败，未修改配置。".to_string())?
}

fn persist_model_config(config_path: &Path, config: &ModelConfig) -> Result<(), String> {
    use std::io::Write;
    let parent = config_path
        .parent()
        .ok_or_else(|| "模型配置路径无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("创建模型配置目录失败: {error}"))?;
    let mut document = if config_path.is_file() {
        let content = fs::read_to_string(&config_path)
            .map_err(|error| format!("读取原模型配置失败: {error}"))?;
        serde_json::from_str::<Value>(content.trim_start_matches('\u{feff}'))
            .map_err(|_| "原模型配置不是有效 JSON".to_string())?
    } else {
        serde_json::json!({})
    };
    let object = document
        .as_object_mut()
        .ok_or_else(|| "原模型配置不是 JSON 对象".to_string())?;
    let editable =
        serde_json::to_value(&config).map_err(|error| format!("序列化模型配置失败: {error}"))?;
    for key in [
        "schemaVersion",
        "provider",
        "protocol",
        "model",
        "visionModel",
        "baseURL",
        "endpoint",
        "apiKeyEnv",
        "sessionHeader",
        "reasoningEffort",
        "customInstructions",
        "decision",
        "imageGeneration",
        "verifier",
        "modelContextLimits",
        "modelReasoningEfforts",
        "activeProviderId",
        "providers",
    ] {
        if let Some(value) = editable.get(key) {
            object.insert(key.to_string(), value.clone());
        } else {
            object.remove(key);
        }
    }
    let serialized = serde_json::to_vec_pretty(&document)
        .map_err(|error| format!("序列化模型配置失败: {error}"))?;
    if serialized.len() > 32 * 1024 {
        return Err("模型配置超过 32 KB".to_string());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("创建模型配置临时文件失败: {error}"))?;
    temporary
        .write_all(&serialized)
        .map_err(|error| format!("写入模型配置失败: {error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("同步模型配置失败: {error}"))?;
    temporary
        .persist(config_path)
        .map_err(|error| format!("保存模型配置失败: {error}"))?;
    Ok(())
}

/// Howard Hinnant's civil-from-days: days since the Unix epoch -> (y, m, d).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

/// ISO-8601 UTC timestamp (milliseconds included) without a date crate.
fn iso_utc_from_ms(ms: u64) -> String {
    let secs = (ms / 1_000) as i64;
    let millis = (ms % 1_000) as u32;
    let (year, month, day) = civil_from_days(secs.div_euclid(86_400));
    let secs_of_day = secs.rem_euclid(86_400) as u32;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Append a best-effort diagnostic line to
/// `%LOCALAPPDATA%\hmCodex\logs\desktop-YYYYMMDD.log` (5MB -> rotate to `.1`).
/// Errors are swallowed on purpose: file logging must never change any result
/// returned to the frontend.
fn append_desktop_log(message: &str) {
    append_desktop_log_at("ERROR", message);
}

static DESKTOP_LOG_LOCK: Mutex<()> = Mutex::new(());

fn append_desktop_log_at(level: &str, message: &str) {
    const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
    let Ok(_guard) = DESKTOP_LOG_LOCK.lock() else { return };
    let Some(dir) = desktop_log_dir() else { return };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let now_ms = unix_time_ms();
    let (year, month, day) = civil_from_days((now_ms / 1_000 / 86_400) as i64);
    let path = dir.join(format!("desktop-{year:04}{month:02}{day:02}.log"));
    if let Ok(metadata) = fs::metadata(&path) {
        if metadata.len() > MAX_LOG_BYTES {
            let _ = fs::rename(&path, path.with_extension("log.1"));
        }
    }
    let line = format!("[{}] [{}] {}\n", iso_utc_from_ms(now_ms), level, message);
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        use std::io::Write as _;
        let _ = file.write_all(line.as_bytes());
    }
}

#[tauri::command]
fn runtime_process_status(state: State<'_, AppState>) -> Result<RuntimeProcessStatus, String> {
    runtime_process_status_impl(state.inner())
}

fn runtime_process_status_impl(state: &AppState) -> Result<RuntimeProcessStatus, String> {
    let _state_guard = state
        .runtime_state_lock
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let slots = state
        .runtime_slots
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let newest = slots
        .values()
        .filter(|slot| slot.pid.is_some())
        .max_by_key(|slot| slot.order);
    let pid = newest.and_then(|slot| slot.pid);
    let started_at_ms = newest.and_then(|slot| slot.started_at_ms);
    let last_heartbeat_at_ms = newest.and_then(|slot| {
        match (slot.last_heartbeat_at_ms, slot.last_process_heartbeat_at_ms) {
            (Some(stdout_at), Some(process_at)) => Some(stdout_at.max(process_at)),
            (stdout_at, process_at) => stdout_at.or(process_at),
        }
    });
    let healthy = newest
        .filter(|slot| slot.pid.is_some())
        .is_some_and(|slot| {
            !runtime_liveness_is_stale(
                slot.heartbeat_seen,
                slot.started_at,
                slot.last_heartbeat_at,
                slot.process_heartbeat_seen,
                slot.last_process_heartbeat_at,
                Instant::now(),
            )
        });
    Ok(RuntimeProcessStatus {
        running: pid.is_some(),
        pid,
        started_at_ms,
        last_heartbeat_at_ms,
        healthy,
    })
}

fn duration_ms(duration: Duration) -> u64 {
    duration.as_millis().try_into().unwrap_or(u64::MAX)
}

fn runtime_heartbeat_is_stale(last_heartbeat_at_ms: Option<u64>, now_ms: u64) -> bool {
    last_heartbeat_at_ms.map_or(true, |heartbeat| {
        now_ms.saturating_sub(heartbeat) > RUNTIME_HEARTBEAT_TIMEOUT_MS
    })
}

fn runtime_instant_heartbeat_is_stale(last_heartbeat_at: Option<Instant>, now: Instant) -> bool {
    last_heartbeat_at.map_or(true, |heartbeat| {
        runtime_heartbeat_is_stale(Some(0), duration_ms(now.saturating_duration_since(heartbeat)))
    })
}

fn runtime_slot_is_stale(
    heartbeat_seen: bool,
    started_at: Option<Instant>,
    last_heartbeat_at: Option<Instant>,
    now: Instant,
) -> bool {
    if heartbeat_seen {
        runtime_instant_heartbeat_is_stale(last_heartbeat_at, now)
    } else {
        let startup_elapsed_ms = started_at
            .map(|started| duration_ms(now.saturating_duration_since(started)))
            .unwrap_or(RUNTIME_STARTUP_GRACE_MS + 1);
        startup_elapsed_ms > RUNTIME_STARTUP_GRACE_MS
    }
}

fn runtime_watchdog_poll_was_suspended(poll_gap_ms: u64) -> bool {
    poll_gap_ms > RUNTIME_WATCHDOG_SUSPEND_GAP_MS
}

fn advance_instant_for_suspend(target: &mut Option<Instant>, now: Instant, suspended: Duration) {
    if let Some(instant) = target.as_mut() {
        *instant = instant
            .checked_add(suspended)
            .map_or(now, |shifted| shifted.min(now));
    }
}

fn advance_slot_timers_for_suspend(
    slot: &mut RuntimeTaskSlot,
    now: Instant,
    now_ms: u64,
    suspended: Duration,
) {
    slot.last_heartbeat_at = Some(now);
    slot.last_heartbeat_at_ms = Some(now_ms);
    if slot.process_heartbeat_seen {
        slot.last_process_heartbeat_at = Some(now);
        slot.last_process_heartbeat_at_ms = Some(now_ms);
    }
    advance_instant_for_suspend(&mut slot.started_at, now, suspended);
}

fn extend_runtime_slot_after_suspend(
    state: &AppState,
    session_id: &str,
    pid: u32,
    now: Instant,
    now_ms: u64,
    suspended: Duration,
    terminal_seen_at: &mut Option<Instant>,
) -> bool {
    advance_instant_for_suspend(terminal_seen_at, now, suspended);
    let Ok(_state_guard) = state.runtime_state_lock.lock() else {
        return false;
    };
    let Ok(mut slots) = state.runtime_slots.lock() else {
        return false;
    };
    let Some(slot) = slots.get_mut(session_id).filter(|slot| slot.pid == Some(pid)) else {
        return false;
    };
    advance_slot_timers_for_suspend(slot, now, now_ms, suspended);
    true
}

fn process_heartbeat_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.len() > 256 || !trimmed.starts_with('{') {
        return false;
    }
    serde_json::from_str::<Value>(trimmed)
        .ok()
        .and_then(|value| {
            value
                .get("type")
                .and_then(Value::as_str)
                .map(|kind| kind == "runtime_heartbeat")
        })
        .unwrap_or(false)
}

fn note_process_heartbeat(state: &AppState, session_id: &str, pid: u32) {
    let Ok(_state_guard) = state.runtime_state_lock.lock() else {
        return;
    };
    let Ok(mut slots) = state.runtime_slots.lock() else {
        return;
    };
    let Some(slot) = slots.get_mut(session_id) else {
        return;
    };
    if slot.pid != Some(pid) {
        return;
    }
    let now = Instant::now();
    slot.last_process_heartbeat_at = Some(now);
    slot.last_process_heartbeat_at_ms = Some(unix_time_ms());
    slot.process_heartbeat_seen = true;
}

/// Stdout silence is fatal only when no side-channel heartbeat exists. A live
/// stderr heartbeat means the process is still scheduled, so the main thread
/// may block up to RUNTIME_EVENT_LOOP_STALL_MS before the supervisor stops it.
fn runtime_liveness_is_stale(
    heartbeat_seen: bool,
    started_at: Option<Instant>,
    last_heartbeat_at: Option<Instant>,
    process_heartbeat_seen: bool,
    last_process_heartbeat_at: Option<Instant>,
    now: Instant,
) -> bool {
    if process_heartbeat_seen {
        let process_stale = runtime_instant_heartbeat_is_stale(last_process_heartbeat_at, now);
        let event_loop_silent_ms = last_heartbeat_at
            .map(|seen| duration_ms(now.saturating_duration_since(seen)))
            .unwrap_or(u64::MAX);
        return process_stale || event_loop_silent_ms > RUNTIME_EVENT_LOOP_STALL_MS;
    }
    runtime_slot_is_stale(heartbeat_seen, started_at, last_heartbeat_at, now)
}

fn runtime_watchdog_should_stop(stale: bool, terminal_for_ms: Option<u64>) -> bool {
    stale
        && terminal_for_ms.map_or(true, |elapsed| elapsed > RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS)
}

/// Return whether stdout emitted by `pid` still belongs to an active runtime
/// invocation. Cancellation removes the slot before taskkill returns so a late
/// buffered line from the cancelled child cannot be forwarded to the frontend.
fn runtime_process_is_active(state: &AppState, pid: u32) -> bool {
    let Ok(_state_guard) = state.runtime_state_lock.lock() else {
        return false;
    };
    state
        .runtime_slots
        .lock()
        .map(|slots| slots.values().any(|slot| slot.pid == Some(pid)))
        .unwrap_or(false)
}

fn handle_runtime_stdout_line(
    app: &AppHandle,
    state: &AppState,
    session_id: &str,
    pid: u32,
    line: &str,
    stdout_output: &mut BoundedTaskOutput,
) {
    stdout_output.push_line(line);
    let Ok(mut value) = serde_json::from_str::<Value>(line.trim()) else {
        return;
    };
    if value.get("type").and_then(Value::as_str) != Some("runtime_event") {
        return;
    }
    let now_ms = unix_time_ms();
    let now = Instant::now();
    let is_active = {
        let Ok(_state_guard) = state.runtime_state_lock.lock() else {
            return;
        };
        let Ok(mut slots) = state.runtime_slots.lock() else {
            return;
        };
        let Some(slot) = slots.get_mut(session_id) else {
            return;
        };
        if slot.pid != Some(pid) {
            return;
        }
        slot.last_heartbeat_at_ms = Some(now_ms);
        slot.last_heartbeat_at = Some(now);
        if value.get("kind").and_then(Value::as_str) == Some("runtime.heartbeat") {
            slot.heartbeat_seen = true;
        }
        if let Some(run_id) = value.get("runId").and_then(Value::as_str).filter(|id| !id.is_empty()) {
            slot.run_id = Some(run_id.to_string());
        }
        if value.get("kind").and_then(Value::as_str) == Some("approval.requested") {
            if let Some(request_id) = value
                .get("payload")
                .and_then(|p| p.get("requestId"))
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
            {
                slot.approval_request_ids.insert(request_id.to_string());
            }
        }
        if value.get("kind").and_then(Value::as_str) == Some("clarification.requested") {
            if let Some(request_id) = value
                .get("payload")
                .and_then(|p| p.get("requestId"))
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
            {
                slot.clarification_request_ids.insert(request_id.to_string());
            }
        }
        true
    };
    if !is_active {
        return;
    }
    if let Some(obj) = value.as_object_mut() {
        obj.insert(
            "clientSessionId".to_string(),
            Value::String(session_id.to_string()),
        );
    }
    let _ = app.emit("runtime-event", value);
}

/// Reserve an independent task slot before scheduling its blocking worker so
/// immediate cancellation can target a launch before spawn while allowing
/// multiple tasks to run in parallel.
fn reserve_runtime_launch(state: &AppState, session_id: Option<&str>) -> Result<String, String> {
    let _state_guard = state
        .runtime_state_lock
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let mut slots = state
        .runtime_slots
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let order = state.runtime_slot_seq.fetch_add(1, Ordering::Relaxed) + 1;
    let resolved_id = match session_id.map(str::trim).filter(|value| !value.is_empty()) {
        Some(explicit) => {
            if explicit.len() > 160 || explicit.chars().any(|ch| ch.is_control()) {
                return Err("任务会话标识无效".to_string());
            }
            if slots.contains_key(explicit) {
                return Err("该会话已有任务正在运行".to_string());
            }
            explicit.to_string()
        }
        None => format!("session-{}-{order}", unix_time_ms()),
    };
    slots.insert(
        resolved_id.clone(),
        RuntimeTaskSlot {
            session_id: resolved_id.clone(),
            pid: None,
            run_id: None,
            approval_request_ids: HashSet::new(),
            clarification_request_ids: HashSet::new(),
            stdin: None,
            started_at_ms: None,
            last_heartbeat_at_ms: None,
            started_at: None,
            last_heartbeat_at: None,
            heartbeat_seen: false,
            last_process_heartbeat_at_ms: None,
            last_process_heartbeat_at: None,
            process_heartbeat_seen: false,
            launching: true,
            cancel_requested: false,
            job_handle: None,
            order,
            workspace_root: None,
            thread_id: None,
            prompt_preview: None,
            read_only_workspace: false,
            worktree: None,
        },
    );
    Ok(resolved_id)
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct WorkspaceOccupant {
    session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at_ms: Option<u64>,
    workspace: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_preview: Option<String>,
    read_only: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceOccupancyStatus {
    workspace: String,
    occupied: bool,
    worktree_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    worktree_reason: Option<String>,
    strict_isolation: bool,
    occupants: Vec<WorkspaceOccupant>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum WorkspacePreflightOutcome {
    Clear,
    SharedPrimary {
        workspace: PathBuf,
        reason: String,
        occupants: Vec<WorkspaceOccupant>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct WorkspacePreflightBlocked {
    workspace: PathBuf,
    reason: String,
    occupants: Vec<WorkspaceOccupant>,
    message: String,
}

#[derive(Clone, Debug)]
struct WorkspaceClaimOutcome {
    path: PathBuf,
    shared_with_occupants: Vec<WorkspaceOccupant>,
    shared_reason: Option<String>,
}

#[derive(Clone, Debug)]
struct WorkspaceClaimError {
    message: String,
    occupants: Vec<WorkspaceOccupant>,
}

fn summarize_prompt_preview(prompt: &str) -> Option<String> {
    let collapsed = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    const MAX_CHARS: usize = 48;
    let mut chars = trimmed.chars();
    let preview: String = chars.by_ref().take(MAX_CHARS).collect();
    if chars.next().is_some() {
        Some(format!("{preview}…"))
    } else {
        Some(preview)
    }
}

fn record_slot_launch_context(
    state: &AppState,
    session_id: &str,
    thread_id: Option<&str>,
    prompt: &str,
) {
    let Ok(_state_guard) = state.runtime_state_lock.lock() else {
        return;
    };
    let Ok(mut slots) = state.runtime_slots.lock() else {
        return;
    };
    let Some(slot) = slots.get_mut(session_id) else {
        return;
    };
    slot.thread_id = thread_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);
    slot.prompt_preview = summarize_prompt_preview(prompt);
}

fn occupants_for_workspace(
    slots: &HashMap<String, RuntimeTaskSlot>,
    exclude_session_id: &str,
    requested: &Path,
) -> Vec<WorkspaceOccupant> {
    let Some(requested_key) = task_worktree::directory_key(requested) else {
        return Vec::new();
    };
    let mut matched: Vec<(u64, WorkspaceOccupant)> = slots
        .values()
        .filter(|other| {
            other.session_id != exclude_session_id
                && !other.cancel_requested
                && !other.read_only_workspace
        })
        .filter_map(|other| {
            let ws = other.workspace_root.as_ref()?;
            if task_worktree::directory_key(ws).as_deref() != Some(requested_key.as_str()) {
                return None;
            }
            Some((
                other.order,
                WorkspaceOccupant {
                    session_id: other.session_id.clone(),
                    run_id: other.run_id.clone(),
                    thread_id: other.thread_id.clone(),
                    pid: other.pid,
                    started_at_ms: other.started_at_ms,
                    workspace: strip_windows_verbatim_prefix(ws).display().to_string(),
                    prompt_preview: other.prompt_preview.clone(),
                    read_only: other.read_only_workspace,
                },
            ))
        })
        .collect();
    matched.sort_by_key(|(order, _)| *order);
    matched.into_iter().map(|(_, occupant)| occupant).collect()
}

fn format_elapsed_duration_zh(started_at_ms: u64, now_ms: u64) -> String {
    let secs = now_ms.saturating_sub(started_at_ms) / 1_000;
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3_600 {
        format!("{}m{}s", secs / 60, secs % 60)
    } else {
        format!("{}h{}m", secs / 3_600, (secs % 3_600) / 60)
    }
}

fn format_workspace_occupants(occupants: &[WorkspaceOccupant], now_ms: u64) -> String {
    if occupants.is_empty() {
        return String::new();
    }
    const MAX_SHOWN: usize = 3;
    let mut entries = Vec::with_capacity(occupants.len().min(MAX_SHOWN));
    for occ in occupants.iter().take(MAX_SHOWN) {
        let mut details = Vec::new();
        if let Some(run_id) = occ.run_id.as_deref().filter(|v| !v.is_empty()) {
            details.push(format!("run={run_id}"));
        }
        if let Some(pid) = occ.pid {
            details.push(format!("pid={pid}"));
        }
        if let Some(started) = occ.started_at_ms {
            details.push(format!("已运行 {}", format_elapsed_duration_zh(started, now_ms)));
        }
        if let Some(preview) = occ.prompt_preview.as_deref().filter(|v| !v.is_empty()) {
            details.push(format!("任务=\"{preview}\""));
        }
        if details.is_empty() {
            entries.push(format!("会话 {}", occ.session_id));
        } else {
            entries.push(format!("会话 {}（{}）", occ.session_id, details.join(", ")));
        }
    }
    let summary = entries.join("；");
    if occupants.len() > MAX_SHOWN {
        format!("{summary} 等共 {} 个并发任务", occupants.len())
    } else {
        summary
    }
}

fn append_occupant_info(reason: &str, occupants: &[WorkspaceOccupant], now_ms: u64) -> String {
    let summary = format_workspace_occupants(occupants, now_ms);
    if summary.is_empty() {
        reason.to_string()
    } else {
        format!("{reason} 占用方：{summary}")
    }
}

fn preflight_workspace_occupancy(
    state: &AppState,
    session_id: &str,
    requested: &Path,
    strict_isolation: bool,
) -> Result<WorkspacePreflightOutcome, WorkspacePreflightBlocked> {
    let requested = prefer_mapped_path(
        requested
            .canonicalize()
            .unwrap_or_else(|_| requested.to_path_buf()),
    );
    let (occupied, occupants) = {
        let Ok(_state_guard) = state.runtime_state_lock.lock() else {
            return Ok(WorkspacePreflightOutcome::Clear);
        };
        let Ok(slots) = state.runtime_slots.lock() else {
            return Ok(WorkspacePreflightOutcome::Clear);
        };
        let occupied: Vec<PathBuf> = slots
            .values()
            .filter(|other| {
                other.session_id != session_id
                    && !other.cancel_requested
                    && !other.read_only_workspace
            })
            .filter_map(|other| other.workspace_root.clone())
            .collect();
        let occupants = occupants_for_workspace(&slots, session_id, &requested);
        (occupied, occupants)
    };

    if !should_isolate_in_worktree(&requested, &occupied, strict_isolation) {
        return Ok(WorkspacePreflightOutcome::Clear);
    }

    let readiness = check_worktree_readiness(&requested);
    let Some(base_reason) = readiness.unavailable_reason() else {
        return Ok(WorkspacePreflightOutcome::Clear);
    };

    let reason = if occupants.is_empty() && strict_isolation {
        match readiness {
            WorktreeReadiness::NotGitWorktree => {
                "已开启严格 worktree 隔离（DDA_ISOLATE_ALL_TASKS=1），但该目录不是 git 工作区，无法创建 worktree。".to_string()
            }
            WorktreeReadiness::UnbornRepository => {
                "已开启严格 worktree 隔离（DDA_ISOLATE_ALL_TASKS=1），但该 git 仓库还没有提交，无法创建 worktree。".to_string()
            }
            WorktreeReadiness::Ready => unreachable!(),
        }
    } else {
        append_occupant_info(base_reason, &occupants, unix_time_ms())
    };

    if strict_isolation {
        return Err(WorkspacePreflightBlocked {
            workspace: requested,
            message: format!("WORKSPACE_CLAIM_FAILED: {reason}"),
            reason,
            occupants,
        });
    }

    if occupants.is_empty() {
        return Ok(WorkspacePreflightOutcome::Clear);
    }

    Ok(WorkspacePreflightOutcome::SharedPrimary {
        workspace: requested,
        reason: base_reason.to_string(),
        occupants,
    })
}

fn emit_task_workspace_occupancy(
    app: &AppHandle,
    session_id: &str,
    workspace: &Path,
    mode: &str,
    stage: &str,
    reason: &str,
    occupants: &[WorkspaceOccupant],
) {
    let _ = app.emit(
        "task-workspace-occupancy",
        serde_json::json!({
            "clientSessionId": session_id,
            "workspace": strip_windows_verbatim_prefix(workspace).display().to_string(),
            "mode": mode,
            "stage": stage,
            "reason": reason,
            "occupants": occupants,
        }),
    );
}

#[tauri::command]
fn workspace_occupancy_status(
    state: State<'_, AppState>,
    workspace_path: Option<String>,
) -> Result<WorkspaceOccupancyStatus, String> {
    let root = workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| state.workspace_root.lock().ok()?.clone())
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    let canonical = prefer_mapped_path(
        root.canonicalize()
            .map_err(|error| format!("无法解析工作区路径: {error}"))?,
    );
    let occupants = {
        let _state_guard = state
            .runtime_state_lock
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        let slots = state
            .runtime_slots
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        occupants_for_workspace(&slots, "", &canonical)
    };
    let occupied = !occupants.is_empty();
    let strict_isolation = strict_worktree_isolation_requested();
    let readiness = if occupied || strict_isolation {
        check_worktree_readiness(&canonical)
    } else {
        WorktreeReadiness::Ready
    };
    Ok(WorkspaceOccupancyStatus {
        workspace: strip_windows_verbatim_prefix(&canonical).display().to_string(),
        occupied,
        worktree_ready: readiness == WorktreeReadiness::Ready,
        worktree_reason: readiness.unavailable_reason().map(ToString::to_string),
        strict_isolation,
        occupants,
    })
}

fn clear_runtime_launch_reservation(state: &AppState, session_id: &str) {
    let removed = {
        let Ok(_state_guard) = state.runtime_state_lock.lock() else {
            return;
        };
        let Ok(mut slots) = state.runtime_slots.lock() else {
            return;
        };
        if slots.get(session_id).is_some_and(|slot| slot.pid.is_none()) {
            slots.remove(session_id)
        } else {
            None
        }
    };
    let Some(removed) = removed else {
        return;
    };
    if let Some(handle) = removed.job_handle {
        close_job_handle(handle);
    }
    release_task_worktree(removed.worktree);
}

fn release_task_worktree(worktree: Option<TaskWorktree>) {
    let Some(worktree) = worktree else {
        return;
    };
    match release_worktree_if_unchanged(&worktree) {
        WorktreeDisposition::Removed => append_desktop_log(&format!(
            "removed task worktree path={} branch={}",
            worktree.path.display(),
            worktree.branch
        )),
        WorktreeDisposition::Kept { reason } => append_desktop_log(&format!(
            "kept task worktree path={} branch={} reason={reason}",
            worktree.path.display(),
            worktree.branch
        )),
    }
}

/// The first live mutating task keeps `requested`. Read-only tasks and explicit
/// primary-checkout git tasks (`prefer_primary`) share `requested` directly
/// without spinning up an isolated worktree; concurrent mutating tasks get a
/// linked worktree when git worktree isolation is available, and fall back to
/// sharing `requested` when the directory is not a git repo (or git/commits are
/// unavailable) unless `DDA_ISOLATE_ALL_TASKS=1` is set.
#[cfg(test)]
fn claim_task_workspace(
    state: &AppState,
    session_id: &str,
    requested: &Path,
    prefer_primary: bool,
    read_only: bool,
) -> Result<PathBuf, String> {
    claim_task_workspace_detailed(
        state,
        session_id,
        requested,
        prefer_primary,
        read_only,
        strict_worktree_isolation_requested(),
    )
    .map(|outcome| outcome.path)
    .map_err(|error| error.message)
}

fn claim_task_workspace_detailed(
    state: &AppState,
    session_id: &str,
    requested: &Path,
    prefer_primary: bool,
    read_only: bool,
    strict_isolation: bool,
) -> Result<WorkspaceClaimOutcome, WorkspaceClaimError> {
    let err_only = |message: String| WorkspaceClaimError {
        message,
        occupants: Vec::new(),
    };
    let requested = prefer_mapped_path(
        requested
            .canonicalize()
            .map_err(|error| err_only(format!("无法解析工作区路径: {error}")))?,
    );
    if prefer_primary {
        let _state_guard = state
            .runtime_state_lock
            .lock()
            .map_err(|_| err_only("运行时状态不可用".to_string()))?;
        let mut slots = state
            .runtime_slots
            .lock()
            .map_err(|_| err_only("运行时状态不可用".to_string()))?;
        let Some(slot) = slots.get_mut(session_id).filter(|slot| !slot.cancel_requested) else {
            return Err(err_only("Cordis runtime 已在启动前取消".to_string()));
        };
        slot.workspace_root = Some(requested.clone());
        slot.read_only_workspace = read_only;
        return Ok(WorkspaceClaimOutcome {
            path: requested,
            shared_with_occupants: Vec::new(),
            shared_reason: None,
        });
    }

    // Serialize worktree pruning + allocation + slot attachment across concurrent
    // tasks so sibling launches never race on `.git/config.lock` or prune a
    // freshly created worktree before its slot records ownership.
    let _alloc_guard = state
        .worktree_alloc_lock
        .lock()
        .map_err(|_| err_only("运行时状态不可用".to_string()))?;
    let (occupied_for_prune, occupants) = {
        let _state_guard = state
            .runtime_state_lock
            .lock()
            .map_err(|_| err_only("运行时状态不可用".to_string()))?;
        let mut slots = state
            .runtime_slots
            .lock()
            .map_err(|_| err_only("运行时状态不可用".to_string()))?;
        if !slots.contains_key(session_id)
            || slots.get(session_id).is_some_and(|slot| slot.cancel_requested)
        {
            return Err(err_only("Cordis runtime 已在启动前取消".to_string()));
        }
        let occupied: Vec<PathBuf> = slots
            .values()
            .filter(|other| {
                other.session_id != session_id
                    && !other.cancel_requested
                    && !other.read_only_workspace
            })
            .filter_map(|other| other.workspace_root.clone())
            .collect();
        let occupants = occupants_for_workspace(&slots, session_id, &requested);
        if !should_isolate_in_worktree(&requested, &occupied, strict_isolation) {
            let Some(slot) = slots.get_mut(session_id) else {
                return Err(err_only("Cordis runtime 已在启动前取消".to_string()));
            };
            slot.workspace_root = Some(requested.clone());
            slot.read_only_workspace = false;
            return Ok(WorkspaceClaimOutcome {
                path: requested,
                shared_with_occupants: Vec::new(),
                shared_reason: None,
            });
        }
        (occupied, occupants)
    };

    let _ = prune_stale_clean_worktrees(&requested, &occupied_for_prune);
    match allocate_worktree(&requested, session_id) {
        Ok(worktree) => {
            let path = worktree.workspace.clone();
            let attach = {
                let state_guard = state.runtime_state_lock.lock();
                let slots = state.runtime_slots.lock();
                match (state_guard, slots) {
                    (Ok(_state_guard), Ok(mut slots)) => match slots.get_mut(session_id) {
                        Some(slot) if !slot.cancel_requested => {
                            slot.workspace_root = Some(path.clone());
                            slot.read_only_workspace = false;
                            slot.worktree = Some(worktree);
                            Ok(())
                        }
                        _ => Err(worktree),
                    },
                    _ => Err(worktree),
                }
            };
            if let Err(worktree) = attach {
                release_task_worktree(Some(worktree));
                return Err(err_only("Cordis runtime 已在启动前取消".to_string()));
            }
            Ok(WorkspaceClaimOutcome {
                path,
                shared_with_occupants: Vec::new(),
                shared_reason: None,
            })
        }
        Err(reason) => {
            let detailed = append_occupant_info(&reason, &occupants, unix_time_ms());
            if strict_isolation {
                return Err(WorkspaceClaimError {
                    message: detailed,
                    occupants,
                });
            }
            append_desktop_log(&format!(
                "task worktree unavailable session={session_id} workspace={} reason={detailed}; sharing primary workspace",
                requested.display()
            ));
            let _state_guard = state
                .runtime_state_lock
                .lock()
                .map_err(|_| err_only("运行时状态不可用".to_string()))?;
            let mut slots = state
                .runtime_slots
                .lock()
                .map_err(|_| err_only("运行时状态不可用".to_string()))?;
            let Some(slot) = slots.get_mut(session_id).filter(|slot| !slot.cancel_requested) else {
                return Err(err_only("Cordis runtime 已在启动前取消".to_string()));
            };
            slot.workspace_root = Some(requested.clone());
            slot.read_only_workspace = false;
            slot.worktree = None;
            Ok(WorkspaceClaimOutcome {
                path: requested,
                shared_with_occupants: occupants,
                shared_reason: Some(reason),
            })
        }
    }
}

fn task_worktree_info(state: &AppState, session_id: &str) -> Option<TaskWorktree> {
    let Ok(_state_guard) = state.runtime_state_lock.lock() else {
        return None;
    };
    let Ok(slots) = state.runtime_slots.lock() else {
        return None;
    };
    slots.get(session_id).and_then(|slot| slot.worktree.clone())
}

#[tauri::command]
async fn runtime_snapshot(app: AppHandle, state: State<'_, AppState>) -> Result<RuntimeSnapshot, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || runtime_snapshot_impl(app, &state))
        .await.map_err(|error| error.to_string())?
}

fn parse_desktop_app_version_text(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn resolve_desktop_app_version_from_dirs(exe_dir: Option<&Path>, resource_dir: Option<&Path>) -> String {
    let mut candidates = Vec::new();
    if let Some(dir) = exe_dir {
        candidates.push(dir.join("app-version.txt"));
    }
    if let Some(dir) = resource_dir {
        candidates.push(dir.join("app-version.txt"));
    }
    for path in candidates {
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Some(version) = parse_desktop_app_version_text(&raw) {
                return version;
            }
        }
    }
    env!("CARGO_PKG_VERSION").to_string()
}

fn resolve_desktop_app_version(resource_dir: Option<&Path>) -> String {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    resolve_desktop_app_version_from_dirs(exe_dir.as_deref(), resource_dir)
}

fn runtime_snapshot_impl(app: AppHandle, state: &AppState) -> Result<RuntimeSnapshot, String> {
    let release_channel = desktop_release_channel()?;
    let runtime = runtime_entrypoint(&app)?;
    let resource_dir = app.path().resource_dir().ok();
    let output = runtime_command(&runtime, resource_dir.as_deref())
        .arg(runtime)
        .arg("health")
        .output()
        .map_err(|error| {
            append_desktop_log(&format!("runtime 健康检查 spawn 失败: {error}"));
            format!("无法启动 Cordis runtime 健康检查: {error}")
        })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            format!(
                "Cordis runtime 健康检查没有返回结果{}",
                bounded_process_error(&stderr)
            )
        })?;
    let health = parse_runtime_health_line(line)?;
    if !output.status.success() || !health.ok {
        let detail = health
            .error
            .as_deref()
            .map(|value| format!(": {value}"))
            .unwrap_or_default();
        return Err(format!("Cordis runtime 健康检查失败{detail}"));
    }
    let (node_version, build_id) = health.runtime.map(|runtime| (runtime.node, runtime.build_id)).unwrap_or_default();
    let config_loaded = health.config.map(|config| config.loaded).unwrap_or(false);
    Ok(RuntimeSnapshot {
        release_channel,
        platform: "WINDOWS",
        version: resolve_desktop_app_version(resource_dir.as_deref()),
        read_only: false,
        workspace_read: true,
        command_execution: true,
        network_side_effects: false,
        runtime_ready: true,
        node_version,
        build_id,
        model: health.model,
        config_loaded,
        context_sidecar: local_context_status(),
        dream_maintenance: dream_maintenance_status_impl(&state.dream_maintenance),
        cells_availability: health.cells_availability,
    })
}

#[tauri::command]
fn context_sidecar_status() -> LocalContextStatus {
    local_context_status()
}

fn parse_runtime_health_line(line: &str) -> Result<RuntimeHealthResponse, String> {
    serde_json::from_str::<RuntimeHealthResponse>(line)
        .map_err(|error| format!("Cordis runtime 健康检查返回了无效结果: {error}"))
}

#[tauri::command]
fn choose_workspace(state: State<'_, AppState>) -> Result<WorkspaceGrant, String> {
    let selected = rfd::FileDialog::new()
        .set_title("选择项目目录")
        .pick_folder()
        .ok_or_else(|| "cancelled".to_string())?;
    let root =
        normalize_existing_dir(selected).map_err(|error| format!("无法解析所选目录: {error}"))?;
    if !root.is_dir() {
        return Err("所选路径不是目录".to_string());
    }

    let root_label = workspace_root_label(&root);
    let root_path = Some(root.display().to_string());
    let mut workspace_root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?;
    *workspace_root = Some(root);

    Ok(WorkspaceGrant {
        root_label,
        root_path,
    })
}

#[tauri::command]
fn set_workspace(state: State<'_, AppState>, path: String) -> Result<WorkspaceGrant, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("工作区路径不能为空".to_string());
    }
    let root = normalize_existing_dir(PathBuf::from(trimmed))
        .map_err(|error| format!("无法解析工作区路径: {error}"))?;
    if !root.is_dir() {
        return Err("工作区路径不是目录".to_string());
    }

    let root_label = workspace_root_label(&root);
    let root_path = Some(root.display().to_string());
    let mut workspace_root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?;
    *workspace_root = Some(root);

    Ok(WorkspaceGrant {
        root_label,
        root_path,
    })
}

#[tauri::command]
fn default_workspace(app: AppHandle, state: State<'_, AppState>) -> Result<WorkspaceGrant, String> {
    let root = default_workspace_root(&app)?;
    let root_label = workspace_root_label(&root);
    let root_path = Some(root.display().to_string());
    let mut workspace_root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?;
    *workspace_root = Some(root);
    Ok(WorkspaceGrant {
        root_label,
        root_path,
    })
}

#[tauri::command]
async fn list_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<Vec<WorkspaceEntry>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = ensure_default_workspace(&app, &state)?;
        list_workspace_impl(Some(&root), &relative_path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_workspace_file(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
    max_bytes: Option<u64>,
) -> Result<WorkspaceFile, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = ensure_default_workspace(&app, &state)?;
        read_workspace_file_impl(Some(&root), &relative_path, max_bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_threads(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_runtime_json(&app, &["thread", "--operation", "list", "--summary", "true"]))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn runtime_dashboard(app: AppHandle, details: Option<bool>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if details.unwrap_or(false) {
            run_runtime_json(&app, &["dashboard", "--timeline-limit", "0"])
        } else {
            run_runtime_json(&app, &["dashboard", "--summary", "true"])
        }
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn runtime_timeline_page(app: AppHandle, cursor: u32, limit: u32) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cursor = cursor.to_string();
        let limit = limit.to_string();
        run_runtime_json(
            &app,
            &[
                "read-model",
                "--timeline-cursor",
                cursor.as_str(),
                "--timeline-limit",
                limit.as_str(),
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_thread(app: AppHandle, thread_id: String) -> Result<Value, String> {
    if thread_id.trim().is_empty() {
        return Err("threadId 不能为空".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(
            &app,
            &[
                "thread",
                "--operation",
                "get",
                "--thread-id",
                thread_id.as_str(),
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_thread_events(app: AppHandle, thread_id: String, limit: Option<u32>, before: Option<String>) -> Result<Value, String> {
    if thread_id.trim().is_empty() {
        return Err("threadId 不能为空".to_string());
    }
    let limit = limit.unwrap_or(100);
    if !(1..=500).contains(&limit) || before.as_ref().is_some_and(|value| value.len() > 2048) {
        return Err("THREAD_HISTORY_PAGE_INVALID".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let limit = limit.to_string();
        let mut args = vec!["thread-events", "--thread-id", thread_id.as_str(), "--limit", limit.as_str()];
        if let Some(before) = before.as_deref() { args.extend(["--before", before]); }
        run_runtime_json(&app, &args)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn diagnose_task_error_index(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(&app, &["diagnose", "--list-errors", "true"])
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn diagnose_task_preview(
    app: AppHandle,
    thread_id: Option<String>,
    run_id: Option<String>,
) -> Result<Value, String> {
    let thread_id = thread_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let run_id = run_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if thread_id.is_none() && run_id.is_none() {
        return Err("DIAGNOSE_TARGET_REQUIRED".to_string());
    }
    if thread_id.as_ref().is_some_and(|value| value.len() > 240)
        || run_id.as_ref().is_some_and(|value| value.len() > 240)
    {
        return Err("DIAGNOSE_TARGET_INVALID".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["diagnose", "--full", "true"];
        if let Some(ref tid) = thread_id {
            args.extend(["--thread-id", tid.as_str()]);
        }
        if let Some(ref rid) = run_id {
            args.extend(["--run-id", rid.as_str()]);
        }
        run_runtime_json(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn diagnose_rsi_summary(
    app: AppHandle,
    limit: Option<u32>,
    workspace_path: Option<String>,
) -> Result<Value, String> {
    if let Some(value) = limit {
        if !(1..=100).contains(&value) {
            return Err("DIAGNOSE_LIMIT_INVALID".to_string());
        }
    }
    let workspace_path = workspace_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if workspace_path.as_ref().is_some_and(|value| value.len() > 1024) {
        return Err("DIAGNOSE_WORKSPACE_INVALID".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["diagnose".to_string(), "--rsi-summary".to_string(), "true".to_string()];
        if let Some(value) = limit {
            args.extend(["--limit".to_string(), value.to_string()]);
        }
        if let Some(path) = workspace_path {
            args.extend(["--workspace".to_string(), path]);
        }
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        run_runtime_json(&app, &refs)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn archive_thread_events(
    app: AppHandle,
    thread_id: String,
    restore: Option<bool>,
    vacuum: Option<bool>,
) -> Result<Value, String> {
    let thread_id = thread_id.trim().to_string();
    if thread_id.is_empty() || thread_id.len() > 240 {
        return Err("threadId 无效".to_string());
    }
    let operation = if restore.unwrap_or(false) { "restore-thread" } else { "archive-thread" };
    let vacuum_flag = if vacuum.unwrap_or(false) { "true" } else { "false" };
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(
            &app,
            &[
                "harness-events",
                operation,
                "--thread-id",
                thread_id.as_str(),
                "--vacuum",
                vacuum_flag,
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn archive_threads(
    app: AppHandle,
    thread_ids: Vec<String>,
    vacuum: Option<bool>,
) -> Result<Value, String> {
    if thread_ids.is_empty()
        || thread_ids.len() > 500
        || thread_ids.iter().any(|id| {
            let id = id.trim();
            id.is_empty() || id.len() > 240
        })
    {
        return Err("threadId 无效".to_string());
    }
    let payload = serde_json::to_string(&thread_ids).map_err(|error| error.to_string())?;
    let vacuum_flag = if vacuum.unwrap_or(false) { "true" } else { "false" };
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(
            &app,
            &[
                "harness-events",
                "archive-threads",
                "--thread-ids",
                payload.as_str(),
                "--vacuum",
                vacuum_flag,
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn vacuum_event_store(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_runtime_json(&app, &["harness-events", "vacuum"]))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn storage_capacity(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_runtime_json(&app, &["capacity"]))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn archive_stale_events(
    app: AppHandle,
    max_age_days: Option<u32>,
    vacuum: Option<bool>,
) -> Result<Value, String> {
    let days = max_age_days.unwrap_or(14).min(3650).to_string();
    let vacuum_flag = if vacuum.unwrap_or(true) { "true" } else { "false" };
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(
            &app,
            &[
                "harness-events",
                "archive-stale",
                "--max-age-days",
                days.as_str(),
                "--vacuum",
                vacuum_flag,
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn thread_has_active_slot(state: &AppState, thread_id: &str) -> bool {
    let target = thread_id.trim();
    if target.is_empty() {
        return false;
    }
    state
        .runtime_slots
        .lock()
        .map(|slots| {
            slots.values().any(|slot| {
                !slot.cancel_requested && slot.thread_id.as_deref() == Some(target)
            })
        })
        .unwrap_or(false)
}

#[tauri::command]
async fn fork_thread(app: AppHandle, thread_id: String, title: Option<String>) -> Result<Value, String> {
    if thread_id.trim().is_empty() {
        return Err("threadId 不能为空".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec![
            "thread",
            "--operation",
            "fork",
            "--thread-id",
            thread_id.as_str(),
        ];
        let title_value;
        if let Some(title) = title.filter(|value| !value.trim().is_empty()) {
            title_value = title;
            args.extend(["--title", title_value.as_str()]);
        }
        run_runtime_json(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn rebind_thread_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    workspace_path: Option<String>,
) -> Result<Value, String> {
    let thread_id = thread_id.trim().to_string();
    if thread_id.is_empty() || thread_id.len() > 240 {
        return Err("threadId 无效".to_string());
    }
    if thread_has_active_slot(state.inner(), &thread_id) {
        return Err("此任务正在运行，请等待运行结束后再修改项目".to_string());
    }
    let normalized_workspace = match workspace_path.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => {
            let dir = normalize_existing_dir(PathBuf::from(raw))
                .map_err(|error| format!("无法解析所选目录: {error}"))?;
            if !dir.is_dir() {
                return Err("所选路径不是目录".to_string());
            }
            strip_windows_verbatim_prefix(&dir).display().to_string()
        }
        _ => String::new(),
    };
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(
            &app,
            &[
                "thread",
                "--operation",
                "rebind-workspace",
                "--thread-id",
                thread_id.as_str(),
                "--workspace",
                normalized_workspace.as_str(),
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_execution_state(app: AppHandle, record_type: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_execution_state_blocking(app, record_type))
        .await.map_err(|error| error.to_string())?
}

fn list_execution_state_blocking(app: AppHandle, record_type: Option<String>) -> Result<Value, String> {
    let mut args = vec!["execution-state", "--operation", "list"];
    let record_type_value;
    if let Some(record_type) = record_type.filter(|value| !value.trim().is_empty()) {
        if !["intent", "approval", "lease"].contains(&record_type.as_str()) {
            return Err("执行记录类型无效".to_string());
        }
        record_type_value = record_type;
        args.extend(["--record-type", record_type_value.as_str()]);
    }
    run_runtime_json(&app, &args)
}

#[tauri::command]
async fn get_execution_state(app: AppHandle, record_id: String) -> Result<Value, String> {
    if record_id.trim().is_empty() {
        return Err("recordId 不能为空".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(
            &app,
            &[
                "execution-state",
                "--operation",
                "get",
                "--record-id",
                record_id.as_str(),
            ],
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn reconcile_execution_state(app: AppHandle) -> Result<Value, String> {
    // Governance adapters are hosted by the runtime process.
    tauri::async_runtime::spawn_blocking(move || {
        run_runtime_json(&app, &["execution-state", "--operation", "reconcile"])
    })
    .await
    .map_err(|error| error.to_string())?
}

fn mutate_execution_record(
    app: &AppHandle,
    operation: &str,
    record_id: String,
    expected_digest: Option<String>,
    reason: &str,
) -> Result<Value, String> {
    let record_id = required_runtime_argument(Some(record_id), "recordId")?;
    if !["cancel-approval", "revoke-lease"].contains(&operation) {
        return Err("执行状态操作无效".to_string());
    }
    let mut args = vec!["execution-state".to_string(), "--operation".to_string(), operation.to_string(), "--record-id".to_string(), record_id];
    if let Some(expected_digest) = expected_digest.filter(|value| !value.trim().is_empty()) {
        args.extend(["--expected-digest".to_string(), expected_digest]);
    }
    args.extend(["--reason".to_string(), reason.to_string()]);
    run_runtime_json_owned(app, &args)
}

#[tauri::command]
async fn cancel_execution_approval(
    app: AppHandle,
    record_id: String,
    expected_digest: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        mutate_execution_record(&app, "cancel-approval", record_id, expected_digest, "USER_RECOVERY_CANCELLED")
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn revoke_execution_lease(
    app: AppHandle,
    record_id: String,
    expected_digest: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        mutate_execution_record(&app, "revoke-lease", record_id, expected_digest, "USER_RECOVERY_REVOKED")
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_task_result(app: AppHandle, file_name: String, content: String) -> Result<Value, String> {
    if !file_name.starts_with("task-result-") || !file_name.ends_with(".md")
        || file_name.len() > 160
        || !file_name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err("导出文件名无效".to_string());
    }
    if content.trim().is_empty() || content.len() > 16 * 1024 * 1024 {
        return Err("导出内容为空或超过 16 MB，请缩小导出范围".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .set_title("保存当前任务结果")
            .add_filter("Markdown 文档", &["md"])
            .set_file_name(&file_name);
        if let Ok(directory) = app.path().document_dir() {
            dialog = dialog.set_directory(directory);
        }
        let Some(path) = dialog.save_file() else {
            return Ok(serde_json::json!({ "ok": false, "cancelled": true }));
        };
        fs::write(&path, content.as_bytes())
            .map_err(|error| "保存任务结果失败：".to_owned() + &error.to_string())?;
        Ok(serde_json::json!({ "ok": true, "output": path.to_string_lossy() }))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn export_data(app: AppHandle, scope: String) -> Result<Value, String> {
    let scope = required_runtime_argument(Some(scope), "scope")?;
    if !["all", "runs", "settings"].contains(&scope.as_str()) {
        return Err("导出范围无效".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.path().app_data_dir().map_err(|error| format!("无法定位应用数据目录: {error}"))?.join("exports");
        fs::create_dir_all(&dir).map_err(|error| format!("创建导出目录失败: {error}"))?;
        let output = dir.join(format!("export-{}-{}.json", scope, SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()));
        let output_string = output.to_string_lossy().to_string();
        let args = vec!["export-data".to_string(), "--scope".to_string(), scope, "--output".to_string(), output_string.clone()];
        let mut result = run_runtime_json_owned(&app, &args)?;
        if let Some(object) = result.as_object_mut() { object.insert("output".to_string(), Value::String(output_string)); }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn reconcile_runtime_state(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    // Run the same recovery scan used at task startup, but expose it to the
    // desktop bootstrap so orphaned approvals and role contexts are closed
    // before the user submits another task. Recovery never replays work.
    let mut args = vec!["recovery".to_string()];
    if let Ok(root) = ensure_default_workspace(&app, &state) {
        args.extend(["--workspace".to_string(), root.to_string_lossy().to_string()]);
    }
    tauri::async_runtime::spawn_blocking(move || run_runtime_json_owned(&app, &args))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_memories(app: AppHandle, status: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_memories_blocking(app, status))
        .await.map_err(|error| error.to_string())?
}

fn list_memories_blocking(app: AppHandle, status: Option<String>) -> Result<Value, String> {
    let mut args = vec![
        "memory".to_string(),
        "--operation".to_string(),
        "list".to_string(),
    ];
    if let Some(status) = status.filter(|value| !value.trim().is_empty()) {
        let status = required_runtime_argument(Some(status), "status")?.to_ascii_uppercase();
        if ![
            "PROPOSED",
            "VERIFIED",
            "REJECTED",
            "ACTIVE",
            "RETRACTED",
            "EXPIRED",
            "PRUNED",
        ]
        .contains(&status.as_str())
        {
            return Err("status 无效".to_string());
        }
        args.extend(["--status".to_string(), status]);
    }
    run_runtime_json_owned(&app, &args)
}

fn required_runtime_argument(value: Option<String>, name: &str) -> Result<String, String> {
    let value = value.ok_or_else(|| format!("{name} 不能为空"))?;
    let value = value.trim().to_string();
    if value.is_empty() {
        return Err(format!("{name} 不能为空"));
    }
    if value.len() > 16 * 1024 || value.chars().any(char::is_control) {
        return Err(format!("{name} 无效"));
    }
    Ok(value)
}

fn required_multiline_runtime_argument(value: Option<String>, name: &str) -> Result<String, String> {
    let value = value.ok_or_else(|| format!("{name} 不能为空"))?;
    let value = value.trim().to_string();
    if value.is_empty() {
        return Err(format!("{name} 不能为空"));
    }
    if value.len() > 64 * 1024
        || value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
    {
        return Err(format!("{name} 无效"));
    }
    Ok(value)
}

#[tauri::command]
async fn list_skills(app: AppHandle, source: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_skills_blocking(app, source))
        .await
        .map_err(|error| error.to_string())?
}

fn list_skills_blocking(app: AppHandle, source: Option<String>) -> Result<Value, String> {
    let mut args = vec![
        "skill".to_string(),
        "--operation".to_string(),
        "list".to_string(),
    ];
    if let Some(source) = source.filter(|value| !value.trim().is_empty()) {
        let source = required_runtime_argument(Some(source), "source")?.to_ascii_lowercase();
        if !["all", "user", "builtin"].contains(&source.as_str()) {
            return Err("source 无效".to_string());
        }
        args.extend(["--source".to_string(), source]);
    }
    run_runtime_json_owned(&app, &args)
}

#[tauri::command]
async fn skill_action(
    app: AppHandle,
    operation: String,
    skill_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    instructions: Option<String>,
    matches: Option<Vec<String>>,
    roles: Option<Vec<String>>,
    enabled: Option<bool>,
    overwrite: Option<bool>,
    markdown: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        skill_action_blocking(
            app,
            operation,
            skill_id,
            name,
            description,
            instructions,
            matches,
            roles,
            enabled,
            overwrite,
            markdown,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn skill_action_blocking(
    app: AppHandle,
    operation: String,
    skill_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    instructions: Option<String>,
    matches: Option<Vec<String>>,
    roles: Option<Vec<String>>,
    enabled: Option<bool>,
    overwrite: Option<bool>,
    markdown: Option<String>,
) -> Result<Value, String> {
    let operation = required_runtime_argument(Some(operation), "operation")?.to_ascii_lowercase();
    if !["create", "update", "delete", "import"].contains(&operation.as_str()) {
        return Err("不支持的技能操作".to_string());
    }
    let mut args = vec!["skill".to_string(), "--operation".to_string(), operation.clone()];
    match operation.as_str() {
        "create" => {
            optional_runtime_argument(&mut args, "--skill-id", skill_id, "skillId")?;
            args.extend([
                "--name".to_string(),
                required_runtime_argument(name, "name")?,
                "--description".to_string(),
                required_runtime_argument(description, "description")?,
                "--instructions".to_string(),
                required_multiline_runtime_argument(instructions, "instructions")?,
            ]);
            if let Some(matches) = matches {
                let encoded = serde_json::to_string(&matches).map_err(|_| "matches 无效".to_string())?;
                args.extend(["--matches".to_string(), encoded]);
            }
            if let Some(roles) = roles {
                let encoded = serde_json::to_string(&roles).map_err(|_| "roles 无效".to_string())?;
                args.extend(["--roles".to_string(), encoded]);
            }
            if let Some(enabled) = enabled {
                args.extend(["--enabled".to_string(), enabled.to_string()]);
            }
            if overwrite == Some(true) {
                args.push("--overwrite".to_string());
            }
        }
        "update" => {
            args.extend([
                "--skill-id".to_string(),
                required_runtime_argument(skill_id, "skillId")?,
            ]);
            optional_runtime_argument(&mut args, "--name", name, "name")?;
            optional_runtime_argument(&mut args, "--description", description, "description")?;
            if let Some(instructions) = instructions.filter(|value| !value.trim().is_empty()) {
                args.extend([
                    "--instructions".to_string(),
                    required_multiline_runtime_argument(Some(instructions), "instructions")?,
                ]);
            }
            if let Some(matches) = matches {
                let encoded = serde_json::to_string(&matches).map_err(|_| "matches 无效".to_string())?;
                args.extend(["--matches".to_string(), encoded]);
            }
            if let Some(roles) = roles {
                let encoded = serde_json::to_string(&roles).map_err(|_| "roles 无效".to_string())?;
                args.extend(["--roles".to_string(), encoded]);
            }
            if let Some(enabled) = enabled {
                args.extend(["--enabled".to_string(), enabled.to_string()]);
            }
        }
        "delete" => {
            args.extend([
                "--skill-id".to_string(),
                required_runtime_argument(skill_id, "skillId")?,
            ]);
        }
        "import" => {
            optional_runtime_argument(&mut args, "--skill-id", skill_id, "skillId")?;
            args.extend([
                "--markdown".to_string(),
                required_multiline_runtime_argument(markdown, "markdown")?,
            ]);
            if overwrite == Some(true) {
                args.push("--overwrite".to_string());
            }
        }
        _ => unreachable!(),
    }
    run_runtime_json_owned(&app, &args)
}

#[tauri::command]
async fn list_councils(app: AppHandle, source: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_councils_blocking(app, source))
        .await
        .map_err(|error| error.to_string())?
}

fn list_councils_blocking(app: AppHandle, source: Option<String>) -> Result<Value, String> {
    let mut args = vec![
        "council".to_string(),
        "--operation".to_string(),
        "list".to_string(),
    ];
    if let Some(source) = source.filter(|value| !value.trim().is_empty()) {
        let source = required_runtime_argument(Some(source), "source")?.to_ascii_lowercase();
        if !["all", "user", "builtin"].contains(&source.as_str()) {
            return Err("source 无效".to_string());
        }
        args.extend(["--source".to_string(), source]);
    }
    run_runtime_json_owned(&app, &args)
}

#[tauri::command]
async fn council_action(
    app: AppHandle,
    operation: String,
    council_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    matches: Option<Vec<String>>,
    rounds: Option<u32>,
    model_diversity: Option<String>,
    model_ids: Option<Vec<String>>,
    chair_model_id: Option<String>,
    chair_model_tier: Option<String>,
    experts: Option<Value>,
    enabled: Option<bool>,
    overwrite: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        council_action_blocking(
            app,
            operation,
            council_id,
            name,
            description,
            matches,
            rounds,
            model_diversity,
            model_ids,
            chair_model_id,
            chair_model_tier,
            experts,
            enabled,
            overwrite,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn council_action_blocking(
    app: AppHandle,
    operation: String,
    council_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    matches: Option<Vec<String>>,
    rounds: Option<u32>,
    model_diversity: Option<String>,
    model_ids: Option<Vec<String>>,
    chair_model_id: Option<String>,
    chair_model_tier: Option<String>,
    experts: Option<Value>,
    enabled: Option<bool>,
    overwrite: Option<bool>,
) -> Result<Value, String> {
    let operation = required_runtime_argument(Some(operation), "operation")?.to_ascii_lowercase();
    if !["create", "update", "delete"].contains(&operation.as_str()) {
        return Err("不支持的专家团操作".to_string());
    }
    let mut args = vec!["council".to_string(), "--operation".to_string(), operation.clone()];
    match operation.as_str() {
        "create" => {
            optional_runtime_argument(&mut args, "--council-id", council_id, "councilId")?;
            args.extend([
                "--name".to_string(),
                required_runtime_argument(name, "name")?,
                "--description".to_string(),
                required_runtime_argument(description, "description")?,
            ]);
            let experts_value = experts.ok_or_else(|| "experts 不能为空".to_string())?;
            if !experts_value.is_array() {
                return Err("experts 必须为数组".to_string());
            }
            let encoded_experts = serde_json::to_string(&experts_value).map_err(|_| "experts 无效".to_string())?;
            args.extend(["--experts".to_string(), encoded_experts]);
            if let Some(matches) = matches {
                let encoded = serde_json::to_string(&matches).map_err(|_| "matches 无效".to_string())?;
                args.extend(["--matches".to_string(), encoded]);
            }
            if let Some(rounds) = rounds {
                args.extend(["--rounds".to_string(), rounds.to_string()]);
            }
            optional_runtime_argument(&mut args, "--model-diversity", model_diversity, "modelDiversity")?;
            if let Some(model_ids) = model_ids {
                let encoded = serde_json::to_string(&model_ids).map_err(|_| "modelIds 无效".to_string())?;
                args.extend(["--model-ids".to_string(), encoded]);
            }
            optional_runtime_argument(&mut args, "--chair-model-id", chair_model_id, "chairModelId")?;
            optional_runtime_argument(&mut args, "--chair-model-tier", chair_model_tier, "chairModelTier")?;
            if let Some(enabled) = enabled {
                args.extend(["--enabled".to_string(), enabled.to_string()]);
            }
            if overwrite == Some(true) {
                args.push("--overwrite".to_string());
            }
        }
        "update" => {
            args.extend([
                "--council-id".to_string(),
                required_runtime_argument(council_id, "councilId")?,
            ]);
            optional_runtime_argument(&mut args, "--name", name, "name")?;
            optional_runtime_argument(&mut args, "--description", description, "description")?;
            if let Some(experts_value) = experts {
                if !experts_value.is_array() {
                    return Err("experts 必须为数组".to_string());
                }
                let encoded_experts = serde_json::to_string(&experts_value).map_err(|_| "experts 无效".to_string())?;
                args.extend(["--experts".to_string(), encoded_experts]);
            }
            if let Some(matches) = matches {
                let encoded = serde_json::to_string(&matches).map_err(|_| "matches 无效".to_string())?;
                args.extend(["--matches".to_string(), encoded]);
            }
            if let Some(rounds) = rounds {
                args.extend(["--rounds".to_string(), rounds.to_string()]);
            }
            optional_runtime_argument(&mut args, "--model-diversity", model_diversity, "modelDiversity")?;
            if let Some(model_ids) = model_ids {
                let encoded = serde_json::to_string(&model_ids).map_err(|_| "modelIds 无效".to_string())?;
                args.extend(["--model-ids".to_string(), encoded]);
            }
            optional_runtime_argument(&mut args, "--chair-model-id", chair_model_id, "chairModelId")?;
            optional_runtime_argument(&mut args, "--chair-model-tier", chair_model_tier, "chairModelTier")?;
            if let Some(enabled) = enabled {
                args.extend(["--enabled".to_string(), enabled.to_string()]);
            }
        }
        "delete" => {
            args.extend([
                "--council-id".to_string(),
                required_runtime_argument(council_id, "councilId")?,
            ]);
        }
        _ => unreachable!(),
    }
    run_runtime_json_owned(&app, &args)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectorActionPayload {
    operation: String,
    connector_id: Option<String>,
    config_json: Option<String>,
    secret_value: Option<String>,
    clear_secret: Option<bool>,
    overwrite: Option<bool>,
}

#[tauri::command]
async fn list_connectors(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let args = vec![
            "connector".to_string(),
            "--operation".to_string(),
            "list".to_string(),
        ];
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_connector_templates(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let args = vec![
            "connector".to_string(),
            "--operation".to_string(),
            "templates".to_string(),
        ];
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn connector_action(app: AppHandle, payload: ConnectorActionPayload) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let operation = required_runtime_argument(Some(payload.operation), "operation")?.to_ascii_lowercase();
        if ![
            "create",
            "update",
            "delete",
            "enable",
            "disable",
            "test",
            "set-secret",
            "clear-secret",
        ]
        .contains(&operation.as_str())
        {
            return Err("不支持的连接器操作".to_string());
        }
        let mut args = vec![
            "connector".to_string(),
            "--operation".to_string(),
            operation.clone(),
        ];
        if matches!(
            operation.as_str(),
            "update" | "delete" | "enable" | "disable" | "test" | "set-secret" | "clear-secret"
        ) {
            args.extend([
                "--connector-id".to_string(),
                required_runtime_argument(payload.connector_id, "connectorId")?,
            ]);
        } else {
            optional_runtime_argument(&mut args, "--connector-id", payload.connector_id, "connectorId")?;
        }
        if let Some(config_json) = payload.config_json.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--config-json".to_string(),
                required_multiline_runtime_argument(Some(config_json), "configJson")?,
            ]);
        }
        if let Some(secret_value) = payload.secret_value.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--secret-value".to_string(),
                required_runtime_argument(Some(secret_value), "secretValue")?,
            ]);
        }
        if payload.clear_secret == Some(true) {
            args.push("--clear-secret".to_string());
        }
        if payload.overwrite == Some(true) {
            args.push("--overwrite".to_string());
        }
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScheduleActionPayload {
    operation: String,
    schedule_id: Option<String>,
    config_json: Option<String>,
    overwrite: Option<bool>,
    max_claims: Option<u32>,
    claim_id: Option<String>,
    status: Option<String>,
    run_id: Option<String>,
    thread_id: Option<String>,
    error: Option<String>,
}

#[tauri::command]
async fn list_schedules(app: AppHandle, include_disabled: Option<bool>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec![
            "schedule".to_string(),
            "--operation".to_string(),
            "list".to_string(),
        ];
        if include_disabled == Some(false) {
            args.extend(["--enabled".to_string(), "true".to_string()]);
        }
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn schedule_action(app: AppHandle, payload: ScheduleActionPayload) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let operation = required_runtime_argument(Some(payload.operation), "operation")?.to_ascii_lowercase();
        if ![
            "get",
            "create",
            "update",
            "delete",
            "enable",
            "disable",
            "claim-due",
            "claim-manual",
            "complete-run",
        ]
        .contains(&operation.as_str())
        {
            return Err("不支持的定时任务操作".to_string());
        }
        let mut args = vec![
            "schedule".to_string(),
            "--operation".to_string(),
            operation.clone(),
        ];
        if matches!(
            operation.as_str(),
            "get" | "update" | "delete" | "enable" | "disable" | "claim-manual" | "complete-run"
        ) {
            args.extend([
                "--schedule-id".to_string(),
                required_runtime_argument(payload.schedule_id, "scheduleId")?,
            ]);
        } else {
            optional_runtime_argument(&mut args, "--schedule-id", payload.schedule_id, "scheduleId")?;
        }
        if let Some(config_json) = payload.config_json.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--config-json".to_string(),
                required_multiline_runtime_argument(Some(config_json), "configJson")?,
            ]);
        }
        if payload.overwrite == Some(true) {
            args.push("--overwrite".to_string());
        }
        if let Some(max_claims) = payload.max_claims {
            let clamped = max_claims.clamp(1, 16);
            args.extend(["--max-claims".to_string(), clamped.to_string()]);
        }
        optional_runtime_argument(&mut args, "--claim-id", payload.claim_id, "claimId")?;
        optional_runtime_argument(&mut args, "--status", payload.status, "status")?;
        optional_runtime_argument(&mut args, "--run-id", payload.run_id, "runId")?;
        optional_runtime_argument(&mut args, "--thread-id", payload.thread_id, "threadId")?;
        if let Some(error_text) = payload.error.filter(|value| !value.trim().is_empty()) {
            let bounded: String = error_text.chars().take(400).collect();
            args.extend(["--error".to_string(), bounded.replace(['\r', '\n'], " ")]);
        }
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WechatActionPayload {
    operation: String,
    qrcode: Option<String>,
    config_json: Option<String>,
    to_user_id: Option<String>,
    context_token: Option<String>,
    text: Option<String>,
    image_path: Option<String>,
    thread_id: Option<String>,
    run_id: Option<String>,
    status: Option<String>,
    error: Option<String>,
    message_key: Option<String>,
    poller_owner: Option<String>,
    timeout_ms: Option<u32>,
}

#[tauri::command]
async fn wechat_action(app: AppHandle, payload: WechatActionPayload) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let operation = required_runtime_argument(Some(payload.operation), "operation")?.to_ascii_lowercase();
        if ![
            "status",
            "qr-start",
            "qr-poll",
            "update",
            "enable",
            "disable",
            "logout",
            "poll-once",
            "reply",
            "send",
        ]
        .contains(&operation.as_str())
        {
            return Err("不支持的微信接入操作".to_string());
        }
        let mut args = vec![
            "wechat".to_string(),
            "--operation".to_string(),
            operation.clone(),
        ];
        if operation == "qr-poll" {
            args.extend([
                "--qrcode".to_string(),
                required_runtime_argument(payload.qrcode, "qrcode")?,
            ]);
        } else {
            optional_runtime_argument(&mut args, "--qrcode", payload.qrcode, "qrcode")?;
        }
        if let Some(config_json) = payload.config_json.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--config-json".to_string(),
                required_multiline_runtime_argument(Some(config_json), "configJson")?,
            ]);
        }
        optional_runtime_argument(&mut args, "--to-user-id", payload.to_user_id, "toUserId")?;
        optional_runtime_argument(&mut args, "--context-token", payload.context_token, "contextToken")?;
        if let Some(text) = payload.text.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--text".to_string(),
                required_multiline_runtime_argument(Some(text), "text")?,
            ]);
        }
        optional_runtime_argument(&mut args, "--image", payload.image_path, "imagePath")?;
        optional_runtime_argument(&mut args, "--thread-id", payload.thread_id, "threadId")?;
        optional_runtime_argument(&mut args, "--run-id", payload.run_id, "runId")?;
        optional_runtime_argument(&mut args, "--status", payload.status, "status")?;
        if let Some(error_text) = payload.error.filter(|value| !value.trim().is_empty()) {
            let bounded: String = error_text.chars().take(400).collect();
            args.extend(["--error".to_string(), bounded.replace(['\r', '\n'], " ")]);
        }
        optional_runtime_argument(&mut args, "--message-key", payload.message_key, "messageKey")?;
        optional_runtime_argument(&mut args, "--poller-owner", payload.poller_owner, "pollerOwner")?;
        if let Some(timeout_ms) = payload.timeout_ms {
            let clamped = timeout_ms.clamp(1_000, 45_000);
            args.extend(["--timeout-ms".to_string(), clamped.to_string()]);
        }
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuperagentActionPayload {
    operation: String,
    text: Option<String>,
    thread_key: Option<String>,
    ticket_id: Option<String>,
    channel: Option<String>,
    conversation_id: Option<String>,
    actor_id: Option<String>,
    workspace_path: Option<String>,
    allowed_paths: Option<Vec<String>>,
    allowed_capabilities: Option<Vec<String>>,
    allowed_commands: Option<Vec<String>>,
    config_json: Option<String>,
    status: Option<String>,
    reason: Option<String>,
    dry_run: Option<bool>,
    offline_router: Option<bool>,
    spawn_now: Option<bool>,
    limit: Option<u32>,
}

#[tauri::command]
async fn superagent_action(app: AppHandle, payload: SuperagentActionPayload) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let operation = required_runtime_argument(Some(payload.operation), "operation")?.to_ascii_lowercase();
        if ![
            "status",
            "config",
            "update-config",
            "submit",
            "tickets",
            "ticket-get",
            "threads",
            "decisions",
            "effects",
            "adopt",
            "discard",
            "stop",
            "watchdog",
            "poll-channels",
            "tick",
        ]
        .contains(&operation.as_str())
        {
            return Err("不支持的 SuperAgent 操作".to_string());
        }
        let mut args = vec![
            "superagent".to_string(),
            "--operation".to_string(),
            operation.clone(),
        ];
        if let Some(text) = payload.text.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--text".to_string(),
                required_multiline_runtime_argument(Some(text), "text")?,
            ]);
        }
        optional_runtime_argument(&mut args, "--thread-key", payload.thread_key, "threadKey")?;
        if ["ticket-get", "adopt", "discard", "stop"].contains(&operation.as_str()) {
            args.extend([
                "--ticket-id".to_string(),
                required_runtime_argument(payload.ticket_id, "ticketId")?,
            ]);
        } else {
            optional_runtime_argument(&mut args, "--ticket-id", payload.ticket_id, "ticketId")?;
        }
        optional_runtime_argument(&mut args, "--channel", payload.channel, "channel")?;
        optional_runtime_argument(&mut args, "--conversation-id", payload.conversation_id, "conversationId")?;
        optional_runtime_argument(&mut args, "--actor", payload.actor_id, "actorId")?;
        optional_runtime_argument(&mut args, "--workspace", payload.workspace_path, "workspacePath")?;
        if let Some(paths) = payload.allowed_paths.filter(|items| !items.is_empty()) {
            args.extend(["--allowed-paths".to_string(), paths.join(",")]);
        }
        if let Some(caps) = payload.allowed_capabilities.filter(|items| !items.is_empty()) {
            args.extend(["--allowed-capabilities".to_string(), caps.join(",")]);
        }
        if let Some(cmds) = payload.allowed_commands.filter(|items| !items.is_empty()) {
            args.extend(["--allowed-commands".to_string(), cmds.join(",")]);
        }
        if let Some(config_json) = payload.config_json.filter(|value| !value.trim().is_empty()) {
            args.extend([
                "--config-json".to_string(),
                required_multiline_runtime_argument(Some(config_json), "configJson")?,
            ]);
        }
        optional_runtime_argument(&mut args, "--status", payload.status, "status")?;
        optional_runtime_argument(&mut args, "--reason", payload.reason, "reason")?;
        if payload.dry_run == Some(true) {
            args.push("--dry-run".to_string());
        }
        if payload.offline_router == Some(true) {
            args.push("--offline-router".to_string());
        }
        if payload.spawn_now == Some(true) {
            args.push("--spawn-now".to_string());
        }
        if let Some(limit) = payload.limit {
            args.extend(["--limit".to_string(), limit.clamp(1, 200).to_string()]);
        }
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BothubActionPayload {
    operation: String,
    bot_id: Option<String>,
    handle: Option<String>,
    name: Option<String>,
    title: Option<String>,
    description: Option<String>,
    instructions: Option<String>,
    room_id: Option<String>,
    room_kind: Option<String>,
    bot_ids: Option<Vec<String>>,
    handoff_policy: Option<String>,
    max_handoff_depth: Option<u32>,
    text: Option<String>,
    content: Option<String>,
    actor_id: Option<String>,
    sender_name: Option<String>,
    invite_code: Option<String>,
    display_name: Option<String>,
    reply_to: Option<String>,
    routine_id: Option<String>,
    demonstration: Option<String>,
    trigger_phrases: Option<Vec<String>>,
    space_id: Option<String>,
    space_kind: Option<String>,
    items_json: Option<String>,
    checkin_id: Option<String>,
    memory_scope: Option<String>,
    field_tag: Option<String>,
    shareable_fields: Option<Vec<String>>,
    specialty_keywords: Option<Vec<String>>,
    workspace_path: Option<String>,
    model: Option<String>,
    status: Option<String>,
    reason: Option<String>,
    config_json: Option<String>,
    offline_bot: Option<bool>,
    limit: Option<u32>,
}

#[tauri::command]
async fn bothub_action(app: AppHandle, payload: BothubActionPayload) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let operation = required_runtime_argument(Some(payload.operation), "operation")?.to_ascii_lowercase();
        if ![
            "status",
            "config",
            "update-config",
            "bots",
            "bot-upsert",
            "bot-add",
            "bot-delete",
            "bot-memory-add",
            "bot-memories",
            "rooms",
            "room-create",
            "room-get",
            "room-update",
            "invite",
            "send",
            "teach",
            "routines",
            "routine-run",
            "spaces",
            "space-upsert",
            "pact",
            "checkins",
            "approve",
            "reject",
            "poll-external",
        ]
        .contains(&operation.as_str())
        {
            return Err("不支持的 BotHub 操作".to_string());
        }
        let mut args = vec![
            "bothub".to_string(),
            "--operation".to_string(),
            operation,
        ];
        optional_runtime_argument(&mut args, "--bot-id", payload.bot_id, "botId")?;
        optional_runtime_argument(&mut args, "--handle", payload.handle, "handle")?;
        optional_runtime_argument(&mut args, "--name", payload.name, "name")?;
        optional_runtime_argument(&mut args, "--title", payload.title, "title")?;
        if let Some(desc) = payload.description.filter(|v| !v.trim().is_empty()) {
            args.extend(["--description".to_string(), required_multiline_runtime_argument(Some(desc), "description")?]);
        }
        if let Some(instr) = payload.instructions.filter(|v| !v.trim().is_empty()) {
            args.extend(["--instructions".to_string(), required_multiline_runtime_argument(Some(instr), "instructions")?]);
        }
        optional_runtime_argument(&mut args, "--room-id", payload.room_id, "roomId")?;
        optional_runtime_argument(&mut args, "--room-kind", payload.room_kind, "roomKind")?;
        if let Some(ids) = payload.bot_ids.filter(|items| !items.is_empty()) {
            args.extend(["--bot-ids".to_string(), ids.join(",")]);
        }
        optional_runtime_argument(&mut args, "--handoff-policy", payload.handoff_policy, "handoffPolicy")?;
        if let Some(depth) = payload.max_handoff_depth {
            args.extend(["--max-handoff-depth".to_string(), depth.clamp(1, 5).to_string()]);
        }
        if let Some(text) = payload.text.filter(|v| !v.trim().is_empty()) {
            args.extend(["--text".to_string(), required_multiline_runtime_argument(Some(text), "text")?]);
        }
        if let Some(content) = payload.content.filter(|v| !v.trim().is_empty()) {
            args.extend(["--content".to_string(), required_multiline_runtime_argument(Some(content), "content")?]);
        }
        optional_runtime_argument(&mut args, "--actor", payload.actor_id, "actorId")?;
        optional_runtime_argument(&mut args, "--sender-name", payload.sender_name, "senderName")?;
        optional_runtime_argument(&mut args, "--invite-code", payload.invite_code, "inviteCode")?;
        optional_runtime_argument(&mut args, "--display-name", payload.display_name, "displayName")?;
        optional_runtime_argument(&mut args, "--reply-to", payload.reply_to, "replyTo")?;
        optional_runtime_argument(&mut args, "--routine-id", payload.routine_id, "routineId")?;
        if let Some(demo) = payload.demonstration.filter(|v| !v.trim().is_empty()) {
            args.extend(["--demonstration".to_string(), required_multiline_runtime_argument(Some(demo), "demonstration")?]);
        }
        if let Some(phrases) = payload.trigger_phrases.filter(|items| !items.is_empty()) {
            args.extend(["--trigger-phrases".to_string(), phrases.join(",")]);
        }
        optional_runtime_argument(&mut args, "--space-id", payload.space_id, "spaceId")?;
        optional_runtime_argument(&mut args, "--space-kind", payload.space_kind, "spaceKind")?;
        if let Some(items_json) = payload.items_json.filter(|v| !v.trim().is_empty()) {
            args.extend(["--items-json".to_string(), required_multiline_runtime_argument(Some(items_json), "itemsJson")?]);
        }
        optional_runtime_argument(&mut args, "--checkin-id", payload.checkin_id, "checkinId")?;
        optional_runtime_argument(&mut args, "--memory-scope", payload.memory_scope, "memoryScope")?;
        optional_runtime_argument(&mut args, "--field-tag", payload.field_tag, "fieldTag")?;
        if let Some(fields) = payload.shareable_fields.filter(|items| !items.is_empty()) {
            args.extend(["--shareable-fields".to_string(), fields.join(",")]);
        }
        if let Some(kws) = payload.specialty_keywords.filter(|items| !items.is_empty()) {
            args.extend(["--specialty-keywords".to_string(), kws.join(",")]);
        }
        optional_runtime_argument(&mut args, "--workspace", payload.workspace_path, "workspacePath")?;
        optional_runtime_argument(&mut args, "--model", payload.model, "model")?;
        optional_runtime_argument(&mut args, "--status", payload.status, "status")?;
        optional_runtime_argument(&mut args, "--reason", payload.reason, "reason")?;
        if let Some(cfg) = payload.config_json.filter(|v| !v.trim().is_empty()) {
            args.extend(["--config-json".to_string(), required_multiline_runtime_argument(Some(cfg), "configJson")?]);
        }
        if payload.offline_bot == Some(true) {
            args.push("--offline-bot".to_string());
        }
        if let Some(limit) = payload.limit {
            args.extend(["--limit".to_string(), limit.clamp(1, 200).to_string()]);
        }
        run_runtime_json_owned(&app, &args)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn optional_runtime_argument(
    args: &mut Vec<String>,
    flag: &str,
    value: Option<String>,
    name: &str,
) -> Result<(), String> {
    if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
        args.extend([
            flag.to_string(),
            required_runtime_argument(Some(value), name)?,
        ]);
    }
    Ok(())
}

#[tauri::command]
async fn memory_action(
    app: AppHandle,
    operation: String,
    memory_id: Option<String>,
    statement: Option<String>,
    scope: Option<String>,
    confidence: Option<f64>,
    accepted: Option<bool>,
    reason: Option<String>,
    source_event_ids: Option<Vec<String>>,
    sensitivity: Option<String>,
    conflicts_with_memory_ids: Option<Vec<String>>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        memory_action_blocking(
            app,
            operation,
            memory_id,
            statement,
            scope,
            confidence,
            accepted,
            reason,
            source_event_ids,
            sensitivity,
            conflicts_with_memory_ids,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn memory_action_blocking(
    app: AppHandle,
    operation: String,
    memory_id: Option<String>,
    statement: Option<String>,
    scope: Option<String>,
    confidence: Option<f64>,
    accepted: Option<bool>,
    reason: Option<String>,
    source_event_ids: Option<Vec<String>>,
    sensitivity: Option<String>,
    conflicts_with_memory_ids: Option<Vec<String>>,
) -> Result<Value, String> {
    let operation = required_runtime_argument(Some(operation), "operation")?.to_ascii_lowercase();
    if !["propose", "edit", "resolve-conflict", "verify", "activate", "retract", "delete"].contains(&operation.as_str()) {
        return Err("memory operation 无效".to_string());
    }
    let mut args = vec![
        "memory".to_string(),
        "--operation".to_string(),
        operation.clone(),
    ];
    match operation.as_str() {
        "propose" | "edit" => {
            if operation == "propose" {
                let statement = required_runtime_argument(statement, "statement")?;
                args.extend(["--statement".to_string(), statement]);
            } else if let Some(statement) = statement.filter(|value| !value.trim().is_empty()) {
                args.extend(["--statement".to_string(), required_runtime_argument(Some(statement), "statement")?]);
            }
            optional_runtime_argument(&mut args, "--scope", scope, "scope")?;
            optional_runtime_argument(&mut args, "--sensitivity", sensitivity, "sensitivity")?;
            if let Some(confidence) = confidence {
                if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
                    return Err("confidence 必须在 0 到 1 之间".to_string());
                }
                args.extend(["--confidence".to_string(), confidence.to_string()]);
            }
            if let Some(memory_id) = memory_id {
                args.extend(["--memory-id".to_string(), required_runtime_argument(Some(memory_id), "memoryId")?]);
            } else if operation == "edit" {
                return Err("memoryId 不能为空".to_string());
            }
            if let Some(source_event_ids) = source_event_ids {
                if source_event_ids.len() > 32 {
                    return Err("sourceEventIds 最多 32 个".to_string());
                }
                let mut normalized = Vec::with_capacity(source_event_ids.len());
                for source_event_id in source_event_ids {
                    normalized.push(required_runtime_argument(Some(source_event_id), "sourceEventId")?);
                }
                if normalized.iter().collect::<HashSet<_>>().len() != normalized.len() {
                    return Err("sourceEventIds 不能重复".to_string());
                }
                let encoded = serde_json::to_string(&normalized).map_err(|_| "sourceEventIds 无效".to_string())?;
                args.extend(["--source-event-ids".to_string(), encoded]);
            }
            if let Some(conflicts) = conflicts_with_memory_ids {
                if conflicts.len() > 32 { return Err("conflictsWithMemoryIds 最多 32 个".to_string()); }
                let mut normalized = Vec::with_capacity(conflicts.len());
                for conflict in conflicts {
                    normalized.push(required_runtime_argument(Some(conflict), "conflictMemoryId")?);
                }
                if normalized.iter().collect::<HashSet<_>>().len() != normalized.len() { return Err("conflictsWithMemoryIds 不能重复".to_string()); }
                let encoded = serde_json::to_string(&normalized).map_err(|_| "conflictsWithMemoryIds 无效".to_string())?;
                args.extend(["--conflicts-with-memory-ids".to_string(), encoded]);
            }
        }
        "resolve-conflict" => {
            let memory_id = required_runtime_argument(memory_id, "memoryId")?;
            args.extend(["--memory-id".to_string(), memory_id]);
            optional_runtime_argument(&mut args, "--reason", reason, "reason")?;
        }
        "verify" => {
            let memory_id = required_runtime_argument(memory_id, "memoryId")?;
            args.extend(["--memory-id".to_string(), memory_id]);
            if let Some(accepted) = accepted {
                args.extend(["--accepted".to_string(), accepted.to_string()]);
            }
            optional_runtime_argument(&mut args, "--reason", reason, "reason")?;
        }
        "activate" => {
            let memory_id = required_runtime_argument(memory_id, "memoryId")?;
            args.extend(["--memory-id".to_string(), memory_id]);
        }
        "retract" => {
            let memory_id = required_runtime_argument(memory_id, "memoryId")?;
            args.extend(["--memory-id".to_string(), memory_id]);
            optional_runtime_argument(&mut args, "--reason", reason, "reason")?;
        }
        "delete" => {
            let memory_id = required_runtime_argument(memory_id, "memoryId")?;
            args.extend(["--memory-id".to_string(), memory_id]);
        }
        _ => unreachable!(),
    }
    run_runtime_json_owned(&app, &args)
}

#[tauri::command]
async fn list_dream_runs(app: AppHandle, project_id: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_dream_runs_blocking(app, project_id))
        .await.map_err(|error| error.to_string())?
}

fn list_dream_runs_blocking(app: AppHandle, project_id: Option<String>) -> Result<Value, String> {
    let mut args = vec![
        "dream".to_string(),
        "--operation".to_string(),
        "list".to_string(),
    ];
    optional_runtime_argument(&mut args, "--project-id", project_id, "projectId")?;
    run_runtime_json_owned(&app, &args)
}

#[tauri::command]
async fn run_dream(
    app: AppHandle,
    project_id: Option<String>,
    idle: Option<bool>,
    safety_allowed: Option<bool>,
    active_runs: Option<i64>,
) -> Result<Value, String> {
    let mut args = vec![
        "dream".to_string(),
        "--operation".to_string(),
        "run".to_string(),
    ];
    optional_runtime_argument(&mut args, "--project-id", project_id, "projectId")?;
    if let Some(idle) = idle {
        args.extend(["--idle".to_string(), idle.to_string()]);
    }
    if let Some(safety_allowed) = safety_allowed {
        args.extend(["--safety-allowed".to_string(), safety_allowed.to_string()]);
    }
    if let Some(active_runs) = active_runs {
        if !(0..=1024).contains(&active_runs) {
            return Err("activeRuns 必须在 0 到 1024 之间".to_string());
        }
        args.extend(["--active-runs".to_string(), active_runs.to_string()]);
    }
    tauri::async_runtime::spawn_blocking(move || run_runtime_json_owned(&app, &args))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn dream_maintenance_status(state: State<'_, AppState>) -> DreamMaintenanceStatus {
    dream_maintenance_status_impl(&state.dream_maintenance)
}

#[tauri::command]
fn start_dream_maintenance(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: Option<String>,
    interval_ms: Option<i64>,
    failure_limit: Option<i64>,
) -> Result<DreamMaintenanceStatus, String> {
    let root = ensure_default_workspace(&app, state.inner())?;
    let project_id = project_id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| workspace_root_label(&root));
    let interval_ms = match interval_ms {
        None => 15 * 60 * 1000,
        Some(value) if (30 * 1000..=24 * 60 * 60 * 1000).contains(&value) => value as u64,
        _ => return Err("intervalMs 必须在 30000 到 86400000 之间".to_string()),
    };
    let failure_limit = match failure_limit {
        None => 3,
        Some(value) if (1..=20).contains(&value) => value as u32,
        _ => return Err("failureLimit 必须在 1 到 20 之间".to_string()),
    };
    let runtime = runtime_entrypoint(&app)?;
    let runtime_slots = state.runtime_slots.clone();
    let active_runs: Arc<dyn Fn() -> u32 + Send + Sync> = Arc::new(move || {
        runtime_slots
            .lock()
            .map(|slots| slots.len() as u32)
            .unwrap_or(1)
    });
    let active_runs_file = local_app_data_dir()
        .map(|root| root.join("hmCodex").join("dream-active-runs.txt"))
        .unwrap_or_else(|| std::env::temp_dir().join("hmcodex-dream-active-runs.txt"));
    start_dream_maintenance_impl(
        &app,
        &state.dream_maintenance,
        &runtime,
        project_id,
        interval_ms,
        failure_limit,
        active_runs_file,
        active_runs,
        |pid| state.assign_resident_pid(pid),
    )
}

#[tauri::command]
fn stop_dream_maintenance(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DreamMaintenanceStatus, String> {
    stop_dream_maintenance_impl(&app, &state.dream_maintenance)
}

#[tauri::command]
async fn list_plugin_governance(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_runtime_json(&app, &["plugin", "--operation", "list"]))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn plugin_action(
    app: AppHandle,
    plugin_id: String,
    operation: String,
    state: Option<String>,
) -> Result<Value, String> {
    let plugin_id = required_runtime_argument(Some(plugin_id), "pluginId")?;
    let operation = required_runtime_argument(Some(operation), "operation")?.to_ascii_lowercase();
    if !["validate", "transition"].contains(&operation.as_str()) {
        return Err("plugin operation 无效".to_string());
    }
    let mut args = vec![
        "plugin".to_string(),
        "--operation".to_string(),
        operation.clone(),
        "--plugin-id".to_string(),
        plugin_id,
    ];
    if operation == "transition" {
        let state = required_runtime_argument(state, "state")?;
        args.extend(["--state".to_string(), state]);
    }
    tauri::async_runtime::spawn_blocking(move || run_runtime_json_owned(&app, &args))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_evolution(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_runtime_json(&app, &["evolution", "--operation", "list"]))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn evolution_action(
    app: AppHandle,
    proposal_id: String,
    operation: String,
    state: Option<String>,
    reason: Option<String>,
    min_samples: Option<i64>,
) -> Result<Value, String> {
    let proposal_id = required_runtime_argument(Some(proposal_id), "proposalId")?;
    let operation = required_runtime_argument(Some(operation), "operation")?.to_ascii_lowercase();
    if !["transition", "rollback", "monitor"].contains(&operation.as_str()) {
        return Err("evolution operation 无效".to_string());
    }
    let mut args = vec![
        "evolution".to_string(),
        "--operation".to_string(),
        operation.clone(),
        "--proposal-id".to_string(),
        proposal_id,
    ];
    if operation == "transition" {
        let state = required_runtime_argument(state, "state")?;
        args.extend(["--state".to_string(), state]);
    } else if operation == "rollback" {
        optional_runtime_argument(&mut args, "--reason", reason, "reason")?;
    } else if let Some(min_samples) = min_samples {
        if !(1..=1024).contains(&min_samples) {
            return Err("minSamples 必须在 1 到 1024 之间".to_string());
        }
        args.extend(["--min-samples".to_string(), min_samples.to_string()]);
    }
    tauri::async_runtime::spawn_blocking(move || run_runtime_json_owned(&app, &args))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeImageInput {
    name: Option<String>,
    media_type: String,
    data_url: String,
}

struct TempFileGuard(Option<PathBuf>);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn validate_task_images(images: &[RuntimeImageInput]) -> Result<(), String> {
    const MAX_IMAGES: usize = 4;
    // 10 MiB raw ~= 13.99 MiB base64; cap individual data URL and 20 MiB total raw (~28 MiB base64).
    const MAX_SINGLE_DATA_URL_LEN: usize = 14 * 1024 * 1024 + 4096;
    const MAX_TOTAL_DATA_URL_LEN: usize = 28 * 1024 * 1024 + 8192;
    if images.len() > MAX_IMAGES {
        return Err(format!("TASK_IMAGE_COUNT_EXCEEDED: 单次最多添加 {MAX_IMAGES} 张图片"));
    }
    let mut total_len = 0usize;
    for item in images {
        let media = item.media_type.trim().to_ascii_lowercase();
        let canonical = match media.as_str() {
            "image/png" => "image/png",
            "image/jpeg" | "image/jpg" => "image/jpeg",
            "image/webp" => "image/webp",
            "image/gif" => "image/gif",
            _ => return Err("TASK_IMAGE_FORMAT_UNSUPPORTED: 仅支持 PNG、JPG、WebP、GIF 图片格式".to_string()),
        };
        let url = item.data_url.trim();
        let expected_prefix = format!("data:{canonical};base64,");
        let alt_jpg_prefix = "data:image/jpg;base64,";
        let payload = if url.len() >= expected_prefix.len()
            && url[..expected_prefix.len()].eq_ignore_ascii_case(&expected_prefix)
        {
            &url[expected_prefix.len()..]
        } else if canonical == "image/jpeg"
            && url.len() >= alt_jpg_prefix.len()
            && url[..alt_jpg_prefix.len()].eq_ignore_ascii_case(alt_jpg_prefix)
        {
            &url[alt_jpg_prefix.len()..]
        } else {
            return Err("TASK_IMAGE_DATA_INVALID: 图片数据格式无效".to_string());
        };
        if payload.trim().is_empty() {
            return Err("TASK_IMAGE_DATA_INVALID: 图片数据为空".to_string());
        }
        if url.len() > MAX_SINGLE_DATA_URL_LEN {
            return Err("TASK_IMAGE_TOO_LARGE: 单张图片不能超过 10 MB".to_string());
        }
        total_len = total_len.saturating_add(url.len());
        if total_len > MAX_TOTAL_DATA_URL_LEN {
            return Err("TASK_IMAGE_TOTAL_TOO_LARGE: 单次图片总大小不能超过 20 MB".to_string());
        }
    }
    Ok(())
}

#[tauri::command]
async fn run_model_task(
    app: AppHandle,
    state: State<'_, AppState>,
    prompt: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
    thread_id: Option<String>,
    resume: Option<bool>,
    force_resume: Option<bool>,
    verification_only: Option<bool>,
    max_tool_rounds: Option<u32>,
    max_tokens: Option<u32>,
    max_cost: Option<f64>,
    execution_mode: Option<String>,
    lease_capabilities: Option<Vec<String>>,
    lease_commands: Option<Vec<String>>,
    lease_network_targets: Option<serde_json::Value>,
    client_session_id: Option<String>,
    workspace_path: Option<String>,
    unbound_project: Option<bool>,
    images: Option<Vec<RuntimeImageInput>>,
) -> Result<RuntimeTaskResponse, String> {
    let image_list = images.unwrap_or_default();
    if !image_list.is_empty() {
        validate_task_images(&image_list)?;
    }
    let prompt_length = prompt.trim().encode_utf16().count();
    if prompt_length == 0 && image_list.is_empty() {
        return Err("TASK_EMPTY: 请填写任务需求或粘贴图片".to_string());
    }
    if prompt_length > 8000 {
        return Err(format!("TASK_PROMPT_TOO_LONG:{prompt_length}:8000：需求超过 8000 字符，请拆分后提交；原文未被截断"));
    }
    let effective_prompt = if prompt_length == 0 {
        "请结合所附图片分析并处理。".to_string()
    } else {
        prompt
    };
    let state = state.inner().clone();
    let session_id = reserve_runtime_launch(&state, client_session_id.as_deref())?;
    let cleanup_state = state.clone();
    let cleanup_session = session_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_model_task_blocking(
            app,
            state,
            session_id,
            workspace_path,
            unbound_project,
            effective_prompt,
            image_list,
            model,
            reasoning_effort,
            thread_id,
            resume,
            force_resume,
            verification_only,
            max_tool_rounds,
            max_tokens,
            max_cost,
            execution_mode,
            lease_capabilities,
            lease_commands,
            lease_network_targets,
        )
    })
    .await;
    match result {
        Ok(result) => {
            if result.is_err() {
                clear_runtime_launch_reservation(&cleanup_state, &cleanup_session);
            }
            result
        }
        Err(error) => {
            clear_runtime_launch_reservation(&cleanup_state, &cleanup_session);
            Err(format!("Cordis runtime 后台任务异常: {error}"))
        }
    }
}

fn desktop_release_channel() -> Result<String, String> {
    if let Some(channel) = option_env!("DDA_BAKED_RELEASE_CHANNEL") {
        validate_release_mode(channel, None)?;
        return Ok(channel.to_string());
    }
    let channel = match std::env::var("DDA_RELEASE_CHANNEL") {
        Ok(value) => value,
        Err(std::env::VarError::NotPresent) => "WINDOWS_PHASE1_5_CONTROLLED".to_string(),
        Err(_) => return Err("RELEASE_CHANNEL_INVALID".to_string()),
    };
    validate_release_mode(&channel, None)?;
    Ok(channel)
}

fn validate_release_mode(channel: &str, mode: Option<&str>) -> Result<(), String> {
    match channel {
        "WINDOWS_PHASE1_5_CONTROLLED" | "WINDOWS_FULL_LOCAL" => {}
        "WINDOWS_MVP_PRE_PHASE1" | "WINDOWS_PHASE1_READ_ONLY" | "LINUX_CLI_READ_ONLY" => {
            return Err("RELEASE_CHANNEL_RETIRED".to_string());
        }
        _ => return Err("RELEASE_CHANNEL_INVALID".to_string()),
    }
    let mode = mode.unwrap_or("CONTROLLED");
    if mode != "CONTROLLED" {
        return Err("EXECUTION_MODE_INVALID".to_string());
    }
    Ok(())
}

fn slot_cancel_requested(state: &AppState, session_id: &str) -> Result<bool, String> {
    let slots = state
        .runtime_slots
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    Ok(slots.get(session_id).map_or(true, |slot| slot.cancel_requested))
}

fn resolve_task_launch_root(
    workspace_path: Option<&str>,
    unbound_project: Option<bool>,
    active_workspace_root: Option<&Path>,
) -> PathBuf {
    if unbound_project == Some(true) {
        return PathBuf::new();
    }
    workspace_path
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            active_workspace_root
                .filter(|dir| dir.is_dir())
                .map(Path::to_path_buf)
        })
        .unwrap_or_default()
}

fn resolve_prepare_workspace_target(
    unbound_project: bool,
    root: &Path,
    fallback_default: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<PathBuf, String> {
    if unbound_project {
        ensure_user_default_workspace_dir()
            .ok_or_else(|| "当前会话未绑定项目，且无法创建独立默认工作目录".to_string())
    } else if root.as_os_str().is_empty() {
        fallback_default()
    } else {
        normalize_existing_dir(root.to_path_buf()).map_err(|error| error.to_string())
    }
}

fn prepare_project_workspace(
    app: &AppHandle,
    state: &AppState,
    session_id: &str,
    root: &Path,
    unbound_project: bool,
    prefer_primary: bool,
    read_only: bool,
    preflight_occupancy_notified: bool,
) -> Result<WorkspaceClaimOutcome, WorkspaceClaimError> {
    let err_only = |message: String| WorkspaceClaimError {
        message,
        occupants: Vec::new(),
    };
    let requested = resolve_prepare_workspace_target(unbound_project, root, || {
        ensure_default_workspace(app, state)
    })
    .map_err(err_only)?;
    if !requested.is_dir() {
        return Err(err_only("工作区路径不是目录".to_string()));
    }
    let outcome = claim_task_workspace_detailed(
        state,
        session_id,
        &requested,
        prefer_primary,
        read_only,
        strict_worktree_isolation_requested(),
    )?;
    if !outcome.shared_with_occupants.is_empty() && !preflight_occupancy_notified {
        let reason = outcome
            .shared_reason
            .as_deref()
            .unwrap_or("目录无法创建独立 worktree，正在与并发任务共享主目录。");
        emit_task_workspace_occupancy(
            app,
            session_id,
            &outcome.path,
            "shared_primary",
            "workspace_claim",
            reason,
            &outcome.shared_with_occupants,
        );
    }
    if let Some(wt) = task_worktree_info(state, session_id) {
        append_desktop_log(&format!(
            "task worktree session={session_id} path={} branch={} primary={} primary_dirty_count={}",
            outcome.path.display(),
            wt.branch,
            wt.primary.display(),
            wt.primary_dirty_count
        ));
        let _ = app.emit("task-worktree", serde_json::json!({
            "clientSessionId": session_id,
            "path": outcome.path.display().to_string(),
            "branch": wt.branch,
            "primary": wt.primary.display().to_string(),
            "baseCommit": wt.base_commit,
            "primaryDirtyCount": wt.primary_dirty_count,
        }));
    }
    Ok(outcome)
}

fn run_model_task_blocking(
    app: AppHandle,
    state: AppState,
    session_id: String,
    workspace_path: Option<String>,
    unbound_project: Option<bool>,
    prompt: String,
    images: Vec<RuntimeImageInput>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    thread_id: Option<String>,
    resume: Option<bool>,
    force_resume: Option<bool>,
    verification_only: Option<bool>,
    max_tool_rounds: Option<u32>,
    max_tokens: Option<u32>,
    max_cost: Option<f64>,
    execution_mode: Option<String>,
    lease_capabilities: Option<Vec<String>>,
    lease_commands: Option<Vec<String>>,
    lease_network_targets: Option<serde_json::Value>,
) -> Result<RuntimeTaskResponse, String> {
    append_desktop_log(&format!("runtime task launch begin session={session_id}"));
    if slot_cancel_requested(&state, &session_id)? {
        return Err("Cordis runtime 已在启动前取消".to_string());
    }
    let channel = desktop_release_channel()?;
    validate_release_mode(&channel, execution_mode.as_deref())?;
    // Capture the selected directory as an identity only. A chat can start
    // without a project, including when the last checkout has disappeared.
    let is_unbound_project = unbound_project == Some(true);
    let active_workspace_root = state
        .workspace_root
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let root = resolve_task_launch_root(
        workspace_path.as_deref(),
        unbound_project,
        active_workspace_root.as_deref(),
    );
    record_slot_launch_context(&state, &session_id, thread_id.as_deref(), &prompt);
    let mut preflight_occupancy_notified = false;
    if !root.as_os_str().is_empty() && root.is_dir() {
        match preflight_workspace_occupancy(
            &state,
            &session_id,
            &root,
            strict_worktree_isolation_requested(),
        ) {
            Ok(WorkspacePreflightOutcome::Clear) => {}
            Ok(WorkspacePreflightOutcome::SharedPrimary {
                workspace,
                reason,
                occupants,
            }) => {
                let summary = format_workspace_occupants(&occupants, unix_time_ms());
                append_desktop_log(&format!(
                    "workspace occupancy preflight session={session_id} workspace={} mode=shared_primary occupants={summary}",
                    workspace.display()
                ));
                emit_task_workspace_occupancy(
                    &app,
                    &session_id,
                    &workspace,
                    "shared_primary",
                    "startup_preflight",
                    &reason,
                    &occupants,
                );
                preflight_occupancy_notified = true;
            }
            Err(blocked) => {
                append_desktop_log(&format!(
                    "workspace occupancy preflight blocked session={session_id} workspace={} message={}",
                    blocked.workspace.display(),
                    blocked.message
                ));
                emit_task_workspace_occupancy(
                    &app,
                    &session_id,
                    &blocked.workspace,
                    "blocked",
                    "startup_preflight",
                    &blocked.reason,
                    &blocked.occupants,
                );
                return Err(blocked.message);
            }
        }
    }
    let runtime = runtime_entrypoint(&app)?;
    let _ = app.emit("context-sidecar-status", &local_context_status());
    let resource_dir = app.path().resource_dir().ok();
    let mut command = runtime_command_for(
        &runtime,
        resource_dir.as_deref(),
        TASK_RUNTIME_SPAWN_MODE,
    );
    let session_store_file = local_app_data_dir().map(|app_data| {
        let safe_id: String = session_id
            .chars()
            .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' { ch } else { '_' })
            .take(80)
            .collect();
        windows_desktop_journal_path(&app_data, &format!("kernel-session-{safe_id}.json"))
    });
    if let Some(ref session_file) = session_store_file {
        command.env("DDA_KERNEL_SESSION_STORE", session_file.display().to_string());
    }
    command
        .arg(runtime)
        .arg("task")
        .arg("--prompt")
        .arg(prompt)
        .arg("--workspace")
        .arg(&root)
        .arg("--defer-workspace");
    if is_unbound_project {
        command.arg("--unbound-project");
    }
    let mut _images_file_guard = TempFileGuard(None);
    if !images.is_empty() {
        let safe_id: String = session_id
            .chars()
            .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' { ch } else { '_' })
            .take(80)
            .collect();
        let file_name = format!("task-images-{safe_id}-{}.json", unix_time_ms());
        let images_path = local_app_data_dir()
            .map(|app_data| windows_desktop_journal_path(&app_data, &file_name))
            .unwrap_or_else(|| std::env::temp_dir().join(&file_name));
        if let Some(parent) = images_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建图片临时目录: {error}"))?;
        }
        let serialized = serde_json::to_string(&serde_json::json!({ "images": images }))
            .map_err(|error| format!("序列化图片数据失败: {error}"))?;
        fs::write(&images_path, serialized)
            .map_err(|error| format!("写入图片临时文件失败: {error}"))?;
        command.arg("--images-file").arg(&images_path);
        _images_file_guard = TempFileGuard(Some(images_path));
    }
    let execution_mode = execution_mode.unwrap_or_else(|| "CONTROLLED".to_string());
    if execution_mode != "CONTROLLED" {
        return Err("EXECUTION_MODE_INVALID".to_string());
    }
    command.arg("--execution-mode").arg(&execution_mode);
    command.arg("--events").arg("stdout");
    command.arg("--session-id").arg(&session_id);
    if let Some(capabilities) = lease_capabilities {
        let value = join_runtime_values(&capabilities)?;
        if !value.is_empty() {
            command.arg("--lease-capabilities").arg(value);
        }
    }
    if let Some(commands) = lease_commands {
        let value = join_runtime_values(&commands)?;
        if !value.is_empty() {
            command.arg("--lease-commands").arg(value);
        }
    }
    if let Some(targets) = lease_network_targets {
        let value = serde_json::to_string(&targets)
            .map_err(|error| format!("NETWORK_TARGETS_INVALID: {error}"))?;
        if !value.is_empty() && value != "null" {
            command.arg("--network-targets").arg(value);
        }
    }
    if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
        command.arg("--model").arg(&model);
        command.arg("--executor-model").arg(&model);
    }
    if let Some(effort) = normalize_reasoning_effort(reasoning_effort, true)? {
        command.arg("--reasoning-effort").arg(&effort);
    }
    let has_thread_id = thread_id
        .as_ref()
        .is_some_and(|value| !value.trim().is_empty());
    if let Some(thread_id) = thread_id.filter(|value| !value.trim().is_empty()) {
        command.arg("--thread-id").arg(thread_id);
    }
    let effective_resume = resume == Some(true) || force_resume == Some(true);
    if effective_resume {
        if !has_thread_id {
            return Err("恢复任务必须指定 Thread".to_string());
        }
        command.arg("--resume");
    }
    if force_resume == Some(true) {
        command.arg("--force-resume");
    }
    if verification_only == Some(true) {
        if !effective_resume || !has_thread_id {
            return Err("仅重试验证必须基于可恢复 Thread".to_string());
        }
        command.arg("--verification-only");
    }
    if let Some(value) = max_tool_rounds {
        if value == 0 { return Err("工具轮数上限必须大于 0".to_string()); }
        command.arg("--max-tool-rounds").arg(value.to_string());
    }
    if let Some(value) = max_tokens {
        if !(256..=1_000_000).contains(&value) { return Err("Token 上限必须在 256 到 1000000 之间".to_string()); }
        command.arg("--max-tokens").arg(value.to_string());
    }
    if let Some(value) = max_cost {
        if !value.is_finite() || value < 0.0 { return Err("费用上限必须是非负数字".to_string()); }
        command.arg("--max-cost").arg(value.to_string());
    }
    let (mut child, spawn_instant) = {
        let _state_guard = state
            .runtime_state_lock
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        let mut slots = state
            .runtime_slots
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        if !slots.contains_key(&session_id) {
            return Err("Cordis runtime 已在启动前取消".to_string());
        }
        if slots.get(&session_id).is_some_and(|slot| slot.pid.is_some()) {
            return Err("该会话已有任务正在运行".to_string());
        }
        if slots.get(&session_id).is_some_and(|slot| slot.cancel_requested) {
            let removed = slots.remove(&session_id);
            drop(slots);
            drop(_state_guard);
            if let Some(removed) = removed {
                if let Some(handle) = removed.job_handle {
                    close_job_handle(handle);
                }
                release_task_worktree(removed.worktree);
            }
            return Err("Cordis runtime 已在启动前取消".to_string());
        }
        let Some(slot) = slots.get_mut(&session_id) else {
            return Err("Cordis runtime 已在启动前取消".to_string());
        };
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| {
                append_desktop_log(&format!("runtime spawn 失败: {error}"));
                format!("无法启动 Cordis runtime: {error}")
            })?;
        let pid = child.id();
        let job_handle = bind_session_keep_reaper(pid);
        let child_stdin = child.stdin.take();
        let started = unix_time_ms();
        let started_at = Instant::now();
        slot.pid = Some(pid);
        slot.stdin = child_stdin;
        slot.started_at_ms = Some(started);
        slot.last_heartbeat_at_ms = Some(started);
        slot.started_at = Some(started_at);
        slot.last_heartbeat_at = Some(started_at);
        slot.heartbeat_seen = false;
        slot.launching = false;
        slot.job_handle = job_handle;
        (child, started_at)
    };
    let pid = child.id();
    append_desktop_log(&format!("runtime task spawned session={session_id} pid={pid}"));
    let stderr = child.stderr.take();
    let stderr_state = state.clone();
    let stderr_session = session_id.clone();
    let stderr_pid = pid;
    let stderr_thread = std::thread::spawn(move || {
        let mut tail = BoundedLineTail::new(TASK_OUTPUT_TAIL_MAX_BYTES, TASK_OUTPUT_TAIL_MAX_LINES);
        let Some(stderr) = stderr else {
            return String::new();
        };
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    if process_heartbeat_line(&line) {
                        note_process_heartbeat(&stderr_state, &stderr_session, stderr_pid);
                    } else {
                        tail.push(&line);
                    }
                }
                Err(error) => {
                    tail.push(&format!("读取 Cordis runtime 错误输出失败: {error}\n"));
                    break;
                }
            }
        }
        tail.into_string()
    });
    let stdout = child.stdout.take();
    let (stdout_sender, stdout_receiver) = mpsc::channel::<Result<Option<String>, String>>();
    let stdout_thread = std::thread::spawn(move || {
        if let Some(stdout) = stdout {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        if stdout_sender.send(Ok(Some(line.clone()))).is_err() {
                            return;
                        }
                    }
                    Err(error) => {
                        let _ = stdout_sender
                            .send(Err(format!("读取 Cordis runtime 输出失败: {error}")));
                        return;
                    }
                }
            }
        }
        let _ = stdout_sender.send(Ok(None));
    });
    let mut stdout_output = BoundedTaskOutput::new();
    let mut stdout_error = None;
    let mut last_phase: Option<String> = None;
    let mut claimed_workspace: Option<PathBuf> = None;
    let mut terminal_seen_at: Option<Instant> = None;
    let mut last_watchdog_tick = spawn_instant;
    loop {
        let recv_result =
            stdout_receiver.recv_timeout(Duration::from_millis(RUNTIME_WATCHDOG_POLL_MS));
        let now = Instant::now();
        let poll_gap_ms = duration_ms(now.saturating_duration_since(last_watchdog_tick));
        last_watchdog_tick = now;
        if runtime_watchdog_poll_was_suspended(poll_gap_ms) {
            let suspended =
                Duration::from_millis(poll_gap_ms.saturating_sub(RUNTIME_WATCHDOG_POLL_MS));
            if extend_runtime_slot_after_suspend(
                &state,
                &session_id,
                pid,
                now,
                unix_time_ms(),
                suspended,
                &mut terminal_seen_at,
            ) {
                append_desktop_log(&format!(
                    "runtime 监督器检测到系统挂起或调度跳变 gap_ms={poll_gap_ms}，顺延心跳窗口 pid={pid}"
                ));
            }
        }
        match recv_result {
            Ok(Ok(Some(line))) => {
                if line.contains("workspace.claim_requested") {
                    if let Ok(event) = serde_json::from_str::<Value>(&line) {
                        if event["type"] == "runtime_event" && event["kind"] == "workspace.claim_requested" {
                            let prefer_primary = event["payload"]["preferPrimary"].as_bool().unwrap_or(false);
                            let read_only = event["payload"]["readOnly"].as_bool().unwrap_or(false);
                            // Resolve only the parent-owned launch directory, once per task slot.
                            let result = match &claimed_workspace {
                                Some(path) => Ok(WorkspaceClaimOutcome {
                                    path: path.clone(),
                                    shared_with_occupants: Vec::new(),
                                    shared_reason: None,
                                }),
                                None => prepare_project_workspace(
                                    &app,
                                    &state,
                                    &session_id,
                                    &root,
                                    is_unbound_project,
                                    prefer_primary,
                                    read_only,
                                    preflight_occupancy_notified,
                                ),
                            };
                            if let Ok(outcome) = &result {
                                claimed_workspace = Some(outcome.path.clone());
                                if !outcome.shared_with_occupants.is_empty() {
                                    preflight_occupancy_notified = true;
                                }
                            }
                            let worktree_json = if result.is_ok() {
                                task_worktree_info(&state, &session_id).map(|wt| serde_json::json!({
                                    "branch": wt.branch,
                                    "primary": wt.primary.display().to_string(),
                                    "baseCommit": wt.base_commit,
                                    "primaryDirtyCount": wt.primary_dirty_count,
                                }))
                            } else {
                                None
                            };
                            let reply = match &result {
                                Ok(outcome) => serde_json::json!({
                                    "type": "workspace.claim_result",
                                    "requestId": event["payload"]["requestId"],
                                    "path": &outcome.path,
                                    "worktree": worktree_json,
                                    "sharedWithOccupants": if outcome.shared_with_occupants.is_empty() {
                                        Value::Null
                                    } else {
                                        serde_json::json!(&outcome.shared_with_occupants)
                                    },
                                    "sharedReason": &outcome.shared_reason,
                                    "error": Value::Null,
                                }),
                                Err(error) => {
                                    if !error.occupants.is_empty() {
                                        emit_task_workspace_occupancy(
                                            &app,
                                            &session_id,
                                            &root,
                                            "blocked",
                                            "workspace_claim",
                                            &error.message,
                                            &error.occupants,
                                        );
                                    }
                                    serde_json::json!({
                                        "type": "workspace.claim_result",
                                        "requestId": event["payload"]["requestId"],
                                        "path": Value::Null,
                                        "worktree": Value::Null,
                                        "error": &error.message,
                                        "occupants": if error.occupants.is_empty() {
                                            Value::Null
                                        } else {
                                            serde_json::json!(&error.occupants)
                                        },
                                    })
                                }
                            };
                            if let Ok(mut slots) = state.runtime_slots.lock() {
                                if let Some(input) = slots.get_mut(&session_id)
                                    .filter(|slot| slot.pid == Some(pid)).and_then(|slot| slot.stdin.as_mut()) {
                                    let _ = writeln!(input, "{reply}").and_then(|_| input.flush());
                                }
                            }
                        }
                    }
                }
                handle_runtime_stdout_line(&app, &state, &session_id, pid, &line, &mut stdout_output);
                if let Some(phase) = runtime_line_phase(&line) {
                    last_phase = Some(phase);
                }
                if last_phase.as_deref().is_some_and(|phase| {
                    matches!(phase, "run.state_changed:SUCCEEDED" | "run.state_changed:FAILED" | "run.state_changed:CANCELLED")
                }) {
                    terminal_seen_at.get_or_insert_with(Instant::now);
                }
            }
            Ok(Ok(None)) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                append_desktop_log("runtime stdout closed");
                break;
            }
            Ok(Err(error)) => {
                append_desktop_log(&format!("runtime 输出读取失败: {error}"));
                stdout_error = Some(error);
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let (
                    slot_active,
                    heartbeat_seen,
                    started_at,
                    last_heartbeat_at,
                    process_heartbeat_seen,
                    last_process_heartbeat_at,
                ) = {
                    let Ok(slots) = state.runtime_slots.lock() else {
                        continue;
                    };
                    if let Some(slot) = slots.get(&session_id).filter(|s| s.pid == Some(pid)) {
                        (
                            true,
                            slot.heartbeat_seen,
                            slot.started_at,
                            slot.last_heartbeat_at,
                            slot.process_heartbeat_seen,
                            slot.last_process_heartbeat_at,
                        )
                    } else {
                        (false, false, None, None, false, None)
                    }
                };
                if !slot_active {
                    continue;
                }
                let stale = runtime_liveness_is_stale(
                    heartbeat_seen,
                    started_at,
                    last_heartbeat_at,
                    process_heartbeat_seen,
                    last_process_heartbeat_at,
                    now,
                );
                let terminal_for_ms = terminal_seen_at
                    .map(|seen| duration_ms(now.saturating_duration_since(seen)));
                if runtime_watchdog_should_stop(stale, terminal_for_ms) {
                    let exited = child.try_wait().map_or(false, |status| status.is_some());
                    let terminal_error = if exited {
                        terminal_stdout_error(&stdout_output.tail_text())
                    } else {
                        None
                    };
                    let message = match terminal_error {
                        Some(error) => {
                            append_desktop_log(&format!(
                                "runtime 已退出但输出管道未关闭，提取真实错误: {error}"
                            ));
                            error
                        }
                        None => {
                            let phase = last_phase.clone().unwrap_or_else(|| "未收到首个心跳".to_string());
                            if terminal_for_ms.is_some() {
                                append_desktop_log(&format!(
                                    "runtime 任务结束后心跳停止，监督器终止进程 pid={pid} phase={phase}"
                                ));
                                format!("Cordis runtime 在任务结束后没有退出，已由监督器终止（阶段: {phase}）")
                            } else {
                                let signal = if process_heartbeat_seen {
                                    "process-heartbeat"
                                } else {
                                    "stdout-only"
                                };
                                append_desktop_log(&format!(
                                    "runtime 心跳超时，监督器终止进程 pid={pid} phase={phase} signal={signal}"
                                ));
                                format!("Cordis runtime 心跳超时，已由监督器终止（阶段: {phase}）")
                            }
                        }
                    };
                    stdout_error = Some(message);
                    let mut watchdog_job: Option<usize> = None;
                    if let Ok(_state_guard) = state.runtime_state_lock.lock() {
                        if let Ok(mut slots) = state.runtime_slots.lock() {
                            if let Some(slot) = slots.get_mut(&session_id).filter(|s| s.pid == Some(pid)) {
                                watchdog_job = slot.job_handle.take();
                            }
                        }
                    }
                    let _ = reap_runtime_slot(pid, watchdog_job);
                    let _ = child.kill();
                    break;
                }
            }
        }
    }
    let status = child.wait().map_err(|error| {
        append_desktop_log(&format!("runtime 进程异常退出: {error}"));
        format!("Cordis runtime 进程异常退出: {error}")
    });
    match &status {
        Ok(value) => append_desktop_log(&format!("runtime child wait status={value:?}")),
        Err(error) => append_desktop_log(&format!("runtime child wait error={error}")),
    }
    let _ = stdout_thread.join();
    let stderr_text = stderr_thread.join().unwrap_or_default();
    if !stderr_text.trim().is_empty() {
        append_desktop_log(&format!("runtime stderr:\n{}", stderr_text.trim_end()));
    }
    let mut exit_job = None;
    let mut finished_worktree = None;
    if let Ok(_state_guard) = state.runtime_state_lock.lock() {
        if let Ok(mut slots) = state.runtime_slots.lock() {
            if slots.get(&session_id).is_some_and(|slot| slot.pid == Some(pid)) {
                if let Some(slot) = slots.remove(&session_id) {
                    exit_job = slot.job_handle;
                    finished_worktree = slot.worktree;
                }
            }
        }
    }
    if let Some(handle) = exit_job {
        close_job_handle(handle);
    }
    release_task_worktree(finished_worktree);
    if let Some(session_file) = session_store_file {
        let _ = fs::remove_file(&session_file);
        let _ = fs::remove_file(format!("{}.lock", session_file.display()));
    }
    if let Some(error) = stdout_error {
        append_desktop_log(&format!("runtime task stdout_error={error}"));
        return Err(error);
    }
    status?;
    append_desktop_log(&format!(
        "runtime task stdout bytes={} lines={}",
        stdout_output.total_bytes,
        stdout_output.total_lines
    ));
    let line = stdout_output
        .last_non_empty_line
        .as_deref()
        .ok_or_else(|| {
            format!(
                "Cordis runtime 没有返回结果{}",
                bounded_process_error(&stderr_text)
            )
        })?;
    let response = serde_json::from_str::<RuntimeTaskResponse>(line)
        .map_err(|error| format!("Cordis runtime 返回了无效结果: {error}"))?;
    append_desktop_log("runtime task parsed response");
    Ok(response)
}

/// Pure slot selection for approval routing. An explicit sessionId/runId is a
/// hard requirement — it must resolve to a live slot that recorded this exact
/// requestId, and any mismatch fails instead of falling back to a sibling's
/// approval. Targetless (legacy) routing only ever succeeds when the
/// requestId is recorded on exactly one live slot.
fn select_approval_slot<'a>(
    slots: &'a HashMap<String, RuntimeTaskSlot>,
    request_id: &str,
    session_id: Option<&str>,
    run_id: Option<&str>,
    is_live: impl Fn(&RuntimeTaskSlot) -> bool,
) -> Result<String, String> {
    let explicit_session = session_id.map(str::trim).filter(|value| !value.is_empty());
    let explicit_run = run_id.map(str::trim).filter(|value| !value.is_empty());
    let has_identity = |slot: &RuntimeTaskSlot| {
        explicit_session.map(|sid| sid == slot.session_id).unwrap_or(true)
            && explicit_run
                .map(|rid| slot.run_id.as_deref() == Some(rid))
                .unwrap_or(true)
    };
    if explicit_session.is_some() || explicit_run.is_some() {
        let slot = slots
            .values()
            .find(|slot| is_live(slot) && has_identity(slot))
            .ok_or_else(|| "审批目标会话不存在或已结束".to_string())?;
        if !slot.approval_request_ids.contains(request_id) {
            return Err("审批请求不属于目标任务".to_string());
        }
        return Ok(slot.session_id.clone());
    }
    let owners: Vec<&RuntimeTaskSlot> = slots
        .values()
        .filter(|slot| is_live(slot) && slot.approval_request_ids.contains(request_id))
        .collect();
    match owners.as_slice() {
        [slot] => Ok(slot.session_id.clone()),
        [] => Err("当前没有等待审批的运行时任务".to_string()),
        _ => Err("审批目标不唯一，请指定任务会话".to_string()),
    }
}

/// A clarification answer belongs to the slot that emitted that request.
/// It never falls through to a sibling task.
fn select_clarification_slot<'a>(
    slots: &'a HashMap<String, RuntimeTaskSlot>,
    request_id: &str,
    session_id: Option<&str>,
    run_id: Option<&str>,
    is_live: impl Fn(&RuntimeTaskSlot) -> bool,
) -> Result<String, String> {
    let explicit_session = session_id.map(str::trim).filter(|value| !value.is_empty());
    let explicit_run = run_id.map(str::trim).filter(|value| !value.is_empty());
    let has_identity = |slot: &RuntimeTaskSlot| {
        explicit_session.map(|sid| sid == slot.session_id).unwrap_or(true)
            && explicit_run
                .map(|rid| slot.run_id.as_deref() == Some(rid))
                .unwrap_or(true)
    };
    if explicit_session.is_some() || explicit_run.is_some() {
        let slot = slots
            .values()
            .find(|slot| is_live(slot) && has_identity(slot))
            .ok_or_else(|| "补充说明目标会话不存在或已结束".to_string())?;
        if !slot.clarification_request_ids.contains(request_id) {
            return Err("补充说明请求不属于目标任务".to_string());
        }
        return Ok(slot.session_id.clone());
    }
    let owners: Vec<&RuntimeTaskSlot> = slots
        .values()
        .filter(|slot| is_live(slot) && slot.clarification_request_ids.contains(request_id))
        .collect();
    match owners.as_slice() {
        [slot] => Ok(slot.session_id.clone()),
        [] => Err("当前没有等待补充说明的运行时任务".to_string()),
        _ => Err("补充说明目标不唯一，请指定任务会话".to_string()),
    }
}

/// Pure slot selection for cancellation. Explicit ids must resolve to a real
/// slot or the cancel is a no-op (`None`) — never a sibling fallback. Only a
/// targetless call keeps the legacy "most recent slot" behavior.
fn select_cancel_slot(
    slots: &HashMap<String, RuntimeTaskSlot>,
    session_id: Option<&str>,
    run_id: Option<&str>,
) -> Option<String> {
    let explicit_session = session_id.map(str::trim).filter(|value| !value.is_empty());
    let explicit_run = run_id.map(str::trim).filter(|value| !value.is_empty());
    if explicit_session.is_some() || explicit_run.is_some() {
        return slots
            .values()
            .find(|slot| {
                explicit_session.map(|sid| sid == slot.session_id).unwrap_or(true)
                    && explicit_run
                        .map(|rid| slot.run_id.as_deref() == Some(rid))
                        .unwrap_or(true)
            })
            .map(|slot| slot.session_id.clone());
    }
    slots
        .values()
        .max_by_key(|slot| slot.order)
        .map(|slot| slot.session_id.clone())
}

#[tauri::command]
fn resolve_runtime_approval(
    state: State<'_, AppState>,
    request_id: String,
    approved: bool,
    always_allow: Option<bool>,
    allow_for_task: Option<bool>,
    displayed_digest: String,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<(), String> {
    if request_id.trim().is_empty() || displayed_digest.trim().is_empty() {
        return Err("审批回执缺少 requestId 或展示摘要".to_string());
    }
    let _state_guard = state
        .runtime_state_lock
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let mut slots = state
        .runtime_slots
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let target_key = select_approval_slot(
        &slots,
        &request_id,
        session_id.as_deref(),
        run_id.as_deref(),
        |slot| slot.stdin.is_some(),
    )?;
    let Some(stdin) = slots
        .get_mut(&target_key)
        .and_then(|slot| slot.stdin.as_mut())
    else {
        return Err("当前没有等待审批的运行时任务".to_string());
    };
    let payload = serde_json::json!({
        "type": "approval_response",
        "requestId": request_id,
        "approved": approved,
        "alwaysAllow": always_allow.unwrap_or(false),
        "allowForTask": allow_for_task.unwrap_or(false),
        "displayedDigest": displayed_digest
    });
    use std::io::Write;
    writeln!(stdin, "{}", payload).map_err(|error| format!("审批回执发送失败: {error}"))?;
    stdin
        .flush()
        .map_err(|error| format!("审批回执刷新失败: {error}"))
}

fn valid_clarification_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

fn valid_clarification_answer(value: &str) -> bool {
    let count = value.chars().count();
    (1..=4000).contains(&count)
        && !value
            .chars()
            .any(|character| character == '\u{0}' || (character.is_control() && !matches!(character, '\n' | '\r' | '\t')))
}

#[tauri::command]
fn resolve_runtime_clarification(
    state: State<'_, AppState>,
    request_id: String,
    answer: String,
    selected_option_id: Option<String>,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<(), String> {
    let answer = answer.trim();
    if !valid_clarification_request_id(request_id.trim()) || !valid_clarification_answer(&answer) {
        return Err("补充说明回执无效".to_string());
    }
    if let Some(option_id) = selected_option_id.as_deref() {
        if !matches!(option_id, "option-1" | "option-2" | "option-3" | "option-4") {
            return Err("补充说明选项无效".to_string());
        }
    }
    let _state_guard = state
        .runtime_state_lock
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let mut slots = state
        .runtime_slots
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let target_key = select_clarification_slot(
        &slots,
        request_id.trim(),
        session_id.as_deref(),
        run_id.as_deref(),
        |slot| slot.stdin.is_some(),
    )?;
    let Some(stdin) = slots
        .get_mut(&target_key)
        .and_then(|slot| slot.stdin.as_mut())
    else {
        return Err("当前没有等待补充说明的运行时任务".to_string());
    };
    let mut payload = serde_json::json!({
        "type": "clarification_response",
        "requestId": request_id.trim(),
        "answer": answer,
    });
    if let Some(option_id) = selected_option_id.as_deref() {
        payload["selectedOptionId"] = serde_json::Value::String(option_id.to_string());
    }
    use std::io::Write;
    writeln!(stdin, "{payload}").map_err(|error| format!("补充说明回执发送失败: {error}"))?;
    stdin
        .flush()
        .map_err(|error| format!("补充说明回执刷新失败: {error}"))
}

fn select_steering_slot<'a>(
    slots: &'a HashMap<String, RuntimeTaskSlot>,
    session_id: Option<&str>,
    run_id: Option<&str>,
    is_live: impl Fn(&RuntimeTaskSlot) -> bool,
) -> Result<String, String> {
    let explicit_session = session_id.map(str::trim).filter(|value| !value.is_empty());
    let explicit_run = run_id.map(str::trim).filter(|value| !value.is_empty());
    if explicit_session.is_some() || explicit_run.is_some() {
        let slot = slots
            .values()
            .find(|slot| {
                is_live(slot)
                    && explicit_session.map(|sid| sid == slot.session_id).unwrap_or(true)
                    && explicit_run
                        .map(|rid| slot.run_id.as_deref() == Some(rid))
                        .unwrap_or(true)
            })
            .ok_or_else(|| "插队目标会话不存在或已结束".to_string())?;
        return Ok(slot.session_id.clone());
    }
    let live: Vec<&RuntimeTaskSlot> = slots.values().filter(|slot| is_live(slot)).collect();
    match live.as_slice() {
        [slot] => Ok(slot.session_id.clone()),
        [] => Err("当前没有运行中的任务可插队".to_string()),
        _ => Err("插队目标不唯一，请指定任务会话".to_string()),
    }
}

fn valid_steering_text(value: &str) -> bool {
    valid_clarification_answer(value)
}

#[tauri::command]
fn steer_runtime_task(
    state: State<'_, AppState>,
    text: String,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<(), String> {
    let text = text.trim();
    if !valid_steering_text(text) {
        return Err("插队指令无效（需为 1–4000 字有效文本）".to_string());
    }
    let _state_guard = state
        .runtime_state_lock
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let mut slots = state
        .runtime_slots
        .lock()
        .map_err(|_| "运行时状态不可用".to_string())?;
    let target_key = select_steering_slot(
        &slots,
        session_id.as_deref(),
        run_id.as_deref(),
        |slot| slot.stdin.is_some() && !slot.cancel_requested,
    )?;
    let Some(stdin) = slots
        .get_mut(&target_key)
        .and_then(|slot| slot.stdin.as_mut())
    else {
        return Err("当前没有运行中的任务可插队".to_string());
    };
    let payload = serde_json::json!({
        "type": "user_steering",
        "text": text,
    });
    use std::io::Write;
    writeln!(stdin, "{payload}").map_err(|error| format!("插队指令发送失败: {error}"))?;
    stdin
        .flush()
        .map_err(|error| format!("插队指令刷新失败: {error}"))
}

fn join_runtime_values(values: &[String]) -> Result<String, String> {
    if values.len() > 32 {
        return Err("执行审批项过多".to_string());
    }
    if values.iter().any(|value| {
        value.is_empty()
            || value.len() > 256
            || value.contains(',')
            || value.chars().any(|character| character.is_control())
    }) {
        return Err("执行审批项无效".to_string());
    }
    Ok(values.join(","))
}

#[tauri::command]
fn cancel_model_task(
    state: State<'_, AppState>,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<RuntimeCancellation, String> {
    cancel_runtime_slot(state.inner(), session_id.as_deref(), run_id.as_deref())
}

/// Kill the targeted runtime process tree and clear its host bookkeeping while
/// leaving any other parallel task processes running undisturbed.
fn cancel_runtime_slot(
    state: &AppState,
    session_id: Option<&str>,
    run_id: Option<&str>,
) -> Result<RuntimeCancellation, String> {
    append_desktop_log("cancel_runtime_process invoked");
    let target = {
        let _state_guard = state
            .runtime_state_lock
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        let mut slots = state
            .runtime_slots
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        let key = select_cancel_slot(&slots, session_id, run_id);
        let Some(key) = key else {
            return Ok(RuntimeCancellation { cancelled: false });
        };
        if slots
            .get(&key)
            .is_some_and(|slot| slot.pid.is_none() && slot.launching)
        {
            if let Some(slot) = slots.get_mut(&key) {
                slot.cancel_requested = true;
            }
            append_desktop_log(&format!(
                "cancel_runtime_process: reserved launch before spawn session={key}"
            ));
            return Ok(RuntimeCancellation { cancelled: true });
        }
        slots.remove(&key)
    };
    let Some(mut removed) = target else {
        return Ok(RuntimeCancellation { cancelled: false });
    };
    drop(removed.stdin.take());
    let Some(pid) = removed.pid else {
        if let Some(handle) = removed.job_handle {
            close_job_handle(handle);
        }
        return Ok(RuntimeCancellation { cancelled: false });
    };
    let job_handle = removed.job_handle.take();
    append_desktop_log(&format!(
        "cancel_runtime_process: killing session={} pid={pid}",
        removed.session_id
    ));

    match reap_runtime_slot(pid, job_handle) {
        Ok(true) => {
            release_task_worktree(removed.worktree.take());
            Ok(RuntimeCancellation { cancelled: true })
        }
        Ok(false) => {
            if let Ok(_state_guard) = state.runtime_state_lock.lock() {
                if let Ok(mut slots) = state.runtime_slots.lock() {
                    slots.entry(removed.session_id.clone()).or_insert(removed);
                }
            }
            Err("Cordis runtime 取消失败".to_string())
        }
        Err(error) => {
            if let Ok(_state_guard) = state.runtime_state_lock.lock() {
                if let Ok(mut slots) = state.runtime_slots.lock() {
                    slots.entry(removed.session_id.clone()).or_insert(removed);
                }
            }
            Err(format!("无法取消 Cordis runtime: {error}"))
        }
    }
}

fn cancel_all_runtime_processes(state: &AppState) -> Result<RuntimeCancellation, String> {
    let removed_list = {
        let _state_guard = state
            .runtime_state_lock
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        let mut slots = state
            .runtime_slots
            .lock()
            .map_err(|_| "运行时状态不可用".to_string())?;
        let mut to_reap = Vec::new();
        let keys: Vec<String> = slots.keys().cloned().collect();
        for key in keys {
            if slots
                .get(&key)
                .is_some_and(|slot| slot.pid.is_none() && slot.launching)
            {
                if let Some(slot) = slots.get_mut(&key) {
                    slot.cancel_requested = true;
                }
            } else if let Some(slot) = slots.remove(&key) {
                to_reap.push(slot);
            }
        }
        to_reap
    };
    let mut cancelled_any = false;
    for mut slot in removed_list {
        drop(slot.stdin.take());
        if let Some(pid) = slot.pid {
            if reap_runtime_slot(pid, slot.job_handle.take()).unwrap_or(false) {
                cancelled_any = true;
                release_task_worktree(slot.worktree.take());
            }
        } else if let Some(handle) = slot.job_handle.take() {
            close_job_handle(handle);
            release_task_worktree(slot.worktree.take());
        }
    }
    Ok(RuntimeCancellation {
        cancelled: cancelled_any,
    })
}

fn runtime_override_path() -> Option<PathBuf> {
    local_app_data_dir().map(|root| root.join("hmCodex").join("runtime-override.json"))
}

fn load_runtime_override_entrypoint() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let path = runtime_override_path()?;
    let raw = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let entry = value.get("entrypoint").and_then(Value::as_str)?.trim();
    if entry.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(entry);
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

fn runtime_entrypoint_with_mode(app: &AppHandle) -> Result<(PathBuf, &'static str), String> {
    let resolve_entry = |candidate: PathBuf| {
        let resolved = normalize_existing_file(candidate);
        append_desktop_log(&(String::from("runtime entrypoint=") + &resolved.display().to_string()));
        resolved
    };
    if let Ok(path) = std::env::var("DDA_RUNTIME_ENTRY") {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return Ok((resolve_entry(candidate), "env"));
        }
        return Err("DDA_RUNTIME_ENTRY 不是有效文件".to_string());
    }
    if let Some(override_entry) = load_runtime_override_entrypoint() {
        return Ok((resolve_entry(override_entry), "override"));
    }
    let current = std::env::current_dir().map_err(|error| format!("无法读取当前目录: {error}"))?;
    let mut candidates = Vec::with_capacity(8);
    if cfg!(debug_assertions) {
        if let Ok(executable) = std::env::current_exe() {
            for ancestor in executable.ancestors().skip(1) {
                let candidate = ancestor.join("runtime/src/index.mjs");
                if ancestor.join("desktop/src-tauri/Cargo.toml").is_file() && candidate.is_file() {
                    return Ok((resolve_entry(candidate), "workspace"));
                }
            }
        }
        candidates.push((current.join("runtime/src/index.mjs"), "workspace"));
        if let Ok(executable) = std::env::current_exe() {
            if let Some(parent) = executable.parent() {
                candidates.extend([
                    (parent.join("runtime/src/index.mjs"), "bundled"),
                    (parent.join("_up_/_up_/runtime/src/index.mjs"), "bundled"),
                    (parent.join("../../../../runtime/src/index.mjs"), "workspace"),
                ]);
            }
        }
        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push((resource_dir.join("runtime/src/index.mjs"), "bundled"));
        }
    } else {
        if let Ok(executable) = std::env::current_exe() {
            if let Some(parent) = executable.parent() {
                candidates.extend([
                    (parent.join("runtime/src/index.mjs"), "bundled"),
                    (parent.join("_up_/_up_/runtime/src/index.mjs"), "bundled"),
                ]);
            }
        }
        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push((resource_dir.join("runtime/src/index.mjs"), "bundled"));
        }
        candidates.push((current.join("runtime/src/index.mjs"), "workspace"));
        if let Ok(executable) = std::env::current_exe() {
            if let Some(parent) = executable.parent() {
                candidates.push((parent.join("../../../../runtime/src/index.mjs"), "workspace"));
            }
        }
    }
    candidates.extend([
        (current.join("../runtime/src/index.mjs"), "workspace"),
        (current.join("../../runtime/src/index.mjs"), "workspace"),
        (current.join("../../../runtime/src/index.mjs"), "workspace"),
    ]);
    candidates
        .into_iter()
        .find(|(candidate, _)| candidate.is_file())
        .map(|(candidate, mode)| (resolve_entry(candidate), mode))
        .ok_or_else(|| "找不到 runtime/src/index.mjs，请设置 DDA_RUNTIME_ENTRY".to_string())
}

fn runtime_entrypoint(app: &AppHandle) -> Result<PathBuf, String> {
    runtime_entrypoint_with_mode(app).map(|(path, _)| path)
}

#[tauri::command]
fn get_runtime_info(app: AppHandle) -> Result<Value, String> {
    let (entrypoint, mode) = runtime_entrypoint_with_mode(&app)?;
    let override_path = load_runtime_override_entrypoint().map(|p| p.display().to_string());
    Ok(serde_json::json!({
        "ok": true,
        "entrypoint": entrypoint.display().to_string(),
        "mode": mode,
        "overridePath": override_path
    }))
}

#[tauri::command]
fn set_runtime_override(app: AppHandle, path: Option<String>) -> Result<Value, String> {
    if !cfg!(debug_assertions) {
        return Err("正式构建禁用开发期 Runtime 覆盖".to_string());
    }
    let Some(override_file) = runtime_override_path() else {
        return Err("无法解析 LOCALAPPDATA 目录".to_string());
    };
    let trimmed = path.as_deref().map(str::trim).filter(|value| !value.is_empty());
    if let Some(raw_target) = trimmed {
        let raw_path = PathBuf::from(raw_target);
        let candidate = if raw_path.is_dir() {
            raw_path.join("runtime").join("src").join("index.mjs")
        } else {
            raw_path
        };
        if !candidate.is_file() || candidate.file_name().and_then(|n| n.to_str()) != Some("index.mjs") {
            return Err("开发期 Runtime 路径必须是有效的 runtime/src/index.mjs 文件或其所在仓库根目录".to_string());
        }
        if let Some(parent) = override_file.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建配置目录失败: {error}"))?;
        }
        let resolved = normalize_existing_file(candidate);
        let payload = serde_json::to_string_pretty(&serde_json::json!({
            "entrypoint": resolved.display().to_string()
        }))
        .map_err(|error| format!("序列化 runtime override 失败: {error}"))?;
        fs::write(&override_file, payload).map_err(|error| format!("写入 runtime-override.json 失败: {error}"))?;
    } else if override_file.is_file() {
        fs::remove_file(&override_file).map_err(|error| format!("清除 runtime-override.json 失败: {error}"))?;
    }
    get_runtime_info(app)
}

fn normalize_existing_file(candidate: PathBuf) -> PathBuf {
    let resolved = if candidate.is_file() {
        candidate
    } else {
        candidate.canonicalize().unwrap_or(candidate)
    };
    prefer_mapped_path(resolved)
}

fn normalize_existing_dir(candidate: PathBuf) -> Result<PathBuf, std::io::Error> {
    let resolved = candidate.canonicalize()?;
    Ok(prefer_mapped_path(resolved))
}

fn prefer_mapped_path(candidate: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some((candidate_root, suffix)) = unc_root_and_suffix(&candidate) {
            for drive in mapped_drive_letters() {
                let drive_root = PathBuf::from(format!("{drive}:\\"));
                let Ok(resolved_drive_root) = drive_root.canonicalize() else {
                    continue;
                };
                let Some((resolved_root, _)) = unc_root_and_suffix(&resolved_drive_root) else {
                    continue;
                };
                if normalize_windows_path(&resolved_root) == normalize_windows_path(&candidate_root) {
                    let tail = if suffix.is_empty() {
                        "\\".to_string()
                    } else {
                        suffix
                    };
                    return PathBuf::from(format!("{drive}:{tail}"));
                }
            }
        }
        return strip_windows_verbatim_prefix(&candidate);
    }
    #[cfg(not(windows))]
    candidate
}

#[cfg(windows)]
fn mapped_drive_letters() -> Vec<char> {
    static CACHE: OnceLock<Vec<char>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let Ok(output) = Command::new("net.exe")
                .creation_flags(CREATE_NO_WINDOW)
                .arg("use")
                .output()
            else {
                return Vec::new();
            };
            let text = String::from_utf8_lossy(&output.stdout);
            let mut drives = Vec::new();
            for token in text.split_whitespace() {
                let bytes = token.as_bytes();
                if bytes.len() == 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
                    let drive = (bytes[0] as char).to_ascii_uppercase();
                    if !drives.contains(&drive) {
                        drives.push(drive);
                    }
                }
            }
            drives
        })
        .clone()
}

#[cfg(windows)]
fn normalize_windows_path(value: &str) -> String {
    value
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

#[cfg(windows)]
fn unc_root_and_suffix(path: &Path) -> Option<(String, String)> {
    let raw = path.to_string_lossy().replace('/', "\\");
    if raw.starts_with(r"\\?\") && !raw.starts_with(r"\\?\UNC\") {
        return None;
    }
    let without_device_prefix = raw
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .unwrap_or(raw);
    let rest = without_device_prefix.strip_prefix(r"\\")?;
    let mut parts = rest.splitn(3, '\\');
    let server = parts.next()?;
    let share = parts.next()?;
    if server.is_empty() || share.is_empty() {
        return None;
    }
    let root = format!(r"\\{server}\{share}");
    let suffix = parts
        .next()
        .filter(|value| !value.is_empty())
        .map(|value| format!(r"\{value}"))
        .unwrap_or_default();
    Some((root, suffix))
}

const CELLS_ENV_KEYS: [&str; 3] = [
    "DDA_KERNEL_CODE_CELLS",
    "DDA_KERNEL_WINDOWS_UNSANDBOXED",
    "DDA_KERNEL_WINDOWS_DESKTOP_CELLS",
];
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DesktopSpawnMode {
    /// Fresh Node process. Must not inject resident or cells flags.
    PerInvoke,
    /// The desktop task child. Sets `DDA_RESIDENT_KERNEL` and, when the
    /// experimental toggle is on, the three cells variables. Not a second daemon.
    SessionKeep,
}

/// Production task spawn. Health, dashboard, and history stay `PerInvoke`.
const TASK_RUNTIME_SPAWN_MODE: DesktopSpawnMode = DesktopSpawnMode::SessionKeep;

#[derive(Clone, Debug, PartialEq, Eq)]
struct DesktopSpawnEnvPlan {
    set: Vec<(String, String)>,
    remove: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProcessReapPlan {
    JobKillOnClose,
    TaskkillTree,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSettings {
    #[serde(default)]
    experimental_code_cells: bool,
}

fn local_app_data_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn desktop_settings_path_in(local_app_data: &Path) -> PathBuf {
    local_app_data.join("hmCodex").join("desktop-settings.json")
}

fn windows_desktop_journal_path(local_app_data: &Path, file_name: &str) -> PathBuf {
    local_app_data
        .join("hmCodex")
        .join("journal")
        .join("windows-desktop")
        .join(file_name)
}

fn load_desktop_settings_from(path: &Path) -> Result<DesktopSettings, String> {
    if !path.is_file() {
        return Ok(DesktopSettings {
            experimental_code_cells: false,
        });
    }
    let content = fs::read_to_string(path)
        .map_err(|error| format!("读取桌面设置失败: {error}"))?;
    let value: Value = serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|error| format!("桌面设置不是有效 JSON: {error}"))?;
    let experimental_code_cells = value
        .get("experimentalCodeCells")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(DesktopSettings {
        experimental_code_cells,
    })
}

fn load_desktop_settings() -> Result<DesktopSettings, String> {
    let Some(root) = local_app_data_dir() else {
        return Ok(DesktopSettings {
            experimental_code_cells: false,
        });
    };
    load_desktop_settings_from(&desktop_settings_path_in(&root))
}

static DESKTOP_SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn persist_desktop_settings_at(path: &Path, settings: &DesktopSettings) -> Result<(), String> {
    let _guard = DESKTOP_SETTINGS_LOCK
        .lock()
        .map_err(|_| "桌面设置锁不可用".to_string())?;
    let parent = path
        .parent()
        .ok_or_else(|| "桌面设置路径无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("创建桌面设置目录失败: {error}"))?;
    let mut document = if path.is_file() {
        let content = fs::read_to_string(path)
            .map_err(|error| format!("读取桌面设置失败: {error}"))?;
        serde_json::from_str::<Value>(content.trim_start_matches('\u{feff}')).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };
    let object = document
        .as_object_mut()
        .ok_or_else(|| "桌面设置不是 JSON 对象".to_string())?;
    object.insert(
        "experimentalCodeCells".to_string(),
        Value::Bool(settings.experimental_code_cells),
    );
    let body = serde_json::to_vec_pretty(&document)
        .map_err(|error| format!("序列化桌面设置失败: {error}"))?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("创建桌面设置临时文件失败: {error}"))?;
    tmp.write_all(&body)
        .map_err(|error| format!("写入桌面设置失败: {error}"))?;
    tmp.flush()
        .map_err(|error| format!("刷新桌面设置失败: {error}"))?;
    tmp.as_file()
        .sync_all()
        .map_err(|error| format!("同步桌面设置失败: {error}"))?;
    tmp.persist(path)
        .map_err(|error| format!("保存桌面设置失败: {}", error.error))?;
    Ok(())
}

fn persist_desktop_settings(settings: &DesktopSettings) -> Result<(), String> {
    let root = local_app_data_dir().ok_or_else(|| "LOCALAPPDATA 不可用，无法保存桌面设置".to_string())?;
    persist_desktop_settings_at(&desktop_settings_path_in(&root), settings)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSettingsResponse {
    experimental_code_cells: bool,
    settings_path: String,
}

fn desktop_settings_response(settings: &DesktopSettings) -> DesktopSettingsResponse {
    DesktopSettingsResponse {
        experimental_code_cells: settings.experimental_code_cells,
        settings_path: local_app_data_dir()
            .map(|root| desktop_settings_path_in(&root).display().to_string())
            .unwrap_or_default(),
    }
}

#[tauri::command]
fn desktop_settings() -> Result<DesktopSettingsResponse, String> {
    Ok(desktop_settings_response(&load_desktop_settings()?))
}

#[tauri::command]
fn save_desktop_settings(experimental_code_cells: bool) -> Result<DesktopSettingsResponse, String> {
    let settings = DesktopSettings {
        experimental_code_cells,
    };
    persist_desktop_settings(&settings)?;
    Ok(desktop_settings_response(&settings))
}

/// Env ownership for every desktop runtime spawn.
///
/// Cells flags are injected only when the experimental toggle is on AND this
/// spawn is the session-keep path. Turning the toggle off removes only those
/// three variables. `DDA_PLATFORM` is always set and never removed.
/// `DDA_RESIDENT_KERNEL` is set only on the session-keep path.
fn plan_desktop_spawn_env(
    _experimental_code_cells: bool,
    _mode: DesktopSpawnMode,
    _local_app_data: Option<&Path>,
) -> DesktopSpawnEnvPlan {
    let set = vec![("DDA_PLATFORM".to_string(), "windows-desktop".to_string())];
    let mut remove = vec![
        "DDA_KERNEL_SANDBOX".to_string(),
        "DDA_RESIDENT_KERNEL".to_string(),
        "DDA_KERNEL_EFFECT_JOURNAL".to_string(),
        "DDA_KERNEL_SESSION_STORE".to_string(),
    ];
    for key in CELLS_ENV_KEYS {
        remove.push(key.to_string());
    }
    DesktopSpawnEnvPlan { set, remove }
}

fn apply_desktop_spawn_env(command: &mut Command, plan: &DesktopSpawnEnvPlan) {
    for key in &plan.remove {
        command.env_remove(key);
    }
    for (key, value) in &plan.set {
        command.env(key, value);
    }
}

/// Node 24 is not vendored. 鹏飞 deferred frozen §8: use `resource_dir/node/node.exe`
/// when that file is already present, otherwise PATH `node`, unless `DDA_NODE` is set.
/// Cells still return `NODE_TOO_OLD` when the actual major is below 24.
fn resolve_node_program(dda_node: Option<&std::ffi::OsStr>, resource_dir: Option<&Path>) -> std::ffi::OsString {
    if let Some(override_node) = dda_node {
        if !override_node.is_empty() {
            return override_node.to_os_string();
        }
    }
    if let Some(dir) = resource_dir {
        let bundled = dir.join("node").join("node.exe");
        if bundled.is_file() {
            return bundled.into_os_string();
        }
    }
    std::ffi::OsString::from("node")
}

fn runtime_creation_flags(mode: DesktopSpawnMode) -> u32 {
    #[cfg(windows)]
    {
        match mode {
            DesktopSpawnMode::PerInvoke => CREATE_NO_WINDOW,
            DesktopSpawnMode::SessionKeep => CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = mode;
        0
    }
}

fn process_reap_plan(job_assigned: bool) -> ProcessReapPlan {
    if job_assigned {
        ProcessReapPlan::JobKillOnClose
    } else {
        ProcessReapPlan::TaskkillTree
    }
}

fn close_job_handle(handle: usize) -> bool {
    #[cfg(windows)]
    {
        windows_job::close_raw(handle)
    }
    #[cfg(not(windows))]
    {
        let _ = handle;
        false
    }
}

/// Assign a session-keep child to its own dedicated kill-on-close job handle so
/// stopping one task never terminates sibling parallel tasks.
fn bind_session_keep_reaper(pid: u32) -> Option<usize> {
    let handle = assign_kill_on_job_close_handle(pid, TASK_RUNTIME_SPAWN_MODE);
    if handle.is_some() {
        append_desktop_log(&format!("session-keep job assigned pid={pid}"));
    } else {
        append_desktop_log(&format!(
            "session-keep job not assigned pid={pid}; reap falls back to taskkill /T"
        ));
    }
    handle
}

fn assign_kill_on_job_close_handle(pid: u32, mode: DesktopSpawnMode) -> Option<usize> {
    if mode != DesktopSpawnMode::SessionKeep || pid == 0 {
        return None;
    }
    #[cfg(windows)]
    {
        windows_job::create_and_assign(pid)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(test)]
fn try_assign_kill_on_job_close(pid: u32, mode: DesktopSpawnMode) -> bool {
    if let Some(handle) = assign_kill_on_job_close_handle(pid, mode) {
        close_job_handle(handle);
        true
    } else {
        false
    }
}

fn taskkill_tree(pid: u32) -> std::io::Result<std::process::ExitStatus> {
    #[cfg(windows)]
    {
        Command::new("taskkill")
            .args(["/PID", pid.to_string().as_str(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
    }
    #[cfg(not(windows))]
    {
        Command::new("kill")
            .args(["-TERM", pid.to_string().as_str()])
            .status()
    }
}

/// Job-object close is the reap when a per-slot session-keep job was assigned.
/// Create failure, or no stored job, falls back to `taskkill /T`.
fn reap_runtime_slot(pid: u32, job_handle: Option<usize>) -> std::io::Result<bool> {
    let job_assigned = job_handle.is_some();
    if process_reap_plan(job_assigned) == ProcessReapPlan::JobKillOnClose {
        if let Some(handle) = job_handle {
            if close_job_handle(handle) {
                return Ok(true);
            }
        }
    }
    taskkill_tree(pid).map(|status| status.success())
}

#[cfg(windows)]
mod windows_job {
    use std::ffi::c_void;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    const SESSION_KEEP_JOB_LIMIT_FLAGS: u32 = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_TERMINATE: u32 = 0x0001;

    #[repr(C)]
    struct BasicLimit {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        #[cfg(target_pointer_width = "64")]
        _pad0: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        #[cfg(target_pointer_width = "64")]
        _pad1: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct ExtendedLimit {
        basic: BasicLimit,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    extern "system" {
        fn CreateJobObjectW(attrs: *mut c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            class: u32,
            info: *const c_void,
            len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn CloseHandle(handle: *mut c_void) -> i32;
        #[cfg(test)]
        fn QueryInformationJobObject(
            job: *mut c_void,
            class: u32,
            info: *mut c_void,
            len: u32,
            ret_len: *mut u32,
        ) -> i32;
    }

    pub fn close_raw(handle: usize) -> bool {
        if handle == 0 {
            return false;
        }
        unsafe { CloseHandle(handle as *mut c_void) != 0 }
    }

    #[cfg(test)]
    pub fn query_limit_flags(handle: usize) -> Option<u32> {
        if handle == 0 {
            return None;
        }
        unsafe {
            let mut info: ExtendedLimit = std::mem::zeroed();
            let ok = QueryInformationJobObject(
                handle as *mut c_void,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &mut info as *mut ExtendedLimit as *mut c_void,
                std::mem::size_of::<ExtendedLimit>() as u32,
                std::ptr::null_mut(),
            );
            (ok != 0).then_some(info.basic.limit_flags)
        }
    }

    #[cfg(test)]
    pub fn configured_limit_flags() -> u32 {
        SESSION_KEEP_JOB_LIMIT_FLAGS
    }

    pub fn create_kill_on_close_job() -> Option<usize> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: ExtendedLimit = std::mem::zeroed();
            info.basic.limit_flags = SESSION_KEEP_JOB_LIMIT_FLAGS;
            let configured = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &info as *const ExtendedLimit as *const c_void,
                std::mem::size_of::<ExtendedLimit>() as u32,
            );
            if configured == 0 {
                CloseHandle(job);
                return None;
            }
            Some(job as usize)
        }
    }

    pub fn assign_pid(job: usize, pid: u32) -> bool {
        if job == 0 {
            return false;
        }
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return false;
            }
            let assigned = AssignProcessToJobObject(job as *mut c_void, process);
            CloseHandle(process);
            assigned != 0
        }
    }

    pub fn create_and_assign(pid: u32) -> Option<usize> {
        let job = create_kill_on_close_job()?;
        if !assign_pid(job, pid) {
            close_raw(job);
            return None;
        }
        Some(job)
    }
}

/// Short-lived queries (health, dashboard, history). Fresh health therefore
/// stops at `NODE_TOO_OLD` or `DESKTOP_SESSION_KEEP_REQUIRED`. The task child
/// uses `TASK_RUNTIME_SPAWN_MODE`.
fn runtime_command(runtime: &Path, resource_dir: Option<&Path>) -> Command {
    runtime_command_for(runtime, resource_dir, DesktopSpawnMode::PerInvoke)
}

fn add_runtime_env_proxy_arg(command: &mut Command, node_version: Option<&str>) {
    let major = node_version.and_then(|version| {
        version.trim().strip_prefix('v')?.split('.').next()?.parse::<u32>().ok()
    });
    // Older Node versions must still start so runtime health can report their
    // compatibility. Unknown versions also omit the unsupported CLI option.
    if major.is_some_and(|major| major >= 24) {
        command.arg("--use-env-proxy");
    }
}

static NODE_VERSION_CACHE: OnceLock<Mutex<HashMap<std::ffi::OsString, String>>> = OnceLock::new();

fn cached_node_version(program: &std::ffi::OsStr) -> Option<String> {
    let cache = NODE_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(version) = guard.get(program) {
            return Some(version.clone());
        }
    }
    let mut version_command = Command::new(program);
    version_command.arg("--version");
    #[cfg(windows)]
    version_command.creation_flags(CREATE_NO_WINDOW);
    let node_version = version_command
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok());
    if let Some(ref version) = node_version {
        if let Ok(mut guard) = cache.lock() {
            guard.insert(program.to_os_string(), version.clone());
        }
    }
    node_version
}

fn runtime_command_for(
    runtime: &Path,
    resource_dir: Option<&Path>,
    mode: DesktopSpawnMode,
) -> Command {
    let program = resolve_node_program(std::env::var_os("DDA_NODE").as_deref(), resource_dir);
    let node_version = cached_node_version(program.as_os_str());
    let mut command = Command::new(program);
    add_runtime_env_proxy_arg(&mut command, node_version.as_deref());
    #[cfg(windows)]
    command.creation_flags(runtime_creation_flags(mode));
    let env_patch = windows_env::apply_windows_system_env(&mut command);
    if let Some(channel) = option_env!("DDA_BAKED_RELEASE_CHANNEL") {
        command.env("DDA_BAKED_RELEASE_CHANNEL", channel);
    }
    command.env(
        "DDA_RELEASE_CHANNEL",
        desktop_release_channel().unwrap_or_else(|_| "INVALID_CHANNEL".to_string()),
    );
    command.env("DDA_APP_VERSION", resolve_desktop_app_version(resource_dir));
    windows_proxy::apply_windows_system_proxy_env(&mut command);
    let cells_enabled = load_desktop_settings()
        .map(|settings| settings.experimental_code_cells)
        .unwrap_or(false);
    let plan = plan_desktop_spawn_env(cells_enabled, mode, local_app_data_dir().as_deref());
    apply_desktop_spawn_env(&mut command, &plan);
    let mut injected_vault_keys = Vec::new();
    for (env_name, secret_value) in load_provider_secrets_map() {
        let host_has_value = windows_env::effective_env_has_value(&env_name, &env_patch);
        if !host_has_value {
            command.env(&env_name, secret_value);
            injected_vault_keys.push(env_name);
        }
    }
    if !injected_vault_keys.is_empty() {
        command.env("DDA_HOST_INJECTED_SECRET_ENVS", injected_vault_keys.join(","));
    } else {
        command.env_remove("DDA_HOST_INJECTED_SECRET_ENVS");
    }
    if let Some(parent) = runtime.parent().and_then(Path::parent) {
        // Keep module resolution and any relative runtime data anchored at the
        // bundled runtime directory when the app is started from a shortcut.
        command.current_dir(parent);
    }
    command
}

fn workspace_root_label(root: &Path) -> String {
    root.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| root.display().to_string())
}

fn is_ephemeral_default_workspace(path: &Path) -> bool {
    let raw = path
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let normalized = if let Some(rest) = raw.strip_prefix("//?/unc/") {
        format!("//{rest}")
    } else if let Some(rest) = raw.strip_prefix("//?/") {
        rest.to_string()
    } else {
        raw
    };
    let bytes = normalized.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return true;
    }
    if normalized.starts_with("c:/windows")
        || normalized.ends_with("/windows")
        || normalized.contains("/windows/")
        || normalized == "c:/users"
    {
        return true;
    }
    if normalized.ends_with("/program files")
        || normalized.contains("/program files/")
        || normalized.ends_with("/program files (x86)")
        || normalized.contains("/program files (x86)/")
    {
        return true;
    }
    if normalized.ends_with("/appdata")
        || normalized.contains("/appdata/")
        || normalized.contains("/desktop-builds/")
    {
        return true;
    }
    normalized
        .split('/')
        .any(|part| part == "target" || part == "cargo-target" || part == "node_modules" || part.starts_with("target-"))
}

fn ensure_user_default_workspace_dir() -> Option<PathBuf> {
    let mut candidates = Vec::with_capacity(3);
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        if !home.is_empty() {
            let home = PathBuf::from(home);
            let docs = home.join("Documents");
            if docs.is_dir() {
                candidates.push(docs.join("dda-workspace"));
            }
            candidates.push(home.join("dda-workspace"));
        }
    }
    candidates.push(std::env::temp_dir().join("dda-workspace"));
    for dir in candidates {
        if fs::create_dir_all(&dir).is_ok() {
            if let Ok(resolved) = normalize_existing_dir(dir.clone()) {
                return Some(resolved);
            }
            if dir.is_dir() {
                return Some(dir);
            }
        }
    }
    None
}

fn is_user_profile_root(path: &Path) -> bool {
    let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) else {
        return false;
    };
    if home.is_empty() {
        return false;
    }
    let home_path = PathBuf::from(home);
    let left = task_worktree::directory_key(path);
    let right = task_worktree::directory_key(&home_path);
    left.is_some() && left == right
}

fn default_workspace_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(value) = std::env::var("DDA_WORKSPACE_ROOT") {
        let candidate = PathBuf::from(value);
        if candidate.is_dir() {
            return normalize_existing_dir(candidate)
                .map_err(|error| format!("无法解析默认工作区: {error}"));
        }
    }

    let mut repo_candidates = Vec::with_capacity(12);
    let mut direct_cwd = None;
    if let Ok(current) = std::env::current_dir() {
        direct_cwd = Some(current.clone());
        repo_candidates.extend([
            current.clone(),
            current.join(".."),
            current.join("../.."),
            current.join("../../.."),
            current.join("../../../.."),
        ]);
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            repo_candidates.extend([
                parent.to_path_buf(),
                parent.join(".."),
                parent.join("../.."),
                parent.join("../../.."),
                parent.join("../../../.."),
            ]);
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        repo_candidates.push(resource_dir);
    }

    for candidate in repo_candidates {
        let Ok(resolved) = candidate.canonicalize().map(prefer_mapped_path) else {
            continue;
        };
        if !resolved.is_dir() || is_ephemeral_default_workspace(&resolved) {
            continue;
        }
        let looks_like_repo_root = resolved.join(".git").exists()
            || (resolved.join("desktop").is_dir() && resolved.join("runtime").is_dir())
            || resolved.join("contracts").is_dir();
        if looks_like_repo_root {
            return Ok(resolved);
        }
    }

    if let Some(cwd) = direct_cwd {
        if let Ok(resolved) = cwd.canonicalize().map(prefer_mapped_path) {
            if resolved.is_dir()
                && !is_ephemeral_default_workspace(&resolved)
                && !is_user_profile_root(&resolved)
            {
                return Ok(resolved);
            }
        }
    }

    if let Some(created) = ensure_user_default_workspace_dir() {
        return Ok(created);
    }

    Err("找不到默认工作区，请设置 DDA_WORKSPACE_ROOT 或点击“打开项目”".to_string())
}

fn ensure_default_workspace(app: &AppHandle, state: &AppState) -> Result<PathBuf, String> {
    if let Some(root) = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?
        .clone()
    {
        if root.is_dir() {
            return Ok(root);
        }
    }
    let root = default_workspace_root(app)?;
    let mut workspace_root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?;
    if workspace_root.as_ref().map_or(true, |existing| !existing.is_dir()) {
        *workspace_root = Some(root.clone());
    }
    Ok(workspace_root.clone().unwrap_or(root))
}

fn terminal_stdout_error(stdout_text: &str) -> Option<String> {
    // runtime 快速失败时会把 {"ok":false,...} 写进 stdout；若输出管道被
    // 子进程占用导致 EOF 未到达，监督器会误判为心跳超时。这里优先把真实
    // 的终态错误提取出来返回给用户。
    let lines: Vec<&str> = stdout_text.lines().rev().take(8).collect();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
            if value.get("ok") == Some(&Value::Bool(false)) {
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    if !error.trim().is_empty() {
                        return Some(error.trim().to_string());
                    }
                }
            }
        }
    }
    None
}

fn runtime_line_phase(line: &str) -> Option<String> {
    let Ok(value) = serde_json::from_str::<Value>(line.trim()) else { return None };
    if value.get("type").and_then(Value::as_str) != Some("runtime_event") { return None }
    let kind = value.get("kind").and_then(Value::as_str);
    let payload = value.get("payload");
    if kind == Some("runtime.phase") {
        if let Some(phase) = payload.and_then(|item| item.get("phase")).and_then(Value::as_str) {
            return Some(phase.to_string());
        }
    }
    if kind == Some("run.state_changed") {
        if let Some(state) = payload.and_then(|item| item.get("to")).and_then(Value::as_str) {
            return Some(format!("run.state_changed:{state}"));
        }
    }
    None
}

fn runtime_last_phase(stdout_text: &str) -> Option<String> {
    for line in stdout_text.lines().rev() {
        if let Some(phase) = runtime_line_phase(line) {
            return Some(phase);
        }
    }
    None
}

fn bounded_process_error(stderr: &str) -> String {
    let trimmed = stderr.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let suffix: String = trimmed.chars().take(500).collect();
    format!(": {suffix}")
}

const HARNESS_PROCESS_DEFER: &str = "任务还在使用运行时数据库，这次不会另开进程。任务结束后会自动刷新。";
const JEV_PROCESS_DEFER: &str = "JEV 判断现在不要另开进程。任务结束后会自动刷新。";

#[derive(Debug, PartialEq, Eq)]
enum SideProcessAdmission {
    /// No task is running, or this is the lightweight history reader.
    Spawn,
    /// A read that does not open the harness database. Jev chooses.
    AskJev,
    /// Would open the harness database while a task process is alive.
    Defer,
}

fn runtime_flag_value<'a>(args: &'a [&'a str], flag: &str) -> Option<&'a str> {
    args.windows(2)
        .find(|pair| pair[0] == flag && !pair[1].starts_with('-'))
        .map(|pair| pair[1])
}

fn memory_read_without_harness(args: &[&str]) -> bool {
    if !matches!(args.first().copied(), Some("memory" | "memories")) {
        return false;
    }
    let operation = runtime_flag_value(args, "--operation")
        .or_else(|| args.get(1).copied().filter(|value| !value.starts_with('-')))
        .unwrap_or("list");
    operation == "list" || operation == "get"
}

fn task_slot_active(state: &AppState) -> bool {
    state
        .runtime_slots
        .lock()
        .map(|slots| !slots.is_empty())
        .unwrap_or(false)
}

/// Host policy for a side process while a task may already be running.
/// Kept aligned with runtime/src/decision/process-admission.mjs.
fn side_process_admission(task_active: bool, args: &[&str]) -> SideProcessAdmission {
    if !task_active || is_history_read(args) {
        SideProcessAdmission::Spawn
    } else if memory_read_without_harness(args) {
        SideProcessAdmission::AskJev
    } else {
        SideProcessAdmission::Defer
    }
}

fn jev_process_admission(app: &AppHandle, args: &[&str]) -> Result<String, String> {
    let runtime = runtime_entrypoint(app)?;
    let script = runtime.with_file_name("process-admission.mjs");
    let resource_dir = app.path().resource_dir().ok();
    let operation = runtime_flag_value(args, "--operation").unwrap_or("list");
    let output = runtime_command(&script, resource_dir.as_deref())
        .arg(&script)
        .arg("--command")
        .arg(args.first().copied().unwrap_or(""))
        .arg("--operation")
        .arg(operation)
        .output()
        .map_err(|error| format!("无法启动进程准入: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|value| !value.trim().is_empty())
        .ok_or_else(|| "进程准入没有返回结果".to_string())?;
    let value = serde_json::from_str::<Value>(line)
        .map_err(|error| format!("进程准入结果无效: {error}"))?;
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("进程准入失败")
            .to_string());
    }
    value
        .get("decision")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "进程准入没有给出决定".to_string())
}

fn admit_side_process(app: &AppHandle, args: &[&str]) -> Result<(), String> {
    let state = app.state::<AppState>();
    match side_process_admission(task_slot_active(state.inner()), args) {
        SideProcessAdmission::Spawn => Ok(()),
        SideProcessAdmission::Defer => Err(HARNESS_PROCESS_DEFER.to_string()),
        SideProcessAdmission::AskJev => match jev_process_admission(app, args) {
            Ok(decision) if decision == "DEFER" => Err(JEV_PROCESS_DEFER.to_string()),
            Ok(decision) => {
                append_desktop_log(&format!("process admission decision={decision}"));
                Ok(())
            }
            Err(error) => {
                // The rule for this command is to open the read. A failed
                // Jev call must not hide the skill list.
                append_desktop_log(&format!("process admission fallback error={error}"));
                Ok(())
            }
        },
    }
}

fn is_history_read(args: &[&str]) -> bool {
    args.first() == Some(&"thread-events")
        || args.first() == Some(&"diagnose")
        || (args.first() == Some(&"dashboard") && args.windows(2).any(|pair| pair == ["--summary", "true"]))
        || (args.first() == Some(&"thread")
            && args.windows(2).any(|pair| pair == ["--summary", "true"])
            && args.windows(2).any(|pair| pair == ["--operation", "list"] || pair == ["--operation", "get"]))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QueryWorkerLane {
    /// Dedicated lightweight worker for fast read-only history/summary queries.
    /// Keeps its own mutex and Node process so heavy commands can never
    /// head-of-line block session switching or load heavy projector modules.
    History,
    /// Dedicated worker lane for WeChat network/long-poll operations so
    /// 6-second HTTP long-polls never head-of-line block general queries
    /// (such as BotHub status, schedules, or settings).
    Wechat,
    /// Shared resident worker for other fast/medium in-process-safe commands.
    General,
    /// Long-running or heavy-I/O commands run in an isolated child process so
    /// they never block either resident worker.
    IsolatedProcess,
}

impl QueryWorkerLane {
    fn label(self) -> &'static str {
        match self {
            QueryWorkerLane::History => "history",
            QueryWorkerLane::Wechat => "wechat",
            QueryWorkerLane::General => "general",
            QueryWorkerLane::IsolatedProcess => "isolated",
        }
    }
}

fn is_heavy_dream_command(args: &[&str]) -> bool {
    if args.first() != Some(&"dream") {
        return false;
    }
    args.windows(2)
        .any(|pair| matches!(pair, ["--operation", "run" | "daemon"]))
        || args.iter().skip(1).any(|arg| {
            matches!(
                *arg,
                "run" | "daemon" | "--operation=run" | "--operation=daemon"
            )
        })
}

fn is_heavy_superagent_command(args: &[&str]) -> bool {
    if args.first() != Some(&"superagent") {
        return false;
    }
    if args.contains(&"--spawn-now") {
        return true;
    }
    let op = runtime_flag_value(args, "--operation")
        .or_else(|| args.get(1).copied().filter(|value| !value.starts_with('-')))
        .unwrap_or("status");
    matches!(
        op,
        "tick" | "poll-channels" | "adopt" | "discard" | "daemon" | "run-worker"
    )
}

fn is_heavy_bothub_command(args: &[&str]) -> bool {
    if args.first() != Some(&"bothub") && args.first() != Some(&"bots") {
        return false;
    }
    let op = runtime_flag_value(args, "--operation")
        .or_else(|| args.get(1).copied().filter(|value| !value.starts_with('-')))
        .unwrap_or("status");
    matches!(
        op,
        "send" | "routine-run" | "pact" | "poll-external" | "daemon"
    )
}

fn is_heavy_wechat_command(args: &[&str]) -> bool {
    if args.first() != Some(&"wechat") {
        return false;
    }
    let op = runtime_flag_value(args, "--operation")
        .or_else(|| args.get(1).copied().filter(|value| !value.starts_with('-')))
        .unwrap_or("status");
    matches!(op, "daemon" | "login")
}

fn is_wechat_network_command(args: &[&str]) -> bool {
    if args.first() != Some(&"wechat") {
        return false;
    }
    let op = runtime_flag_value(args, "--operation")
        .or_else(|| args.get(1).copied().filter(|value| !value.starts_with('-')))
        .unwrap_or("status");
    matches!(
        op,
        "poll-once" | "qr-start" | "qr-poll" | "reply" | "send" | "logout"
    )
}

fn query_worker_lane(args: &[&str]) -> QueryWorkerLane {
    let Some(command) = args.first().copied() else {
        return QueryWorkerLane::IsolatedProcess;
    };
    if is_history_read(args) {
        return QueryWorkerLane::History;
    }
    if matches!(
        command,
        "task"
            | "supervise"
            | "recovery"
            | "dashboard"
            | "status"
            | "harness-events"
            | "event-store"
            | "rebuild-read-model"
            | "read-model"
            | "projection-check"
            | "replay-run"
            | "export-data"
            | "support-bundle"
    ) || args.contains(&"supervise")
        || is_heavy_dream_command(args)
        || is_heavy_superagent_command(args)
        || is_heavy_bothub_command(args)
        || is_heavy_wechat_command(args)
    {
        return QueryWorkerLane::IsolatedProcess;
    }
    if is_wechat_network_command(args) {
        return QueryWorkerLane::Wechat;
    }
    QueryWorkerLane::General
}

fn query_worker_entrypoint(runtime: &Path) -> PathBuf {
    runtime.with_file_name("host").join("query-worker.mjs")
}

enum QueryWorkerOutcome {
    Ok(Value),
    AppError(String),
    TransportError(String),
}

fn spawn_query_worker(
    runtime: &Path,
    worker_script: &Path,
    resource_dir: Option<&Path>,
    state: &AppState,
) -> Result<RuntimeQueryWorker, String> {
    let env_fingerprint = windows_env::current_windows_env_fingerprint();
    let mut command = runtime_command(runtime, resource_dir);
    command
        .arg(worker_script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动统一查询 worker: {error}"))?;
    state.assign_resident_pid(child.id());
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "统一查询 worker stdin 不可用".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "统一查询 worker stdout 不可用".to_string())?;
    let (stdout_tx, stdout_rx) = mpsc::channel::<std::io::Result<String>>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    if stdout_tx.send(Ok(line.clone())).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    let _ = stdout_tx.send(Err(error));
                    break;
                }
            }
        }
    });
    Ok(RuntimeQueryWorker {
        runtime: runtime.to_path_buf(),
        worker_script: worker_script.to_path_buf(),
        env_fingerprint,
        child,
        stdin: Some(stdin),
        stdout_rx,
        next_id: 1,
    })
}

fn query_worker_request(
    worker: &mut RuntimeQueryWorker,
    args: &[&str],
) -> QueryWorkerOutcome {
    if matches!(worker.child.try_wait(), Ok(Some(_)) | Err(_)) {
        return QueryWorkerOutcome::TransportError("worker exited".to_string());
    }
    let id = worker.next_id;
    worker.next_id = worker.next_id.wrapping_add(1).max(1);
    let request = serde_json::json!({ "id": id, "args": args });
    let Some(stdin) = worker.stdin.as_mut() else {
        return QueryWorkerOutcome::TransportError("worker stdin closed".to_string());
    };
    if let Err(error) = writeln!(stdin, "{request}").and_then(|_| stdin.flush()) {
        return QueryWorkerOutcome::TransportError(format!("write failed: {error}"));
    }
    let line = match worker.stdout_rx.recv_timeout(QUERY_WORKER_TIMEOUT) {
        Ok(Ok(line)) => line,
        Ok(Err(error)) => {
            return QueryWorkerOutcome::TransportError(format!("read failed: {error}"));
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            return QueryWorkerOutcome::TransportError("query worker timed out".to_string());
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            return QueryWorkerOutcome::TransportError("worker eof".to_string());
        }
    };
    let response: Value = match serde_json::from_str(line.trim()) {
        Ok(value) => value,
        Err(error) => {
            return QueryWorkerOutcome::TransportError(format!("invalid json: {error}"));
        }
    };
    if response.get("id").and_then(Value::as_u64) != Some(id) {
        return QueryWorkerOutcome::TransportError("mismatched response id".to_string());
    }
    if response.get("ok").and_then(Value::as_bool) == Some(true) {
        match response.get("result") {
            Some(result) => QueryWorkerOutcome::Ok(result.clone()),
            None => QueryWorkerOutcome::TransportError("missing result field".to_string()),
        }
    } else {
        let detail = response
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("runtime 命令失败")
            .to_string();
        QueryWorkerOutcome::AppError(detail)
    }
}

fn run_query_worker_json(
    app: &AppHandle,
    lane: QueryWorkerLane,
    runtime: &Path,
    resource_dir: Option<&Path>,
    args: &[&str],
) -> Option<Result<Value, String>> {
    let worker_script = query_worker_entrypoint(runtime);
    if !worker_script.exists() {
        return None;
    }
    let state = app.state::<AppState>();
    let slot = match lane {
        QueryWorkerLane::History => &state.history_worker,
        QueryWorkerLane::Wechat => &state.wechat_worker,
        QueryWorkerLane::General => &state.query_worker,
        QueryWorkerLane::IsolatedProcess => return None,
    };
    let lane_label = lane.label();
    let mut guard = slot.lock().ok()?;
    let current_env_fingerprint = windows_env::current_windows_env_fingerprint();
    for attempt in 0..2 {
        let needs_spawn = match guard.as_mut() {
            Some(worker) => {
                worker.runtime != runtime
                    || worker.worker_script != worker_script
                    || worker.env_fingerprint != current_env_fingerprint
                    || matches!(worker.child.try_wait(), Ok(Some(_)) | Err(_))
            }
            None => true,
        };
        if needs_spawn {
            *guard = None;
            match spawn_query_worker(runtime, &worker_script, resource_dir, state.inner()) {
                Ok(worker) => *guard = Some(worker),
                Err(error) => {
                    append_desktop_log(&format!(
                        "query worker spawn failed lane={lane_label}: {error}"
                    ));
                    return None;
                }
            }
        }
        let Some(worker) = guard.as_mut() else {
            return None;
        };
        match query_worker_request(worker, args) {
            QueryWorkerOutcome::Ok(value) => return Some(Ok(value)),
            QueryWorkerOutcome::AppError(detail) => return Some(Err(detail)),
            QueryWorkerOutcome::TransportError(error) => {
                append_desktop_log(&format!(
                    "query worker transport error lane={lane_label} attempt={attempt}: {error}"
                ));
                *guard = None;
            }
        }
    }
    None
}

fn shutdown_query_worker(state: &AppState) {
    if let Ok(mut guard) = state.history_worker.lock() {
        *guard = None;
    }
    if let Ok(mut guard) = state.wechat_worker.lock() {
        *guard = None;
    }
    if let Ok(mut guard) = state.query_worker.lock() {
        *guard = None;
    }
}

fn run_runtime_json(app: &AppHandle, args: &[&str]) -> Result<Value, String> {
    // A live task opens the harness database and can stall before
    // RoleContextAllocated if another process runs an integrity check on it.
    // There is no process lock. Jev decides a side process that stays off
    // that database; any other side process waits until the task exits.
    let started = Instant::now();
    let admission_started = Instant::now();
    admit_side_process(app, args)?;
    let admission_ms = admission_started.elapsed().as_millis();
    let command_name = args.first().copied().unwrap_or("unknown");
    append_desktop_log(&format!("runtime query start command={command_name} admission_ms={admission_ms}"));
    let runtime = runtime_entrypoint(app)?;
    let resource_dir = app.path().resource_dir().ok();
    let lane = query_worker_lane(args);
    if lane != QueryWorkerLane::IsolatedProcess {
        if let Some(worker_result) = run_query_worker_json(app, lane, &runtime, resource_dir.as_deref(), args) {
            let elapsed_ms = started.elapsed().as_millis();
            let lane_label = lane.label();
            match &worker_result {
                Ok(_) => append_desktop_log(&format!(
                    "runtime query complete command={command_name} worker=true lane={lane_label} elapsed_ms={elapsed_ms}"
                )),
                Err(detail) => append_desktop_log(&format!(
                    "runtime query failed command={command_name} worker=true lane={lane_label} elapsed_ms={elapsed_ms} detail={detail}"
                )),
            }
            return worker_result;
        }
    }
    let history_read = is_history_read(args);
    let fallback_entry = if history_read { runtime.with_file_name("history-cli.mjs") } else { runtime };
    let output = runtime_command(&fallback_entry, resource_dir.as_deref())
        .arg(fallback_entry)
        .args(args)
        .output()
        .map_err(|error| {
            append_desktop_log(&format!("runtime 命令 spawn 失败: {error}"));
            format!("无法启动 Cordis runtime: {error}")
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            append_desktop_log(&format!(
                "runtime query empty command={command_name} status={:?} stderr={}",
                output.status,
                bounded_process_error(&stderr)
            ));
            format!(
                "Cordis runtime 没有返回结果{}",
                bounded_process_error(&stderr)
            )
        })?;
    let value = serde_json::from_str::<Value>(line).map_err(|error| {
        append_desktop_log(&format!(
            "runtime query invalid-json command={command_name} error={error}"
        ));
        format!("Cordis runtime 返回了无效结果: {error}")
    })?;
    if !output.status.success() || value.get("ok").and_then(Value::as_bool) == Some(false) {
        let detail = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("runtime 命令失败");
        append_desktop_log(&format!(
            "runtime query failed command={command_name} status={:?} detail={detail}",
            output.status
        ));
        return Err(detail.to_string());
    }
    append_desktop_log(&format!(
        "runtime query complete command={command_name} elapsed_ms={}",
        started.elapsed().as_millis()
    ));
    Ok(value)
}

fn run_runtime_json_owned(app: &AppHandle, args: &[String]) -> Result<Value, String> {
    let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
    run_runtime_json(app, &borrowed)
}

fn validate_relative_path(relative_path: &str) -> Result<(), String> {
    let path = Path::new(relative_path);
    if path.is_absolute() {
        return Err("只允许工作区内的相对路径".to_string());
    }
    if path.components().any(|component| {
        matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_) | Component::CurDir
        )
    }) {
        return Err("路径包含不允许的组件".to_string());
    }
    Ok(())
}

fn resolve_within(root: &Path, relative_path: &str) -> Result<PathBuf, String> {
    validate_relative_path(relative_path)?;
    let root = normalize_existing_dir(root.to_path_buf())
        .map_err(|error| format!("无法解析授权工作区: {error}"))?;
    let resolved = root
        .join(relative_path)
        .canonicalize()
        .map(prefer_mapped_path)
        .map_err(|error| format!("无法解析工作区路径: {error}"))?;
    if !path_is_within(&root, &resolved) {
        return Err("目标路径超出已授权工作区".to_string());
    }
    Ok(resolved)
}

fn path_is_within(root: &Path, candidate: &Path) -> bool {
    #[cfg(windows)]
    {
        // Windows mapped drives and UNC paths can differ only by drive/host
        // spelling or case after canonicalization. Compare normalized strings
        // case-insensitively while retaining a component boundary.
        let normalize = |path: &Path| {
            path.to_string_lossy()
                .replace('/', "\\")
                .trim_end_matches('\\')
                .to_ascii_lowercase()
        };
        let root = normalize(root);
        let candidate = normalize(candidate);
        candidate == root || candidate.starts_with(&(root + "\\"))
    }
    #[cfg(not(windows))]
    {
        candidate.starts_with(root)
    }
}

fn list_workspace_impl(
    root: Option<&Path>,
    relative_path: &str,
) -> Result<Vec<WorkspaceEntry>, String> {
    let root = root.ok_or_else(|| "尚未授权工作区".to_string())?;
    let directory = resolve_within(root, relative_path)?;
    if !directory.is_dir() {
        return Err("目标路径不是目录".to_string());
    }

    let mut entries = Vec::new();
    for entry_result in
        fs::read_dir(&directory).map_err(|error| format!("无法读取目录: {error}"))?
    {
        let entry = entry_result.map_err(|error| format!("无法读取目录项: {error}"))?;
        let logical_path = Path::new(relative_path).join(entry.file_name());
        let Ok(resolved_entry) = entry.path().canonicalize().map(prefer_mapped_path) else {
            continue;
        };
        if !path_is_within(root, &resolved_entry) {
            continue;
        }
        let metadata = fs::metadata(&resolved_entry)
            .map_err(|error| format!("无法读取目录项元数据: {error}"))?;
        let (kind, size_bytes) = if metadata.is_dir() {
            (WorkspaceEntryKind::Directory, 0)
        } else if metadata.is_file() {
            (WorkspaceEntryKind::File, metadata.len())
        } else {
            continue;
        };
        entries.push(WorkspaceEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            relative_path: path_for_contract(&logical_path),
            kind,
            size_bytes,
        });
        if entries.len() == MAX_DIRECTORY_ENTRIES {
            break;
        }
    }

    entries.sort_by(|left, right| {
        let left_is_file = left.kind == WorkspaceEntryKind::File;
        let right_is_file = right.kind == WorkspaceEntryKind::File;
        left_is_file
            .cmp(&right_is_file)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

fn read_workspace_file_impl(
    root: Option<&Path>,
    relative_path: &str,
    max_bytes: Option<u64>,
) -> Result<WorkspaceFile, String> {
    let root = root.ok_or_else(|| "尚未授权工作区".to_string())?;
    let resolved = resolve_within(root, relative_path)?;
    let metadata =
        fs::metadata(&resolved).map_err(|error| format!("无法读取文件元数据: {error}"))?;
    if !metadata.is_file() {
        return Err("目标路径不是文件".to_string());
    }

    let limit = max_bytes
        .unwrap_or(DEFAULT_PREVIEW_BYTES)
        .clamp(1, MAX_PREVIEW_BYTES);
    let mut bytes = Vec::with_capacity((limit + 1) as usize);
    File::open(&resolved)
        .map_err(|error| format!("无法打开文件: {error}"))?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法读取文件: {error}"))?;
    let truncated = metadata.len() > limit || bytes.len() as u64 > limit;
    bytes.truncate(limit as usize);

    let content_digest = format!("sha256:{:x}", Sha256::digest(&bytes));
    let binary = bytes.contains(&0) || std::str::from_utf8(&bytes).is_err();
    let content = if binary {
        String::new()
    } else {
        String::from_utf8(bytes).expect("UTF-8 was validated")
    };

    Ok(WorkspaceFile {
        relative_path: path_for_contract(Path::new(relative_path)),
        content,
        content_digest,
        total_bytes: metadata.len(),
        truncated,
        binary,
    })
}

fn path_for_contract(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

static WEBVIEW_CREATE_FAILURE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn captured_webview_create_failure(level: log::Level, target: &str, message: &str) -> Option<String> {
    (level == log::Level::Error && target == "tauri_runtime_wry" && message.contains("failed to create webview"))
        .then(|| message.to_string())
}

struct DesktopLogger;
impl log::Log for DesktopLogger {
    fn enabled(&self, m: &log::Metadata) -> bool { m.level() <= log::Level::Warn }
    fn log(&self, r: &log::Record) {
        if self.enabled(r.metadata()) {
            let message = format!("{}: {}", r.target(), r.args());
            eprintln!("[{}] {}", r.level(), message);
            append_desktop_log_at(&r.level().to_string(), &message);
            if let Some(failure) = captured_webview_create_failure(r.level(), r.target(), &r.args().to_string()) {
                if let Ok(mut slot) = WEBVIEW_CREATE_FAILURE.lock() {
                    *slot = Some(failure);
                }
            }
        }
    }
    fn flush(&self) {}
}
static DESKTOP_LOGGER: DesktopLogger = DesktopLogger;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardImagePayload {
    name: String,
    media_type: String,
    data_url: String,
    size_bytes: usize,
}

#[tauri::command]
async fn read_clipboard_images() -> Result<Vec<ClipboardImagePayload>, String> {
    #[cfg(not(target_os = "windows"))]
    {
        Ok(Vec::new())
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW_FLAG: u32 = 0x0800_0000;
            let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$out = @()
if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
  $files = [System.Windows.Forms.Clipboard]::GetFileDropList()
  foreach ($f in $files) {
    if ($out.Count -ge 4) { break }
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { continue }
    $ext = [System.IO.Path]::GetExtension($f).ToLowerInvariant()
    $mime = switch ($ext) {
      '.png'  { 'image/png' }
      '.jpg'  { 'image/jpeg' }
      '.jpeg' { 'image/jpeg' }
      '.webp' { 'image/webp' }
      '.gif'  { 'image/gif' }
      default { $null }
    }
    if (-not $mime) { continue }
    $info = Get-Item -LiteralPath $f
    if ($info.Length -le 0 -or $info.Length -gt 10485760) { continue }
    $bytes = [System.IO.File]::ReadAllBytes($f)
    $b64 = [Convert]::ToBase64String($bytes)
    $out += @{
      name = $info.Name
      mediaType = $mime
      dataUrl = "data:$mime;base64,$b64"
      sizeBytes = [int]$bytes.Length
    }
  }
} elseif ([System.Windows.Forms.Clipboard]::ContainsImage()) {
  $img = [System.Windows.Forms.Clipboard]::GetImage()
  if ($img -ne $null) {
    $ms = New-Object System.IO.MemoryStream
    try {
      $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $bytes = $ms.ToArray()
      if ($bytes.Length -gt 0 -and $bytes.Length -le 10485760) {
        $b64 = [Convert]::ToBase64String($bytes)
        $out += @{
          name = '粘贴图片.png'
          mediaType = 'image/png'
          dataUrl = "data:image/png;base64,$b64"
          sizeBytes = [int]$bytes.Length
        }
      }
    } finally {
      $ms.Dispose()
      $img.Dispose()
    }
  }
}
ConvertTo-Json -InputObject @($out) -Compress
"#;
            let mut cmd = Command::new("powershell.exe");
            cmd.args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW_FLAG);
            let child = cmd
                .spawn()
                .map_err(|e| format!("读取剪贴板图片失败: {e}"))?;
            let output = wait_child_output(child, Duration::from_secs(5))
                .map_err(|_| "读取剪贴板图片超时".to_string())?;
            if !output.status.success() {
                return Ok(Vec::new());
            }
            let text = String::from_utf8_lossy(&output.stdout);
            let trimmed = text.trim();
            if trimmed.is_empty() || trimmed == "null" {
                return Ok(Vec::new());
            }
            let parsed: Vec<ClipboardImagePayload> = serde_json::from_str(trimmed)
                .or_else(|_| serde_json::from_str::<ClipboardImagePayload>(trimmed).map(|one| vec![one]))
                .unwrap_or_default();
            let as_inputs: Vec<RuntimeImageInput> = parsed
                .iter()
                .map(|item| RuntimeImageInput {
                    name: Some(item.name.clone()),
                    media_type: item.media_type.clone(),
                    data_url: item.data_url.clone(),
                })
                .collect();
            validate_task_images(&as_inputs)?;
            Ok(parsed)
        })
        .await
        .map_err(|e| format!("剪贴板任务失败: {e}"))?
    }
}

fn resolve_reveal_target(
    raw_path: &str,
    workspace_root: Option<&Path>,
    desktop_builds_root: Option<&Path>,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return Err("产物路径为空或过长".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_control() || ch == '"') {
        return Err("产物路径包含非法字符".to_string());
    }
    let candidate = {
        let input = PathBuf::from(trimmed);
        if input.is_absolute() {
            input
        } else if let Some(root) = workspace_root {
            root.join(input)
        } else {
            return Err("未绑定工作区，无法解析相对路径".to_string());
        }
    };
    let canonical = fs::canonicalize(&candidate)
        .map_err(|_| "目标产物文件或目录不存在".to_string())?;
    let mut allowed = false;
    if let Some(root) = workspace_root {
        if let Ok(canonical_root) = fs::canonicalize(root) {
            if canonical.starts_with(&canonical_root) {
                allowed = true;
            }
        }
    }
    if !allowed {
        if let Some(builds_root) = desktop_builds_root {
            if let Ok(canonical_builds) = fs::canonicalize(builds_root) {
                if canonical.starts_with(&canonical_builds) {
                    allowed = true;
                }
            }
        }
    }
    if !allowed {
        return Err("仅允许打开当前工作区或本地构建产物目录".to_string());
    }
    Ok(canonical)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceMediaFile {
    relative_path: String,
    mime_type: String,
    base64_data: String,
    total_bytes: u64,
}

fn encode_base64_standard(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    let mut i = 0;
    while i + 3 <= bytes.len() {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | (bytes[i + 2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
        i += 3;
    }
    let rem = bytes.len() - i;
    if rem == 1 {
        let n = (bytes[i] as u32) << 16;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push('=');
    }
    out
}

fn read_workspace_media_impl(
    root: Option<&Path>,
    relative_path: &str,
) -> Result<WorkspaceMediaFile, String> {
    let root = root.ok_or_else(|| "尚未授权工作区".to_string())?;
    let resolved = resolve_within(root, relative_path)?;
    let metadata =
        fs::metadata(&resolved).map_err(|error| format!("无法读取媒体文件元数据: {error}"))?;
    if !metadata.is_file() {
        return Err("目标路径不是文件".to_string());
    }
    let ext = resolved
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    let mime_type = match ext.as_str() {
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return Err("内置媒体预览仅支持 .mp4/.webm 视频或 .png/.jpg/.webp 图片文件".to_string()),
    };
    if metadata.len() > MAX_MEDIA_PREVIEW_BYTES {
        return Err(format!(
            "视频体积超过内置预览上限（{} MB），请使用系统播放器打开",
            MAX_MEDIA_PREVIEW_BYTES / (1024 * 1024)
        ));
    }
    let bytes = fs::read(&resolved).map_err(|error| format!("无法读取视频文件: {error}"))?;
    Ok(WorkspaceMediaFile {
        relative_path: path_for_contract(Path::new(relative_path)),
        mime_type: mime_type.to_string(),
        base64_data: encode_base64_standard(&bytes),
        total_bytes: metadata.len(),
    })
}

#[tauri::command]
async fn read_workspace_media(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<WorkspaceMediaFile, String> {
    let root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        read_workspace_media_impl(root.as_deref(), &relative_path)
    })
    .await
    .map_err(|error| format!("读取媒体任务失败: {error}"))?
}

fn validate_openable_artifact_extension(path: &Path) -> Result<(), String> {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "webm" | "html" | "htm" | "srt" | "pptx" | "pdf" | "docx" | "xlsx" | "png"
        | "jpg" | "jpeg" | "svg" | "md" | "txt" | "json" => Ok(()),
        _ => Err(
            "为安全起见，仅支持直接打开媒体、文档或预览产物，不支持直接运行可执行文件或脚本"
                .to_string(),
        ),
    }
}

#[tauri::command]
fn open_artifact_path(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let workspace_root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?
        .clone();
    let desktop_builds_root = std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(|local| PathBuf::from(local).join("dda").join("desktop-builds"));
    let canonical = resolve_reveal_target(
        &path,
        workspace_root.as_deref(),
        desktop_builds_root.as_deref(),
    )?;
    if !canonical.is_file() {
        return Err("目标路径不是可打开的文件".to_string());
    }
    validate_openable_artifact_extension(&canonical)?;
    #[cfg(windows)]
    {
        let clean = strip_windows_verbatim_prefix(&canonical).display().to_string();
        Command::new("explorer.exe")
            .arg(&clean)
            .spawn()
            .map_err(|error| format!("无法打开产物文件: {error}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&canonical)
            .spawn()
            .map_err(|error| format!("无法打开产物文件: {error}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&canonical)
            .spawn()
            .map_err(|error| format!("无法打开产物文件: {error}"))?;
        return Ok(());
    }
}

#[tauri::command]
fn reveal_in_file_manager(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let workspace_root = state
        .workspace_root
        .lock()
        .map_err(|_| "工作区状态不可用".to_string())?
        .clone();
    let desktop_builds_root = std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(|local| PathBuf::from(local).join("dda").join("desktop-builds"));
    let canonical = resolve_reveal_target(
        &path,
        workspace_root.as_deref(),
        desktop_builds_root.as_deref(),
    )?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let clean = strip_windows_verbatim_prefix(&canonical).display().to_string();
        let mut command = Command::new("explorer.exe");
        if canonical.is_file() {
            command.raw_arg(format!("/select,\"{clean}\""));
        } else {
            command.arg(&clean);
        }
        command
            .spawn()
            .map_err(|error| format!("无法启动文件资源管理器: {error}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(&canonical)
            .spawn()
            .map_err(|error| format!("无法打开 Finder: {error}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if canonical.is_file() {
            canonical.parent().unwrap_or(&canonical)
        } else {
            &canonical
        };
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|error| format!("无法打开文件管理器: {error}"))?;
        return Ok(());
    }
}

#[tauri::command]
async fn access_mode() -> Result<computer_access::AccessStatus, String> {
    Ok(computer_access::access_mode())
}

#[tauri::command]
async fn set_access_mode(mode: String, confirmed: bool) -> Result<computer_access::AccessStatus, String> {
    let status = computer_access::set_access_mode(&mode, confirmed)?;
    append_desktop_log(&format!("computer-access | mode={mode} | confirmed={confirmed}"));
    Ok(status)
}

const MAIN_WINDOW_CREATE_RETRY_DELAYS_MS: [u64; 4] = [250, 500, 1_000, 1_750];

fn clear_captured_webview_create_failure() {
    if let Ok(mut slot) = WEBVIEW_CREATE_FAILURE.lock() {
        *slot = None;
    }
}

fn should_retry_webview_create_failure(
    detail: &str,
    visible_conflict: Option<&ConflictingDesktopInstance>,
) -> bool {
    if visible_conflict.is_some() {
        return false;
    }
    let lower = detail.to_ascii_lowercase();
    if lower.contains("taskcanceled") || lower.contains("main window configuration missing") {
        return false;
    }
    true
}

fn run_webview_create_with_retries<T, AttemptFn, DetectConflictFn, CleanupFn, SleepFn>(
    retry_delays_ms: &[u64],
    mut attempt: AttemptFn,
    mut detect_visible_conflict: DetectConflictFn,
    mut cleanup_failed_attempt: CleanupFn,
    mut sleep_ms: SleepFn,
) -> Result<(T, usize), String>
where
    AttemptFn: FnMut(usize) -> Result<T, String>,
    DetectConflictFn: FnMut(&str) -> Option<ConflictingDesktopInstance>,
    CleanupFn: FnMut(),
    SleepFn: FnMut(u64),
{
    let total_attempts = 1 + retry_delays_ms.len();
    for attempt_index in 0..total_attempts {
        match attempt(attempt_index) {
            Ok(value) => return Ok((value, attempt_index + 1)),
            Err(err) => {
                cleanup_failed_attempt();
                let conflict = detect_visible_conflict(&err);
                if attempt_index < retry_delays_ms.len()
                    && should_retry_webview_create_failure(&err, conflict.as_ref())
                {
                    let delay_ms = retry_delays_ms[attempt_index];
                    log::warn!(
                        "main window WebView2 creation attempt {}/{} failed ({err}); retrying in {delay_ms}ms",
                        attempt_index + 1,
                        total_attempts
                    );
                    sleep_ms(delay_ms);
                    continue;
                }
                return Err(err);
            }
        }
    }
    unreachable!("retry loop always returns on success or final failure")
}

#[cfg(windows)]
fn drain_pending_win32_messages_after_failed_window() {
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_NOREMOVE, PM_REMOVE, WM_QUIT,
    };
    unsafe {
        let mut msg = MSG::default();
        for _ in 0..256 {
            if !PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE).as_bool() {
                break;
            }
            if msg.message == WM_QUIT {
                break;
            }
            if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                break;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[cfg(not(windows))]
fn drain_pending_win32_messages_after_failed_window() {}

fn verify_main_window(app: &tauri::App) -> Result<(), String> {
    if let Some(failure) = WEBVIEW_CREATE_FAILURE.lock().ok().and_then(|slot| slot.clone()) {
        return Err(format!("WebView2 window creation failed: {failure}"));
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window was not created".to_string())?;
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|error| format!("main window handle unavailable: {error}"))?;
        if hwnd.0.is_null() {
            return Err("main window handle is null".to_string());
        }
    }
    Ok(())
}

fn ensure_main_window(app: &tauri::App) -> Result<(), String> {
    if app.get_webview_window("main").is_some() {
        return verify_main_window(app);
    }
    let window_config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or_else(|| "main window configuration missing".to_string())?;
    let total_attempts = 1 + MAIN_WINDOW_CREATE_RETRY_DELAYS_MS.len();
    let (_, attempts_used) = run_webview_create_with_retries(
        &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
        |_attempt_index| {
            clear_captured_webview_create_failure();
            let builder = tauri::WebviewWindowBuilder::from_config(app, &window_config)
                .map_err(|error| format!("WebView2 window creation failed: {error}"))?;
            match builder.build() {
                Ok(window) => match verify_main_window(app) {
                    Ok(()) => Ok(()),
                    Err(verify_err) => {
                        let _ = window.destroy();
                        Err(verify_err)
                    }
                },
                Err(error) => {
                    let detail = WEBVIEW_CREATE_FAILURE
                        .lock()
                        .ok()
                        .and_then(|slot| slot.clone())
                        .unwrap_or_else(|| error.to_string());
                    Err(format!("WebView2 window creation failed: {detail}"))
                }
            }
        },
        |_detail| {
            #[cfg(windows)]
            {
                return is_webview_profile_conflict_error(_detail)
                    .then(|| webview_conflict_win32::detect_and_focus_conflicting_desktop(false))
                    .flatten();
            }
            #[cfg(not(windows))]
            {
                None
            }
        },
        || {
            drain_pending_win32_messages_after_failed_window();
        },
        |ms| {
            std::thread::sleep(Duration::from_millis(ms));
            drain_pending_win32_messages_after_failed_window();
        },
    )?;
    if attempts_used > 1 {
        log::warn!(
            "main window WebView2 creation recovered on attempt {attempts_used}/{total_attempts}"
        );
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ConflictingDesktopInstance {
    pid: u32,
    executable: Option<PathBuf>,
    privilege_mismatch: bool,
}

fn is_webview_profile_conflict_error(detail: &str) -> bool {
    let lower = detail.to_ascii_lowercase();
    lower.contains("0x8007139f") || lower.contains("0x800700aa")
}

fn is_cargo_target_executable(exe_path: Option<&Path>) -> bool {
    let Some(path) = exe_path else {
        return false;
    };
    let normalized = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    normalized.contains("/src-tauri/target/")
        || normalized.contains("/cargo-target/")
        || normalized.contains("/cargo-target-")
        || normalized.contains("/target/debug/")
        || normalized.contains("/target/release/")
        || normalized.contains("/target/x86_64-")
        || normalized.contains("/target/aarch64-")
}

fn format_webview_failure_message(
    detail: &str,
    exe_path: Option<&Path>,
    conflict: Option<&ConflictingDesktopInstance>,
) -> String {
    let header = format!(
        "dda 无法创建 WebView2 窗口。\n\nThe WebView2 window could not be created: {detail}\n\n"
    );
    if is_webview_profile_conflict_error(detail) || conflict.is_some() {
        if let Some(instance) = conflict {
            let privilege_note = if instance.privilege_mismatch {
                "（不同权限级别，如管理员权限 / different privilege level, e.g. Administrator）"
            } else {
                ""
            };
            let path_line = instance
                .executable
                .as_deref()
                .map(|exe| {
                    format!(
                        "\n现有进程路径 / Existing executable: {}",
                        strip_windows_verbatim_prefix(exe).display()
                    )
                })
                .unwrap_or_default();
            return format!(
                "{header}检测到已有另一个 dda 实例正在占用 WebView2 数据目录（PID {}{privilege_note}）。{path_line}\n\n\
                 WebView2 不支持不同权限级别（管理员 vs 普通用户）、不同版本或不同浏览器参数的实例共享 %LOCALAPPDATA%\\com.hmcodex.desktop\\EBWebView。\n\
                 请先关闭已打开的旧 dda 窗口（无响应时可在任务管理器结束 dda-desktop.exe），再统一使用普通用户权限通过 desktop\\launch.cmd 或暂存目录重新启动。\n\
                 Another dda instance is already using the WebView2 data folder with incompatible privileges (Administrator vs. standard user), version, or browser arguments. Close the existing dda window first and relaunch with consistent standard user privileges.",
                instance.pid
            );
        }
        return format!(
            "{header}检测到 WebView2 数据目录（%LOCALAPPDATA%\\com.hmcodex.desktop\\EBWebView）正被另一个 dda 实例或残留的 msedgewebview2.exe 以不兼容的权限级别（管理员 vs 普通用户）、版本或启动参数占用。\n\
             请先关闭已打开的旧 dda 窗口（必要时在任务管理器结束残留的 dda-desktop.exe / msedgewebview2.exe），再统一以普通用户权限重新启动。\n\
             The WebView2 data folder is already in use with incompatible privileges (Administrator vs. standard user), version, or browser arguments. Close any existing dda window or residual process and relaunch with consistent user privileges."
        );
    }
    if is_cargo_target_executable(exe_path) {
        return format!(
            "{header}请使用 desktop\\launch.cmd 启动已暂存的构建，不要直接运行沙箱 target 目录中的 dda-desktop.exe。\n\
             Start the staged build with desktop\\launch.cmd instead of the sandboxed target folder."
        );
    }
    format!(
        "{header}请确认 Microsoft Edge WebView2 Runtime 已正常安装，且当前用户对 %LOCALAPPDATA%\\com.hmcodex.desktop\\EBWebView 拥有读写权限（也可尝试通过 desktop\\launch.cmd 启动）。\n\
         Ensure Microsoft Edge WebView2 Runtime is installed and %LOCALAPPDATA%\\com.hmcodex.desktop\\EBWebView is writable by the current user."
    )
}

#[cfg(windows)]
mod webview_conflict_win32 {
    use super::ConflictingDesktopInstance;
    use std::ffi::c_void;
    use std::path::{Path, PathBuf};

    type BOOL = i32;
    type HWND = *mut c_void;
    type HANDLE = *mut c_void;
    type LPARAM = isize;
    type EnumWindowsProc = unsafe extern "system" fn(HWND, LPARAM) -> BOOL;

    const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const SW_RESTORE: i32 = 9;

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(lp_enum_func: EnumWindowsProc, l_param: LPARAM) -> BOOL;
        fn IsWindowVisible(h_wnd: HWND) -> BOOL;
        fn GetWindowThreadProcessId(h_wnd: HWND, lpdw_process_id: *mut u32) -> u32;
        fn GetClassNameW(h_wnd: HWND, lp_class_name: *mut u16, n_max_count: i32) -> i32;
        fn ShowWindow(h_wnd: HWND, n_cmd_show: i32) -> BOOL;
        fn SetForegroundWindow(h_wnd: HWND) -> BOOL;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: BOOL, dw_process_id: u32) -> HANDLE;
        fn QueryFullProcessImageNameW(
            h_process: HANDLE,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> BOOL;
        fn CloseHandle(h_object: HANDLE) -> BOOL;
    }

    struct SearchState {
        current_pid: u32,
        found_hwnd: HWND,
        found: Option<ConflictingDesktopInstance>,
    }

    unsafe fn query_process_image_path(pid: u32) -> Option<PathBuf> {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(handle);
        if ok == 0 || size == 0 {
            return None;
        }
        let path_str = String::from_utf16_lossy(&buf[..size as usize]);
        Some(PathBuf::from(path_str))
    }

    unsafe fn has_privilege_mismatch(pid: u32) -> bool {
        let handle = OpenProcess(PROCESS_QUERY_INFORMATION, 0, pid);
        if handle.is_null() {
            true
        } else {
            CloseHandle(handle);
            false
        }
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam as *mut SearchState);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut window_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut window_pid);
        if window_pid == 0 || window_pid == state.current_pid {
            return 1;
        }
        let mut class_buf = [0u16; 256];
        let class_len = GetClassNameW(hwnd, class_buf.as_mut_ptr(), class_buf.len() as i32);
        if class_len <= 0 {
            return 1;
        }
        let class_name = String::from_utf16_lossy(&class_buf[..class_len as usize]);
        if class_name != "Tauri Window" {
            return 1;
        }
        let Some(exe_path) = query_process_image_path(window_pid) else {
            return 1;
        };
        let is_dda_desktop = Path::new(&exe_path)
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.eq_ignore_ascii_case("dda-desktop.exe"))
            .unwrap_or(false);
        if !is_dda_desktop {
            return 1;
        }
        let privilege_mismatch = has_privilege_mismatch(window_pid);
        state.found_hwnd = hwnd;
        state.found = Some(ConflictingDesktopInstance {
            pid: window_pid,
            executable: Some(exe_path),
            privilege_mismatch,
        });
        0
    }

    pub fn detect_and_focus_conflicting_desktop(focus: bool) -> Option<ConflictingDesktopInstance> {
        let mut state = SearchState {
            current_pid: std::process::id(),
            found_hwnd: std::ptr::null_mut(),
            found: None,
        };
        unsafe {
            EnumWindows(enum_windows_cb, &mut state as *mut SearchState as LPARAM);
            if focus && !state.found_hwnd.is_null() {
                let _ = ShowWindow(state.found_hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(state.found_hwnd);
            }
        }
        state.found
    }
}

#[cfg(windows)]
fn report_webview_failure(detail: &str) {
    let exe_path = std::env::current_exe().ok();
    let conflict = is_webview_profile_conflict_error(detail)
        .then(|| webview_conflict_win32::detect_and_focus_conflicting_desktop(true))
        .flatten();
    if let Some(instance) = &conflict {
        append_desktop_log(&format!(
            "webview conflict detected | existing_pid={} | privilege_mismatch={} | existing_exe={}",
            instance.pid,
            instance.privilege_mismatch,
            instance
                .executable
                .as_deref()
                .map(|p| p.display().to_string())
                .unwrap_or_default()
        ));
    }
    let message = format_webview_failure_message(detail, exe_path.as_deref(), conflict.as_ref());
    rfd::MessageDialog::new()
        .set_title("dda")
        .set_description(message)
        .set_level(rfd::MessageLevel::Error)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run() {
    run_with_context(tauri::generate_context!());
}

pub fn run_with_context(context: tauri::Context<tauri::Wry>) {
    let _ = log::set_logger(&DESKTOP_LOGGER).map(|()| log::set_max_level(log::LevelFilter::Warn));
    if let Ok(mut slot) = WEBVIEW_CREATE_FAILURE.lock() {
        *slot = None;
    }
    let app = tauri::Builder::default()
        .manage(AppState::default())
        .setup(|app| {
            if let Err(error) = ensure_main_window(app) {
                log::error!("{error}");
                #[cfg(windows)]
                report_webview_failure(&error);
                return Err(error.into());
            }
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                sweep_stale_task_image_files();
                if runtime_entrypoint(&app_handle).is_ok() {
                    let status = local_context_status();
                    let _ = app_handle.emit("context-sidecar-status", &status);
                }
            });
            // Balloon notifications ride the main-window message pump. A
            // failed install must never abort startup.
            if let Err(error) = notifications::initialize(app) {
                log::warn!("desktop notifications unavailable: {error}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Focus clears the taskbar attention flash a notice requested.
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                let _ = window.request_user_attention(None);
            }
        })
        .invoke_handler(tauri::generate_handler![
            host_now_ms,
            runtime_snapshot,
            model_config,
            save_model_config,
            provider_secret_status,
            system_env_var_status,
            save_provider_secret,
            provider_model_catalog,
            fetch_provider_models,
            save_provider_model_catalog,
            configured_model_ids,
            runtime_process_status,
            get_runtime_info,
            set_runtime_override,
            context_sidecar_status,
            choose_workspace,
            set_workspace,
            default_workspace,
            workspace_occupancy_status,
            list_workspace,
            read_workspace_file,
            read_workspace_media,
            list_threads,
            runtime_dashboard,
            runtime_timeline_page,
            get_thread,
            list_thread_events,
            diagnose_task_error_index,
            diagnose_task_preview,
            diagnose_rsi_summary,
            archive_thread_events,
            archive_threads,
            vacuum_event_store,
            storage_capacity,
            archive_stale_events,
            fork_thread,
            rebind_thread_workspace,
            list_execution_state,
            get_execution_state,
            reconcile_execution_state,
            cancel_execution_approval,
            revoke_execution_lease,
            reconcile_runtime_state,
            export_data,
            save_task_result,
            list_skills,
            skill_action,
            list_councils,
            council_action,
            list_connectors,
            list_connector_templates,
            connector_action,
            list_schedules,
            schedule_action,
            superagent_action,
            bothub_action,
            wechat_action,
            list_memories,
            memory_action,
            list_dream_runs,
            run_dream,
            dream_maintenance_status,
            start_dream_maintenance,
            stop_dream_maintenance,
            list_plugin_governance,
            plugin_action,
            list_evolution,
            evolution_action,
            run_model_task,
            read_clipboard_images,
            reveal_in_file_manager,
            open_artifact_path,
            cancel_model_task,
            resolve_runtime_approval,
            resolve_runtime_clarification,
            steer_runtime_task,
            desktop_settings,
            save_desktop_settings,
            notifications::show_desktop_notification,
            access_mode,
            set_access_mode
        ])
        .build(context)
        .expect("error while building dda");
    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            let state = app_handle.state::<AppState>();
            let _ = cancel_all_runtime_processes(state.inner());
            shutdown_query_worker(state.inner());
            let _ = stop_dream_maintenance_impl(&app_handle, &state.dream_maintenance);
            notifications::shutdown();
        }
    });
}

fn sweep_stale_task_image_files() {
    let Some(app_data) = local_app_data_dir() else {
        return;
    };
    let dirs = [
        app_data.join("hmCodex").join("tmp"),
        app_data
            .join("hmCodex")
            .join("journal")
            .join("windows-desktop"),
    ];
    for dir in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.starts_with("task-images-") && name.ends_with(".json") {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

#[cfg(test)]
mod desktop_log_tests {
    use super::*;

    #[test]
    fn civil_from_days_matches_known_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(18_993), (2022, 1, 1));
        assert_eq!(civil_from_days(19_000), (2022, 1, 8));
        // 2024 is a leap year: Feb 29 2024 = 19782 days after the epoch.
        assert_eq!(civil_from_days(19_781), (2024, 2, 28));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
    }

    #[test]
    fn iso_utc_from_ms_formats_known_instant() {
        // The famous 1234567890-second moment.
        assert_eq!(
            iso_utc_from_ms(1_234_567_890_123),
            "2009-02-13T23:31:30.123Z"
        );
        assert_eq!(iso_utc_from_ms(0), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn desktop_log_dir_targets_hmcodex_logs() {
        let dir = desktop_log_dir().expect("LOCALAPPDATA exists on Windows test hosts");
        assert!(dir.ends_with("hmCodex/logs"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_reads_stay_on_the_lightweight_reader() {
        assert!(is_history_read(&["thread-events", "--thread-id", "test", "--limit", "100"]));
        assert!(is_history_read(&["dashboard", "--summary", "true"]));
        assert!(is_history_read(&["thread", "--operation", "list", "--summary", "true"]));
        assert!(is_history_read(&["thread", "--operation", "get", "--summary", "true"]));
        for args in [vec!["dashboard"], vec!["dashboard", "--summary", "false"],
            vec!["recovery"], vec!["thread", "--operation", "fork", "--summary", "true"]] {
            assert!(!is_history_read(&args));
        }
    }

    #[test]
    fn query_worker_lanes_isolate_history_reads_from_heavy_commands() {
        // Fast read-only history queries stay on their own dedicated worker lane.
        assert_eq!(
            query_worker_lane(&["thread-events", "--thread-id", "t1"]),
            QueryWorkerLane::History
        );
        assert_eq!(
            query_worker_lane(&["dashboard", "--summary", "true"]),
            QueryWorkerLane::History
        );
        assert_eq!(
            query_worker_lane(&["thread", "--operation", "list", "--summary", "true"]),
            QueryWorkerLane::History
        );
        assert_eq!(
            query_worker_lane(&["thread", "--operation", "get", "--summary", "true"]),
            QueryWorkerLane::History
        );

        // Lightweight general host queries share the general worker lane.
        assert_eq!(query_worker_lane(&["health"]), QueryWorkerLane::General);
        assert_eq!(
            query_worker_lane(&["memory", "--operation", "list"]),
            QueryWorkerLane::General
        );
        assert_eq!(
            query_worker_lane(&["plugin", "--operation", "list"]),
            QueryWorkerLane::General
        );
        assert_eq!(
            query_worker_lane(&["dream", "--operation", "list"]),
            QueryWorkerLane::General
        );
        assert_eq!(
            query_worker_lane(&["capacity"]),
            QueryWorkerLane::General
        );
        assert_eq!(
            query_worker_lane(&["superagent", "--operation", "status"]),
            QueryWorkerLane::General
        );
        assert_eq!(
            query_worker_lane(&["superagent", "--operation", "submit", "--text", "hi"]),
            QueryWorkerLane::General
        );
        assert_eq!(
            query_worker_lane(&["bothub", "--operation", "status"]),
            QueryWorkerLane::General
        );
        for op in ["status", "update", "config", "enable", "disable"] {
            assert_eq!(
                query_worker_lane(&["wechat", "--operation", op]),
                QueryWorkerLane::General,
                "expected general lane for wechat {op}"
            );
        }
        for op in ["poll-once", "qr-start", "qr-poll", "reply", "send", "logout"] {
            assert_eq!(
                query_worker_lane(&["wechat", "--operation", op]),
                QueryWorkerLane::Wechat,
                "expected dedicated wechat lane for wechat {op}"
            );
        }

        // Heavy/long-running commands must run in isolated child processes so
        // they never head-of-line block history or general queries.
        for args in [
            vec![],
            vec!["task", "--prompt", "hi"],
            vec!["supervise"],
            vec!["dream", "supervise"],
            vec!["dream", "--operation", "run"],
            vec!["dream", "--operation", "daemon"],
            vec!["superagent", "--operation", "tick"],
            vec!["superagent", "--operation", "poll-channels"],
            vec!["superagent", "--operation", "adopt", "--ticket-id", "sa-1"],
            vec!["superagent", "--operation", "discard", "--ticket-id", "sa-1"],
            vec!["superagent", "--operation", "daemon"],
            vec!["superagent", "--operation", "run-worker"],
            vec!["superagent", "--operation", "submit", "--spawn-now"],
            vec!["bothub", "--operation", "send", "--room-id", "r1", "--text", "hi"],
            vec!["wechat", "--operation", "daemon"],
            vec!["wechat", "--operation", "login"],
            vec!["recovery", "--workspace", "C:/repo"],
            vec!["dashboard", "--timeline-limit", "0"],
            vec!["dashboard"],
            vec!["harness-events", "vacuum"],
            vec!["harness-events", "archive-thread", "--thread-id", "t1"],
            vec!["read-model", "--timeline-cursor", "0", "--timeline-limit", "50"],
            vec!["rebuild-read-model"],
            vec!["export-data", "--scope", "all"],
            vec!["support-bundle"],
        ] {
            assert_eq!(
                query_worker_lane(&args),
                QueryWorkerLane::IsolatedProcess,
                "expected isolated process for {args:?}"
            );
        }

        let entry = query_worker_entrypoint(Path::new("C:/app/runtime/src/index.mjs"));
        assert!(entry.ends_with(Path::new("host").join("query-worker.mjs")));
    }

    #[test]
    fn side_process_admission_asks_jev_only_for_a_memory_read() {
        assert_eq!(
            side_process_admission(false, &["recovery"]),
            SideProcessAdmission::Spawn
        );
        assert_eq!(
            side_process_admission(true, &["thread-events", "--thread-id", "t"]),
            SideProcessAdmission::Spawn
        );
        assert_eq!(
            side_process_admission(true, &["memory", "--operation", "list"]),
            SideProcessAdmission::AskJev
        );
        assert_eq!(
            side_process_admission(true, &["memories", "get", "--memory-id", "m"]),
            SideProcessAdmission::AskJev
        );
        assert_eq!(
            side_process_admission(true, &["memory", "--operation", "retract"]),
            SideProcessAdmission::Defer
        );
        assert_eq!(
            side_process_admission(true, &["dashboard"]),
            SideProcessAdmission::Defer
        );
    }

    #[test]
    fn task_response_preserves_runtime_identity_for_desktop() {
        let response: RuntimeTaskResponse = serde_json::from_value(serde_json::json!({
            "ok": true, "runId": "runtime-run-1", "text": "done"
        }))
        .unwrap();
        assert_eq!(response.run_id.as_deref(), Some("runtime-run-1"));
        let forwarded = serde_json::to_value(response).unwrap();
        assert_eq!(forwarded["runId"], "runtime-run-1");
        let legacy: RuntimeTaskResponse =
            serde_json::from_value(serde_json::json!({ "ok": false, "error": "FAILED" })).unwrap();
        assert!(legacy.run_id.is_none());
    }

    #[test]
    fn release_gate_accepts_controlled_and_rejects_retired_or_invalid() {
        for channel in ["WINDOWS_PHASE1_READ_ONLY", "LINUX_CLI_READ_ONLY", "WINDOWS_MVP_PRE_PHASE1"] {
            assert_eq!(
                validate_release_mode(channel, None).unwrap_err(),
                "RELEASE_CHANNEL_RETIRED"
            );
        }
        for channel in ["", "phase1", "WINDOWS_PHASE1_5_CONTROlLED"] {
            assert_eq!(
                validate_release_mode(channel, None).unwrap_err(),
                "RELEASE_CHANNEL_INVALID"
            );
        }
        for channel in ["WINDOWS_PHASE1_5_CONTROLLED", "WINDOWS_FULL_LOCAL"] {
            assert!(validate_release_mode(channel, None).is_ok());
            assert!(validate_release_mode(channel, Some("CONTROLLED")).is_ok());
        }
        assert_eq!(
            validate_release_mode("WINDOWS_PHASE1_5_CONTROLLED", Some("READ_ONLY")).unwrap_err(),
            "EXECUTION_MODE_INVALID"
        );
        assert!(validate_release_mode("WINDOWS_FULL_LOCAL", Some("unknown")).is_err());
    }
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn configured_model_ids_respects_state_and_executor_allowlist() {
        let document = serde_json::json!({
            "model": "primary",
            "models": [
                { "modelId": "a", "model": "model-a" },
                { "modelId": "b", "model": "model-b", "state": "DISABLED" },
                { "modelId": "c", "model": "model-c" }
            ],
            "roleBindings": { "executor": { "allowList": ["a"] } }
        });
        assert_eq!(configured_model_ids_from(&document, "primary"), vec!["primary", "model-a", "a"]);
        let open = serde_json::json!({ "models": [{ "modelId": "c", "model": "model-c" }] });
        assert_eq!(configured_model_ids_from(&open, "primary"), vec!["primary", "model-c", "c"]);
    }

    #[test]
    fn model_config_uses_runtime_json_field_names() {
        let config: ModelConfig = serde_json::from_value(serde_json::json!({
            "schemaVersion": "1.0",
            "provider": "compatible",
            "protocol": "chat-completions",
            "model": "custom-model",
            "baseURL": "https://models.example/v1",
            "apiKeyEnv": "CUSTOM_API_KEY",
            "verifier": {
                "criteria": ["只输出结论"],
                "repetitions": 3,
                "maxComparisons": 8,
                "passThreshold": 0.95
            },
            "decision": {
                "fallback": {
                    "enabled": true,
                    "model": "gemini-decision-1",
                    "apiKeyEnv": "OPENCODE_GO_API_KEY"
                }
            }
        }))
        .unwrap();
        assert_eq!(
            config.base_url.as_deref(),
            Some("https://models.example/v1")
        );
        let serialized = serde_json::to_value(config).unwrap();
        assert_eq!(serialized["baseURL"], "https://models.example/v1");
        assert!(serialized.get("baseUrl").is_none());
        assert_eq!(serialized["verifier"]["repetitions"], 3);
        assert_eq!(serialized["verifier"]["criteria"][0], "只输出结论");
        assert_eq!(serialized["decision"]["fallback"]["model"], "gemini-decision-1");
        assert_eq!(serialized["decision"]["fallback"]["apiKeyEnv"], "OPENCODE_GO_API_KEY");
        // 未配置时必须整体省略，避免写出空对象覆盖 runtime 默认值。
        let bare: ModelConfig = serde_json::from_value(serde_json::json!({
            "schemaVersion": "1.0",
            "provider": "compatible",
            "protocol": "chat-completions",
            "model": "custom-model",
            "apiKeyEnv": "CUSTOM_API_KEY"
        }))
        .unwrap();
        let bare_serialized = serde_json::to_value(bare).unwrap();
        assert!(bare_serialized.get("verifier").is_none());
    }

    #[test]
    fn model_config_migrates_retired_opencode_go_model_alias() {
        let mut config = default_model_config();
        config.model = "mimo-v2.6".to_string();
        let migrated = normalize_legacy_model_alias(config);
        assert_eq!(migrated.model, "mimo-v2.6-pro");

        let mut other_route = default_model_config();
        other_route.model = "mimo-v2.6".to_string();
        other_route.base_url = Some("https://gateway.example/v1".to_string());
        assert_eq!(normalize_legacy_model_alias(other_route).model, "mimo-v2.6");
    }

    #[test]
    fn model_config_save_preserves_advanced_fields_and_replaces_existing_file() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("model-config.json");
        fs::write(
            &path,
            r#"{"models":[{"modelId":"backup"}],"roleBindings":{"executor":"backup"}}"#,
        )
        .unwrap();
        let mut config = default_model_config();
        config.model = "first-model".to_string();
        config.decision = Some(serde_json::json!({
            "fallback": {
                "enabled": true,
                "model": "gemini-decision-1"
            }
        }));
        persist_model_config(&path, &config).unwrap();
        config.model = "second-model".to_string();
        persist_model_config(&path, &config).unwrap();

        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["model"], "second-model");
        assert_eq!(saved["decision"]["fallback"]["model"], "gemini-decision-1");
        assert_eq!(saved["models"][0]["modelId"], "backup");
        assert_eq!(saved["roleBindings"]["executor"], "backup");
        assert!(saved.get("verifier").is_none());
    }

    #[test]
    fn model_config_save_preserves_provider_model_catalogs() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("model-config.json");
        fs::write(
            &path,
            r#"{"schemaVersion":"1.0","provider":"deepseek","protocol":"deepseek-harness","model":"deepseek-chat","baseURL":"https://api.deepseek.com","apiKeyEnv":"DEEPSEEK_API_KEY","headers":{"X-Tenant":"a"},"sessionHeader":"x-session","models":[{"modelId":"keep-me"}],"roleBindings":{"executor":"keep-me"},"providerModelCatalogs":[{"providerKey":"opencode-go","models":[{"id":"old","displayName":"Old"}]}]}"#,
        )
        .unwrap();
        let mut config = default_model_config();
        config.model = "changed-model".to_string();
        persist_model_config(&path, &config).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["model"], "changed-model");
        assert_eq!(saved["providerModelCatalogs"][0]["providerKey"], "opencode-go");
        assert_eq!(saved["providerModelCatalogs"][0]["models"][0]["displayName"], "Old");
        assert_eq!(saved["models"][0]["modelId"], "keep-me");
        assert_eq!(saved["roleBindings"]["executor"], "keep-me");
        assert_eq!(saved["headers"]["X-Tenant"], "a");
        assert_eq!(redact_catalog_message("Bearer sk-secret"), "获取可用模型失败。");
        assert_eq!(
            redact_catalog_message("获取可用模型失败（HTTP 404）。"),
            "获取可用模型失败（HTTP 404）。"
        );
    }

    #[test]
    fn model_config_save_round_trips_verifier_section() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("model-config.json");
        let mut config = default_model_config();
        config.verifier = Some(serde_json::json!({
            "criteria": ["只输出结论", "禁止编造路径"],
            "repetitions": 4,
            "maxComparisons": 16,
            "pivots": 2,
            "maxPromptChars": 60000,
            "seed": 2026,
            "passThreshold": 0.9,
            "failThreshold": 0.5
        }));
        persist_model_config(&path, &config).unwrap();

        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["verifier"]["repetitions"], 4);
        assert_eq!(saved["verifier"]["criteria"].as_array().unwrap().len(), 2);
        assert_eq!(saved["verifier"]["passThreshold"], 0.9);

        // 写回时也要能原样读回，并在清空后从文件中删除。
        let reloaded: ModelConfig = serde_json::from_value(saved.clone()).unwrap();
        assert!(reloaded.verifier.is_some());
        config.verifier = None;
        persist_model_config(&path, &config).unwrap();
        let cleared: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(cleared.get("verifier").is_none());
        assert_eq!(cleared["model"], config.model);
    }

    #[test]
    fn model_config_custom_instructions_round_trip_and_clear() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("model-config.json");
        fs::write(&path, r#"{"models":[{"modelId":"backup"}],"roleBindings":{"executor":"backup"}}"#).unwrap();
        let mut config = default_model_config();
        config.custom_instructions = Some("  每次回复都使用中文。\n\t先给结论。  ".to_string());
        let config = validate_model_config(config).unwrap();
        persist_model_config(&path, &config).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["customInstructions"], "每次回复都使用中文。\n\t先给结论。");
        assert_eq!(saved["roleBindings"]["executor"], "backup");
        let mut reloaded: ModelConfig = serde_json::from_value(saved).unwrap();
        assert_eq!(reloaded.custom_instructions, config.custom_instructions);
        reloaded.custom_instructions = Some("  \n".to_string());
        let cleared = validate_model_config(reloaded).unwrap();
        persist_model_config(&path, &cleared).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(saved.get("customInstructions").is_none());
        assert_eq!(saved["models"][0]["modelId"], "backup");
        let mut config = default_model_config();
        config.custom_instructions = Some("中".repeat(8000));
        assert!(validate_model_config(config.clone()).is_ok());
        config.custom_instructions = Some("😀".repeat(4001));
        assert!(validate_model_config(config.clone()).is_err());
        config.custom_instructions = Some("a\0b".to_string());
        assert!(validate_model_config(config).is_err());
    }

    #[test]
    fn model_config_reasoning_effort_round_trips_and_validates() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("model-config.json");
        fs::write(&path, r#"{"models":[{"modelId":"backup"}]}"#).unwrap();

        let mut config = default_model_config();
        config.reasoning_effort = Some("HIGH".to_string());
        let validated = validate_model_config(config).unwrap();
        assert_eq!(validated.reasoning_effort.as_deref(), Some("high"));
        persist_model_config(&path, &validated).unwrap();

        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["reasoningEffort"], "high");
        assert_eq!(saved["models"][0]["modelId"], "backup");

        let mut reloaded: ModelConfig = serde_json::from_value(saved).unwrap();
        assert_eq!(reloaded.reasoning_effort.as_deref(), Some("high"));

        reloaded.reasoning_effort = Some("none".to_string());
        let off = validate_model_config(reloaded).unwrap();
        assert_eq!(off.reasoning_effort.as_deref(), Some("off"));

        let mut auto_cfg = off.clone();
        auto_cfg.reasoning_effort = Some("auto".to_string());
        let cleared = validate_model_config(auto_cfg).unwrap();
        assert_eq!(cleared.reasoning_effort, None);
        persist_model_config(&path, &cleared).unwrap();
        let after_clear: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(after_clear.get("reasoningEffort").is_none());

        let mut bad = default_model_config();
        bad.reasoning_effort = Some("extreme".to_string());
        assert!(validate_model_config(bad).is_err());

        assert_eq!(
            normalize_reasoning_effort(Some("auto".to_string()), true).unwrap().as_deref(),
            Some("auto")
        );

        let mut per_model = default_model_config();
        let mut efforts = std::collections::BTreeMap::new();
        efforts.insert("deepseek-v4.1-flash".to_string(), "HIGH".to_string());
        efforts.insert("step-5".to_string(), "none".to_string());
        efforts.insert("gpt-5".to_string(), "auto".to_string());
        per_model.model_reasoning_efforts = Some(efforts);
        let validated_map = validate_model_config(per_model).unwrap();
        persist_model_config(&path, &validated_map).unwrap();
        let saved_map: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved_map["modelReasoningEfforts"]["deepseek-v4.1-flash"], "high");
        assert_eq!(saved_map["modelReasoningEfforts"]["step-5"], "off");
        assert_eq!(saved_map["modelReasoningEfforts"]["gpt-5"], "auto");

        let mut dup = default_model_config();
        let mut dup_efforts = std::collections::BTreeMap::new();
        dup_efforts.insert("Step-5".to_string(), "low".to_string());
        dup_efforts.insert("step-5".to_string(), "high".to_string());
        dup.model_reasoning_efforts = Some(dup_efforts);
        assert!(validate_model_config(dup).is_err());

        let mut invalid_val = default_model_config();
        let mut bad_efforts = std::collections::BTreeMap::new();
        bad_efforts.insert("step-5".to_string(), "turbo".to_string());
        invalid_val.model_reasoning_efforts = Some(bad_efforts);
        assert!(validate_model_config(invalid_val).is_err());
    }

    #[test]
    fn model_config_vision_model_round_trips_and_validates() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("model-config.json");
        fs::write(&path, r#"{"models":[{"modelId":"backup"}]}"#).unwrap();

        let mut config = default_model_config();
        config.model = "deepseek-v4.1-flash".to_string();
        config.vision_model = Some("  gemini-2.5-pro  ".to_string());
        let validated = validate_model_config(config).unwrap();
        assert_eq!(validated.vision_model.as_deref(), Some("gemini-2.5-pro"));
        persist_model_config(&path, &validated).unwrap();

        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["visionModel"], "gemini-2.5-pro");
        assert_eq!(saved["models"][0]["modelId"], "backup");

        let mut reloaded: ModelConfig = serde_json::from_value(saved).unwrap();
        assert_eq!(reloaded.vision_model.as_deref(), Some("gemini-2.5-pro"));

        reloaded.vision_model = Some("   ".to_string());
        let cleared = validate_model_config(reloaded).unwrap();
        assert_eq!(cleared.vision_model, None);
        persist_model_config(&path, &cleared).unwrap();
        let after_clear: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(after_clear.get("visionModel").is_none());

        let mut invalid = default_model_config();
        invalid.vision_model = Some("invalid vision id with spaces".to_string());
        assert!(validate_model_config(invalid).is_err());
    }

    #[test]
    fn model_config_rejects_embedded_credentials_and_invalid_env_names() {
        let mut config = default_model_config();
        config.base_url = Some("https://secret@example.com/v1".to_string());
        assert!(validate_model_config(config).is_err());

        let mut config = default_model_config();
        config.api_key_env = "actual-key-value".to_string();
        assert!(validate_model_config(config).is_err());
    }

    #[test]
    fn rejects_ungranted_workspace() {
        let error = list_workspace_impl(None, "").unwrap_err();
        assert!(error.contains("尚未授权"));
    }

    #[test]
    fn rejects_absolute_and_parent_paths() {
        let directory = tempdir().unwrap();
        assert!(resolve_within(directory.path(), "../outside").is_err());
        assert!(resolve_within(directory.path(), "./inside").is_err());
        assert!(resolve_within(
            directory.path(),
            directory.path().to_string_lossy().as_ref()
        )
        .is_err());
    }

    #[test]
    fn lists_directories_before_files() {
        let directory = tempdir().unwrap();
        fs::create_dir(directory.path().join("z-dir")).unwrap();
        fs::write(directory.path().join("a-file.txt"), b"hello").unwrap();
        let root = directory.path().canonicalize().unwrap();

        let entries = list_workspace_impl(Some(&root), "").unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "z-dir");
        assert_eq!(entries[1].name, "a-file.txt");
    }

    #[test]
    fn truncates_preview_and_hashes_returned_bytes() {
        let directory = tempdir().unwrap();
        fs::write(directory.path().join("sample.txt"), b"abcdef").unwrap();
        let root = directory.path().canonicalize().unwrap();

        let file = read_workspace_file_impl(Some(&root), "sample.txt", Some(3)).unwrap();
        assert_eq!(file.content, "abc");
        assert_eq!(file.total_bytes, 6);
        assert!(file.truncated);
        assert_eq!(
            file.content_digest,
            "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn suppresses_binary_content() {
        let directory = tempdir().unwrap();
        let mut file = File::create(directory.path().join("image.bin")).unwrap();
        file.write_all(&[0, 159, 146, 150]).unwrap();
        let root = directory.path().canonicalize().unwrap();

        let result = read_workspace_file_impl(Some(&root), "image.bin", None).unwrap();
        assert!(result.binary);
        assert!(result.content.is_empty());
    }

    #[test]
    fn allows_large_explicit_html_preview_and_validates_openable_artifacts() {
        let directory = tempdir().unwrap();
        let large_html = "a".repeat(400 * 1024);
        fs::write(directory.path().join("drama.html"), large_html.as_bytes()).unwrap();
        fs::write(directory.path().join("clip.mp4"), b"ftypisom").unwrap();
        let root = directory.path().canonicalize().unwrap();

        let default_capped = read_workspace_file_impl(Some(&root), "drama.html", None).unwrap();
        assert!(default_capped.truncated);

        let full_html =
            read_workspace_file_impl(Some(&root), "drama.html", Some(12 * 1024 * 1024)).unwrap();
        assert!(!full_html.truncated);
        assert_eq!(full_html.content.len(), 400 * 1024);

        let media = read_workspace_media_impl(Some(&root), "clip.mp4").unwrap();
        assert_eq!(media.mime_type, "video/mp4");
        assert_eq!(media.base64_data, "ZnR5cGlzb20=");

        fs::write(directory.path().join("arch.png"), b"\x89PNG").unwrap();
        let img = read_workspace_media_impl(Some(&root), "arch.png").unwrap();
        assert_eq!(img.mime_type, "image/png");
        assert!(!img.base64_data.is_empty());

        assert!(validate_openable_artifact_extension(Path::new("demo.mp4")).is_ok());
        assert!(validate_openable_artifact_extension(Path::new("demo.html")).is_ok());
        assert!(validate_openable_artifact_extension(Path::new("run.exe")).is_err());
        assert!(validate_openable_artifact_extension(Path::new("script.ps1")).is_err());
    }

    #[test]
    fn rejects_links_that_resolve_outside_the_workspace() {
        let workspace = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let outside_file = outside.path().join("secret.txt");
        fs::write(&outside_file, b"outside").unwrap();
        let link = workspace.path().join("linked.txt");

        if create_file_symlink(&outside_file, &link).is_err() {
            // Windows may require Developer Mode or elevated symlink privileges.
            return;
        }
        let root = workspace.path().canonicalize().unwrap();
        let error = resolve_within(&root, "linked.txt").unwrap_err();
        assert!(error.contains("超出"));
    }

    #[test]
    fn parses_runtime_health_route_without_credentials() {
        let health = parse_runtime_health_line(
            r#"{"ok":true,"runtime":{"node":"v22.1.0","platform":"win32"},"config":{"path":"C:\\Users\\tester\\AppData\\Local\\hmCodex\\model-config.json","loaded":true},"model":{"provider":"openai","protocol":"responses","model":"gpt-4.1-mini"}}"#,
        )
        .unwrap();
        assert!(health.ok);
        assert_eq!(health.runtime.unwrap().node.as_deref(), Some("v22.1.0"));
        assert!(health.config.unwrap().loaded);
        assert_eq!(health.model.unwrap().provider, "openai");
        assert!(health.error.is_none());
    }

    #[test]
    fn reports_idle_runtime_process_status() {
        let state = AppState::default();
        let status = runtime_process_status_impl(&state).unwrap();
        assert!(!status.running);
        assert_eq!(status.pid, None);
        assert_eq!(status.started_at_ms, None);
        assert_eq!(status.last_heartbeat_at_ms, None);
        assert!(!status.healthy);
    }

    #[test]
    fn detects_a_stale_runtime_heartbeat_with_a_bounded_timeout() {
        assert!(!runtime_heartbeat_is_stale(Some(10_000), 39_999));
        assert!(runtime_heartbeat_is_stale(Some(10_000), 40_001));
        assert!(runtime_heartbeat_is_stale(None, 1));
    }

    #[test]
    fn process_heartbeat_line_is_the_side_channel_marker_only() {
        assert!(process_heartbeat_line(
            "{\"type\":\"runtime_heartbeat\",\"emittedAtMs\":1}\n"
        ));
        assert!(!process_heartbeat_line(
            "{\"type\":\"runtime_event\",\"kind\":\"runtime.heartbeat\"}\n"
        ));
        assert!(!process_heartbeat_line("workspace-failure\n"));
        let padded = format!(
            "{{\"type\":\"runtime_heartbeat\",\"pad\":\"{}\"}}\n",
            "x".repeat(300)
        );
        assert!(!process_heartbeat_line(&padded));
    }

    #[test]
    fn live_process_heartbeat_tolerates_a_blocked_event_loop_until_the_stall_ceiling() {
        let now = Instant::now();
        let started = now.checked_sub(Duration::from_secs(10)).unwrap();
        let recent_process = now.checked_sub(Duration::from_secs(1)).unwrap();
        let blocked_stdout = now.checked_sub(Duration::from_secs(40)).unwrap();
        assert!(!runtime_liveness_is_stale(
            true,
            Some(started),
            Some(blocked_stdout),
            true,
            Some(recent_process),
            now,
        ));
        let stalled_stdout = now
            .checked_sub(Duration::from_millis(RUNTIME_EVENT_LOOP_STALL_MS + 1))
            .unwrap();
        assert!(runtime_liveness_is_stale(
            true,
            Some(started),
            Some(stalled_stdout),
            true,
            Some(recent_process),
            now,
        ));
        let dead_process = now
            .checked_sub(Duration::from_millis(RUNTIME_HEARTBEAT_TIMEOUT_MS + 1))
            .unwrap();
        assert!(runtime_liveness_is_stale(
            true,
            Some(started),
            Some(now),
            true,
            Some(dead_process),
            now,
        ));
        assert!(runtime_liveness_is_stale(
            true,
            Some(started),
            Some(dead_process),
            false,
            None,
            now,
        ));
    }

    #[test]
    fn watchdog_preserves_live_run_heartbeat_timeout() {
        assert!(!runtime_watchdog_should_stop(false, None));
        assert!(runtime_watchdog_should_stop(true, None));
    }

    #[test]
    fn watchdog_keeps_heartbeating_terminal_process_alive_after_grace() {
        for elapsed in [0, RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS, RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS + 1, u64::MAX] {
            assert!(!runtime_watchdog_should_stop(false, Some(elapsed)));
        }
    }

    #[test]
    fn watchdog_stops_stale_terminal_process_only_after_grace() {
        for elapsed in [0, RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS - 1, RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS] {
            assert!(!runtime_watchdog_should_stop(true, Some(elapsed)));
        }
        assert!(runtime_watchdog_should_stop(true, Some(RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS + 1)));
    }

    #[test]
    fn watchdog_requires_current_staleness_after_terminal_grace() {
        let now_ms = RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS + RUNTIME_HEARTBEAT_TIMEOUT_MS + 1;
        let terminal_for_ms = Some(now_ms);
        assert!(runtime_watchdog_should_stop(runtime_heartbeat_is_stale(Some(0), now_ms), terminal_for_ms));
        assert!(!runtime_watchdog_should_stop(runtime_heartbeat_is_stale(Some(now_ms), now_ms), terminal_for_ms));
        let last_heartbeat = Some(now_ms - RUNTIME_HEARTBEAT_TIMEOUT_MS);
        assert!(!runtime_watchdog_should_stop(runtime_heartbeat_is_stale(last_heartbeat, now_ms), terminal_for_ms));
        assert!(runtime_watchdog_should_stop(runtime_heartbeat_is_stale(last_heartbeat, now_ms + 1), terminal_for_ms));
    }

    #[test]
    fn watchdog_monotonic_staleness_ignores_wall_clock_jumps() {
        let state = AppState::default();
        let session = reserve_runtime_launch(&state, Some("clock-jump")).unwrap();
        let base = Instant::now();
        {
            let mut slots = state.runtime_slots.lock().unwrap();
            let slot = slots.get_mut(&session).unwrap();
            slot.pid = Some(16244);
            // Simulate VMAgent jumping unix_time_ms forward by 6+ minutes while
            // monotonic Instant only advanced by 2 seconds since last heartbeat.
            slot.started_at_ms = Some(1_000);
            slot.last_heartbeat_at_ms = Some(1_000);
            slot.started_at = Some(base);
            slot.last_heartbeat_at = Some(base);
            slot.heartbeat_seen = true;
        }
        assert!(!runtime_slot_is_stale(
            true,
            Some(base),
            Some(base),
            base + Duration::from_secs(2),
        ));
        let status = runtime_process_status_impl(&state).unwrap();
        assert!(status.running);
        assert!(status.healthy);
    }

    #[test]
    fn watchdog_extends_parallel_slots_after_host_or_vm_suspend_and_still_times_out_if_hung() {
        assert!(!runtime_watchdog_poll_was_suspended(RUNTIME_WATCHDOG_POLL_MS));
        assert!(!runtime_watchdog_poll_was_suspended(RUNTIME_WATCHDOG_SUSPEND_GAP_MS));
        assert!(runtime_watchdog_poll_was_suspended(RUNTIME_WATCHDOG_SUSPEND_GAP_MS + 1));

        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("waiting-approval")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("starting-up")).unwrap();
        let base = Instant::now();
        let pre_suspend_startup = Duration::from_secs(10);
        {
            let mut slots = state.runtime_slots.lock().unwrap();
            let slot1 = slots.get_mut(&s1).unwrap();
            slot1.pid = Some(101);
            slot1.started_at = Some(base);
            slot1.last_heartbeat_at = Some(base + Duration::from_secs(2));
            slot1.started_at_ms = Some(100_000);
            slot1.last_heartbeat_at_ms = Some(102_000);
            slot1.heartbeat_seen = true;

            let slot2 = slots.get_mut(&s2).unwrap();
            slot2.pid = Some(102);
            slot2.started_at = Some(base);
            slot2.last_heartbeat_at = Some(base);
            slot2.started_at_ms = Some(100_000);
            slot2.last_heartbeat_at_ms = Some(100_000);
            slot2.heartbeat_seen = false;
        }

        // Host/VM pauses for 382,387 ms (~6m22s), matching the VMAgent suspend scenario.
        let poll_gap_ms = 382_387;
        assert!(runtime_watchdog_poll_was_suspended(poll_gap_ms));
        let suspended = Duration::from_millis(poll_gap_ms - RUNTIME_WATCHDOG_POLL_MS);
        let resume_at = base + pre_suspend_startup + Duration::from_millis(poll_gap_ms);
        let mut terminal_seen = Some(base + Duration::from_secs(5));

        assert!(extend_runtime_slot_after_suspend(
            &state,
            &s1,
            101,
            resume_at,
            482_387,
            suspended,
            &mut terminal_seen,
        ));
        assert!(extend_runtime_slot_after_suspend(
            &state,
            &s2,
            102,
            resume_at,
            482_387,
            suspended,
            &mut None,
        ));

        let slots = state.runtime_slots.lock().unwrap();
        let slot1 = slots.get(&s1).unwrap();
        assert_eq!(slot1.last_heartbeat_at_ms, Some(482_387));
        assert!(!runtime_slot_is_stale(
            slot1.heartbeat_seen,
            slot1.started_at,
            slot1.last_heartbeat_at,
            resume_at,
        ));
        // If the child genuinely stops heartbeating after resume, it still expires after 30s.
        assert!(!runtime_slot_is_stale(
            slot1.heartbeat_seen,
            slot1.started_at,
            slot1.last_heartbeat_at,
            resume_at + Duration::from_millis(RUNTIME_HEARTBEAT_TIMEOUT_MS),
        ));
        assert!(runtime_slot_is_stale(
            slot1.heartbeat_seen,
            slot1.started_at,
            slot1.last_heartbeat_at,
            resume_at + Duration::from_millis(RUNTIME_HEARTBEAT_TIMEOUT_MS + 1),
        ));

        // Startup grace preserves the 10s spent before suspend without counting the 382s pause.
        let slot2 = slots.get(&s2).unwrap();
        assert!(!runtime_slot_is_stale(
            slot2.heartbeat_seen,
            slot2.started_at,
            slot2.last_heartbeat_at,
            resume_at,
        ));
        let remaining_startup_ms = RUNTIME_STARTUP_GRACE_MS - duration_ms(pre_suspend_startup) - RUNTIME_WATCHDOG_POLL_MS;
        assert!(!runtime_slot_is_stale(
            slot2.heartbeat_seen,
            slot2.started_at,
            slot2.last_heartbeat_at,
            resume_at + Duration::from_millis(remaining_startup_ms),
        ));
        assert!(runtime_slot_is_stale(
            slot2.heartbeat_seen,
            slot2.started_at,
            slot2.last_heartbeat_at,
            resume_at + Duration::from_millis(remaining_startup_ms + 1),
        ));

        // Terminal shutdown grace also excludes the suspended interval.
        let terminal_for_ms = duration_ms(resume_at.saturating_duration_since(terminal_seen.unwrap()));
        assert!(terminal_for_ms < RUNTIME_TERMINAL_SHUTDOWN_GRACE_MS);
    }

    #[test]
    fn extracts_last_runtime_phase_for_watchdog_diagnostics() {
        let stdout = r#"{"type":"runtime_event","kind":"run.started","payload":{}}
{"type":"runtime_event","kind":"runtime.phase","payload":{"phase":"LEGACY_MIGRATION_CHECK"}}
"#;
        assert_eq!(runtime_last_phase(stdout).as_deref(), Some("LEGACY_MIGRATION_CHECK"));
    }

    #[test]
    fn a_running_task_does_not_need_a_command_lock_to_admit_a_side_process() {
        let state = AppState::default();
        assert!(!task_slot_active(&state));
        reserve_runtime_launch(&state, Some("session")).unwrap();
        assert!(task_slot_active(&state));
        assert_eq!(
            side_process_admission(true, &["memory", "--operation", "list"]),
            SideProcessAdmission::AskJev
        );
    }

    #[test]
    fn forwards_runtime_events_only_for_active_processes() {
        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("s1")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("s2")).unwrap();
        state.runtime_slots.lock().unwrap().get_mut(&s1).unwrap().pid = Some(41);
        state.runtime_slots.lock().unwrap().get_mut(&s2).unwrap().pid = Some(42);
        assert!(runtime_process_is_active(&state, 41));
        assert!(runtime_process_is_active(&state, 42));
        assert!(!runtime_process_is_active(&state, 99));

        state.runtime_slots.lock().unwrap().remove(&s1);
        assert!(!runtime_process_is_active(&state, 41));
        assert!(runtime_process_is_active(&state, 42));
    }

    #[test]
    fn cancellation_targets_individual_parallel_slots_without_disturbing_siblings() {
        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("session-a")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("session-b")).unwrap();
        assert_eq!(state.runtime_slots.lock().unwrap().len(), 2);

        let result = cancel_runtime_slot(&state, Some(&s1), None).unwrap();
        assert!(result.cancelled);
        assert!(slot_cancel_requested(&state, &s1).unwrap());
        assert!(!slot_cancel_requested(&state, &s2).unwrap());

        clear_runtime_launch_reservation(&state, &s1);
        assert!(!state.runtime_slots.lock().unwrap().contains_key(&s1));
        assert!(state.runtime_slots.lock().unwrap().contains_key(&s2));
    }

    #[test]
    fn cancelling_without_an_active_runtime_is_a_noop() {
        let state = AppState::default();
        let result = cancel_runtime_slot(&state, None, None).unwrap();
        assert!(!result.cancelled);
    }

    #[test]
    fn desktop_spawn_env_owns_platform_cells_and_resident_separately() {
        let root = PathBuf::from(r"C:\Users\tester\AppData\Local");
        let plan = plan_desktop_spawn_env(false, DesktopSpawnMode::SessionKeep, Some(&root));
        assert!(plan.set.iter().any(|(key, value)| key == "DDA_PLATFORM" && value == "windows-desktop"));
        assert!(plan.remove.iter().any(|key| key == "DDA_KERNEL_SANDBOX"));
        assert!(plan.remove.iter().any(|key| key == "DDA_RESIDENT_KERNEL"));
        for key in CELLS_ENV_KEYS {
            assert!(plan.remove.iter().any(|item| item == key), "{key} removed");
            assert!(plan.set.iter().all(|(name, _)| name != key));
        }
        assert!(plan.set.iter().all(|(key, _)| key != "DDA_RESIDENT_KERNEL"));
        assert_eq!(TASK_RUNTIME_SPAWN_MODE, DesktopSpawnMode::SessionKeep);
    }

    #[test]
    fn task_runtime_spawn_is_session_keep_and_queries_stay_per_invoke() {
        let task = runtime_command_for(
            Path::new("index.mjs"),
            None,
            TASK_RUNTIME_SPAWN_MODE,
        );
        let health = runtime_command(Path::new("index.mjs"), None);
        let env_val = |command: &Command, key: &str| {
            command.get_envs().find(|(name, _)| *name == key).map(|(_, value)| {
                value.map(|item| item.to_string_lossy().into_owned())
            })
        };
        assert_eq!(env_val(&task, "DDA_RESIDENT_KERNEL"), Some(None));
        assert_eq!(env_val(&task, "DDA_PLATFORM"), Some(Some("windows-desktop".to_string())));
        assert!(env_val(&task, "DDA_APP_VERSION").flatten().is_some());
        assert_eq!(env_val(&task, "DDA_KERNEL_SANDBOX"), Some(None));
        assert_eq!(env_val(&health, "DDA_PLATFORM"), Some(Some("windows-desktop".to_string())));
        assert_eq!(runtime_creation_flags(TASK_RUNTIME_SPAWN_MODE), runtime_creation_flags(DesktopSpawnMode::SessionKeep));
    }

    #[test]
    fn runtime_commands_enable_environment_proxy_only_on_node_24_or_newer() {
        for (version, expected) in [
            (Some("v20.19.0"), false),
            (Some("v22.23.4"), false),
            (Some("v23.11.0"), false),
            (Some("v24.0.0\r\n"), true),
            (Some("v25.0.0"), true),
            (Some("invalid"), false),
            (Some(""), false),
            (None, false),
        ] {
            let mut command = Command::new("node");
            add_runtime_env_proxy_arg(&mut command, version);
            command.arg("index.mjs");
            let args: Vec<_> = command.get_args().collect();
            let expected_args = if expected {
                vec!["--use-env-proxy", "index.mjs"]
            } else {
                vec!["index.mjs"]
            };
            assert_eq!(args, expected_args, "Node version: {version:?}");
        }
    }

    #[test]
    fn desktop_settings_default_off_and_round_trip_without_touching_model_config() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("hmCodex").join("desktop-settings.json");
        let missing = load_desktop_settings_from(&path).unwrap();
        assert!(!missing.experimental_code_cells);
        persist_desktop_settings_at(&path, &DesktopSettings { experimental_code_cells: true }).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["experimentalCodeCells"], true);
        assert!(saved.get("model").is_none());
        assert_ne!(path.file_name().unwrap(), "model-config.json");
        persist_desktop_settings_at(&path, &DesktopSettings { experimental_code_cells: false }).unwrap();
        assert!(!load_desktop_settings_from(&path).unwrap().experimental_code_cells);
    }

    #[test]
    fn bundled_node_exe_is_used_unless_dda_node_is_set() {
        let directory = tempdir().unwrap();
        let bundled = directory.path().join("node").join("node.exe");
        fs::create_dir_all(bundled.parent().unwrap()).unwrap();
        fs::write(&bundled, b"node").unwrap();
        assert_eq!(
            resolve_node_program(None, Some(directory.path())),
            bundled.as_os_str()
        );
        assert_eq!(
            resolve_node_program(Some(std::ffi::OsStr::new("custom-node")), Some(directory.path())),
            std::ffi::OsString::from("custom-node")
        );
        assert_eq!(
            resolve_node_program(None, None),
            std::ffi::OsString::from("node")
        );
    }

    #[test]
    fn job_object_reap_falls_back_when_assignment_fails() {
        assert_eq!(CREATE_BREAKAWAY_FROM_JOB, 0x0100_0000);
        assert!(!try_assign_kill_on_job_close(0, DesktopSpawnMode::PerInvoke));
        assert!(!try_assign_kill_on_job_close(0, DesktopSpawnMode::SessionKeep));
        assert_eq!(process_reap_plan(false), ProcessReapPlan::TaskkillTree);
        assert_eq!(process_reap_plan(true), ProcessReapPlan::JobKillOnClose);
        #[cfg(windows)]
        {
            assert_eq!(runtime_creation_flags(DesktopSpawnMode::PerInvoke), CREATE_NO_WINDOW);
            assert_eq!(
                runtime_creation_flags(DesktopSpawnMode::SessionKeep),
                CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB
            );
        }
        #[cfg(not(windows))]
        {
            assert_eq!(runtime_creation_flags(DesktopSpawnMode::PerInvoke), 0);
            assert_eq!(runtime_creation_flags(DesktopSpawnMode::SessionKeep), 0);
        }
    }

    #[cfg(windows)]
    #[test]
    fn session_keep_job_object_reaps_on_close_without_breakaway() {
        const EXPECTED_FLAGS: u32 = 0x2000;
        const BREAKAWAY_FLAG: u32 = 0x0800;
        assert_eq!(windows_job::configured_limit_flags(), EXPECTED_FLAGS);

        let mut child = Command::new("cmd.exe")
            .args(["/C", "ping -n 30 127.0.0.1 >NUL"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn dummy child");
        let job = assign_kill_on_job_close_handle(child.id(), DesktopSpawnMode::SessionKeep)
            .expect("assign session-keep job");
        let flags = windows_job::query_limit_flags(job).expect("query job limit flags");
        assert_eq!(flags & EXPECTED_FLAGS, EXPECTED_FLAGS);
        assert_eq!(flags & BREAKAWAY_FLAG, 0);

        let close_started = Instant::now();
        assert!(close_job_handle(job));
        let _status = child.wait().expect("wait for reaped child");
        assert!(
            close_started.elapsed() < Duration::from_secs(5),
            "closing the kill-on-close job handle should reap the child promptly"
        );
    }

    #[test]
    fn health_payload_keeps_cells_availability_optional() {
        let bare = parse_runtime_health_line(
            r#"{"ok":true,"runtime":{"node":"v24.0.0"},"config":{"loaded":true},"model":{"provider":"openai","protocol":"responses","model":"gpt"}}"#,
        )
        .unwrap();
        assert!(bare.cells_availability.is_none());
        let with_cells = parse_runtime_health_line(
            r#"{"ok":true,"runtime":{"node":"v22.0.0"},"cellsAvailability":{"available":false,"reason":"NODE_TOO_OLD","source":"fresh-health","sandboxAvailable":false}}"#,
        )
        .unwrap();
        let cells = with_cells.cells_availability.unwrap();
        assert!(!cells.available);
        assert_eq!(cells.reason.as_deref(), Some("NODE_TOO_OLD"));
        assert_eq!(cells.source.as_deref(), Some("fresh-health"));
        assert_eq!(cells.sandbox_available, Some(false));
    }

    #[test]
    fn ephemeral_default_workspace_excludes_install_dirs() {
        assert!(is_ephemeral_default_workspace(Path::new(r"C:\Program Files")));
        assert!(is_ephemeral_default_workspace(Path::new(r"C:\Program Files\dda")));
        assert!(is_ephemeral_default_workspace(Path::new(r"C:\Program Files (x86)\dda")));
        assert!(is_ephemeral_default_workspace(Path::new(r"D:\Program Files\dda\runtime")));
        assert!(is_ephemeral_default_workspace(Path::new(r"C:\Users\Alice\AppData\Local\dda")));
        assert!(is_ephemeral_default_workspace(Path::new(r"C:\Users\Alice\AppData\Local\dda\runtime")));
        assert!(is_ephemeral_default_workspace(Path::new(r"\\?\C:\Windows\System32")));
        assert!(is_ephemeral_default_workspace(Path::new(r"\\?\C:\")));
        assert!(is_ephemeral_default_workspace(Path::new(r"\\?\C:\Users\Alice\AppData\Local")));
        assert!(is_ephemeral_default_workspace(Path::new(r"\\?\C:\Users")));
        assert!(!is_ephemeral_default_workspace(Path::new(r"C:\Users\Alice\Projects\my-app")));
    }

    #[cfg(windows)]
    #[test]
    fn unc_root_and_suffix_ignores_verbatim_local_drive_paths() {
        assert_eq!(unc_root_and_suffix(Path::new(r"\\?\C:\Users\Alice\work")), None);
        assert_eq!(
            unc_root_and_suffix(Path::new(r"\\?\UNC\server\share\dir\file")),
            Some((r"\\server\share".to_string(), r"\dir\file".to_string()))
        );
    }

    #[test]
    fn concurrent_claims_on_non_git_workspace_share_primary_without_failing() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("hello.txt"), "hello").unwrap();
        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("non-git-1")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("non-git-2")).unwrap();
        let s3 = reserve_runtime_launch(&state, Some("non-git-3")).unwrap();

        let p1 = claim_task_workspace(&state, &s1, dir.path(), false, false).expect("task 1 claim");
        let p2 = claim_task_workspace(&state, &s2, dir.path(), false, false).expect("task 2 claim");
        let p3 = claim_task_workspace(&state, &s3, dir.path(), false, false).expect("task 3 claim");

        assert_eq!(task_worktree::directory_key(&p1), task_worktree::directory_key(dir.path()));
        assert_eq!(task_worktree::directory_key(&p2), task_worktree::directory_key(dir.path()));
        assert_eq!(task_worktree::directory_key(&p3), task_worktree::directory_key(dir.path()));
        assert!(task_worktree_info(&state, &s1).is_none());
        assert!(task_worktree_info(&state, &s2).is_none());
        assert!(task_worktree_info(&state, &s3).is_none());
    }

    #[test]
    fn concurrent_claims_on_unborn_git_repo_share_primary_without_failing() {
        let dir = tempdir().unwrap();
        let init = Command::new("git")
            .args(["init", "-b", "main"])
            .current_dir(dir.path())
            .status();
        if init.map_or(true, |s| !s.success()) {
            return;
        }
        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("unborn-1")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("unborn-2")).unwrap();

        let p1 = claim_task_workspace(&state, &s1, dir.path(), false, false).expect("task 1 claim");
        let p2 = claim_task_workspace(&state, &s2, dir.path(), false, false).expect("task 2 claim");

        assert_eq!(task_worktree::directory_key(&p1), task_worktree::directory_key(dir.path()));
        assert_eq!(task_worktree::directory_key(&p2), task_worktree::directory_key(dir.path()));
    }

    #[test]
    fn preflight_workspace_occupancy_reports_occupants_and_blocks_in_strict_mode() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("notes.txt"), "hello").unwrap();
        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("occ-holder")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("occ-waiter")).unwrap();

        // Idle directory passes preflight immediately.
        assert_eq!(
            preflight_workspace_occupancy(&state, &s1, dir.path(), false).unwrap(),
            WorkspacePreflightOutcome::Clear
        );

        record_slot_launch_context(&state, &s1, Some("thread-alpha"), "整理   本地文档\n并输出摘要");
        {
            let mut slots = state.runtime_slots.lock().unwrap();
            let slot = slots.get_mut(&s1).unwrap();
            slot.pid = Some(43210);
            slot.run_id = Some("run-holder-1".to_string());
            slot.started_at_ms = Some(unix_time_ms().saturating_sub(15_000));
        }
        claim_task_workspace(&state, &s1, dir.path(), false, false).expect("holder claim");

        // Default mode allows concurrent non-git execution while surfacing occupant details at startup preflight.
        match preflight_workspace_occupancy(&state, &s2, dir.path(), false).expect("shared primary") {
            WorkspacePreflightOutcome::SharedPrimary { occupants, reason, .. } => {
                assert!(reason.contains("不是 git 工作区"));
                assert_eq!(occupants.len(), 1);
                assert_eq!(occupants[0].session_id, "occ-holder");
                assert_eq!(occupants[0].run_id.as_deref(), Some("run-holder-1"));
                assert_eq!(occupants[0].thread_id.as_deref(), Some("thread-alpha"));
                assert_eq!(occupants[0].pid, Some(43210));
                assert_eq!(occupants[0].prompt_preview.as_deref(), Some("整理 本地文档 并输出摘要"));
            }
            WorkspacePreflightOutcome::Clear => panic!("expected SharedPrimary outcome with occupant info"),
        }

        // Strict isolation mode fails fast at startup preflight before spawning runtime or calling the model.
        let blocked = preflight_workspace_occupancy(&state, &s2, dir.path(), true)
            .expect_err("strict mode must block non-git occupied workspace at preflight");
        assert!(blocked.message.starts_with("WORKSPACE_CLAIM_FAILED: "));
        assert!(!blocked.message.contains('\n'), "error must be single-line for compactError");
        assert!(blocked.message.contains("occ-holder"));
        assert!(blocked.message.contains("run=run-holder-1"));
        assert!(blocked.message.contains("pid=43210"));
        assert!(blocked.message.contains("整理 本地文档 并输出摘要"));
        assert_eq!(blocked.occupants.len(), 1);

        // Detailed claim also returns occupant info on both strict error and default shared fallback.
        let claim_err = claim_task_workspace_detailed(&state, &s2, dir.path(), false, false, true)
            .expect_err("strict claim must fail with occupant details");
        assert!(claim_err.message.contains("occ-holder"));
        assert_eq!(claim_err.occupants.len(), 1);

        let claim_ok = claim_task_workspace_detailed(&state, &s2, dir.path(), false, false, false)
            .expect("default claim shares primary with occupant metadata");
        assert_eq!(claim_ok.shared_with_occupants.len(), 1);
        assert_eq!(claim_ok.shared_with_occupants[0].session_id, "occ-holder");
        assert!(claim_ok.shared_reason.as_deref().unwrap_or_default().contains("不是 git 工作区"));
    }

    #[test]
    fn preflight_workspace_occupancy_is_clear_for_occupied_committed_git_repo() {
        let dir = tempdir().unwrap();
        let repo = dir.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        let run_git = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&repo)
                .status()
                .map_or(false, |s| s.success())
        };
        if !run_git(&["init", "-b", "main"]) {
            return;
        }
        assert!(run_git(&["config", "user.email", "dda-test@example.com"]));
        assert!(run_git(&["config", "user.name", "dda test"]));
        fs::write(repo.join("readme.md"), "hello\n").unwrap();
        assert!(run_git(&["add", "readme.md"]));
        assert!(run_git(&["commit", "-m", "init"]));

        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("git-holder")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("git-waiter")).unwrap();
        claim_task_workspace(&state, &s1, &repo, false, false).expect("holder claim");

        // Committed git repo supports linked worktree isolation, so startup preflight is clear even in strict mode.
        assert_eq!(
            preflight_workspace_occupancy(&state, &s2, &repo, false).unwrap(),
            WorkspacePreflightOutcome::Clear
        );
        assert_eq!(
            preflight_workspace_occupancy(&state, &s2, &repo, true).unwrap(),
            WorkspacePreflightOutcome::Clear
        );
    }

    #[test]
    fn parallel_claims_on_git_repo_serialize_worktrees_without_pruning_siblings() {
        let dir = tempdir().unwrap();
        let repo = dir.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        let run_git = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&repo)
                .status()
                .map_or(false, |s| s.success())
        };
        if !run_git(&["init", "-b", "main"]) {
            return;
        }
        assert!(run_git(&["config", "user.email", "dda-test@example.com"]));
        assert!(run_git(&["config", "user.name", "dda test"]));
        fs::write(repo.join("readme.md"), "hello\n").unwrap();
        assert!(run_git(&["add", "readme.md"]));
        assert!(run_git(&["commit", "-m", "init"]));

        let state = AppState::default();
        let sessions: Vec<String> = (1..=4)
            .map(|idx| reserve_runtime_launch(&state, Some(&format!("parallel-{idx}"))).unwrap())
            .collect();
        let barrier = Arc::new(std::sync::Barrier::new(sessions.len()));
        let mut handles = Vec::new();
        for sid in &sessions {
            let st = state.clone();
            let sid = sid.clone();
            let repo_path = repo.clone();
            let bar = barrier.clone();
            handles.push(std::thread::spawn(move || {
                bar.wait();
                claim_task_workspace(&st, &sid, &repo_path, false, false)
            }));
        }
        let claimed: Vec<PathBuf> = handles
            .into_iter()
            .map(|h| h.join().unwrap().expect("parallel claim must succeed"))
            .collect();
        let keys: HashSet<String> = claimed
            .iter()
            .filter_map(|p| {
                assert!(p.is_dir(), "claimed workspace must exist on disk: {}", p.display());
                task_worktree::directory_key(p)
            })
            .collect();
        assert_eq!(keys.len(), 4, "4 concurrent mutating tasks on a git repo must get 4 distinct directories");
        for sid in &sessions {
            clear_runtime_launch_reservation(&state, sid);
        }
    }

    #[cfg(windows)]
    fn create_file_symlink(source: &Path, link: &Path) -> std::io::Result<()> {
        std::os::windows::fs::symlink_file(source, link)
    }

    #[cfg(unix)]
    fn create_file_symlink(source: &Path, link: &Path) -> std::io::Result<()> {
        std::os::unix::fs::symlink(source, link)
    }
}

#[cfg(test)]
mod webview_failure_capture_tests {
    use super::*;

    #[test]
    fn captures_only_the_wry_webview_creation_error() {
        let message = "failed to create webview: WebView2 error: WindowsError(Error { code: HRESULT(0x800700AA) })";
        assert_eq!(
            captured_webview_create_failure(log::Level::Error, "tauri_runtime_wry", message),
            Some(message.to_string())
        );
    }

    #[test]
    fn ignores_warnings_other_targets_and_unrelated_errors() {
        let message = "failed to create webview: WebView2 error";
        assert_eq!(captured_webview_create_failure(log::Level::Warn, "tauri_runtime_wry", message), None);
        assert_eq!(captured_webview_create_failure(log::Level::Error, "dda_desktop_lib", message), None);
        assert_eq!(
            captured_webview_create_failure(log::Level::Error, "tauri_runtime_wry", "window closed"),
            None
        );
    }

    #[test]
    fn formats_profile_conflict_with_detected_elevated_instance_without_target_warning() {
        let detail = "WebView2 window creation failed: failed to create webview: WebView2 error: WindowsError(Error { code: HRESULT(0x8007139F) })";
        let staged_exe = Path::new(r"C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-bEWV7f\dda-desktop.exe");
        let conflict = ConflictingDesktopInstance {
            pid: 1884,
            executable: Some(PathBuf::from(r"\\?\C:\Users\User\hmCodex-local\desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe")),
            privilege_mismatch: true,
        };
        let message = format_webview_failure_message(detail, Some(staged_exe), Some(&conflict));
        assert!(message.contains("PID 1884"));
        assert!(message.contains("不同权限级别"));
        assert!(message.contains(r"C:\Users\User\hmCodex-local\desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe"));
        assert!(!message.contains("沙箱 target 目录"));
    }

    #[test]
    fn formats_profile_conflict_without_visible_window_for_invalid_state_and_busy() {
        let staged_exe = Path::new(r"C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-bEWV7f\dda-desktop.exe");
        for code in ["HRESULT(0x8007139F)", "HRESULT(0x800700AA)"] {
            let detail = format!("WebView2 window creation failed: {code}");
            let message = format_webview_failure_message(&detail, Some(staged_exe), None);
            assert!(message.contains("msedgewebview2.exe"));
            assert!(message.contains("EBWebView"));
            assert!(!message.contains("沙箱 target 目录"));
        }
    }

    #[test]
    fn formats_target_directory_warning_only_for_target_executables() {
        let detail = "WebView2 window creation failed: HRESULT(0x80070005)";
        let target_exe = Path::new(r"C:\Users\User\hmCodex-local\desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe");
        let target_msg = format_webview_failure_message(detail, Some(target_exe), None);
        assert!(target_msg.contains("不要直接运行沙箱 target 目录"));

        let staged_exe = Path::new(r"C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-bEWV7f\dda-desktop.exe");
        let staged_msg = format_webview_failure_message(detail, Some(staged_exe), None);
        assert!(!staged_msg.contains("沙箱 target 目录"));
        assert!(staged_msg.contains("WebView2 Runtime"));
        assert!(staged_msg.contains("EBWebView"));
    }

    #[test]
    fn succeeds_on_first_attempt_without_retries_or_sleeps() {
        let mut cleanups = 0usize;
        let mut sleeps = Vec::new();
        let (value, attempts) = run_webview_create_with_retries(
            &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
            |_| Ok("ok"),
            |_| None,
            || cleanups += 1,
            |ms| sleeps.push(ms),
        )
        .unwrap();
        assert_eq!(value, "ok");
        assert_eq!(attempts, 1);
        assert_eq!(cleanups, 0);
        assert!(sleeps.is_empty());
    }

    #[test]
    fn retries_transient_cold_start_webview_errors_and_recovers() {
        let mut cleanups = 0usize;
        let mut sleeps = Vec::new();
        let (value, attempts) = run_webview_create_with_retries(
            &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
            |idx| match idx {
                0 => Err("WebView2 window creation failed: HRESULT(0x80010108)".to_string()),
                1 => Err("WebView2 window creation failed: HRESULT(0x80070005)".to_string()),
                _ => Ok("recovered"),
            },
            |_| None,
            || cleanups += 1,
            |ms| sleeps.push(ms),
        )
        .unwrap();
        assert_eq!(value, "recovered");
        assert_eq!(attempts, 3);
        assert_eq!(cleanups, 2);
        assert_eq!(sleeps, vec![250, 500]);
    }

    #[test]
    fn skips_retries_when_visible_conflicting_desktop_instance_is_detected() {
        let mut seen_attempts = 0usize;
        let mut cleanups = 0usize;
        let mut sleeps = Vec::new();
        let err = run_webview_create_with_retries::<(), _, _, _, _>(
            &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
            |_| {
                seen_attempts += 1;
                Err("WebView2 window creation failed: HRESULT(0x8007139F)".to_string())
            },
            |_| {
                Some(ConflictingDesktopInstance {
                    pid: 4242,
                    executable: Some(PathBuf::from(r"C:\Users\User\AppData\Local\dda\dda-desktop.exe")),
                    privilege_mismatch: true,
                })
            },
            || cleanups += 1,
            |ms| sleeps.push(ms),
        )
        .unwrap_err();
        assert!(err.contains("0x8007139F"));
        assert_eq!(seen_attempts, 1);
        assert_eq!(cleanups, 1);
        assert!(sleeps.is_empty());
    }

    #[test]
    fn retries_profile_busy_or_invalid_state_when_no_conflicting_desktop_window_exists() {
        for code in ["HRESULT(0x800700AA)", "HRESULT(0x8007139F)"] {
            let mut sleeps = Vec::new();
            let (value, attempts) = run_webview_create_with_retries(
                &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
                |idx| {
                    if idx == 0 {
                        Err(format!("WebView2 window creation failed: {code}"))
                    } else {
                        Ok("ok")
                    }
                },
                |_| None,
                || {},
                |ms| sleeps.push(ms),
            )
            .unwrap();
            assert_eq!(value, "ok");
            assert_eq!(attempts, 2);
            assert_eq!(sleeps, vec![250]);
        }
    }

    #[test]
    fn stops_after_retry_budget_exhausted_and_returns_latest_failure() {
        let mut seen_attempts = 0usize;
        let mut cleanups = 0usize;
        let mut sleeps = Vec::new();
        let err = run_webview_create_with_retries::<(), _, _, _, _>(
            &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
            |idx| {
                seen_attempts += 1;
                Err(format!("WebView2 window creation failed: attempt-{idx} 0x80010108"))
            },
            |_| None,
            || cleanups += 1,
            |ms| sleeps.push(ms),
        )
        .unwrap_err();
        assert_eq!(seen_attempts, 5);
        assert_eq!(cleanups, 5);
        assert_eq!(sleeps, vec![250, 500, 1_000, 1_750]);
        assert!(err.contains("attempt-4"));
    }

    #[test]
    fn does_not_retry_task_canceled_or_missing_config() {
        for detail in [
            "WebView2 window creation failed: TaskCanceled",
            "main window configuration missing",
        ] {
            let mut seen_attempts = 0usize;
            let mut sleeps = Vec::new();
            let err = run_webview_create_with_retries::<(), _, _, _, _>(
                &MAIN_WINDOW_CREATE_RETRY_DELAYS_MS,
                |_| {
                    seen_attempts += 1;
                    Err(detail.to_string())
                },
                |_| None,
                || {},
                |ms| sleeps.push(ms),
            )
            .unwrap_err();
            assert_eq!(err, detail);
            assert_eq!(seen_attempts, 1);
            assert!(sleeps.is_empty());
        }
    }
}

#[cfg(test)]
mod slot_selector_tests {
    use super::*;
    use std::collections::{HashMap, HashSet, VecDeque};

    fn slot(session_id: &str, order: u64) -> RuntimeTaskSlot {
        RuntimeTaskSlot {
            session_id: session_id.to_string(),
            pid: None,
            run_id: None,
            approval_request_ids: HashSet::new(),
            clarification_request_ids: HashSet::new(),
            stdin: None,
            started_at_ms: None,
            last_heartbeat_at_ms: None,
            started_at: None,
            last_heartbeat_at: None,
            heartbeat_seen: false,
            last_process_heartbeat_at_ms: None,
            last_process_heartbeat_at: None,
            process_heartbeat_seen: false,
            launching: false,
            cancel_requested: false,
            job_handle: None,
            order,
            workspace_root: None,
            thread_id: None,
            prompt_preview: None,
            read_only_workspace: false,
            worktree: None,
        }
    }

    fn slots_with(entries: Vec<RuntimeTaskSlot>) -> HashMap<String, RuntimeTaskSlot> {
        entries
            .into_iter()
            .map(|slot| (slot.session_id.clone(), slot))
            .collect()
    }

    #[test]
    fn approval_resolves_to_the_recorded_owner_session() {
        let mut a = slot("session-a", 1);
        a.approval_request_ids.insert("req-1".to_string());
        let b = slot("session-b", 2);
        let slots = slots_with(vec![a, b]);
        let key = select_approval_slot(&slots, "req-1", Some("session-a"), None, |_| true).unwrap();
        assert_eq!(key, "session-a");
    }

    #[test]
    fn approval_fails_when_request_does_not_belong_to_explicit_session() {
        let mut a = slot("session-a", 1);
        a.approval_request_ids.insert("req-1".to_string());
        let mut b = slot("session-b", 2);
        b.approval_request_ids.insert("req-2".to_string());
        let slots = slots_with(vec![a, b]);
        // Explicit session exists and is live, but the request is owned by the sibling.
        let result = select_approval_slot(&slots, "req-1", Some("session-b"), None, |_| true);
        assert!(result.is_err());
    }

    #[test]
    fn approval_fails_for_a_vanished_explicit_session() {
        let mut a = slot("session-a", 1);
        a.approval_request_ids.insert("req-1".to_string());
        let slots = slots_with(vec![a]);
        let result = select_approval_slot(&slots, "req-1", Some("session-gone"), None, |_| true);
        assert!(result.is_err());
    }

    #[test]
    fn targetless_approval_requires_a_unique_recorded_owner() {
        let mut a = slot("session-a", 1);
        a.approval_request_ids.insert("req-1".to_string());
        let mut b = slot("session-b", 2);
        b.approval_request_ids.insert("req-1".to_string());
        let slots = slots_with(vec![a, b]);
        assert!(select_approval_slot(&slots, "req-1", None, None, |_| true).is_err());
        // A unique owner still resolves without an explicit target.
        let mut sole = slot("session-a", 1);
        sole.approval_request_ids.insert("req-1".to_string());
        let owned = slots_with(vec![sole]);
        assert_eq!(select_approval_slot(&owned, "req-1", None, None, |_| true).unwrap(), "session-a");
        assert!(select_approval_slot(&slots, "req-missing", None, None, |_| true).is_err());
    }

    #[test]
    fn explicit_cancel_never_falls_back_to_a_sibling() {
        let slots = slots_with(vec![slot("session-a", 1), slot("session-b", 2)]);
        assert_eq!(select_cancel_slot(&slots, Some("session-a"), None).as_deref(), Some("session-a"));
        assert_eq!(select_cancel_slot(&slots, Some("session-gone"), None), None);
        // run_id must match the same slot as session_id.
        let mut with_run = slot("session-b", 2);
        with_run.run_id = Some("run-b".to_string());
        let slots = slots_with(vec![slot("session-a", 1), with_run]);
        assert_eq!(select_cancel_slot(&slots, Some("session-b"), Some("run-other")), None);
        assert_eq!(select_cancel_slot(&slots, Some("session-b"), Some("run-b")).as_deref(), Some("session-b"));
    }

    #[test]
    fn clarification_does_not_answer_another_tasks_question() {
        let mut a = slot("session-a", 1);
        a.clarification_request_ids.insert("clarify-1".to_string());
        let mut b = slot("session-b", 2);
        b.approval_request_ids.insert("clarify-1".to_string());
        let slots = slots_with(vec![a, b]);
        assert_eq!(
            select_clarification_slot(&slots, "clarify-1", Some("session-a"), None, |_| true).unwrap(),
            "session-a"
        );
        assert!(select_clarification_slot(&slots, "clarify-1", Some("session-b"), None, |_| true).is_err());
        assert_eq!(valid_clarification_answer("按 API 调用"), true);
        assert_eq!(valid_clarification_answer(""), false);
        assert_eq!(valid_clarification_answer(&"字".repeat(4001)), false);
    }

    #[test]
    fn targetless_cancel_picks_the_most_recent_slot() {
        let slots = slots_with(vec![slot("session-a", 1), slot("session-b", 2)]);
        assert_eq!(select_cancel_slot(&slots, None, None).as_deref(), Some("session-b"));
    }

    #[test]
    fn cancel_before_spawn_marks_only_the_target_slot() {
        let state = AppState::default();
        let s1 = reserve_runtime_launch(&state, Some("session-a")).unwrap();
        let s2 = reserve_runtime_launch(&state, Some("session-b")).unwrap();
        let result = cancel_runtime_slot(&state, Some(&s1), None).unwrap();
        assert!(result.cancelled);
        assert!(slot_cancel_requested(&state, &s1).unwrap());
        assert!(!slot_cancel_requested(&state, &s2).unwrap());
        // The sibling reservation stays intact for its own launch.
        assert!(state.runtime_slots.lock().unwrap().contains_key(&s2));
    }

    #[test]
    fn wait_child_output_drains_large_stdout_without_deadlocking() {
        let mut command = Command::new("node");
        command
            .arg("-e")
            .arg("process.stdout.write('x'.repeat(131072)); process.stderr.write('err');")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        let child = command.spawn().expect("node must spawn for pipe drain test");
        let output = wait_child_output(child, Duration::from_secs(5))
            .expect("wait_child_output must drain >64KiB without pipe deadlock");
        assert!(output.status.success());
        assert_eq!(output.stdout.len(), 131_072);
        assert_eq!(output.stderr, b"err");
    }

    #[test]
    fn steering_slot_selection_matches_explicit_target_without_sibling_fallback() {
        let mut a = slot("session-a", 1);
        a.run_id = Some("run-a".to_string());
        let mut b = slot("session-b", 2);
        b.run_id = Some("run-b".to_string());
        let slots = slots_with(vec![a, b]);
        assert_eq!(
            select_steering_slot(&slots, Some("session-a"), Some("run-a"), |_| true).unwrap(),
            "session-a"
        );
        assert!(select_steering_slot(&slots, Some("session-a"), Some("run-b"), |_| true).is_err());
        assert!(select_steering_slot(&slots, Some("session-missing"), None, |_| true).is_err());
        assert!(select_steering_slot(&slots, None, None, |_| true).is_err());

        let sole = slots_with(vec![slot("session-only", 3)]);
        assert_eq!(
            select_steering_slot(&sole, None, None, |_| true).unwrap(),
            "session-only"
        );
        assert!(valid_steering_text("bsk已经启动了"));
        assert!(!valid_steering_text(""));
        assert!(!valid_steering_text("bad\0text"));
    }

    #[test]
    fn resolve_desktop_app_version_prefers_bundled_app_version_file() {
        let root = tempfile::tempdir().expect("tempdir");
        let exe_dir = root.path().join("exe");
        let res_dir = root.path().join("res");
        fs::create_dir_all(&exe_dir).unwrap();
        fs::create_dir_all(&res_dir).unwrap();

        // Fallback when no version file exists.
        assert_eq!(
            resolve_desktop_app_version_from_dirs(Some(&exe_dir), Some(&res_dir)),
            env!("CARGO_PKG_VERSION")
        );

        // Resource dir version overrides compiled-in Cargo version.
        fs::write(res_dir.join("app-version.txt"), "0.1.99\n").unwrap();
        assert_eq!(
            resolve_desktop_app_version_from_dirs(Some(&exe_dir), Some(&res_dir)),
            "0.1.99"
        );

        // Exe-adjacent version takes priority over resource dir.
        fs::write(exe_dir.join("app-version.txt"), "0.1.100\r\n").unwrap();
        assert_eq!(
            resolve_desktop_app_version_from_dirs(Some(&exe_dir), Some(&res_dir)),
            "0.1.100"
        );

        // Invalid content falls back cleanly.
        fs::write(exe_dir.join("app-version.txt"), "bad version with spaces!").unwrap();
        assert_eq!(
            resolve_desktop_app_version_from_dirs(Some(&exe_dir), Some(&res_dir)),
            "0.1.99"
        );
    }

    #[test]
    fn resolve_reveal_target_enforces_scope_and_strips_verbatim_prefix() {
        let root = tempfile::tempdir().expect("tempdir");
        let workspace = root.path().join("workspace");
        let builds = root.path().join("desktop-builds");
        let outside = root.path().join("outside");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&builds).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let ws_exe = workspace.join("dda-desktop.exe");
        let staged_exe = builds.join("dda-desktop.exe");
        let outside_file = outside.join("secret.txt");
        fs::write(&ws_exe, b"exe").unwrap();
        fs::write(&staged_exe, b"exe").unwrap();
        fs::write(&outside_file, b"no").unwrap();

        assert!(resolve_reveal_target("dda-desktop.exe", Some(&workspace), Some(&builds)).is_ok());
        assert!(resolve_reveal_target(
            staged_exe.to_str().unwrap(),
            Some(&workspace),
            Some(&builds)
        )
        .is_ok());
        assert!(resolve_reveal_target(
            outside_file.to_str().unwrap(),
            Some(&workspace),
            Some(&builds)
        )
        .is_err());
        assert!(resolve_reveal_target("bad\"path.exe", Some(&workspace), Some(&builds)).is_err());
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\User\dda.exe"))
                .display()
                .to_string(),
            r"C:\Users\User\dda.exe"
        );
    }

    #[test]
    fn unbound_project_isolates_launch_root_and_prepare_target() {
        let active_dir = tempfile::tempdir().expect("active workspace tempdir");
        assert_eq!(
            resolve_task_launch_root(
                Some(active_dir.path().to_str().unwrap()),
                Some(true),
                Some(active_dir.path()),
            ),
            PathBuf::new(),
            "unbound_project=true must ignore both workspace_path and active_workspace_root"
        );
        assert_eq!(
            resolve_task_launch_root(Some(""), None, Some(active_dir.path())),
            active_dir.path(),
            "bound/unspecified task with empty workspace_path retains active_workspace_root fallback"
        );
        assert_eq!(
            resolve_task_launch_root(Some("  "), Some(false), Some(active_dir.path())),
            active_dir.path()
        );

        let state = AppState::default();
        *state.workspace_root.lock().unwrap() = Some(active_dir.path().to_path_buf());
        let mut fallback_called = false;
        let resolved = resolve_prepare_workspace_target(true, Path::new(""), || {
            fallback_called = true;
            Ok(active_dir.path().to_path_buf())
        })
        .expect("unbound prepare target should resolve to scratch dir");
        assert!(!fallback_called, "unbound claim must never call default workspace fallback");
        assert_eq!(
            resolved.file_name().and_then(|name| name.to_str()),
            Some("dda-workspace")
        );
        assert_ne!(
            task_worktree::directory_key(&resolved),
            task_worktree::directory_key(active_dir.path())
        );
        assert_eq!(
            state.workspace_root.lock().unwrap().as_deref(),
            Some(active_dir.path()),
            "unbound claim must leave state.workspace_root untouched"
        );
    }

    #[test]
    fn multi_provider_model_config_validates_persists_and_expands_ids() {
        let mut limits = std::collections::BTreeMap::new();
        limits.insert("claude::claude-sonnet-4-20250514".to_string(), 200_000u32);
        limits.insert("sf::deepseek-ai/DeepSeek-V3".to_string(), 128_000u32);

        let mut efforts = std::collections::BTreeMap::new();
        efforts.insert("claude::claude-sonnet-4-20250514".to_string(), "high".to_string());
        efforts.insert("sf::deepseek-ai/DeepSeek-V3".to_string(), "medium".to_string());

        let valid = ModelConfig {
            schema_version: "1.0".to_string(),
            provider: "anthropic".to_string(),
            protocol: "anthropic-messages".to_string(),
            model: "claude-sonnet-4-20250514".to_string(),
            vision_model: None,
            base_url: Some("https://api.anthropic.com/v1".to_string()),
            endpoint: None,
            api_key_env: "ANTHROPIC_API_KEY".to_string(),
            session_header: None,
            reasoning_effort: None,
            custom_instructions: None,
            decision: None,
            image_generation: None,
            verifier: None,
            model_context_limits: Some(limits),
            model_reasoning_efforts: Some(efforts),
            active_provider_id: Some("claude".to_string()),
            providers: Some(vec![
                ModelProviderEntry {
                    id: "claude".to_string(),
                    name: Some("Claude".to_string()),
                    enabled: true,
                    provider: "anthropic".to_string(),
                    protocol: Some("anthropic-messages".to_string()),
                    model: "claude-sonnet-4-20250514".to_string(),
                    vision_model: None,
                    base_url: Some("https://api.anthropic.com/v1".to_string()),
                    endpoint: None,
                    api_key_env: Some("ANTHROPIC_API_KEY".to_string()),
                    headers: None,
                    session_header: None,
                    reasoning_effort: None,
                },
                ModelProviderEntry {
                    id: "sf".to_string(),
                    name: Some("SiliconFlow".to_string()),
                    enabled: true,
                    provider: "compatible".to_string(),
                    protocol: None,
                    model: "deepseek-ai/DeepSeek-V3".to_string(),
                    vision_model: None,
                    base_url: Some("https://api.siliconflow.cn/v1".to_string()),
                    endpoint: None,
                    api_key_env: Some("SILICONFLOW_API_KEY".to_string()),
                    headers: None,
                    session_header: None,
                    reasoning_effort: None,
                },
            ]),
        };

        let validated = validate_model_config(valid.clone())
            .expect("valid multi-provider config should pass");

        let mut bad_protocol = valid.clone();
        bad_protocol.protocol = "chat-completions".to_string();
        assert!(validate_model_config(bad_protocol).is_err());

        let mut bad_active = valid.clone();
        bad_active.active_provider_id = Some("missing".to_string());
        assert!(validate_model_config(bad_active).is_err());

        let temp_dir = tempfile::tempdir().expect("tempdir");
        let config_path = temp_dir.path().join("model-config.json");
        let existing_catalogs = serde_json::json!([
            {
                "providerKey": "sf",
                "models": [{ "id": "Qwen/Qwen3-Coder" }]
            },
            {
                "providerKey": "disabled-p",
                "models": [{ "id": "hidden-model" }]
            },
            {
                "providerKey": "openai-chat|https://legacy.example/v1",
                "models": [{ "id": "legacy-model" }]
            }
        ]);
        fs::write(
            &config_path,
            serde_json::to_string_pretty(&serde_json::json!({
                "schemaVersion": "1.0",
                "providerModelCatalogs": existing_catalogs
            }))
            .unwrap(),
        )
        .unwrap();

        persist_model_config(&config_path, &validated).expect("persist should succeed");
        let saved: Value = serde_json::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(saved.get("activeProviderId").and_then(Value::as_str), Some("claude"));
        assert_eq!(saved.get("providers").and_then(Value::as_array).map(Vec::len), Some(2));
        assert_eq!(saved.get("providerModelCatalogs"), Some(&existing_catalogs));

        let mut expansion_doc = saved.clone();
        expansion_doc
            .get_mut("providers")
            .and_then(Value::as_array_mut)
            .unwrap()
            .push(serde_json::json!({
                "id": "disabled-p",
                "enabled": false,
                "provider": "openai-chat",
                "model": "disabled-primary"
            }));
        let ids = configured_model_ids_from(&expansion_doc, &validated.model);
        assert!(ids.contains(&"claude::claude-sonnet-4-20250514".to_string()));
        assert!(ids.contains(&"sf::deepseek-ai/DeepSeek-V3".to_string()));
        assert!(ids.contains(&"sf::Qwen/Qwen3-Coder".to_string()));
        assert!(ids.contains(&"legacy-model".to_string()));
        assert!(!ids.contains(&"openai-chat|https://legacy.example/v1::legacy-model".to_string()));
        assert!(!ids.contains(&"disabled-p::disabled-primary".to_string()));
        assert!(!ids.contains(&"disabled-primary".to_string()));
        assert!(!ids.contains(&"disabled-p::hidden-model".to_string()));
        assert!(!ids.contains(&"hidden-model".to_string()));
    }

    #[test]
    fn thread_has_active_slot_matches_only_uncancelled_target_thread() {
        let state = AppState::default();
        let make_slot = |session_id: &str, thread_id: Option<&str>, cancel_requested: bool| {
            RuntimeTaskSlot {
                session_id: session_id.to_string(),
                pid: None,
                run_id: None,
                approval_request_ids: HashSet::new(),
                clarification_request_ids: HashSet::new(),
                stdin: None,
                started_at_ms: None,
                last_heartbeat_at_ms: None,
                started_at: None,
                last_heartbeat_at: None,
                heartbeat_seen: false,
                last_process_heartbeat_at_ms: None,
                last_process_heartbeat_at: None,
                process_heartbeat_seen: false,
                launching: false,
                cancel_requested,
                job_handle: None,
                order: 1,
                workspace_root: None,
                thread_id: thread_id.map(str::to_string),
                prompt_preview: None,
                read_only_workspace: false,
                worktree: None,
            }
        };
        {
            let mut slots = state.runtime_slots.lock().unwrap();
            slots.insert("s-cancelled".to_string(), make_slot("s-cancelled", Some("t-1"), true));
            slots.insert("s-other".to_string(), make_slot("s-other", Some("t-2"), false));
        }
        assert!(!thread_has_active_slot(&state, "t-1"));
        assert!(thread_has_active_slot(&state, "t-2"));
        assert!(!thread_has_active_slot(&state, ""));
        state
            .runtime_slots
            .lock()
            .unwrap()
            .insert("s-active".to_string(), make_slot("s-active", Some("t-1"), false));
        assert!(thread_has_active_slot(&state, "t-1"));
    }
}
