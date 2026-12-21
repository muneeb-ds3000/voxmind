use chrono::Utc;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const BLOCKED_EXECUTABLE_EXTS: &[&str] = &[
    "exe", "bat", "cmd", "com", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msi",
    "msp", "scr", "hta", "lnk", "pif", "cpl", "reg", "dll", "jar", "msc", "inf", "scf", "url",
];

pub fn is_blocked_executable_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .map(|ext| BLOCKED_EXECUTABLE_EXTS.contains(&ext.as_str()))
        .unwrap_or(false)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileActionResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEventPayload {
    pub filename: String,
    pub file_path: String,
    pub total_bytes: u64,
    pub mime_type: String,
    pub completed_at: String,
}

pub enum RevealTarget {
    File(PathBuf),
    Dir(PathBuf),
}

pub fn validate_open_file_target(file_path: &str) -> Result<PathBuf, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("File path is missing.".into());
    }
    let candidate = PathBuf::from(trimmed);
    let meta = fs::metadata(&candidate)
        .map_err(|_| "File no longer exists at this location.".to_string())?;
    if !meta.is_file() {
        return Err("File no longer exists at this location.".into());
    }
    let canon = fs::canonicalize(&candidate).unwrap_or(candidate);
    if is_blocked_executable_ext(&canon) {
        return Err(
            "Opening executable or script files directly is blocked for safety. Use Show in folder instead."
                .into(),
        );
    }
    Ok(canon)
}

pub fn validate_recorded_open_target(
    file_path: &str,
    recorded: &HashSet<PathBuf>,
) -> Result<PathBuf, String> {
    let canon = validate_open_file_target(file_path)?;
    if !recorded.contains(&canon) {
        return Err(
            "Only files downloaded in this VoxMind session can be opened directly.".into(),
        );
    }
    Ok(canon)
}

pub fn validate_reveal_target(file_path: &str) -> Result<RevealTarget, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("File path is missing.".into());
    }
    let candidate = PathBuf::from(trimmed);
    if let Ok(meta) = fs::metadata(&candidate) {
        if meta.is_file() {
            return Ok(RevealTarget::File(candidate));
        }
        if meta.is_dir() {
            return Ok(RevealTarget::Dir(candidate));
        }
    }
    if let Some(parent) = candidate.parent() {
        if let Ok(meta) = fs::metadata(parent) {
            if meta.is_dir() {
                return Ok(RevealTarget::Dir(parent.to_path_buf()));
            }
        }
    }
    Err("Download folder no longer exists.".into())
}

pub fn guess_mime_from_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("pdf") => "application/pdf",
        Some("wav") => "audio/wav",
        Some("ogg") | Some("opus") => "audio/ogg",
        Some("mp3") => "audio/mpeg",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("md") | Some("txt") => "text/plain",
        Some("json") | Some("voxdiagram") => "application/json",
        _ => "application/octet-stream",
    }
}

pub fn build_download_payload(path: &Path) -> DownloadEventPayload {
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Download")
        .to_string();
    let total_bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    DownloadEventPayload {
        filename,
        file_path: path.to_string_lossy().to_string(),
        total_bytes,
        mime_type: guess_mime_from_path(path).to_string(),
        completed_at: Utc::now().to_rfc3339(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_existing_file_and_falls_back_to_parent_for_reveal() {
        let dir = std::env::temp_dir().join(format!("voxmind-dl-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let file = dir.join("export.docx");
        fs::write(&file, b"hello").unwrap();

        assert!(validate_open_file_target(file.to_str().unwrap()).is_ok());
        assert!(matches!(
            validate_reveal_target(file.to_str().unwrap()),
            Ok(RevealTarget::File(_))
        ));

        let missing = dir.join("deleted.docx");
        assert!(validate_open_file_target(missing.to_str().unwrap()).is_err());
        assert!(matches!(
            validate_reveal_target(missing.to_str().unwrap()),
            Ok(RevealTarget::Dir(p)) if p == dir
        ));

        let payload = build_download_payload(&file);
        assert_eq!(payload.filename, "export.docx");
        assert_eq!(payload.total_bytes, 5);
        assert!(payload.mime_type.contains("wordprocessingml"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn blocks_executables_and_requires_recorded_download() {
        let dir = std::env::temp_dir().join(format!("voxmind-dl-sec-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let exe = dir.join("payload.exe");
        let ps1 = dir.join("run.ps1");
        let docx = dir.join("notes.docx");
        fs::write(&exe, b"MZ").unwrap();
        fs::write(&ps1, b"echo hi").unwrap();
        fs::write(&docx, b"PK").unwrap();

        assert!(is_blocked_executable_ext(&exe));
        assert!(is_blocked_executable_ext(&ps1));
        assert!(!is_blocked_executable_ext(&docx));
        assert!(validate_open_file_target(exe.to_str().unwrap()).is_err());
        assert!(validate_open_file_target(ps1.to_str().unwrap()).is_err());

        let mut recorded = HashSet::new();
        assert!(validate_recorded_open_target(docx.to_str().unwrap(), &recorded).is_err());

        let canon_docx = fs::canonicalize(&docx).unwrap();
        recorded.insert(canon_docx);
        assert!(validate_recorded_open_target(docx.to_str().unwrap(), &recorded).is_ok());

        let _ = fs::remove_dir_all(&dir);
    }
}
