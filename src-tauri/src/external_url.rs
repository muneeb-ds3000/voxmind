use std::path::Path;
use std::process::Command;
use url::Url;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Allow only safe, user-facing external URI schemes (`http:`, `https:`, `mailto:`, `tel:`).
/// Blocks `file:`, `javascript:`, `data:`, `vbscript:`, `ms-msdt:`, and control characters.
pub fn is_allowed_external_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.bytes().any(|b| b <= 0x1F || b == 0x7F) {
        return false;
    }
    match Url::parse(trimmed) {
        Ok(parsed) => matches!(parsed.scheme(), "http" | "https" | "mailto" | "tel"),
        Err(_) => false,
    }
}

pub fn open_external_url(raw_url: &str) -> Result<(), String> {
    if !is_allowed_external_url(raw_url) {
        return Err("URL scheme is not allowed.".into());
    }
    let trimmed = raw_url.trim();
    #[cfg(windows)]
    {
        // rundll32 url.dll,FileProtocolHandler invokes Windows ShellExecute without cmd.exe shell interpolation.
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = trimmed;
        Err("Unsupported platform".into())
    }
}

pub fn open_local_path(target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(target)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open path: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Unsupported platform".into())
    }
}

pub fn show_item_in_folder(target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let arg = format!("/select,{}", target.display());
        Command::new("explorer.exe")
            .arg(arg)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to reveal file: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Unsupported platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_safe_external_schemes() {
        assert!(is_allowed_external_url("https://infobooks.org/free-pdf-books/"));
        assert!(is_allowed_external_url("http://example.com"));
        assert!(is_allowed_external_url("mailto:user@example.com"));
        assert!(is_allowed_external_url("tel:+15551234567"));
    }

    #[test]
    fn rejects_unsafe_schemes_and_control_chars() {
        assert!(!is_allowed_external_url("file:///C:/Windows/win.ini"));
        assert!(!is_allowed_external_url("javascript:alert(1)"));
        assert!(!is_allowed_external_url("ms-msdt:/id"));
        assert!(!is_allowed_external_url("https://example.com/\nfoo"));
        assert!(!is_allowed_external_url("   "));
        assert!(!is_allowed_external_url("not a url"));
    }
}
