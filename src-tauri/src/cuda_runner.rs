use chrono::Utc;
use crc32fast::Hasher as Crc32Hasher;
use flate2::write::DeflateDecoder;
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::json;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const DEFAULT_OLLAMA_VERSION: &str = "0.40.16";
pub const CUDA_RUNNER_DIR_NAME: &str = "ollama-cuda";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CudaDownloadState {
    pub status: String,
    pub backend: Option<String>,
    pub version: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub bytes_per_second: u64,
    pub percent: f64,
    pub eta_seconds: Option<u64>,
    pub current_file: Option<String>,
    pub error: Option<String>,
}

impl Default for CudaDownloadState {
    fn default() -> Self {
        Self {
            status: "idle".into(),
            backend: None,
            version: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            bytes_per_second: 0,
            percent: 0.0,
            eta_seconds: None,
            current_file: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct InstalledCudaInfo {
    pub installed: bool,
    pub version: Option<String>,
    pub backend: Option<String>,
    pub version_matches: bool,
    pub size_bytes: u64,
    pub ollama_bin: Option<PathBuf>,
}

impl Default for InstalledCudaInfo {
    fn default() -> Self {
        Self {
            installed: false,
            version: None,
            backend: None,
            version_matches: false,
            size_bytes: 0,
            ollama_bin: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ZipEntry {
    pub name: String,
    pub method: u16,
    pub crc32: u32,
    pub compressed_size: u64,
    pub uncompressed_size: u64,
    pub local_header_offset: u64,
}

pub enum CdParseResult {
    Entries(Vec<ZipEntry>),
    NeedRange { start: u64, end: u64 },
}

pub fn approx_download_bytes(backend: &str) -> u64 {
    match backend {
        "cuda_v12" => (893.7 * 1024.0 * 1024.0) as u64,
        _ => (609.5 * 1024.0 * 1024.0) as u64,
    }
}

#[allow(dead_code)]
pub fn select_cuda_backend(cuda_driver_major: Option<u32>) -> &'static str {
    if cuda_driver_major.unwrap_or(0) >= 13 {
        "cuda_v13"
    } else {
        "cuda_v12"
    }
}

pub fn build_ollama_release_zip_url(version: &str) -> String {
    let clean = version.trim().trim_start_matches(['v', 'V']);
    let v = if clean.is_empty() {
        DEFAULT_OLLAMA_VERSION
    } else {
        clean
    };
    format!("https://github.com/ollama/ollama/releases/download/v{v}/ollama-windows-amd64.zip")
}

pub fn detect_bundled_ollama_version(ollama_bin: Option<&Path>) -> String {
    let Some(bin) = ollama_bin else {
        return DEFAULT_OLLAMA_VERSION.into();
    };
    if !bin.is_file() {
        return DEFAULT_OLLAMA_VERSION.into();
    }
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    if let Ok(out) = cmd.output() {
        let combined = format!(
            "{} {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        for tok in combined.split_whitespace() {
            let trimmed = tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
            let parts: Vec<&str> = trimmed.split('.').collect();
            if parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
                return trimmed.to_string();
            }
        }
    }
    DEFAULT_OLLAMA_VERSION.into()
}

pub fn read_installed_cuda_runner(
    data_dir: &Path,
    expected_version: Option<&str>,
) -> InstalledCudaInfo {
    let root_dir = data_dir.join(CUDA_RUNNER_DIR_NAME);
    let meta_file = root_dir.join("version.json");
    let ollama_bin = root_dir.join("ollama.exe");
    if !meta_file.is_file() || !ollama_bin.is_file() {
        return InstalledCudaInfo::default();
    }
    let Ok(raw) = fs::read_to_string(&meta_file) else {
        return InstalledCudaInfo::default();
    };
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return InstalledCudaInfo::default();
    };
    let Some(backend) = meta.get("backend").and_then(|v| v.as_str()) else {
        return InstalledCudaInfo::default();
    };
    if backend != "cuda_v12" && backend != "cuda_v13" {
        return InstalledCudaInfo::default();
    }
    let lib_backend_dir = root_dir.join("lib").join("ollama").join(backend);
    let Ok(read_dir) = fs::read_dir(&lib_backend_dir) else {
        return InstalledCudaInfo::default();
    };
    let mut dll_count = 0usize;
    let mut sum_bytes = 0u64;
    for entry in read_dir.flatten() {
        if let Ok(ft) = entry.file_type() {
            if ft.is_file() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.ends_with(".dll") {
                    dll_count += 1;
                    sum_bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
                }
            }
        }
    }
    if dll_count == 0 {
        return InstalledCudaInfo::default();
    }
    let version = meta
        .get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let size_bytes = meta
        .get("sizeBytes")
        .and_then(|v| v.as_u64())
        .filter(|&n| n > 0)
        .unwrap_or(sum_bytes);
    let version_matches = match expected_version {
        Some(exp) => version.as_deref() == Some(exp),
        None => true,
    };
    InstalledCudaInfo {
        installed: true,
        version,
        backend: Some(backend.to_string()),
        version_matches,
        size_bytes,
        ollama_bin: Some(ollama_bin),
    }
}

fn read_u16_le(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

pub fn parse_central_directory_slice(cd_buf: &[u8]) -> Vec<ZipEntry> {
    let mut entries = Vec::new();
    let mut pos = 0usize;
    while pos + 46 <= cd_buf.len() {
        if read_u32_le(cd_buf, pos) != 0x0201_4b50 {
            break;
        }
        let method = read_u16_le(cd_buf, pos + 10);
        let crc32 = read_u32_le(cd_buf, pos + 16);
        let compressed_size = read_u32_le(cd_buf, pos + 20) as u64;
        let uncompressed_size = read_u32_le(cd_buf, pos + 24) as u64;
        let fn_len = read_u16_le(cd_buf, pos + 28) as usize;
        let ex_len = read_u16_le(cd_buf, pos + 30) as usize;
        let cm_len = read_u16_le(cd_buf, pos + 32) as usize;
        let local_header_offset = read_u32_le(cd_buf, pos + 42) as u64;
        if pos + 46 + fn_len > cd_buf.len() {
            break;
        }
        let name = String::from_utf8_lossy(&cd_buf[pos + 46..pos + 46 + fn_len]).to_string();
        entries.push(ZipEntry {
            name,
            method,
            crc32,
            compressed_size,
            uncompressed_size,
            local_header_offset,
        });
        pos += 46 + fn_len + ex_len + cm_len;
    }
    entries
}

pub fn parse_zip_central_directory(
    tail_buf: &[u8],
    total_file_size: u64,
    buffer_start_offset: u64,
) -> Result<CdParseResult, String> {
    if tail_buf.len() < 22 {
        return Err("ZIP End-of-Central-Directory signature not found.".into());
    }
    let mut eocd_idx = None;
    for i in (0..=tail_buf.len() - 22).rev() {
        if tail_buf[i] == 0x50
            && tail_buf[i + 1] == 0x4b
            && tail_buf[i + 2] == 0x05
            && tail_buf[i + 3] == 0x06
        {
            eocd_idx = Some(i);
            break;
        }
    }
    let eocd = eocd_idx.ok_or_else(|| "ZIP End-of-Central-Directory signature not found.".to_string())?;
    let cd_size = read_u32_le(tail_buf, eocd + 12) as u64;
    let cd_offset = read_u32_le(tail_buf, eocd + 16) as u64;
    if cd_offset == 0xffff_ffff || cd_size == 0xffff_ffff {
        return Err("ZIP64 archives are not supported by range installer.".into());
    }
    if cd_offset + cd_size > total_file_size {
        return Err("Corrupt ZIP central directory bounds.".into());
    }
    if cd_offset < buffer_start_offset
        || (cd_offset - buffer_start_offset) + cd_size > tail_buf.len() as u64
    {
        return Ok(CdParseResult::NeedRange {
            start: cd_offset,
            end: cd_offset + cd_size - 1,
        });
    }
    let rel = (cd_offset - buffer_start_offset) as usize;
    let len = cd_size as usize;
    Ok(CdParseResult::Entries(parse_central_directory_slice(
        &tail_buf[rel..rel + len],
    )))
}

struct CrcCountingWriter<W: Write> {
    inner: W,
    hasher: Crc32Hasher,
    bytes: u64,
}

impl<W: Write> CrcCountingWriter<W> {
    fn new(inner: W) -> Self {
        Self {
            inner,
            hasher: Crc32Hasher::new(),
            bytes: 0,
        }
    }
    fn finish(self) -> (u32, u64) {
        (self.hasher.finalize(), self.bytes)
    }
}

impl<W: Write> Write for CrcCountingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hasher.update(&buf[..n]);
        self.bytes += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

fn stage_base_from_bundled(bundled_ollama_bin: &Path, staging_dir: &Path) -> Result<(), String> {
    if !bundled_ollama_bin.is_file() {
        return Err("Bundled Ollama binary is missing; cannot stage CUDA runner.".into());
    }
    let bundled_dir = bundled_ollama_bin
        .parent()
        .ok_or_else(|| "Invalid bundled Ollama path.".to_string())?;
    let bundled_lib_dir = bundled_dir.join("lib").join("ollama");
    let stage_lib_dir = staging_dir.join("lib").join("ollama");
    fs::create_dir_all(&stage_lib_dir).map_err(|e| format!("Failed creating staging dir: {e}"))?;
    fs::copy(bundled_ollama_bin, staging_dir.join("ollama.exe"))
        .map_err(|e| format!("Failed copying ollama.exe: {e}"))?;

    if bundled_lib_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&bundled_lib_dir) {
            for entry in entries.flatten() {
                if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    let _ = fs::copy(entry.path(), stage_lib_dir.join(entry.file_name()));
                }
            }
        }
    }
    Ok(())
}

