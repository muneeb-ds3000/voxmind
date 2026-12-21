use base64::Engine;
use chrono::Utc;
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Map};
use sha2::{Digest, Sha512};
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::desktop_prefs::{read_desktop_prefs, update_desktop_prefs};

const DEFAULT_GITHUB_LATEST_YML: &str =
    "https://github.com/muneeb-ds3000/voxmind/releases/latest/download/latest.yml";
const DEFAULT_GITHUB_RELEASE_BASE: &str =
    "https://github.com/muneeb-ds3000/voxmind/releases/latest/download";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateState {
    pub status: String,
    pub current_version: String,
    pub available_version: Option<String>,
    pub release_notes: Option<String>,
    pub release_date: Option<String>,
    pub percent: u32,
    pub transferred_bytes: u64,
    pub total_bytes: u64,
    pub bytes_per_second: u64,
    pub checked_at: Option<String>,
    pub error: Option<String>,
    pub supported: bool,
    pub auto_check_enabled: bool,
}

#[derive(Debug, Clone)]
struct ParsedLatestYml {
    version: String,
    path: String,
    sha512: String,
    release_date: Option<String>,
}

pub type UpdateStatusCallback = Arc<dyn Fn(DesktopUpdateState) + Send + Sync>;

pub struct AutoUpdateController {
    supported: bool,
    current_version: String,
    feed_url: Option<String>,
    prefs_path: Option<PathBuf>,
    data_dir: PathBuf,
    state: Mutex<DesktopUpdateState>,
    latest_manifest: Mutex<Option<ParsedLatestYml>>,
    downloaded_installer: Mutex<Option<PathBuf>>,
    on_status: Mutex<Option<UpdateStatusCallback>>,
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let core = clean.split('-').next().unwrap_or(clean);
    let mut parts = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    parse_semver(candidate) > parse_semver(current)
}

fn is_safe_manifest_path(p: &str) -> bool {
    let trimmed = p.trim();
    !trimmed.is_empty()
        && !trimmed.contains("..")
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("://")
        && trimmed.to_ascii_lowercase().ends_with(".exe")
}

fn is_allowed_update_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    match parsed.scheme() {
        "https" => true,
        "http" => matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost")),
        _ => false,
    }
}

fn parse_latest_yml(body: &str) -> Option<ParsedLatestYml> {
    let mut version = None;
    let mut path = None;
    let mut sha512 = None;
    let mut release_date = None;

    for raw_line in body.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("version:") {
            let val = rest.trim().trim_matches(['\'', '"']).to_string();
            if !val.is_empty() {
                version = Some(val);
            }
        } else if let Some(rest) = line.strip_prefix("path:") {
            if path.is_none() {
                let val = rest.trim().trim_matches(['\'', '"']).to_string();
                if is_safe_manifest_path(&val) {
                    path = Some(val);
                }
            }
        } else if let Some(rest) = line.strip_prefix("sha512:") {
            if sha512.is_none() {
                let val = rest.trim().trim_matches(['\'', '"']).to_string();
                if !val.is_empty() {
                    sha512 = Some(val);
                }
            }
        } else if let Some(rest) = line.strip_prefix("releaseDate:") {
            release_date = Some(rest.trim().trim_matches(['\'', '"']).to_string());
        }
    }

    Some(ParsedLatestYml {
        version: version?,
        path: path?,
        sha512: sha512?,
        release_date,
    })
}

pub fn sanitize_update_error(raw: &str) -> String {
    let msg = raw.trim();
    if msg.is_empty() {
        return "Could not check for updates right now.".into();
    }
    let lower = msg.to_ascii_lowercase();
    if lower.contains("dns")
        || lower.contains("connect")
        || lower.contains("timed out")
        || lower.contains("network")
    {
        return "Unable to reach the update server. Check your internet connection and try again."
            .into();
    }
    if lower.contains("404") || lower.contains("not found") {
        return "No published updates found yet.".into();
    }
    msg.lines().next().unwrap_or(msg).chars().take(240).collect()
}

