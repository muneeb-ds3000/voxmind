use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct ClipboardPayload {
    pub text: Option<String>,
    pub html: Option<String>,
    pub rtf: Option<String>,
}

/// Format an HTML snippet with the Windows `CF_HTML` (`HTML Format`) byte-offset header
/// so Microsoft Word & Office apps paste rich structure cleanly.
pub fn build_cf_html(html: &str) -> String {
    let prefix = "<!DOCTYPE html><html><body><!--StartFragment-->";
    let suffix = "<!--EndFragment--></body></html>";
    let header_template = "Version:0.9\r\nStartHTML:0000000000\r\nEndHTML:0000000000\r\nStartFragment:0000000000\r\nEndFragment:0000000000\r\n";
    let start_html = header_template.len();
    let start_fragment = start_html + prefix.len();
    let end_fragment = start_fragment + html.len();
    let end_html = end_fragment + suffix.len();
    format!(
        "Version:0.9\r\nStartHTML:{start_html:010}\r\nEndHTML:{end_html:010}\r\nStartFragment:{start_fragment:010}\r\nEndFragment:{end_fragment:010}\r\n{prefix}{html}{suffix}"
    )
}

#[cfg(windows)]
pub fn write_rich_clipboard(payload: &ClipboardPayload) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows_sys::Win32::System::Ole::CF_UNICODETEXT;

    if payload.text.is_none() && payload.html.is_none() && payload.rtf.is_none() {
        return false;
    }

    unsafe fn set_bytes_format(format: u32, bytes: &[u8]) -> bool {
        let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if hmem.is_null() {
            return false;
        }
        let dst = GlobalLock(hmem) as *mut u8;
        if dst.is_null() {
            GlobalFree(hmem);
            return false;
        }
        ptr::copy_nonoverlapping(bytes.as_ptr(), dst, bytes.len());
        GlobalUnlock(hmem);
        if SetClipboardData(format, hmem).is_null() {
            GlobalFree(hmem);
            return false;
        }
        true
    }

    unsafe fn register_format(name: &str) -> u32 {
        let wide: Vec<u16> = OsStr::new(name)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        RegisterClipboardFormatW(wide.as_ptr())
    }

    unsafe {
        if OpenClipboard(ptr::null_mut()) == 0 {
            return false;
        }
        if EmptyClipboard() == 0 {
            CloseClipboard();
            return false;
        }

        let mut wrote_any = false;

        if let Some(ref text) = payload.text {
            let wide: Vec<u16> = OsStr::new(text)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let byte_slice = std::slice::from_raw_parts(
                wide.as_ptr() as *const u8,
                wide.len() * std::mem::size_of::<u16>(),
            );
            wrote_any |= set_bytes_format(CF_UNICODETEXT as u32, byte_slice);
        }

        if let Some(ref html) = payload.html {
            let fmt = register_format("HTML Format");
            if fmt != 0 {
                let mut cf = build_cf_html(html).into_bytes();
                cf.push(0);
                wrote_any |= set_bytes_format(fmt, &cf);
            }
        }

        if let Some(ref rtf) = payload.rtf {
            let fmt = register_format("Rich Text Format");
            if fmt != 0 {
                let mut bytes = rtf.as_bytes().to_vec();
                bytes.push(0);
                wrote_any |= set_bytes_format(fmt, &bytes);
            }
        }

        CloseClipboard();
        wrote_any
    }
}

#[cfg(not(windows))]
pub fn write_rich_clipboard(_payload: &ClipboardPayload) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_cf_html_byte_offsets() {
        let snippet = "<p>Hello <b>VoxMind</b></p>";
        let cf = build_cf_html(snippet);
        assert!(cf.starts_with("Version:0.9\r\nStartHTML:"));
        let sf_line = cf
            .lines()
            .find(|l| l.starts_with("StartFragment:"))
            .unwrap();
        let ef_line = cf
            .lines()
            .find(|l| l.starts_with("EndFragment:"))
            .unwrap();
        let sf: usize = sf_line.split(':').nth(1).unwrap().parse().unwrap();
        let ef: usize = ef_line.split(':').nth(1).unwrap().parse().unwrap();
        assert_eq!(&cf.as_bytes()[sf..ef], snippet.as_bytes());
    }
}
