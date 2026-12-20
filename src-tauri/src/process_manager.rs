use chrono::Utc;
use serde::Serialize;
use serde_json::{json, Map};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::cuda_runner::{
    detect_bundled_ollama_version, read_installed_cuda_runner, CudaDownloadState,
    CudaRunnerInstaller, ProgressCallback,
};
use crate::desktop_prefs::update_desktop_prefs;
use crate::ports::{find_free_port, is_http_reachable, wait_for_http};
use crate::runtime_paths::{resolve_data_dir, resolve_runtime_paths, RuntimeMode, RuntimePaths};
use crate::static_server::{start_static_server, StaticServerHandle};

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone)]
pub struct ProcessManagerOptions {
    pub exe_dir: PathBuf,
    pub fallback_cwd: PathBuf,
    pub data_dir_override: Option<String>,
    pub desktop_prefs_path: Option<PathBuf>,
    pub igpu_acceleration: bool,
    pub igpu_fallback_active: bool,
    pub igpu_fallback_reason: Option<String>,
    pub prefer_cuda_runner: bool,
    pub cuda_fallback_active: bool,
    pub cuda_fallback_reason: Option<String>,
    pub tier: Option<String>,
    pub cpu: bool,
    pub smoke_test: bool,
    pub verify_ollama: bool,
}

#[derive(Debug, Clone)]
pub struct RuntimeOrigins {
    pub api_origin: String,
    pub ui_origin: String,
    pub ollama_origin: String,
    pub ollama_bundled: bool,
    pub data_dir: PathBuf,
    #[allow(dead_code)]
    pub logs_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaAccelState {
    pub managed: bool,
    pub active_backend: String,
    pub vulkan_enabled: bool,
    pub igpu_acceleration: bool,
    pub igpu_fallback_active: bool,
    pub igpu_fallback_reason: Option<String>,
    pub cache_ram_disabled: bool,
    pub cuda_installed: bool,
    pub cuda_enabled: bool,
    pub cuda_backend: Option<String>,
    pub cuda_version: Option<String>,
    pub cuda_version_matches: bool,
    pub cuda_size_bytes: u64,
    pub cuda_fallback_active: bool,
    pub cuda_fallback_reason: Option<String>,
    pub bundled_ollama_version: Option<String>,
    pub cuda_download: CudaDownloadState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CudaDownloadResult {
    pub state: CudaDownloadState,
    pub accel: OllamaAccelState,
}

#[cfg(windows)]
struct WinJobObject(isize);

#[cfg(windows)]
impl WinJobObject {
    fn create_kill_on_close() -> Option<Self> {
        use std::mem;
        use std::ptr;
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                windows_sys::Win32::Foundation::CloseHandle(job);
                return None;
            }
            Some(Self(job as isize))
        }
    }

    fn assign_child(&self, child: &Child) {
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        unsafe {
            let _ = AssignProcessToJobObject(
                self.0 as *mut std::ffi::c_void,
                child.as_raw_handle() as *mut std::ffi::c_void,
            );
        }
    }
}

#[cfg(windows)]
impl Drop for WinJobObject {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0 as *mut std::ffi::c_void);
        }
    }
}

struct ManagedChild {
    pid: u32,
    exited: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<i32>>>,
    recent_lines: Arc<Mutex<VecDeque<String>>>,
}

fn is_vulkan_fatal_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("vk_error_device_lost")
        || lower.contains("device lost")
        || (lower.contains("ggml_vulkan") && (lower.contains("error") || lower.contains("failed")))
        || lower.contains("llama runner process has terminated")
        || lower.contains("exit status 0xc0000005")
}

fn is_cuda_fatal_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("cuda error")
        || lower.contains("no cuda-capable device")
        || (lower.contains("cublas") && (lower.contains("error") || lower.contains("failed")))
        || (lower.contains("cudagetdevicecount") && lower.contains("failed"))
        || lower.contains("exit status 0xc0000005")
}

