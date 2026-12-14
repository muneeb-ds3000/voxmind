use std::env;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeMode {
    Packaged,
    Repo,
}

#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub mode: RuntimeMode,
    pub frontend_out_dir: PathBuf,
    pub backend_dir: PathBuf,
    pub backend_python: PathBuf,
    pub backend_runner: PathBuf,
    pub ollama_bin: Option<PathBuf>,
    pub ollama_bundled: bool,
}

pub fn resolve_data_dir(override_dir: Option<&str>) -> PathBuf {
    if let Some(raw) = override_dir {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(env_dir) = env::var("VOXMIND_DATA_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
            if !local_app_data.trim().is_empty() {
                return PathBuf::from(local_app_data).join("VoxMind");
            }
        }
        if let Ok(profile) = env::var("USERPROFILE") {
            return PathBuf::from(profile)
                .join("AppData")
                .join("Local")
                .join("VoxMind");
        }
    }
    env::temp_dir().join("VoxMind")
}

/// Detect packaged resource root next to the executable (supports both `<exe_dir>/resources/`
/// and direct `<exe_dir>/` staging layouts).
fn detect_packaged_resources_root(exe_dir: &Path) -> Option<PathBuf> {
    let nested = exe_dir.join("resources");
    if nested.join("frontend").join("index.html").is_file()
        && nested.join("backend").join("run_desktop_backend.py").is_file()
    {
        return Some(nested);
    }
    if exe_dir.join("frontend").join("index.html").is_file()
        && exe_dir.join("backend").join("run_desktop_backend.py").is_file()
    {
        return Some(exe_dir.to_path_buf());
    }
    None
}

fn find_repo_root(start: &Path) -> Option<PathBuf> {
    let mut cur = Some(start);
    while let Some(dir) = cur {
        if dir.join("backend").join("run_desktop_backend.py").is_file()
            && dir.join("frontend").join("package.json").is_file()
        {
            return Some(dir.to_path_buf());
        }
        cur = dir.parent();
    }
    None
}

fn find_system_ollama() -> Option<PathBuf> {
    if let Ok(override_bin) = env::var("VOXMIND_OLLAMA_BIN") {
        let p = PathBuf::from(override_bin.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(path_var) = env::var("PATH") {
        for segment in env::split_paths(&path_var) {
            let candidate = segment.join("ollama.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data)
            .join("Programs")
            .join("Ollama")
            .join("ollama.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub fn resolve_runtime_paths(exe_dir: &Path, fallback_cwd: &Path) -> Result<RuntimePaths, String> {
    if let Some(res_root) = detect_packaged_resources_root(exe_dir) {
        let frontend_out_dir = res_root.join("frontend");
        let backend_dir = res_root.join("backend");
        let backend_python = res_root.join("python").join("python.exe");
        let backend_runner = backend_dir.join("run_desktop_backend.py");
        let bundled_ollama = res_root.join("ollama").join("ollama.exe");
        let (ollama_bin, ollama_bundled) = if bundled_ollama.is_file() {
            (Some(bundled_ollama), true)
        } else {
            (find_system_ollama(), false)
        };
        return Ok(RuntimePaths {
            mode: RuntimeMode::Packaged,
            frontend_out_dir,
            backend_dir,
            backend_python,
            backend_runner,
            ollama_bin,
            ollama_bundled,
        });
    }

    let repo_root = find_repo_root(exe_dir)
        .or_else(|| find_repo_root(fallback_cwd))
        .ok_or_else(|| {
            format!(
                "Could not locate packaged resources next to {} or VoxMind source repo.",
                exe_dir.display()
            )
        })?;

    let frontend_out_dir = repo_root.join("frontend").join("out");
    let backend_dir = repo_root.join("backend");
    let backend_python = backend_dir.join(".venv").join("Scripts").join("python.exe");
    let backend_runner = backend_dir.join("run_desktop_backend.py");

    let staged_ollama = repo_root
        .join("desktop")
        .join("resources")
        .join("ollama")
        .join("ollama.exe");
    let (ollama_bin, ollama_bundled) = if staged_ollama.is_file() {
        (Some(staged_ollama), true)
    } else {
        (find_system_ollama(), false)
    };

    Ok(RuntimePaths {
        mode: RuntimeMode::Repo,
        frontend_out_dir,
        backend_dir,
        backend_python,
        backend_runner,
        ollama_bin,
        ollama_bundled,
    })
}

/// Query exact installed physical RAM in GiB (rounded to 1 decimal place), matching
/// Electron's `Math.round((os.totalmem() / 1024 ** 3) * 10) / 10`.
pub fn system_ram_gb() -> Option<f64> {
    #[cfg(windows)]
    {
        use std::mem;
        use windows_sys::Win32::System::SystemInformation::{
            GlobalMemoryStatusEx, MEMORYSTATUSEX,
        };
        unsafe {
            let mut status: MEMORYSTATUSEX = mem::zeroed();
            status.dwLength = mem::size_of::<MEMORYSTATUSEX>() as u32;
            if GlobalMemoryStatusEx(&mut status) != 0 && status.ullTotalPhys > 0 {
                let gib = (status.ullTotalPhys as f64) / (1024.0 * 1024.0 * 1024.0);
                return Some((gib * 10.0).round() / 10.0);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn resolves_packaged_resources_deterministically() {
        let dir = std::env::temp_dir().join(format!("voxmind-paths-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("resources/frontend")).unwrap();
        fs::create_dir_all(dir.join("resources/backend")).unwrap();
        fs::create_dir_all(dir.join("resources/python")).unwrap();
        fs::create_dir_all(dir.join("resources/ollama")).unwrap();

        fs::write(dir.join("resources/frontend/index.html"), "<html></html>").unwrap();
        fs::write(dir.join("resources/backend/run_desktop_backend.py"), "").unwrap();
        fs::write(dir.join("resources/python/python.exe"), "").unwrap();
        fs::write(dir.join("resources/ollama/ollama.exe"), "").unwrap();

        let resolved = resolve_runtime_paths(&dir, &dir).unwrap();
        assert_eq!(resolved.mode, RuntimeMode::Packaged);
        assert!(resolved.ollama_bundled);
        assert_eq!(resolved.frontend_out_dir, dir.join("resources/frontend"));
        assert_eq!(resolved.backend_python, dir.join("resources/python/python.exe"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reports_positive_system_ram_on_windows() {
        let ram = system_ram_gb();
        assert!(ram.unwrap_or(0.0) > 1.0);
    }
}