async fn remove_dir_with_retry(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    for attempt in 0..8 {
        match fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) if attempt == 7 => return Err(format!("Failed removing {}: {e}", dir.display())),
            Err(_) => tokio::time::sleep(Duration::from_millis(250)).await,
        }
    }
    Ok(())
}

async fn swap_staging_directory(staging_dir: &Path, final_dir: &Path) -> Result<(), String> {
    let backup_dir = PathBuf::from(format!("{}.prev", final_dir.display()));
    remove_dir_with_retry(&backup_dir).await?;
    if final_dir.exists() {
        fs::rename(final_dir, &backup_dir)
            .map_err(|e| format!("Failed moving existing CUDA runner: {e}"))?;
    }
    if let Err(e) = fs::rename(staging_dir, final_dir) {
        if backup_dir.exists() && !final_dir.exists() {
            let _ = fs::rename(&backup_dir, final_dir);
        }
        return Err(format!("Failed activating CUDA runner: {e}"));
    }
    let _ = remove_dir_with_retry(&backup_dir).await;
    Ok(())
}

pub type ProgressCallback = Arc<dyn Fn(CudaDownloadState) + Send + Sync>;

pub struct CudaRunnerInstaller {
    data_dir: PathBuf,
    state: Mutex<CudaDownloadState>,
    running: AtomicBool,
    cancel_flag: Arc<AtomicBool>,
    on_progress: Mutex<Option<ProgressCallback>>,
}

