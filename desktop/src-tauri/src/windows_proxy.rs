//! Discover active Windows system proxy settings (manual ProxyServer or
//! loopback PAC AutoConfigURL) so the desktop-spawned Node runtime
//! (`--use-env-proxy`) and all child tools share consistent proxy env vars.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const INTERNET_SETTINGS_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
const CACHE_TTL: Duration = Duration::from_secs(15);
const TCP_PROBE_TIMEOUT: Duration = Duration::from_millis(200);
const PAC_IO_TIMEOUT: Duration = Duration::from_millis(350);
const MAX_PAC_BYTES: usize = 2 * 1024 * 1024;

const PROXY_ENV_KEYS: [&str; 6] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InternetSettings {
    pub proxy_enable: u32,
    pub proxy_server: String,
    pub proxy_override: String,
    pub auto_config_url: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MappedProxies {
    pub http: Option<String>,
    pub https: Option<String>,
    pub all: Option<String>,
}

static SYSTEM_PROXY_CACHE: OnceLock<Mutex<Option<(Instant, Vec<(String, String)>)>>> =
    OnceLock::new();

pub fn has_explicit_proxy_env() -> bool {
    PROXY_ENV_KEYS.iter().any(|key| {
        std::env::var(key)
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false)
    })
}

pub fn apply_windows_system_proxy_env(command: &mut Command) {
    if std::env::var("DDA_DISABLE_SYSTEM_PROXY").as_deref() == Ok("1") {
        return;
    }
    if has_explicit_proxy_env() {
        return;
    }
    let vars = resolve_cached_windows_system_proxy_env();
    for (key, value) in vars {
        if key.eq_ignore_ascii_case("NO_PROXY")
            && (std::env::var_os("NO_PROXY").is_some() || std::env::var_os("no_proxy").is_some())
        {
            continue;
        }
        command.env(key, value);
    }
}

fn resolve_cached_windows_system_proxy_env() -> Vec<(String, String)> {
    #[cfg(not(windows))]
    {
        return Vec::new();
    }
    #[cfg(windows)]
    {
        let cache = SYSTEM_PROXY_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some((at, ref cached)) = *guard {
                if at.elapsed() < CACHE_TTL {
                    return cached.clone();
                }
            }
        }
        let resolved = read_windows_internet_settings()
            .map(|settings| {
                resolve_proxy_env_from_settings(&settings, fetch_loopback_pac_text, probe_tcp)
            })
            .unwrap_or_default();
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((Instant::now(), resolved.clone()));
        }
        resolved
    }
}

pub fn normalize_safe_proxy_url(raw: &str, default_scheme: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 1024
        || trimmed.contains('@')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let (scheme, rest) = if let Some((s, r)) = trimmed.split_once("://") {
        (s.to_ascii_lowercase(), r)
    } else {
        (default_scheme.to_ascii_lowercase(), trimmed)
    };
    if !matches!(
        scheme.as_str(),
        "http" | "https" | "socks" | "socks4" | "socks4a" | "socks5" | "socks5h"
    ) {
        return None;
    }
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = split_host_port(authority)?;
    if host.is_empty() || port == 0 {
        return None;
    }
    Some(format!("{scheme}://{authority}"))
}

fn split_host_port(authority: &str) -> Option<(String, u16)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = after.strip_prefix(':')?.parse::<u16>().ok()?;
        return Some((host.to_string(), port));
    }
    let (host, port_str) = authority.rsplit_once(':')?;
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return None;
    }
    let port = port_str.parse::<u16>().ok()?;
    Some((host.to_string(), port))
}

fn extract_host_port(proxy_url: &str) -> Option<(String, u16)> {
    let (_, rest) = proxy_url.split_once("://")?;
    let authority = rest.split('/').next().unwrap_or("");
    split_host_port(authority)
}

