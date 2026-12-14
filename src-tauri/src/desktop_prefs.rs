use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemePalette {
    pub theme: &'static str,
    pub bg: &'static str,
    pub card: &'static str,
    pub border: &'static str,
    pub ink: &'static str,
    pub muted: &'static str,
    pub track: &'static str,
    pub is_dark: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub width: i32,
    pub height: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    pub is_maximized: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct DisplayRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub fn normalize_theme_id(theme: Option<&str>) -> &'static str {
    match theme.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "paper" => "paper",
        "sepia" => "sepia",
        "sage" => "sage",
        "dark" => "dark",
        "midnight" => "midnight",
        "nord" => "nord",
        "system" => "system",
        _ => "paper",
    }
}

pub fn resolve_theme_palette(theme: Option<&str>, system_dark: bool) -> ThemePalette {
    let norm = normalize_theme_id(theme);
    let effective = if norm == "system" {
        if system_dark { "dark" } else { "paper" }
    } else {
        norm
    };
    match effective {
        "sepia" => ThemePalette {
            theme: "sepia",
            bg: "#F4ECD8",
            card: "#FAF4E6",
            border: "#D8CBB2",
            ink: "#2C241B",
            muted: "#6C5F51",
            track: "#EAE0CA",
            is_dark: false,
        },
        "sage" => ThemePalette {
            theme: "sage",
            bg: "#EEF3EE",
            card: "#F8FBF8",
            border: "#C9D8CC",
            ink: "#1E2D24",
            muted: "#556B5E",
            track: "#E3ECE4",
            is_dark: false,
        },
        "dark" => ThemePalette {
            theme: "dark",
            bg: "#0F141B",
            card: "#1C2430",
            border: "#2C3748",
            ink: "#E8EDF4",
            muted: "#98A5B8",
            track: "#171E28",
            is_dark: true,
        },
        "midnight" => ThemePalette {
            theme: "midnight",
            bg: "#07090D",
            card: "#10141C",
            border: "#1F2735",
            ink: "#EDF2F8",
            muted: "#8D9BB0",
            track: "#0C1017",
            is_dark: true,
        },
        "nord" => ThemePalette {
            theme: "nord",
            bg: "#1E2430",
            card: "#283040",
            border: "#3B465C",
            ink: "#E5ECF5",
            muted: "#99A8C2",
            track: "#232A38",
            is_dark: true,
        },
        _ => ThemePalette {
            theme: "paper",
            bg: "#FFFDF7",
            card: "#FFFDF7",
            border: "#E7E0D4",
            ink: "#2A2A32",
            muted: "#7A7A85",
            track: "#EFEAE0",
            is_dark: false,
        },
    }
}

pub fn parse_hex_rgb(hex: &str) -> (u8, u8, u8) {
    let s = hex.trim().trim_start_matches('#');
    if s.len() == 6 {
        let r = u8::from_str_radix(&s[0..2], 16).unwrap_or(255);
        let g = u8::from_str_radix(&s[2..4], 16).unwrap_or(253);
        let b = u8::from_str_radix(&s[4..6], 16).unwrap_or(247);
        return (r, g, b);
    }
    (255, 253, 247)
}

pub fn read_desktop_prefs(prefs_path: &Path) -> Map<String, Value> {
    if !prefs_path.exists() {
        return Map::new();
    }
    match fs::read_to_string(prefs_path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        },
        Err(_) => Map::new(),
    }
}

pub fn update_desktop_prefs(prefs_path: &Path, patch: Map<String, Value>) -> Map<String, Value> {
    if let Some(parent) = prefs_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut merged = read_desktop_prefs(prefs_path);
    for (k, v) in patch {
        merged.insert(k, v);
    }

    let tmp_name = format!(
        "{}.{}.tmp",
        prefs_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("desktop-prefs.json"),
        std::process::id()
    );
    let tmp_path = prefs_path.with_file_name(tmp_name);
    if let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(merged.clone())) {
        if fs::write(&tmp_path, serialized).is_ok() {
            if fs::rename(&tmp_path, prefs_path).is_err() {
                // Windows rename fails if destination exists; fall back to direct replace.
                let _ = fs::copy(&tmp_path, prefs_path);
                let _ = fs::remove_file(&tmp_path);
            }
        } else {
            let _ = fs::remove_file(&tmp_path);
        }
    }
    merged
}

