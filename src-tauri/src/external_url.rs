use std::path::{Path, PathBuf};
use std::process::Command;
use url::Url;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Strip Windows verbatim path prefix (`\\?\` or `\\?\UNC\`) that `fs::canonicalize`
/// produces, because shell APIs and `explorer.exe` misparse extended prefixes.
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

/// Sanitize a suggested filename for Windows Save As dialogs.
pub fn sanitize_suggested_filename(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "download".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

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
    let clean = strip_verbatim_prefix(target);
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(&clean)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open path: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = clean;
        Err("Unsupported platform".into())
    }
}

/// Reveal `target` highlighted inside its real Windows Explorer folder.
///
/// Uses Win32 `SHParseDisplayName` + `SHOpenFolderAndSelectItems` so filenames
/// containing spaces, parentheses, commas, or Unicode dashes (e.g. `–`) always
/// open the exact folder and never fall back to Windows `Documents`.
pub fn show_item_in_folder(target: &Path) -> Result<(), String> {
    let clean = strip_verbatim_prefix(target);
    #[cfg(windows)]
    {
        use std::ptr;
        use windows_sys::Win32::System::Com::{
            CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
        };
        use windows_sys::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows_sys::Win32::UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName};

        let wide = to_wide_null(&clean.to_string_lossy());
        let shell_ok = unsafe {
            let hr_init = CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32);
            let should_uninit = hr_init == 0 || hr_init == 1; // S_OK or S_FALSE
            let mut pidl: *mut ITEMIDLIST = ptr::null_mut();
            let hr_parse = SHParseDisplayName(
                wide.as_ptr(),
                ptr::null_mut(),
                &mut pidl,
                0,
                ptr::null_mut(),
            );
            let opened = if hr_parse == 0 && !pidl.is_null() {
                let hr_open = SHOpenFolderAndSelectItems(pidl, 0, ptr::null(), 0);
                CoTaskMemFree(pidl as *const _);
                hr_open == 0
            } else {
                false
            };
            if should_uninit {
                CoUninitialize();
            }
            opened
        };
        if shell_ok {
            return Ok(());
        }

        // Safe fallback using `raw_arg` so quotes wrap ONLY the path, never `/select,`.
        let quoted = format!("/select,\"{}\"", clean.display());
        Command::new("explorer.exe")
            .raw_arg(quoted)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to reveal file: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = clean;
        Err("Unsupported platform".into())
    }
}

/// Show a native Windows Save As dialog pre-filled with `suggested_name` and `initial_dir`.
/// Returns `Some(path)` if the user confirmed a destination, or `None` if cancelled.
pub fn prompt_save_as_dialog(
    suggested_name: &str,
    initial_dir: Option<&Path>,
    owner_hwnd: isize,
) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use std::mem;
        use std::ptr;
        use windows_sys::Win32::UI::Controls::Dialogs::{
            GetSaveFileNameW, OFN_EXPLORER, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT,
            OFN_PATHMUSTEXIST, OPENFILENAMEW,
        };

        let safe_name = sanitize_suggested_filename(suggested_name);
        let ext = Path::new(&safe_name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        let filter_spec = match ext.as_str() {
            "docx" => "Word Document (*.docx)\0*.docx\0All Files (*.*)\0*.*\0\0".to_string(),
            "pdf" => "PDF Document (*.pdf)\0*.pdf\0All Files (*.*)\0*.*\0\0".to_string(),
            "wav" | "ogg" | "opus" | "mp3" => {
                format!("Audio File (*.{ext})\0*.{ext}\0All Files (*.*)\0*.*\0\0")
            }
            "png" | "svg" => format!("Image File (*.{ext})\0*.{ext}\0All Files (*.*)\0*.*\0\0"),
            "voxdiagram" => {
                "VoxMind Diagram (*.voxdiagram)\0*.voxdiagram\0All Files (*.*)\0*.*\0\0".to_string()
            }
            "txt" | "md" => format!("Text File (*.{ext})\0*.{ext}\0All Files (*.*)\0*.*\0\0"),
            "" => "All Files (*.*)\0*.*\0\0".to_string(),
            other => format!(
                "{} File (*.{other})\0*.{other}\0All Files (*.*)\0*.*\0\0",
                other.to_ascii_uppercase()
            ),
        };
        let filter_wide: Vec<u16> = filter_spec.encode_utf16().collect();
        let def_ext_wide = if ext.is_empty() {
            None
        } else {
            Some(to_wide_null(&ext))
        };
        let title_wide = to_wide_null("Save file as — VoxMind");
        let init_dir_wide = initial_dir
            .map(strip_verbatim_prefix)
            .filter(|p| p.is_dir())
            .map(|p| to_wide_null(&p.to_string_lossy()));

        let mut file_buf = vec![0u16; 4096];
        let max_chars = file_buf.len() - 1;
        for (slot, ch) in file_buf
            .iter_mut()
            .zip(safe_name.encode_utf16().take(max_chars))
        {
            *slot = ch;
        }

        let mut ofn: OPENFILENAMEW = unsafe { mem::zeroed() };
        ofn.lStructSize = mem::size_of::<OPENFILENAMEW>() as u32;
        ofn.hwndOwner = owner_hwnd as *mut _;
        ofn.lpstrFilter = filter_wide.as_ptr();
        ofn.nFilterIndex = 1;
        ofn.lpstrFile = file_buf.as_mut_ptr();
        ofn.nMaxFile = file_buf.len() as u32;
        ofn.lpstrTitle = title_wide.as_ptr();
        ofn.lpstrInitialDir = init_dir_wide
            .as_ref()
            .map(|v| v.as_ptr())
            .unwrap_or(ptr::null());
        ofn.lpstrDefExt = def_ext_wide
            .as_ref()
            .map(|v| v.as_ptr())
            .unwrap_or(ptr::null());
        ofn.Flags = OFN_EXPLORER | OFN_NOCHANGEDIR | OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST;

        let ok = unsafe { GetSaveFileNameW(&mut ofn) };
        if ok == 0 {
            return None;
        }
        let end = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        let chosen = String::from_utf16_lossy(&file_buf[..end]).trim().to_string();
        if chosen.is_empty() {
            None
        } else {
            Some(PathBuf::from(chosen))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (suggested_name, initial_dir, owner_hwnd);
        None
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

    #[test]
    fn strips_verbatim_prefix_and_sanitizes_suggested_names() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\C:\Users\Muneeb\Downloads\Chapter 17 – Notes.docx")),
            PathBuf::from(r"C:\Users\Muneeb\Downloads\Chapter 17 – Notes.docx")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\server\share\file.pdf")),
            PathBuf::from(r"\\server\share\file.pdf")
        );
        assert_eq!(
            sanitize_suggested_filename("Chapter 17: Test / Notes?.docx"),
            "Chapter 17_ Test _ Notes_.docx"
        );
    }
}