pub fn parse_internet_settings_reg_output(stdout: &str) -> InternetSettings {
    let mut settings = InternetSettings::default();
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        let Some(reg_type) = parts.next() else {
            continue;
        };
        if !reg_type.starts_with("REG_") {
            continue;
        }
        let value = parts.collect::<Vec<_>>().join(" ");
        let value = value.trim();
        if name.eq_ignore_ascii_case("ProxyEnable") {
            let parsed = if let Some(hex) = value
                .strip_prefix("0x")
                .or_else(|| value.strip_prefix("0X"))
            {
                u32::from_str_radix(hex, 16).ok()
            } else {
                value.parse::<u32>().ok()
            };
            if let Some(num) = parsed {
                settings.proxy_enable = num;
            }
        } else if name.eq_ignore_ascii_case("ProxyServer") {
            settings.proxy_server = value.to_string();
        } else if name.eq_ignore_ascii_case("ProxyOverride") {
            settings.proxy_override = value.to_string();
        } else if name.eq_ignore_ascii_case("AutoConfigURL") {
            settings.auto_config_url = value.to_string();
        }
    }
    settings
}

pub fn parse_windows_proxy_server(proxy_server: &str) -> MappedProxies {
    let raw = proxy_server.trim();
    if raw.is_empty() {
        return MappedProxies::default();
    }
    if raw.contains('=') {
        let mut mapped = MappedProxies::default();
        for part in raw.split(';') {
            let trimmed = part.trim();
            let Some((key, val)) = trimmed.split_once('=') else {
                continue;
            };
            let key = key.trim().to_ascii_lowercase();
            let val = val.trim();
            match key.as_str() {
                "http" => mapped.http = normalize_safe_proxy_url(val, "http"),
                "https" => mapped.https = normalize_safe_proxy_url(val, "http"),
                "socks" | "socks5" => mapped.all = normalize_safe_proxy_url(val, "socks5h"),
                _ => {}
            }
        }
        return mapped;
    }
    let Some(url) = normalize_safe_proxy_url(raw, "http") else {
        return MappedProxies::default();
    };
    if url.starts_with("socks") {
        MappedProxies {
            all: Some(url),
            ..MappedProxies::default()
        }
    } else {
        MappedProxies {
            http: Some(url.clone()),
            https: Some(url),
            all: None,
        }
    }
}

pub fn parse_pac_proxy_directives(pac_text: &str) -> Vec<(String, String)> {
    let mut http_candidates = Vec::new();
    let mut https_candidates = Vec::new();
    let mut socks_candidates = Vec::new();
    let mut seen = HashSet::new();

    let tokens: Vec<&str> = pac_text
        .split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-' | '[' | ']')))
        .filter(|tok| !tok.is_empty())
        .collect();

    for window in tokens.windows(2) {
        let directive = window[0].to_ascii_uppercase();
        let endpoint = window[1];
        let scheme = match directive.as_str() {
            "PROXY" => "http",
            "HTTPS" => "https",
            "SOCKS5" | "SOCKS" => "socks5h",
            _ => continue,
        };
        let Some(url) = normalize_safe_proxy_url(endpoint, scheme) else {
            continue;
        };
        if !seen.insert(url.clone()) {
            continue;
        }
        match directive.as_str() {
            "PROXY" => http_candidates.push((directive, url)),
            "HTTPS" => https_candidates.push((directive, url)),
            _ => socks_candidates.push((directive, url)),
        }
        if seen.len() >= 16 {
            break;
        }
    }

    http_candidates.extend(https_candidates);
    http_candidates.extend(socks_candidates);
    http_candidates
}

pub fn parse_windows_proxy_override(proxy_override: &str) -> String {
    let mut ordered = vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
    ];
    let mut seen: HashSet<String> = ordered.iter().cloned().collect();
    for part in proxy_override.split(|c| c == ';' || c == ',') {
        let trimmed = part.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("<local>")
            || trimmed.len() > 256
            || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            ordered.push(trimmed.to_string());
        }
    }
    ordered.join(",")
}

fn is_loopback_http_url(auto_config_url: &str) -> bool {
    let trimmed = auto_config_url.trim();
    let Some(rest) = trimmed.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    let Some((host, _)) = split_host_port(authority) else {
        return false;
    };
    matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

fn to_loopback_fallback_proxy_url(proxy_url: &str) -> Option<String> {
    let (scheme, rest) = proxy_url.split_once("://")?;
    let authority = rest.split('/').next().unwrap_or("");
    let (host, port) = split_host_port(authority)?;
    if matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    ) {
        return None;
    }
    Some(format!("{scheme}://127.0.0.1:{port}"))
}