pub fn sanitize_window_bounds(
    raw: Option<&Value>,
    displays: &[DisplayRect],
) -> Option<WindowBounds> {
    let obj = raw?.as_object()?;
    let width = obj.get("width")?.as_f64()?;
    let height = obj.get("height")?.as_f64()?;
    if !width.is_finite() || !height.is_finite() {
        return None;
    }

    let clamped_w = (width.round() as i32).max(960);
    let clamped_h = (height.round() as i32).max(620);
    let is_maximized = obj
        .get("isMaximized")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let mut x = obj
        .get("x")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .map(|v| v.round() as i32);
    let mut y = obj
        .get("y")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .map(|v| v.round() as i32);

    if let (Some(px), Some(py)) = (x, y) {
        if !displays.is_empty() {
            let visible = displays.iter().any(|d| {
                let overlap_x = (px + clamped_w).min(d.x + d.width) - px.max(d.x);
                let overlap_y = (py + clamped_h).min(d.y + d.height) - py.max(d.y);
                overlap_x >= 120 && overlap_y >= 80
            });
            if !visible {
                x = None;
                y = None;
            }
        }
    } else {
        x = None;
        y = None;
    }

    Some(WindowBounds {
        width: clamped_w,
        height: clamped_h,
        x,
        y,
        is_maximized,
    })
}

pub fn is_windows_dark_mode() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(out) = Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "/v",
                "AppsUseLightTheme",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if text.contains("0x0") {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolves_all_curated_themes_and_system_fallback() {
        assert_eq!(resolve_theme_palette(Some("midnight"), false).bg, "#07090D");
        assert!(resolve_theme_palette(Some("nord"), false).is_dark);
        assert!(!resolve_theme_palette(Some("sage"), true).is_dark);
        assert_eq!(resolve_theme_palette(Some("system"), true).theme, "dark");
        assert_eq!(resolve_theme_palette(Some("system"), false).theme, "paper");
        assert_eq!(resolve_theme_palette(Some("invalid"), false).theme, "paper");
    }

    #[test]
    fn merges_prefs_without_clobbering_other_fields() {
        let dir = std::env::temp_dir().join(format!("voxmind-prefs-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let prefs_file = dir.join("desktop-prefs.json");
        let _ = fs::remove_file(&prefs_file);

        let mut p1 = Map::new();
        p1.insert("autoCheckEnabled".into(), json!(false));
        update_desktop_prefs(&prefs_file, p1);

        let mut p2 = Map::new();
        p2.insert("theme".into(), json!("nord"));
        let merged = update_desktop_prefs(&prefs_file, p2);

        assert_eq!(merged.get("autoCheckEnabled"), Some(&json!(false)));
        assert_eq!(merged.get("theme"), Some(&json!("nord")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitizes_window_bounds_and_drops_offscreen_coords() {
        let displays = [DisplayRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let raw_offscreen = json!({ "width": 500, "height": 400, "x": 4000, "y": 200, "isMaximized": false });
        let sane = sanitize_window_bounds(Some(&raw_offscreen), &displays).unwrap();
        assert_eq!(sane.width, 960);
        assert_eq!(sane.height, 620);
        assert_eq!(sane.x, None);
        assert_eq!(sane.y, None);
        assert!(!sane.is_maximized);

        let raw_ok = json!({ "width": 1280, "height": 800, "x": 100, "y": 50, "isMaximized": false });
        let ok = sanitize_window_bounds(Some(&raw_ok), &displays).unwrap();
        assert_eq!(ok.x, Some(100));
        assert_eq!(ok.y, Some(50));
    }
}