pub fn kill_process_tree_pid(pid: u32) {
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

pub fn build_backend_env(
    base_env: HashMap<String, String>,
    mode: &RuntimeMode,
    ollama_bin: Option<&Path>,
    data_dir: &Path,
    ollama_kv_quantized: bool,
) -> HashMap<String, String> {
    let mut env = base_env;
    env.insert("PYTHONUNBUFFERED".into(), "1".into());
    env.insert("PYTHONUTF8".into(), "1".into());

    if *mode == RuntimeMode::Packaged {
        env.retain(|k, _| {
            let u = k.to_ascii_uppercase();
            u != "PYTHONHOME"
                && u != "PYTHONPATH"
                && u != "VIRTUAL_ENV"
                && u != "CONDA_PREFIX"
                && u != "PIP_REQUIRE_VIRTUALENV"
        });
        env.insert("PYTHONNOUSERSITE".into(), "1".into());
    }

    if let Some(bin) = ollama_bin {
        env.insert("VOXMIND_OLLAMA_BIN".into(), bin.to_string_lossy().to_string());
        if let Some(ollama_dir) = bin.parent() {
            let bundled_llama = ollama_dir.join("lib").join("ollama").join("llama-server.exe");
            if bundled_llama.is_file() {
                env.insert(
                    "VOXMIND_LLAMA_SERVER_BIN".into(),
                    bundled_llama.to_string_lossy().to_string(),
                );
            }
            let path_key = env
                .keys()
                .find(|k| k.eq_ignore_ascii_case("PATH"))
                .cloned()
                .unwrap_or_else(|| "PATH".into());
            let cur_path = env.get(&path_key).cloned().unwrap_or_default();
            let dir_str = ollama_dir.to_string_lossy().to_string();
            let already_first = cur_path
                .split(';')
                .next()
                .map(|first| first.eq_ignore_ascii_case(&dir_str))
                .unwrap_or(false);
            if !already_first {
                let next_path = if cur_path.is_empty() {
                    dir_str
                } else {
                    format!("{dir_str};{cur_path}")
                };
                env.insert(path_key, next_path);
            }
        }
    }

    env.entry("OLLAMA_MODELS_DIR".into())
        .or_insert_with(|| data_dir.join("ollama-models").to_string_lossy().to_string());
    env.entry("AUDIO_COMPRESS_OPUS".into())
        .or_insert_with(|| "true".into());
    env.insert(
        "VOXMIND_OLLAMA_KV_QUANTIZED".into(),
        if ollama_kv_quantized { "1" } else { "0" }.into(),
    );
    env
}

pub fn build_ollama_env(
    base_env: HashMap<String, String>,
    ollama_host: &str,
    ollama_bundled: bool,
    ollama_bin: Option<&Path>,
    data_dir: &Path,
    igpu_acceleration: bool,
) -> HashMap<String, String> {
    let mut env = base_env;
    env.insert("OLLAMA_HOST".into(), ollama_host.into());
    env.entry("OLLAMA_FLASH_ATTENTION".into())
        .or_insert_with(|| "1".into());
    env.entry("OLLAMA_KV_CACHE_TYPE".into())
        .or_insert_with(|| "q8_0".into());
    env.entry("OLLAMA_MAX_LOADED_MODELS".into())
        .or_insert_with(|| "1".into());
    env.entry("OLLAMA_NO_CLOUD".into())
        .or_insert_with(|| "1".into());
    env.entry("LLAMA_ARG_CACHE_RAM".into())
        .or_insert_with(|| "0".into());

    if ollama_bundled {
        let models_dir = data_dir.join("ollama-models");
        let _ = fs::create_dir_all(&models_dir);
        env.insert("OLLAMA_MODELS".into(), models_dir.to_string_lossy().to_string());

        if !env.contains_key("OLLAMA_VULKAN") {
            if let Some(bin) = ollama_bin {
                if let Some(parent) = bin.parent() {
                    let lib_dir = parent.join("lib").join("ollama");
                    let has_vulkan = lib_dir.join("vulkan").exists();
                    let has_cuda = lib_dir.join("cuda_v12").exists()
                        || lib_dir.join("cuda_v13").exists();
                    if has_vulkan && !has_cuda {
                        env.insert("OLLAMA_VULKAN".into(), "1".into());
                    }
                }
            }
        }
    }

    if env.get("OLLAMA_VULKAN").map(|v| v.as_str()) == Some("1") {
        env.entry("OLLAMA_IGPU_ENABLE".into())
            .or_insert_with(|| if igpu_acceleration { "1" } else { "0" }.into());
    }
    env
}

struct ManagerInner {
    managed: Vec<ManagedChild>,
    static_server: Option<StaticServerHandle>,
    ollama_child: Option<Arc<ManagedChild>>,
    ollama_paths: Option<RuntimePaths>,
    ollama_port: u16,
    ollama_origin: String,
    ollama_managed: bool,
    ollama_bundled: bool,
    ollama_kv_quantized: bool,
    ollama_vulkan_enabled: bool,
    ollama_using_cuda: bool,
    bundled_ollama_version: Option<String>,
    effective_ollama_bin: Option<PathBuf>,
    igpu_acceleration: bool,
    igpu_fallback_active: bool,
    igpu_fallback_reason: Option<String>,
    igpu_fallback_triggered: bool,
    prefer_cuda_runner: bool,
    cuda_fallback_active: bool,
    cuda_fallback_reason: Option<String>,
    cuda_fallback_triggered: bool,
    restarting_ollama: bool,
}

pub struct ProcessManager {
    options: ProcessManagerOptions,
    pub data_dir: PathBuf,
    #[allow(dead_code)]
    pub logs_dir: PathBuf,
    stopped: AtomicBool,
    inner: Mutex<ManagerInner>,
    pub cuda_installer: Arc<CudaRunnerInstaller>,
    #[cfg(windows)]
    job_object: Option<WinJobObject>,
}

impl ProcessManager {
    pub fn new(options: ProcessManagerOptions) -> Arc<Self> {
        let data_dir = resolve_data_dir(options.data_dir_override.as_deref());
        let logs_dir = data_dir.join("logs");
        let cuda_installer = Arc::new(CudaRunnerInstaller::new(data_dir.clone()));

        Arc::new(Self {
            data_dir,
            logs_dir,
            stopped: AtomicBool::new(false),
            inner: Mutex::new(ManagerInner {
                managed: Vec::new(),
                static_server: None,
                ollama_child: None,
                ollama_paths: None,
                ollama_port: 11434,
                ollama_origin: "http://127.0.0.1:11434".into(),
                ollama_managed: false,
                ollama_bundled: false,
                ollama_kv_quantized: false,
                ollama_vulkan_enabled: false,
                ollama_using_cuda: false,
                bundled_ollama_version: None,
                effective_ollama_bin: None,
                igpu_acceleration: options.igpu_acceleration,
                igpu_fallback_active: options.igpu_fallback_active,
                igpu_fallback_reason: options.igpu_fallback_reason.clone(),
                igpu_fallback_triggered: false,
                prefer_cuda_runner: options.prefer_cuda_runner,
                cuda_fallback_active: options.cuda_fallback_active,
                cuda_fallback_reason: options.cuda_fallback_reason.clone(),
                cuda_fallback_triggered: false,
                restarting_ollama: false,
            }),
            options,
            cuda_installer,
            #[cfg(windows)]
            job_object: WinJobObject::create_kill_on_close(),
        })
    }

    pub fn set_cuda_progress_callback(&self, cb: ProgressCallback) {
        self.cuda_installer.set_progress_callback(cb);
    }

    pub fn get_ollama_accel_state(&self) -> OllamaAccelState {
        let g = self.inner.lock().unwrap();
        let cuda_info =
            read_installed_cuda_runner(&self.data_dir, g.bundled_ollama_version.as_deref());
        let active_backend = if !g.ollama_managed {
            "external"
        } else if g.ollama_using_cuda {
            "cuda"
        } else if g.ollama_vulkan_enabled {
            "vulkan"
        } else {
            "cpu"
        };
        OllamaAccelState {
            managed: g.ollama_managed,
            active_backend: active_backend.into(),
            vulkan_enabled: g.ollama_vulkan_enabled,
            igpu_acceleration: g.igpu_acceleration,
            igpu_fallback_active: g.igpu_fallback_active,
            igpu_fallback_reason: g.igpu_fallback_reason.clone(),
            cache_ram_disabled: true,
            cuda_installed: cuda_info.installed,
            cuda_enabled: g.prefer_cuda_runner,
            cuda_backend: cuda_info.backend,
            cuda_version: cuda_info.version,
            cuda_version_matches: cuda_info.version_matches,
            cuda_size_bytes: cuda_info.size_bytes,
            cuda_fallback_active: g.cuda_fallback_active,
            cuda_fallback_reason: g.cuda_fallback_reason.clone(),
            bundled_ollama_version: g.bundled_ollama_version.clone(),
            cuda_download: self.cuda_installer.get_state(),
        }
    }

    fn resolve_effective_ollama_bin(
        &self,
        paths: &RuntimePaths,
        g: &mut ManagerInner,
    ) -> (Option<PathBuf>, bool) {
        let Some(ref bundled_bin) = paths.ollama_bin else {
            return (None, false);
        };
        if g.bundled_ollama_version.is_none() && paths.ollama_bundled {
            g.bundled_ollama_version = Some(detect_bundled_ollama_version(Some(bundled_bin)));
        }
        if paths.ollama_bundled && !self.options.verify_ollama && g.prefer_cuda_runner {
            let cuda_info =
                read_installed_cuda_runner(&self.data_dir, g.bundled_ollama_version.as_deref());
            if cuda_info.installed && cuda_info.version_matches {
                if let Some(cuda_bin) = cuda_info.ollama_bin {
                    return (Some(cuda_bin), true);
                }
            }
        }
        (Some(bundled_bin.clone()), false)
    }

    fn spawn_logged(
        self: &Arc<Self>,
        name: &str,
        command: &Path,
        args: &[String],
        cwd: &Path,
        env: HashMap<String, String>,
        watch_ollama: bool,
    ) -> Result<Arc<ManagedChild>, String> {
        let _ = fs::create_dir_all(&self.logs_dir);
        let log_path = self.logs_dir.join(format!("{name}.log"));
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log_path) {
            let _ = writeln!(
                f,
                "\n--- [{}] spawning {} {} ---",
                Utc::now().to_rfc3339(),
                command.display(),
                args.join(" ")
            );
        }

        let mut cmd = Command::new(command);
        cmd.args(args)
            .current_dir(cwd)
            .env_clear()
            .envs(&env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed spawning {name} ({}): {e}", command.display()))?;

        #[cfg(windows)]
        if let Some(ref job) = self.job_object {
            job.assign_child(&child);
        }

        let pid = child.id();
        let exited = Arc::new(AtomicBool::new(false));
        let exit_code = Arc::new(Mutex::new(None));
        let recent_lines = Arc::new(Mutex::new(VecDeque::with_capacity(28)));

        let entry = Arc::new(ManagedChild {
            pid,
            exited: Arc::clone(&exited),
            exit_code: Arc::clone(&exit_code),
            recent_lines: Arc::clone(&recent_lines),
        });

        let log_file = Arc::new(Mutex::new(
            OpenOptions::new().create(true).append(true).open(&log_path).ok(),
        ));

        let spawn_reader = |pipe: Box<dyn std::io::Read + Send>,
                            mgr: Arc<ProcessManager>,
                            entry_ref: Arc<ManagedChild>,
                            log_f: Arc<Mutex<Option<fs::File>>>| {
            std::thread::spawn(move || {
                let reader = BufReader::new(pipe);
                let mut err_times: Vec<Instant> = Vec::new();
                for line_res in reader.lines() {
                    let Ok(line) = line_res else { break };
                    if let Ok(mut guard) = log_f.lock() {
                        if let Some(ref mut f) = *guard {
                            let _ = writeln!(f, "{line}");
                        }
                    }
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(mut q) = entry_ref.recent_lines.lock() {
                        q.push_back(trimmed.to_string());
                        while q.len() > 25 {
                            q.pop_front();
                        }
                    }
                    if watch_ollama {
                        let (is_cuda, is_vulkan_igpu) = {
                            let g = mgr.inner.lock().unwrap();
                            let same = g
                                .ollama_child
                                .as_ref()
                                .map(|c| c.pid == entry_ref.pid)
                                .unwrap_or(false);
                            if !same || mgr.stopped.load(Ordering::SeqCst) || g.restarting_ollama {
                                (false, false)
                            } else {
                                (
                                    g.ollama_using_cuda && !g.cuda_fallback_triggered,
                                    !g.ollama_using_cuda
                                        && g.ollama_vulkan_enabled
                                        && g.igpu_acceleration
                                        && !g.igpu_fallback_triggered,
                                )
                            }
                        };
                        if is_cuda && is_cuda_fatal_line(trimmed) {
                            let now = Instant::now();
                            err_times.retain(|t| now.duration_since(*t) <= Duration::from_secs(60));
                            err_times.push(now);
                            if err_times.len() >= 2 {
                                let reason =
                                    format!("CUDA error ({})", &trimmed[..trimmed.len().min(120)]);
                                let mgr_bg = Arc::clone(&mgr);
                                std::thread::spawn(move || {
                                    let rt = tokio::runtime::Builder::new_current_thread()
                                        .enable_all()
                                        .build();
                                    if let Ok(rt) = rt {
                                        rt.block_on(mgr_bg.trigger_cuda_fallback(reason));
                                    }
                                });
                            }
                        } else if is_vulkan_igpu && is_vulkan_fatal_line(trimmed) {
                            let now = Instant::now();
                            err_times.retain(|t| now.duration_since(*t) <= Duration::from_secs(60));
                            err_times.push(now);
                            if err_times.len() >= 2 {
                                let reason = format!(
                                    "Vulkan iGPU error ({})",
                                    &trimmed[..trimmed.len().min(120)]
                                );
                                let mgr_bg = Arc::clone(&mgr);
                                std::thread::spawn(move || {
                                    let rt = tokio::runtime::Builder::new_current_thread()
                                        .enable_all()
                                        .build();
                                    if let Ok(rt) = rt {
                                        rt.block_on(mgr_bg.trigger_igpu_fallback(reason));
                                    }
                                });
                            }
                        }
                    }
                }
            });
        };

        if let Some(stdout) = child.stdout.take() {
            spawn_reader(
                Box::new(stdout),
                Arc::clone(self),
                Arc::clone(&entry),
                Arc::clone(&log_file),
            );
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_reader(
                Box::new(stderr),
                Arc::clone(self),
                Arc::clone(&entry),
                Arc::clone(&log_file),
            );
        }

        let name_owned = name.to_string();
        let entry_wait = Arc::clone(&entry);
        let mgr_wait = Arc::clone(self);
        std::thread::spawn(move || {
            let status = child.wait().ok();
            let code = status.and_then(|s| s.code());
            *entry_wait.exit_code.lock().unwrap() = code;
            entry_wait.exited.store(true, Ordering::SeqCst);
            if let Ok(mut guard) = log_file.lock() {
                if let Some(ref mut f) = *guard {
                    let _ = writeln!(
                        f,
                        "\n--- [{}] {} exited (code={:?}) ---",
                        Utc::now().to_rfc3339(),
                        name_owned,
                        code
                    );
                }
            }
            if watch_ollama && code.unwrap_or(0) != 0 {
                let (do_cuda, do_igpu) = {
                    let g = mgr_wait.inner.lock().unwrap();
                    let same = g
                        .ollama_child
                        .as_ref()
                        .map(|c| c.pid == entry_wait.pid)
                        .unwrap_or(false);
                    if !same || mgr_wait.stopped.load(Ordering::SeqCst) || g.restarting_ollama {
                        (false, false)
                    } else {
                        (
                            g.ollama_using_cuda && !g.cuda_fallback_triggered,
                            !g.ollama_using_cuda
                                && g.ollama_vulkan_enabled
                                && g.igpu_acceleration
                                && !g.igpu_fallback_triggered,
                        )
                    }
                };
                if do_cuda || do_igpu {
                    let rt = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build();
                    if let Ok(rt) = rt {
                        if do_cuda {
                            rt.block_on(mgr_wait.trigger_cuda_fallback(format!(
                                "Ollama CUDA process exited (code {:?})",
                                code
                            )));
                        } else if do_igpu {
                            rt.block_on(mgr_wait.trigger_igpu_fallback(format!(
                                "Ollama iGPU process exited (code {:?})",
                                code
                            )));
                        }
                    }
                }
            }
        });

        self.inner.lock().unwrap().managed.push(ManagedChild {
            pid,
            exited,
            exit_code,
            recent_lines,
        });

        Ok(entry)
    }

    fn spawn_managed_ollama(
        self: &Arc<Self>,
        paths: &RuntimePaths,
        port: u16,
        igpu_accel: bool,
    ) -> Result<(Arc<ManagedChild>, String), String> {
        let host = format!("127.0.0.1:{port}");
        let origin = format!("http://{host}");
        let (active_bin, is_cuda) = {
            let mut g = self.inner.lock().unwrap();
            let (bin_opt, cuda) = self.resolve_effective_ollama_bin(paths, &mut g);
            let bin = bin_opt.ok_or_else(|| "Ollama binary unavailable.".to_string())?;
            g.effective_ollama_bin = Some(bin.clone());
            g.ollama_using_cuda = cuda;
            (bin, cuda)
        };

        let base_env: HashMap<String, String> = std::env::vars().collect();
        let env = build_ollama_env(
            base_env,
            &host,
            paths.ollama_bundled,
            Some(&active_bin),
            &self.data_dir,
            igpu_accel,
        );
        let vulkan_enabled = env.get("OLLAMA_VULKAN").map(|v| v.as_str()) == Some("1");
        let kv_quantized = env
            .get("OLLAMA_KV_CACHE_TYPE")
            .map(|v| v.trim().to_ascii_lowercase().starts_with('q'))
            .unwrap_or(false);

        {
            let mut g = self.inner.lock().unwrap();
            g.ollama_vulkan_enabled = vulkan_enabled;
            g.ollama_kv_quantized = kv_quantized;
            g.ollama_using_cuda = is_cuda;
        }

        let cwd = active_bin.parent().unwrap_or(&self.data_dir);
        let entry = self.spawn_logged(
            "ollama",
            &active_bin,
            &["serve".to_string()],
            cwd,
            env,
            true,
        )?;
        self.inner.lock().unwrap().ollama_child = Some(Arc::clone(&entry));
        Ok((entry, origin))
    }

    async fn stop_ollama_process(&self) {
        let prev = self.inner.lock().unwrap().ollama_child.take();
        if let Some(child) = prev {
            if !child.exited.load(Ordering::SeqCst) {
                kill_process_tree_pid(child.pid);
                for _ in 0..12 {
                    if child.exited.load(Ordering::SeqCst) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
            }
        }
    }

    async fn restart_ollama_on_port(
        self: &Arc<Self>,
        igpu_accel: Option<bool>,
        prefer_cuda: Option<bool>,
    ) -> OllamaAccelState {
        let (paths, port, managed, next_igpu) = {
            let mut g = self.inner.lock().unwrap();
            if self.stopped.load(Ordering::SeqCst) || !g.ollama_managed {
                return self.get_ollama_accel_state();
            }
            if let Some(v) = igpu_accel {
                g.igpu_acceleration = v;
            }
            if let Some(v) = prefer_cuda {
                g.prefer_cuda_runner = v;
            }
            g.restarting_ollama = true;
            (
                g.ollama_paths.clone(),
                g.ollama_port,
                g.ollama_managed,
                g.igpu_acceleration,
            )
        };

        if let Some(paths) = paths {
            if managed {
                self.stop_ollama_process().await;
                if let Ok((_entry, origin)) = self.spawn_managed_ollama(&paths, port, next_igpu) {
                    self.inner.lock().unwrap().ollama_origin = origin.clone();
                    let _ = wait_for_http(&format!("{origin}/api/tags"), 12000, 250, || None).await;
                }
            }
        }
        self.inner.lock().unwrap().restarting_ollama = false;
        self.get_ollama_accel_state()
    }

    async fn trigger_cuda_fallback(self: &Arc<Self>, reason: String) {
        {
            let mut g = self.inner.lock().unwrap();
            if g.cuda_fallback_triggered
                || g.restarting_ollama
                || self.stopped.load(Ordering::SeqCst)
                || !g.ollama_managed
                || !g.ollama_using_cuda
            {
                return;
            }
            g.cuda_fallback_triggered = true;
            g.prefer_cuda_runner = false;
            g.cuda_fallback_active = true;
            g.cuda_fallback_reason = Some(reason.clone());
        }
        if let Some(ref p) = self.options.desktop_prefs_path {
            let mut patch = Map::new();
            patch.insert("preferCudaRunner".into(), json!(false));
            patch.insert("cudaFallbackActive".into(), json!(true));
            patch.insert("cudaFallbackReason".into(), json!(reason));
            update_desktop_prefs(p, patch);
        }
        let _ = self.restart_ollama_on_port(None, Some(false)).await;
    }

    async fn trigger_igpu_fallback(self: &Arc<Self>, reason: String) {
        {
            let mut g = self.inner.lock().unwrap();
            if g.igpu_fallback_triggered
                || g.restarting_ollama
                || self.stopped.load(Ordering::SeqCst)
                || !g.ollama_managed
                || !g.ollama_vulkan_enabled
                || !g.igpu_acceleration
            {
                return;
            }
            g.igpu_fallback_triggered = true;
            g.igpu_acceleration = false;
            g.igpu_fallback_active = true;
            g.igpu_fallback_reason = Some(reason.clone());
        }
        if let Some(ref p) = self.options.desktop_prefs_path {
            let mut patch = Map::new();
            patch.insert("igpuAcceleration".into(), json!(false));
            patch.insert("igpuFallbackActive".into(), json!(true));
            patch.insert("igpuFallbackReason".into(), json!(reason));
            update_desktop_prefs(p, patch);
        }
        let _ = self.restart_ollama_on_port(Some(false), None).await;
    }

    pub async fn set_igpu_acceleration(self: &Arc<Self>, enabled: bool) -> OllamaAccelState {
        {
            let mut g = self.inner.lock().unwrap();
            g.igpu_fallback_triggered = false;
            g.igpu_acceleration = enabled;
            g.igpu_fallback_active = false;
            g.igpu_fallback_reason = None;
        }
        if let Some(ref p) = self.options.desktop_prefs_path {
            let mut patch = Map::new();
            patch.insert("igpuAcceleration".into(), json!(enabled));
            patch.insert("igpuFallbackActive".into(), json!(false));
            patch.insert("igpuFallbackReason".into(), json!(null));
            update_desktop_prefs(p, patch);
        }
        self.restart_ollama_on_port(Some(enabled), None).await
    }

    pub async fn set_cuda_runner_enabled(self: &Arc<Self>, enabled: bool) -> OllamaAccelState {
        {
            let mut g = self.inner.lock().unwrap();
            g.cuda_fallback_triggered = false;
            g.prefer_cuda_runner = enabled;
            g.cuda_fallback_active = false;
            g.cuda_fallback_reason = None;
        }
        if let Some(ref p) = self.options.desktop_prefs_path {
            let mut patch = Map::new();
            patch.insert("preferCudaRunner".into(), json!(enabled));
            patch.insert("cudaFallbackActive".into(), json!(false));
            patch.insert("cudaFallbackReason".into(), json!(null));
            update_desktop_prefs(p, patch);
        }
        self.restart_ollama_on_port(None, Some(enabled)).await
    }

    pub async fn start_cuda_runner_download(
        self: &Arc<Self>,
        backend: &str,
    ) -> Result<CudaDownloadResult, String> {
        let (bundled_bin, version) = {
            let mut g = self.inner.lock().unwrap();
            let bin = g
                .ollama_paths
                .as_ref()
                .and_then(|p| p.ollama_bin.clone())
                .ok_or_else(|| "Bundled Ollama binary unavailable.".to_string())?;
            let ver = g
                .bundled_ollama_version
                .clone()
                .unwrap_or_else(|| detect_bundled_ollama_version(Some(&bin)));
            g.bundled_ollama_version = Some(ver.clone());
            (bin, ver)
        };

        let mgr_for_swap = Arc::clone(self);
        let state = self
            .cuda_installer
            .download_and_install(&bundled_bin, backend, Some(&version), None, || async move {
                let stop_needed = {
                    let mut g = mgr_for_swap.inner.lock().unwrap();
                    if g.ollama_managed && g.ollama_using_cuda {
                        g.restarting_ollama = true;
                        true
                    } else {
                        false
                    }
                };
                if stop_needed {
                    mgr_for_swap.stop_ollama_process().await;
                }
            })
            .await?;

        {
            let mut g = self.inner.lock().unwrap();
            g.cuda_fallback_triggered = false;
            g.prefer_cuda_runner = true;
            g.cuda_fallback_active = false;
            g.cuda_fallback_reason = None;
        }
        if let Some(ref p) = self.options.desktop_prefs_path {
            let mut patch = Map::new();
            patch.insert("preferCudaRunner".into(), json!(true));
            patch.insert("cudaFallbackActive".into(), json!(false));
            patch.insert("cudaFallbackReason".into(), json!(null));
            update_desktop_prefs(p, patch);
        }
        let accel = self.restart_ollama_on_port(None, Some(true)).await;
        Ok(CudaDownloadResult { state, accel })
    }

    pub fn cancel_cuda_runner_download(&self) -> bool {
        self.cuda_installer.cancel()
    }

    pub async fn remove_cuda_runner(self: &Arc<Self>) -> Result<OllamaAccelState, String> {
        let using_cuda = {
            let g = self.inner.lock().unwrap();
            g.ollama_managed && g.ollama_using_cuda
        };
        if using_cuda {
            let _ = self.restart_ollama_on_port(None, Some(false)).await;
        }
        self.cuda_installer.remove().await?;
        {
            let mut g = self.inner.lock().unwrap();
            g.prefer_cuda_runner = false;
            g.cuda_fallback_active = false;
            g.cuda_fallback_reason = None;
        }
        if let Some(ref p) = self.options.desktop_prefs_path {
            let mut patch = Map::new();
            patch.insert("preferCudaRunner".into(), json!(false));
            patch.insert("cudaFallbackActive".into(), json!(false));
            patch.insert("cudaFallbackReason".into(), json!(null));
            update_desktop_prefs(p, patch);
        }
        Ok(self.get_ollama_accel_state())
    }

    async fn prepare_ollama_launch(
        self: &Arc<Self>,
        paths: &RuntimePaths,
        used_ports: &mut HashSet<u16>,
    ) -> Result<(String, Option<Arc<ManagedChild>>), String> {
        if self.options.smoke_test && !self.options.verify_ollama {
            return Ok(("http://127.0.0.1:11434".into(), None));
        }

        if self.options.verify_ollama {
            if paths.ollama_bin.as_ref().map(|p| !p.is_file()).unwrap_or(true) {
                return Err("Bundled Ollama binary missing under resources/ollama.".into());
            }
            let port = find_free_port(0, used_ports)?;
            used_ports.insert(port);
            let igpu = {
                let mut g = self.inner.lock().unwrap();
                g.ollama_port = port;
                g.ollama_paths = Some(paths.clone());
                g.ollama_bundled = paths.ollama_bundled;
                g.ollama_managed = true;
                g.igpu_acceleration
            };
            let (entry, origin) = self.spawn_managed_ollama(paths, port, igpu)?;
            self.inner.lock().unwrap().ollama_origin = origin.clone();
            return Ok((origin, Some(entry)));
        }

        let default_origin = "http://127.0.0.1:11434".to_string();
        if is_http_reachable(&format!("{default_origin}/api/tags"), 350).await {
            let mut g = self.inner.lock().unwrap();
            g.ollama_managed = false;
            g.ollama_kv_quantized = false;
            g.ollama_vulkan_enabled = false;
            g.ollama_origin = default_origin.clone();
            return Ok((default_origin, None));
        }

        if paths.ollama_bin.as_ref().map(|p| !p.is_file()).unwrap_or(true) {
            let mut g = self.inner.lock().unwrap();
            g.ollama_managed = false;
            g.ollama_origin = default_origin.clone();
            return Ok((default_origin, None));
        }

        let port = find_free_port(11434, used_ports)?;
        used_ports.insert(port);
        let igpu = {
            let mut g = self.inner.lock().unwrap();
            g.ollama_port = port;
            g.ollama_paths = Some(paths.clone());
            g.ollama_bundled = paths.ollama_bundled;
            g.ollama_managed = true;
            g.igpu_acceleration
        };

        let (entry, origin) = self.spawn_managed_ollama(paths, port, igpu)?;
        self.inner.lock().unwrap().ollama_origin = origin.clone();
        Ok((origin, Some(entry)))
    }

    async fn await_ollama_ready(
        self: &Arc<Self>,
        origin: String,
        entry_opt: Option<Arc<ManagedChild>>,
    ) -> Result<String, String> {
        let Some(entry) = entry_opt else {
            return Ok(origin);
        };
        if self.options.verify_ollama {
            let e_ref = Arc::clone(&entry);
            wait_for_http(&format!("{origin}/api/tags"), 25000, 100, move || {
                if e_ref.exited.load(Ordering::SeqCst) {
                    let tail = e_ref
                        .recent_lines
                        .lock()
                        .unwrap()
                        .iter()
                        .rev()
                        .take(8)
                        .cloned()
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join("\n");
                    Some(format!(
                        "Ollama process exited (code {:?}).\n{tail}",
                        *e_ref.exit_code.lock().unwrap()
                    ))
                } else {
                    None
                }
            })
            .await?;
            return Ok(origin);
        }

        let e_ref = Arc::clone(&entry);
        let wait_res = wait_for_http(&format!("{origin}/api/tags"), 12000, 100, move || {
            if e_ref.exited.load(Ordering::SeqCst) {
                Some(format!(
                    "Ollama exited early with code {:?}",
                    *e_ref.exit_code.lock().unwrap()
                ))
            } else {
                None
            }
        })
        .await;

        if wait_res.is_err() && entry.exited.load(Ordering::SeqCst) {
            let should_fallback = {
                let g = self.inner.lock().unwrap();
                g.ollama_vulkan_enabled && g.igpu_acceleration
            };
            if should_fallback {
                self.trigger_igpu_fallback(format!(
                    "Ollama iGPU exited during startup (code {:?})",
                    *entry.exit_code.lock().unwrap()
                ))
                .await;
                return Ok(self.inner.lock().unwrap().ollama_origin.clone());
            }
        }
        Ok(origin)
    }

    pub async fn start_all<F: Fn(&str)>(
        self: &Arc<Self>,
        on_progress: F,
    ) -> Result<RuntimeOrigins, String> {
        fs::create_dir_all(&self.data_dir)
            .map_err(|e| format!("Failed creating data directory: {e}"))?;
        fs::create_dir_all(&self.logs_dir)
            .map_err(|e| format!("Failed creating logs directory: {e}"))?;

        let paths = resolve_runtime_paths(&self.options.exe_dir, &self.options.fallback_cwd)?;

        if !paths.backend_python.is_file() {
            return Err(format!(
                "Bundled Python runtime not found at {}",
                paths.backend_python.display()
            ));
        }
        if !paths.backend_runner.is_file() {
            return Err(format!(
                "Desktop backend runner missing: {}",
                paths.backend_runner.display()
            ));
        }

        on_progress("Starting VoxMind workspace & AI engines…");
        let mut used_ports = HashSet::new();

        // Launch Ollama immediately (without blocking for HTTP readiness yet) so
        // static server + Python FastAPI/Alembic boot concurrently alongside it.
        let (ollama_origin_init, ollama_entry) =
            self.prepare_ollama_launch(&paths, &mut used_ports).await?;

        let api_preferred = if self.options.smoke_test { 0 } else { 8000 };
        let ui_preferred = if self.options.smoke_test { 0 } else { 3000 };
        let api_port = find_free_port(api_preferred, &used_ports)?;
        used_ports.insert(api_port);
        let ui_port = find_free_port(ui_preferred, &used_ports)?;
        used_ports.insert(ui_port);

        let api_origin = format!("http://127.0.0.1:{api_port}");
        let static_srv = start_static_server(&paths.frontend_out_dir, ui_port).await?;
        let ui_origin = static_srv.origin.clone();
        self.inner.lock().unwrap().static_server = Some(static_srv);

        let (eff_ollama_bin, kv_quantized) = {
            let g = self.inner.lock().unwrap();
            (
                g.effective_ollama_bin
                    .clone()
                    .or_else(|| paths.ollama_bin.clone()),
                g.ollama_managed && g.ollama_kv_quantized,
            )
        };

        let mut backend_args = vec![
            paths.backend_runner.to_string_lossy().to_string(),
            "--host".into(),
            "127.0.0.1".into(),
            "--port".into(),
            api_port.to_string(),
            "--frontend-origin".into(),
            ui_origin.clone(),
            "--data-dir".into(),
            self.data_dir.to_string_lossy().to_string(),
            "--ollama-host".into(),
            ollama_origin_init.clone(),
        ];
        if let Some(ref obin) = eff_ollama_bin {
            backend_args.push("--ollama-bin".into());
            backend_args.push(obin.to_string_lossy().to_string());
        }
        if let Some(ref tier) = self.options.tier {
            backend_args.push("--tier".into());
            backend_args.push(tier.clone());
        }
        if self.options.cpu {
            backend_args.push("--cpu".into());
        }

        let base_env: HashMap<String, String> = std::env::vars().collect();
        let backend_env = build_backend_env(
            base_env,
            &paths.mode,
            eff_ollama_bin.as_deref(),
            &self.data_dir,
            kv_quantized,
        );

        let backend_entry = self.spawn_logged(
            "backend",
            &paths.backend_python,
            &backend_args,
            &paths.backend_dir,
            backend_env,
            false,
        )?;

        on_progress("Waiting for local database & AI engines…");
        let be_ref = Arc::clone(&backend_entry);
        let backend_health_url = format!("{api_origin}/health");
        let ollama_fut = self.await_ollama_ready(ollama_origin_init, ollama_entry);
        let backend_fut = wait_for_http(&backend_health_url, 60000, 100, move || {
            if be_ref.exited.load(Ordering::SeqCst) {
                let tail = be_ref
                    .recent_lines
                    .lock()
                    .unwrap()
                    .iter()
                    .rev()
                    .take(8)
                    .cloned()
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                Some(format!(
                    "Backend process exited (code {:?}).\n{tail}",
                    *be_ref.exit_code.lock().unwrap()
                ))
            } else {
                None
            }
        });

        let (ollama_res, backend_res) = tokio::join!(ollama_fut, backend_fut);
        let ollama_origin = ollama_res?;
        backend_res?;

        Ok(RuntimeOrigins {
            api_origin,
            ui_origin,
            ollama_origin,
            ollama_bundled: paths.ollama_bundled,
            data_dir: self.data_dir.clone(),
            logs_dir: self.logs_dir.clone(),
        })
    }

    pub fn stop_all(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        if let Some(srv) = g.static_server.take() {
            srv.shutdown();
        }
        for child in g.managed.iter().rev() {
            if !child.exited.load(Ordering::SeqCst) {
                kill_process_tree_pid(child.pid);
            }
        }
        g.managed.clear();
        g.ollama_child = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_backend_env_isolates_packaged_python_and_sets_kv_flag() {
        let mut base = HashMap::new();
        base.insert("PYTHONPATH".into(), r"C:\Bad".into());
        base.insert("VIRTUAL_ENV".into(), r"C:\Venv".into());
        base.insert("PATH".into(), r"C:\Windows\System32".into());

        let env = build_backend_env(
            base,
            &RuntimeMode::Packaged,
            Some(Path::new(r"C:\VoxMind\resources\ollama\ollama.exe")),
            Path::new(r"C:\Users\Me\AppData\Local\VoxMind"),
            true,
        );
        assert!(!env.contains_key("PYTHONPATH"));
        assert!(!env.contains_key("VIRTUAL_ENV"));
        assert_eq!(env.get("PYTHONNOUSERSITE").map(String::as_str), Some("1"));
        assert_eq!(env.get("VOXMIND_OLLAMA_KV_QUANTIZED").map(String::as_str), Some("1"));
        assert_eq!(env.get("AUDIO_COMPRESS_OPUS").map(String::as_str), Some("true"));
        assert!(env.get("PATH").unwrap().starts_with(r"C:\VoxMind\resources\ollama;"));
    }

    #[test]
    fn build_ollama_env_configures_flash_attn_kv_and_vulkan() {
        let dir = std::env::temp_dir().join(format!("voxmind-ollama-env-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("lib/ollama/vulkan")).unwrap();
        let bin = dir.join("ollama.exe");
        fs::write(&bin, b"").unwrap();
        let data = dir.join("data");

        let env = build_ollama_env(
            HashMap::new(),
            "127.0.0.1:11434",
            true,
            Some(&bin),
            &data,
            true,
        );
        assert_eq!(env.get("OLLAMA_FLASH_ATTENTION").map(String::as_str), Some("1"));
        assert_eq!(env.get("OLLAMA_KV_CACHE_TYPE").map(String::as_str), Some("q8_0"));
        assert_eq!(env.get("LLAMA_ARG_CACHE_RAM").map(String::as_str), Some("0"));
        assert_eq!(env.get("OLLAMA_VULKAN").map(String::as_str), Some("1"));
        assert_eq!(env.get("OLLAMA_IGPU_ENABLE").map(String::as_str), Some("1"));

        let _ = fs::remove_dir_all(&dir);
    }
}