pub fn resolve_proxy_env_from_settings<F, P>(
    settings: &InternetSettings,
    fetch_pac: F,
    probe: P,
) -> Vec<(String, String)>
where
    F: Fn(&str) -> Option<String>,
    P: Fn(&str, u16) -> bool,
{
    let is_live = |url: &str| -> bool {
        extract_host_port(url)
            .map(|(host, port)| probe(&host, port))
            .unwrap_or(false)
    };

    let mut live = MappedProxies::default();
    if settings.proxy_enable == 1 && !settings.proxy_server.trim().is_empty() {
        let mapped = parse_windows_proxy_server(&settings.proxy_server);
        if let Some(ref url) = mapped.http {
            if is_live(url) {
                live.http = Some(url.clone());
            }
        }
        if let Some(ref url) = mapped.https {
            if is_live(url) {
                live.https = Some(url.clone());
            }
        }
        if let Some(ref url) = mapped.all {
            if is_live(url) {
                live.all = Some(url.clone());
            }
        }
    } else if !settings.auto_config_url.trim().is_empty() {
        if let Some(pac_text) = fetch_pac(&settings.auto_config_url) {
            for (_, url) in parse_pac_proxy_directives(&pac_text) {
                if !is_live(&url) {
                    continue;
                }
                if url.starts_with("socks") {
                    live.all = Some(url);
                } else {
                    live.http = Some(url.clone());
                    live.https = Some(url);
                }
                break;
            }
        }
        if live.http.is_none()
            && live.https.is_none()
            && live.all.is_none()
            && !settings.proxy_server.trim().is_empty()
        {
            let mapped = parse_windows_proxy_server(&settings.proxy_server);
            let try_mapped = |m: &MappedProxies, dst: &mut MappedProxies| {
                if let Some(ref url) = m.http {
                    if is_live(url) {
                        dst.http = Some(url.clone());
                    }
                }
                if let Some(ref url) = m.https {
                    if is_live(url) {
                        dst.https = Some(url.clone());
                    }
                }
                if let Some(ref url) = m.all {
                    if is_live(url) {
                        dst.all = Some(url.clone());
                    }
                }
            };
            try_mapped(&mapped, &mut live);
            if live.http.is_none()
                && live.https.is_none()
                && live.all.is_none()
                && is_loopback_http_url(&settings.auto_config_url)
            {
                let loopback_mapped = MappedProxies {
                    http: mapped.http.as_deref().and_then(to_loopback_fallback_proxy_url),
                    https: mapped.https.as_deref().and_then(to_loopback_fallback_proxy_url),
                    all: mapped.all.as_deref().and_then(to_loopback_fallback_proxy_url),
                };
                try_mapped(&loopback_mapped, &mut live);
            }
        }
    }

    let mut out = Vec::new();
    if let Some(ref url) = live.http {
        out.push(("HTTP_PROXY".to_string(), url.clone()));
        out.push(("http_proxy".to_string(), url.clone()));
    }
    if let Some(ref url) = live.https {
        out.push(("HTTPS_PROXY".to_string(), url.clone()));
        out.push(("https_proxy".to_string(), url.clone()));
    }
    if let Some(ref url) = live.all {
        out.push(("ALL_PROXY".to_string(), url.clone()));
        out.push(("all_proxy".to_string(), url.clone()));
    }
    if !out.is_empty() {
        let no_proxy = parse_windows_proxy_override(&settings.proxy_override);
        out.push(("NO_PROXY".to_string(), no_proxy.clone()));
        out.push(("no_proxy".to_string(), no_proxy));
    }
    out
}