impl CudaRunnerInstaller {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            state: Mutex::new(CudaDownloadState::default()),
            running: AtomicBool::new(false),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            on_progress: Mutex::new(None),
        }
    }

    pub fn set_progress_callback(&self, cb: ProgressCallback) {
        if let Ok(mut guard) = self.on_progress.lock() {
            *guard = Some(cb);
        }
    }

    pub fn get_state(&self) -> CudaDownloadState {
        self.state.lock().map(|s| s.clone()).unwrap_or_default()
    }

    fn emit_update<F: FnOnce(&mut CudaDownloadState)>(&self, f: F) {
        let snap = {
            let mut guard = self.state.lock().unwrap();
            f(&mut guard);
            guard.clone()
        };
        if let Ok(cb_guard) = self.on_progress.lock() {
            if let Some(ref cb) = *cb_guard {
                cb(snap);
            }
        }
    }

    pub fn cancel(&self) -> bool {
        if !self.running.load(Ordering::SeqCst) {
            return false;
        }
        self.cancel_flag.store(true, Ordering::SeqCst);
        true
    }

    pub async fn remove(&self) -> Result<CudaDownloadState, String> {
        if self.running.load(Ordering::SeqCst) {
            return Err("Cannot remove CUDA accelerator while a download is running.".into());
        }
        let final_dir = self.data_dir.join(CUDA_RUNNER_DIR_NAME);
        let staging_dir = self.data_dir.join(format!("{CUDA_RUNNER_DIR_NAME}.staging"));
        remove_dir_with_retry(&final_dir).await?;
        remove_dir_with_retry(&staging_dir).await?;
        self.emit_update(|s| *s = CudaDownloadState::default());
        Ok(self.get_state())
    }

    pub async fn download_and_install<F, Fut>(
        &self,
        bundled_ollama_bin: &Path,
        backend: &str,
        version: Option<&str>,
        zip_url: Option<&str>,
        before_swap: F,
    ) -> Result<CudaDownloadState, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        if backend != "cuda_v12" && backend != "cuda_v13" {
            return Err(format!("Invalid CUDA backend: {backend}"));
        }
        if self
            .running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("A CUDA accelerator download is already in progress.".into());
        }
        self.cancel_flag.store(false, Ordering::SeqCst);

        let resolved_version = version
            .map(|v| v.to_string())
            .unwrap_or_else(|| detect_bundled_ollama_version(Some(bundled_ollama_bin)));
        let url = zip_url
            .map(|u| u.to_string())
            .unwrap_or_else(|| build_ollama_release_zip_url(&resolved_version));
        let approx = approx_download_bytes(backend);
        let staging_dir = self.data_dir.join(format!("{CUDA_RUNNER_DIR_NAME}.staging"));
        let final_dir = self.data_dir.join(CUDA_RUNNER_DIR_NAME);

        self.emit_update(|s| {
            *s = CudaDownloadState {
                status: "downloading".into(),
                backend: Some(backend.into()),
                version: Some(resolved_version.clone()),
                downloaded_bytes: 0,
                total_bytes: approx,
                bytes_per_second: 0,
                percent: 0.0,
                eta_seconds: None,
                current_file: Some("Connecting to Ollama release…".into()),
                error: None,
            };
        });

        let result = self
            .run_install_inner(
                bundled_ollama_bin,
                backend,
                &resolved_version,
                &url,
                &staging_dir,
                &final_dir,
                before_swap,
            )
            .await;

        self.running.store(false, Ordering::SeqCst);
        match result {
            Ok(()) => Ok(self.get_state()),
            Err(err) => {
                let _ = fs::remove_dir_all(&staging_dir);
                let aborted = self.cancel_flag.load(Ordering::SeqCst);
                self.emit_update(|s| {
                    s.status = if aborted { "cancelled".into() } else { "error".into() };
                    s.bytes_per_second = 0;
                    s.eta_seconds = None;
                    s.current_file = None;
                    s.error = if aborted { None } else { Some(err.clone()) };
                });
                Err(err)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_install_inner<F, Fut>(
        &self,
        bundled_ollama_bin: &Path,
        backend: &str,
        resolved_version: &str,
        url: &str,
        staging_dir: &Path,
        final_dir: &Path,
        before_swap: F,
    ) -> Result<(), String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        let client = reqwest::Client::builder()
            .user_agent("VoxMind/1.0")
            .connect_timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;

        let head = client
            .head(url)
            .send()
            .await
            .map_err(|e| format!("Could not reach Ollama release server: {e}"))?;
        if !head.status().is_success() {
            return Err(format!(
                "Could not inspect Ollama release archive (HTTP {}).",
                head.status().as_u16()
            ));
        }
        let final_url = head.url().to_string();
        let total_archive_bytes = head
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        if total_archive_bytes <= 100 {
            return Err("Release archive size unavailable.".into());
        }

        let tail_len = total_archive_bytes.min(65536);
        let tail_start = total_archive_bytes - tail_len;
        let tail_resp = client
            .get(&final_url)
            .header(
                reqwest::header::RANGE,
                format!("bytes={}-{}", tail_start, total_archive_bytes - 1),
            )
            .send()
            .await
            .map_err(|e| format!("Failed reading archive index: {e}"))?;
        if tail_resp.status().as_u16() != 206 {
            return Err("Download mirror does not support HTTP byte-range requests.".into());
        }
        let tail_buf = tail_resp
            .bytes()
            .await
            .map_err(|e| format!("Failed reading archive tail: {e}"))?;

        let entries = match parse_zip_central_directory(&tail_buf, total_archive_bytes, tail_start)? {
            CdParseResult::Entries(v) => v,
            CdParseResult::NeedRange { start, end } => {
                let cd_resp = client
                    .get(&final_url)
                    .header(reqwest::header::RANGE, format!("bytes={start}-{end}"))
                    .send()
                    .await
                    .map_err(|e| format!("Failed fetching archive directory: {e}"))?;
                if cd_resp.status().as_u16() != 206 {
                    return Err("Could not read archive directory.".into());
                }
                let cd_buf = cd_resp
                    .bytes()
                    .await
                    .map_err(|e| format!("Failed reading archive directory: {e}"))?;
                parse_central_directory_slice(&cd_buf)
            }
        };

        let prefix = format!("lib/ollama/{backend}/");
        let target_entries: Vec<ZipEntry> = entries
            .into_iter()
            .filter(|e| {
                e.name.starts_with(&prefix)
                    && !e.name[prefix.len()..].contains('/')
                    && !e.name.contains("..")
                    && e.uncompressed_size > 0
            })
            .collect();
        if target_entries.is_empty() {
            return Err(format!("Archive contained no {backend} libraries."));
        }

        let total_comp_bytes: u64 = target_entries.iter().map(|e| e.compressed_size).sum();
        let _ = fs::remove_dir_all(staging_dir);
        fs::create_dir_all(staging_dir).map_err(|e| format!("Failed creating staging dir: {e}"))?;
        self.emit_update(|s| {
            s.current_file = Some("Preparing local Ollama host binaries…".into());
            s.total_bytes = total_comp_bytes;
        });
        stage_base_from_bundled(bundled_ollama_bin, staging_dir)?;

        let dest_lib_dir = staging_dir.join("lib").join("ollama").join(backend);
        fs::create_dir_all(&dest_lib_dir).map_err(|e| format!("Failed creating lib dir: {e}"))?;

        let mut downloaded_bytes = 0u64;
        let started_at = Instant::now();
        let mut last_emit_at = started_at;
        let mut last_window_at = started_at;
        let mut last_window_bytes = 0u64;
        let mut ema_bps = 0.0f64;

        for entry in &target_entries {
            if self.cancel_flag.load(Ordering::SeqCst) {
                return Err("Download cancelled.".into());
            }
            if entry.method != 0 && entry.method != 8 {
                return Err(format!(
                    "Unsupported ZIP compression method {} for {}",
                    entry.method, entry.name
                ));
            }
            let file_name = Path::new(&entry.name)
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| format!("Unsafe archive entry name: {}", entry.name))?;
            self.emit_update(|s| {
                s.status = "downloading".into();
                s.current_file = Some(file_name.to_string());
                s.total_bytes = total_comp_bytes;
            });

            // 30-byte Local File Header
            let lfh_resp = client
                .get(&final_url)
                .header(
                    reqwest::header::RANGE,
                    format!(
                        "bytes={}-{}",
                        entry.local_header_offset,
                        entry.local_header_offset + 29
                    ),
                )
                .send()
                .await
                .map_err(|e| format!("Range request failed for {file_name}: {e}"))?;
            let lfh_buf = lfh_resp
                .bytes()
                .await
                .map_err(|e| format!("Failed reading LFH for {file_name}: {e}"))?;
            if lfh_buf.len() < 30 || read_u32_le(&lfh_buf, 0) != 0x0403_4b50 {
                return Err(format!("Invalid ZIP local file header for {file_name}"));
            }
            let fn_len = read_u16_le(&lfh_buf, 26) as u64;
            let ex_len = read_u16_le(&lfh_buf, 28) as u64;
            let data_start = entry.local_header_offset + 30 + fn_len + ex_len;
            let data_end = data_start + entry.compressed_size.saturating_sub(1);

            let dest_path = dest_lib_dir.join(file_name);
            let file = File::create(&dest_path)
                .map_err(|e| format!("Failed creating {}: {e}", dest_path.display()))?;
            let crc_writer = CrcCountingWriter::new(file);

            let data_resp = client
                .get(&final_url)
                .header(reqwest::header::RANGE, format!("bytes={data_start}-{data_end}"))
                .send()
                .await
                .map_err(|e| format!("Range payload failed for {file_name}: {e}"))?;
            if data_resp.status().as_u16() != 206 && data_resp.status().as_u16() != 200 {
                return Err(format!(
                    "Range payload failed for {file_name} (HTTP {})",
                    data_resp.status().as_u16()
                ));
            }

            let mut byte_stream = data_resp.bytes_stream();
            let (actual_crc, actual_size) = if entry.method == 8 {
                let mut decoder = DeflateDecoder::new(crc_writer);
                while let Some(chunk_res) = byte_stream.next().await {
                    if self.cancel_flag.load(Ordering::SeqCst) {
                        return Err("Download cancelled.".into());
                    }
                    let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
                    decoder
                        .write_all(&chunk)
                        .map_err(|e| format!("Inflate error for {file_name}: {e}"))?;
                    downloaded_bytes += chunk.len() as u64;
                    let now = Instant::now();
                    if now.duration_since(last_emit_at) >= Duration::from_millis(200) {
                        let dt = now.duration_since(last_window_at).as_secs_f64().max(0.05);
                        let inst_bps = (downloaded_bytes - last_window_bytes) as f64 / dt;
                        ema_bps = if ema_bps > 0.0 {
                            0.3 * inst_bps + 0.7 * ema_bps
                        } else {
                            inst_bps
                        };
                        last_window_at = now;
                        last_window_bytes = downloaded_bytes;
                        last_emit_at = now;
                        let pct = if total_comp_bytes > 0 {
                            ((downloaded_bytes as f64 / total_comp_bytes as f64) * 1000.0).round()
                                / 10.0
                        } else {
                            0.0
                        }
                        .min(99.9);
                        let remaining = total_comp_bytes.saturating_sub(downloaded_bytes) as f64;
                        let eta = if ema_bps > 0.0 {
                            Some((remaining / ema_bps).round() as u64)
                        } else {
                            None
                        };
                        self.emit_update(|s| {
                            s.downloaded_bytes = downloaded_bytes;
                            s.total_bytes = total_comp_bytes;
                            s.percent = pct;
                            s.bytes_per_second = ema_bps.round() as u64;
                            s.eta_seconds = eta;
                        });
                    }
                }
                let inner = decoder
                    .finish()
                    .map_err(|e| format!("Deflate finish error for {file_name}: {e}"))?;
                inner.finish()
            } else {
                let mut writer = crc_writer;
                while let Some(chunk_res) = byte_stream.next().await {
                    if self.cancel_flag.load(Ordering::SeqCst) {
                        return Err("Download cancelled.".into());
                    }
                    let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
                    writer
                        .write_all(&chunk)
                        .map_err(|e| format!("Write error for {file_name}: {e}"))?;
                    downloaded_bytes += chunk.len() as u64;
                }
                writer.finish()
            };

            if actual_size != entry.uncompressed_size {
                return Err(format!(
                    "Size mismatch for {file_name}: expected {}, got {actual_size}",
                    entry.uncompressed_size
                ));
            }
            if actual_crc != entry.crc32 {
                return Err(format!(
                    "CRC-32 mismatch for {file_name}: expected {}, got {actual_crc}",
                    entry.crc32
                ));
            }
        }

        let installed_bytes: u64 = target_entries.iter().map(|e| e.uncompressed_size).sum();
        let meta = json!({
            "version": resolved_version,
            "backend": backend,
            "installedAt": Utc::now().to_rfc3339(),
            "fileCount": target_entries.len(),
            "sizeBytes": installed_bytes,
        });
        fs::write(
            staging_dir.join("version.json"),
            serde_json::to_string_pretty(&meta).unwrap_or_default(),
        )
        .map_err(|e| format!("Failed writing version.json: {e}"))?;

        self.emit_update(|s| {
            s.status = "extracting".into();
            s.current_file = Some("Activating CUDA accelerator…".into());
            s.percent = 99.9;
        });

        before_swap().await;
        swap_staging_directory(staging_dir, final_dir).await?;

        self.emit_update(|s| {
            s.status = "installed".into();
            s.downloaded_bytes = total_comp_bytes;
            s.total_bytes = total_comp_bytes;
            s.percent = 100.0;
            s.bytes_per_second = 0;
            s.eta_seconds = Some(0);
            s.current_file = None;
            s.error = None;
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_cuda_v13_for_driver_13_plus() {
        assert_eq!(select_cuda_backend(Some(13)), "cuda_v13");
        assert_eq!(select_cuda_backend(Some(12)), "cuda_v12");
        assert_eq!(select_cuda_backend(None), "cuda_v12");
    }

    #[test]
    fn builds_clean_ollama_release_url() {
        assert_eq!(
            build_ollama_release_zip_url("v0.40.16"),
            "https://github.com/ollama/ollama/releases/download/v0.40.16/ollama-windows-amd64.zip"
        );
    }
}