impl AutoUpdateController {
    pub fn new(
        is_packaged: bool,
        current_version: String,
        feed_url: Option<String>,
        prefs_path: Option<PathBuf>,
        data_dir: PathBuf,
    ) -> Self {
        let auto_check_enabled = prefs_path
            .as_deref()
            .and_then(|p| read_desktop_prefs(p).get("autoCheckEnabled").and_then(|v| v.as_bool()))
            .unwrap_or(true);
        let clean_feed = feed_url
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty());
        let supported = is_packaged || clean_feed.is_some();

        Self {
            supported,
            current_version: current_version.clone(),
            feed_url: clean_feed,
            prefs_path,
            data_dir,
            state: Mutex::new(DesktopUpdateState {
                status: "idle".into(),
                current_version,
                available_version: None,
                release_notes: None,
                release_date: None,
                percent: 0,
                transferred_bytes: 0,
                total_bytes: 0,
                bytes_per_second: 0,
                checked_at: None,
                error: None,
                supported,
                auto_check_enabled,
            }),
            latest_manifest: Mutex::new(None),
            downloaded_installer: Mutex::new(None),
            on_status: Mutex::new(None),
        }
    }

    pub fn set_status_callback(&self, cb: UpdateStatusCallback) {
        if let Ok(mut g) = self.on_status.lock() {
            *g = Some(cb);
        }
    }

    pub fn get_state(&self) -> DesktopUpdateState {
        self.state.lock().unwrap().clone()
    }

    pub fn is_auto_check_enabled(&self) -> bool {
        self.supported && self.get_state().auto_check_enabled
    }

    fn update_state<F: FnOnce(&mut DesktopUpdateState)>(&self, f: F) -> DesktopUpdateState {
        let snap = {
            let mut guard = self.state.lock().unwrap();
            f(&mut guard);
            guard.supported = self.supported;
            guard.clone()
        };
        if let Ok(cb_guard) = self.on_status.lock() {
            if let Some(ref cb) = *cb_guard {
                cb(snap.clone());
            }
        }
        snap
    }

    pub fn set_auto_check_enabled(&self, enabled: bool) -> DesktopUpdateState {
        if let Some(ref p) = self.prefs_path {
            let mut patch = Map::new();
            patch.insert("autoCheckEnabled".into(), json!(enabled));
            update_desktop_prefs(p, patch);
        }
        self.update_state(|s| s.auto_check_enabled = enabled)
    }

    fn manifest_url(&self) -> String {
        match &self.feed_url {
            Some(base) => format!("{base}/latest.yml"),
            None => DEFAULT_GITHUB_LATEST_YML.into(),
        }
    }

    fn download_base_url(&self) -> String {
        match &self.feed_url {
            Some(base) => base.clone(),
            None => DEFAULT_GITHUB_RELEASE_BASE.into(),
        }
    }

    pub async fn check_for_updates(&self, silent: bool) -> DesktopUpdateState {
        if !self.supported {
            return self.update_state(|s| {
                s.status = "unsupported".into();
                s.error = None;
            });
        }
        self.update_state(|s| {
            s.status = "checking".into();
            s.error = None;
        });

        let client = match reqwest::Client::builder()
            .user_agent("VoxMind/1.0")
            .timeout(Duration::from_secs(20))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                return self.handle_check_error(silent, &e.to_string());
            }
        };

        let manifest_url = self.manifest_url();
        if !is_allowed_update_url(&manifest_url) {
            return self.handle_check_error(silent, "Blocked insecure update feed URL.");
        }

        let resp = match client.get(&manifest_url).send().await {
            Ok(r) => r,
            Err(e) => return self.handle_check_error(silent, &e.to_string()),
        };
        if !resp.status().is_success() {
            return self.handle_check_error(silent, &format!("HTTP {}", resp.status().as_u16()));
        }
        let body = match resp.text().await {
            Ok(t) => t,
            Err(e) => return self.handle_check_error(silent, &e.to_string()),
        };
        let Some(parsed) = parse_latest_yml(&body) else {
            return self.handle_check_error(silent, "404 cannot find latest.yml");
        };

        let now = Utc::now().to_rfc3339();
        if is_newer_version(&parsed.version, &self.current_version) {
            let ver = parsed.version.clone();
            let rel_date = parsed.release_date.clone();
            *self.latest_manifest.lock().unwrap() = Some(parsed);
            self.update_state(|s| {
                s.status = "available".into();
                s.available_version = Some(ver);
                s.release_date = rel_date;
                s.release_notes = None;
                s.percent = 0;
                s.transferred_bytes = 0;
                s.total_bytes = 0;
                s.bytes_per_second = 0;
                s.checked_at = Some(now);
                s.error = None;
            })
        } else {
            *self.latest_manifest.lock().unwrap() = None;
            self.update_state(|s| {
                s.status = "not-available".into();
                s.available_version = None;
                s.release_notes = None;
                s.release_date = None;
                s.percent = 0;
                s.transferred_bytes = 0;
                s.total_bytes = 0;
                s.bytes_per_second = 0;
                s.checked_at = Some(now);
                s.error = None;
            })
        }
    }

    fn handle_check_error(&self, silent: bool, raw: &str) -> DesktopUpdateState {
        let now = Utc::now().to_rfc3339();
        if silent {
            self.update_state(|s| {
                s.status = "idle".into();
                s.checked_at = Some(now);
                s.error = None;
            })
        } else {
            let msg = sanitize_update_error(raw);
            self.update_state(|s| {
                s.status = "error".into();
                s.checked_at = Some(now);
                s.error = Some(msg);
            })
        }
    }

    pub async fn download_update(&self) -> DesktopUpdateState {
        if !self.supported {
            return self.update_state(|s| {
                s.status = "unsupported".into();
                s.error = None;
            });
        }
        if self.get_state().status == "downloaded" {
            return self.get_state();
        }
        let manifest = self.latest_manifest.lock().unwrap().clone();
        let Some(manifest) = manifest else {
            return self.update_state(|s| {
                s.status = "error".into();
                s.error = Some("No update available to download.".into());
            });
        };

        self.update_state(|s| {
            s.status = "downloading".into();
            s.percent = 0;
            s.error = None;
        });

        let updates_dir = self.data_dir.join("updates");
        let _ = fs::create_dir_all(&updates_dir);
        let safe_name = std::path::Path::new(&manifest.path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("VoxMind-Update.exe");
        let dest_path = updates_dir.join(safe_name);
        let download_url = format!("{}/{}", self.download_base_url(), manifest.path);
        if !is_allowed_update_url(&download_url) {
            return self.handle_check_error(false, "Blocked insecure update download URL.");
        }

        let client = match reqwest::Client::builder()
            .user_agent("VoxMind/1.0")
            .connect_timeout(Duration::from_secs(30))
            .build()
        {
            Ok(c) => c,
            Err(e) => return self.handle_check_error(false, &e.to_string()),
        };

        let resp = match client.get(&download_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                return self.handle_check_error(false, &format!("HTTP {}", r.status().as_u16()));
            }
            Err(e) => return self.handle_check_error(false, &e.to_string()),
        };

        let total_bytes = resp.content_length().unwrap_or(0);
        let mut file = match File::create(&dest_path) {
            Ok(f) => f,
            Err(e) => return self.handle_check_error(false, &format!("Disk write error: {e}")),
        };
        let mut hasher = Sha512::new();
        let mut transferred = 0u64;
        let started = Instant::now();
        let mut last_emit = started;
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(e) => {
                    let _ = fs::remove_file(&dest_path);
                    return self.handle_check_error(false, &e.to_string());
                }
            };
            if let Err(e) = file.write_all(&chunk) {
                let _ = fs::remove_file(&dest_path);
                return self.handle_check_error(false, &format!("Disk write error: {e}"));
            }
            hasher.update(&chunk);
            transferred += chunk.len() as u64;
            let now = Instant::now();
            if now.duration_since(last_emit) >= Duration::from_millis(250) {
                last_emit = now;
                let elapsed = now.duration_since(started).as_secs_f64().max(0.1);
                let bps = (transferred as f64 / elapsed).round() as u64;
                let pct = if total_bytes > 0 {
                    ((transferred as f64 / total_bytes as f64) * 100.0).round() as u32
                } else {
                    0
                }
                .min(99);
                self.update_state(|s| {
                    s.status = "downloading".into();
                    s.percent = pct;
                    s.transferred_bytes = transferred;
                    s.total_bytes = total_bytes;
                    s.bytes_per_second = bps;
                });
            }
        }
        drop(file);

        let actual_b64 = base64::engine::general_purpose::STANDARD.encode(hasher.finalize());
        if actual_b64.trim() != manifest.sha512.trim() {
            let _ = fs::remove_file(&dest_path);
            return self.handle_check_error(false, "Downloaded update failed integrity check.");
        }

        *self.downloaded_installer.lock().unwrap() = Some(dest_path);
        self.update_state(|s| {
            s.status = "downloaded".into();
            s.percent = 100;
            s.transferred_bytes = transferred;
            s.total_bytes = total_bytes.max(transferred);
            s.bytes_per_second = 0;
            s.error = None;
        })
    }

    pub fn launch_downloaded_installer(&self) -> bool {
        if !self.supported || self.get_state().status != "downloaded" {
            return false;
        }
        let installer = self.downloaded_installer.lock().unwrap().clone();
        let Some(path) = installer else {
            return false;
        };
        if !path.is_file() {
            return false;
        }
        Command::new(&path).spawn().is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_latest_yml_and_compares_semver() {
        let yml = "version: 1.2.0\npath: VoxMind-Setup-1.2.0-x64.exe\nsha512: abc123==\nreleaseDate: '2026-12-14T00:00:00Z'\n";
        let parsed = parse_latest_yml(yml).unwrap();
        assert_eq!(parsed.version, "1.2.0");
        assert_eq!(parsed.path, "VoxMind-Setup-1.2.0-x64.exe");
        assert_eq!(parsed.sha512, "abc123==");
        assert!(is_newer_version("1.2.0", "1.0.0"));
        assert!(!is_newer_version("1.0.0", "1.0.0"));
        assert!(!is_newer_version("0.9.9", "1.0.0"));
    }

    #[test]
    fn rejects_manifest_without_sha512_or_unsafe_path_and_blocks_plain_http() {
        let no_hash = "version: 1.2.0\npath: VoxMind-Setup-1.2.0-x64.exe\n";
        assert!(parse_latest_yml(no_hash).is_none());

        let traversal = "version: 1.2.0\npath: ../evil.exe\nsha512: abc123==\n";
        assert!(parse_latest_yml(traversal).is_none());

        let non_exe = "version: 1.2.0\npath: payload.ps1\nsha512: abc123==\n";
        assert!(parse_latest_yml(non_exe).is_none());

        assert!(is_allowed_update_url("https://github.com/muneeb-ds3000/voxmind/releases/latest/download/latest.yml"));
        assert!(is_allowed_update_url("http://127.0.0.1:41234/latest.yml"));
        assert!(!is_allowed_update_url("http://evil.example.com/latest.yml"));
        assert!(!is_allowed_update_url("file:///C:/Windows/System32/cmd.exe"));
    }

    #[test]
    fn sanitizes_404_and_network_errors() {
        assert_eq!(
            sanitize_update_error("HTTP 404 Not Found"),
            "No published updates found yet."
        );
        assert!(sanitize_update_error("error sending request: dns error")
            .contains("internet connection"));
    }
}