#[cfg(windows)]
fn read_windows_internet_settings() -> Option<InternetSettings> {
    let mut cmd = Command::new("reg.exe");
    cmd.args(["query", INTERNET_SETTINGS_KEY]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Some(parse_internet_settings_reg_output(&stdout))
}

#[cfg(windows)]
fn fetch_loopback_pac_text(auto_config_url: &str) -> Option<String> {
    let trimmed = auto_config_url.trim();
    let rest = trimmed.strip_prefix("http://")?;
    let (authority, path_part) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let (host, port) = split_host_port(authority)?;
    let lower_host = host.to_ascii_lowercase();
    if !matches!(lower_host.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return None;
    }
    let addr = resolve_socket_addr(&host, port)?;
    let mut stream = TcpStream::connect_timeout(&addr, PAC_IO_TIMEOUT).ok()?;
    let _ = stream.set_read_timeout(Some(PAC_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(PAC_IO_TIMEOUT));
    let req = format!(
        "GET {path_part} HTTP/1.0\r\nHost: {authority}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::new();
    stream
        .take(MAX_PAC_BYTES as u64)
        .read_to_end(&mut buf)
        .ok()?;
    let text = String::from_utf8_lossy(&buf);
    let (head, body) = text.split_once("\r\n\r\n")?;
    let status_line = head.lines().next()?;
    if !status_line.contains(" 200") {
        return None;
    }
    Some(body.to_string())
}

fn resolve_socket_addr(host: &str, port: u16) -> Option<SocketAddr> {
    (host, port).to_socket_addrs().ok()?.next()
}

fn probe_tcp(host: &str, port: u16) -> bool {
    let Some(addr) = resolve_socket_addr(host, port) else {
        return false;
    };
    TcpStream::connect_timeout(&addr, TCP_PROBE_TIMEOUT).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_registry_and_pac_proxy_settings_safely() {
        let reg = r#"
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    172.16.100.2:10808
    ProxyOverride    REG_SZ    localhost;127.*;<local>
    AutoConfigURL    REG_SZ    http://127.0.0.1:10811/pac?t=999
"#;
        let parsed = parse_internet_settings_reg_output(reg);
        assert_eq!(parsed.proxy_enable, 0);
        assert_eq!(parsed.proxy_server, "172.16.100.2:10808");
        assert_eq!(parsed.auto_config_url, "http://127.0.0.1:10811/pac?t=999");

        let env = resolve_proxy_env_from_settings(
            &parsed,
            |_| Some("var proxy = 'PROXY 127.0.0.1:10808;DIRECT;';".to_string()),
            |host, port| host == "127.0.0.1" && port == 10808,
        );
        assert!(env.contains(&("HTTP_PROXY".to_string(), "http://127.0.0.1:10808".to_string())));
        assert!(env.contains(&("HTTPS_PROXY".to_string(), "http://127.0.0.1:10808".to_string())));
        assert!(env.contains(&("NO_PROXY".to_string(), "localhost,127.0.0.1,::1,127.*".to_string())));
    }

    #[test]
    fn skips_dead_proxy_and_credentialed_proxy_urls() {
        assert_eq!(
            normalize_safe_proxy_url("http://user:pass@127.0.0.1:10808", "http"),
            None
        );
        let dead = InternetSettings {
            proxy_enable: 1,
            proxy_server: "127.0.0.1:19999".to_string(),
            proxy_override: String::new(),
            auto_config_url: String::new(),
        };
        let env = resolve_proxy_env_from_settings(&dead, |_| None, |_, _| false);
        assert!(env.is_empty());
    }

    #[test]
    fn falls_back_to_proxy_server_and_loopback_when_pac_fetch_fails_but_respects_disabled_proxy() {
        let pac_dead = InternetSettings {
            proxy_enable: 0,
            proxy_server: "172.16.100.2:10808".to_string(),
            proxy_override: "localhost;127.*;<local>".to_string(),
            auto_config_url: "http://127.0.0.1:10811/pac?t=1".to_string(),
        };
        let direct_fallback = resolve_proxy_env_from_settings(
            &pac_dead,
            |_| None,
            |host, port| host == "172.16.100.2" && port == 10808,
        );
        assert!(direct_fallback.contains(&(
            "HTTPS_PROXY".to_string(),
            "http://172.16.100.2:10808".to_string()
        )));

        let loopback_fallback = resolve_proxy_env_from_settings(
            &pac_dead,
            |_| None,
            |host, port| host == "127.0.0.1" && port == 10808,
        );
        assert!(loopback_fallback.contains(&(
            "HTTPS_PROXY".to_string(),
            "http://127.0.0.1:10808".to_string()
        )));

        let disabled = InternetSettings {
            proxy_enable: 0,
            proxy_server: "172.16.100.2:10808".to_string(),
            proxy_override: String::new(),
            auto_config_url: String::new(),
        };
        let env = resolve_proxy_env_from_settings(
            &disabled,
            |_| None,
            |_, _| true,
        );
        assert!(env.is_empty());
    }
}
