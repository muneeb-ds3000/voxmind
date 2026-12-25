#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge_shim;
mod clipboard_win;
mod cuda_runner;
mod desktop_prefs;
mod downloads;
mod external_url;
mod ports;
mod process_manager;
mod runtime_paths;
mod static_server;
mod updater;

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, PhysicalPosition, RunEvent, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::sync::oneshot;

use crate::bridge_shim::build_bridge_init_script;
use crate::clipboard_win::{write_rich_clipboard, ClipboardPayload};
use crate::desktop_prefs::{
    is_windows_dark_mode, parse_hex_rgb, read_desktop_prefs, resolve_theme_palette,
    sanitize_window_bounds, update_desktop_prefs, DisplayRect,
};
use crate::downloads::{
    build_download_payload, validate_recorded_open_target, validate_reveal_target, FileActionResult,
    RevealTarget,
};
use crate::external_url::{
    is_allowed_external_url, open_external_url, open_local_path, prompt_save_as_dialog,
    show_item_in_folder,
};
use crate::process_manager::{
    CudaDownloadResult, OllamaAccelState, ProcessManager, ProcessManagerOptions, RuntimeOrigins,
};
use crate::runtime_paths::{resolve_data_dir, system_ram_gb};
use crate::updater::{AutoUpdateController, DesktopUpdateState};

#[derive(Debug, Clone)]
struct CliFlags {
    tier: Option<String>,
    cpu: bool,
    smoke_test: bool,
    verify_ollama: bool,
    verify_updater: bool,
    data_dir: Option<String>,
    smoke_result_file: Option<String>,
    update_feed_url: Option<String>,
}

fn parse_cli_flags() -> CliFlags {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut tier: Option<String> = None;
    let mut cpu = false;
    let mut smoke_test = false;
    let mut verify_ollama = false;
    let mut verify_updater = false;
    let mut data_dir: Option<String> = None;
    let mut smoke_result_file: Option<String> = None;
    let mut update_feed_url: Option<String> = std::env::var("VOXMIND_UPDATE_FEED_URL").ok();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--cpu" {
            cpu = true;
        } else if a == "--smoke-test" {
            smoke_test = true;
        } else if a == "--verify-ollama" {
            verify_ollama = true;
        } else if a == "--verify-updater" {
            verify_updater = true;
        } else if let Some(v) = a.strip_prefix("--tier=") {
            tier = Some(v.to_ascii_uppercase());
        } else if a == "--tier" && i + 1 < args.len() {
            tier = Some(args[i + 1].to_ascii_uppercase());
            i += 1;
        } else if let Some(v) = a.strip_prefix("--data-dir=") {
            data_dir = Some(v.to_string());
        } else if a == "--data-dir" && i + 1 < args.len() {
            data_dir = Some(args[i + 1].clone());
            i += 1;
        } else if let Some(v) = a.strip_prefix("--smoke-result-file=") {
            smoke_result_file = Some(v.to_string());
        } else if a == "--smoke-result-file" && i + 1 < args.len() {
            smoke_result_file = Some(args[i + 1].clone());
            i += 1;
        } else if let Some(v) = a.strip_prefix("--update-feed-url=") {
            update_feed_url = Some(v.to_string());
        } else if a == "--update-feed-url" && i + 1 < args.len() {
            update_feed_url = Some(args[i + 1].clone());
            i += 1;
        }
        i += 1;
    }

    if let Some(ref t) = tier {
        if !matches!(t.as_str(), "A" | "B" | "C" | "D") {
            tier = None;
        }
    }

    CliFlags {
        tier,
        cpu,
        smoke_test,
        verify_ollama,
        verify_updater,
        data_dir,
        smoke_result_file,
        update_feed_url,
    }
}

struct AppState {
    manager: Arc<ProcessManager>,
    updater: Arc<AutoUpdateController>,
    desktop_prefs_path: PathBuf,
    smoke_tx: Mutex<Option<oneshot::Sender<Value>>>,
    recorded_downloads: Mutex<HashSet<PathBuf>>,
}

fn dispatch_to_main(app: &AppHandle, channel: &str, payload: &Value) {
    if let Some(win) = app.get_webview_window("main") {
        if let (Ok(ch_js), Ok(pay_js)) = (
            serde_json::to_string(channel),
            serde_json::to_string(payload),
        ) {
            let script = format!("window.__voxmindDispatch && window.__voxmindDispatch({ch_js}, {pay_js});");
            let _ = win.eval(&script);
        }
    }
}

fn send_splash_status(app: &AppHandle, message: &str, error: Option<&str>) {
    if let Some(win) = app.get_webview_window("splash") {
        let payload = json!({
            "message": message,
            "error": error,
        });
        if let Ok(pay_js) = serde_json::to_string(&payload) {
            let script = format!("window.__voxmindSplashStatus && window.__voxmindSplashStatus({pay_js});");
            let _ = win.eval(&script);
        }
    }
}

fn apply_native_window_theme(app: &AppHandle, theme: &str) {
    let sys_dark = is_windows_dark_mode();
    let palette = resolve_theme_palette(Some(theme), sys_dark);
    let (r, g, b) = parse_hex_rgb(palette.bg);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_background_color(Some(Color(r, g, b, 255)));
        let tauri_theme = if palette.is_dark {
            Theme::Dark
        } else {
            Theme::Light
        };
        let _ = win.set_theme(Some(tauri_theme));
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn desktop_set_theme(app: AppHandle, state: tauri::State<'_, Arc<AppState>>, theme: String) -> bool {
    let next = if theme.trim().is_empty() {
        "paper".to_string()
    } else {
        theme
    };
    let mut patch = Map::new();
    patch.insert("theme".into(), json!(next));
    update_desktop_prefs(&state.desktop_prefs_path, patch);
    apply_native_window_theme(&app, &next);
    true
}

#[tauri::command]
fn desktop_write_clipboard(payload: ClipboardPayload) -> bool {
    write_rich_clipboard(&payload)
}

#[tauri::command]
fn desktop_open_external(url: String) -> Result<(), String> {
    if is_allowed_external_url(&url) {
        open_external_url(&url)?;
    }
    Ok(())
}

#[tauri::command]
fn desktop_open_data_folder(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    let _ = fs::create_dir_all(&state.manager.data_dir);
    open_local_path(&state.manager.data_dir)
}

#[tauri::command]
fn desktop_open_logs_folder(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    let _ = fs::create_dir_all(&state.manager.logs_dir);
    open_local_path(&state.manager.logs_dir)
}

#[tauri::command]
fn desktop_open_file(state: tauri::State<'_, Arc<AppState>>, file_path: String) -> FileActionResult {
    let check = match state.recorded_downloads.lock() {
        Ok(recorded) => validate_recorded_open_target(&file_path, &recorded),
        Err(_) => Err("Download registry unavailable.".into()),
    };
    match check {
        Ok(resolved) => match open_local_path(&resolved) {
            Ok(()) => FileActionResult {
                ok: true,
                error: None,
            },
            Err(e) => FileActionResult {
                ok: false,
                error: Some(e),
            },
        },
        Err(e) => FileActionResult {
            ok: false,
            error: Some(e),
        },
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopDownloadPrefs {
    ask_download_location: bool,
    last_download_dir: Option<String>,
}

fn read_download_prefs(prefs_path: &Path) -> DesktopDownloadPrefs {
    let prefs = read_desktop_prefs(prefs_path);
    let ask_download_location = prefs
        .get("askDownloadLocation")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let last_download_dir = prefs
        .get("lastDownloadDir")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    DesktopDownloadPrefs {
        ask_download_location,
        last_download_dir,
    }
}

#[tauri::command]
fn desktop_get_download_prefs(state: tauri::State<'_, Arc<AppState>>) -> DesktopDownloadPrefs {
    read_download_prefs(&state.desktop_prefs_path)
}

#[tauri::command]
fn desktop_set_ask_download_location(
    state: tauri::State<'_, Arc<AppState>>,
    enabled: bool,
) -> DesktopDownloadPrefs {
    let mut patch = Map::new();
    patch.insert("askDownloadLocation".into(), Value::Bool(enabled));
    let _ = update_desktop_prefs(&state.desktop_prefs_path, patch);
    read_download_prefs(&state.desktop_prefs_path)
}

#[tauri::command]
fn desktop_show_in_folder(file_path: String) -> FileActionResult {
    match validate_reveal_target(&file_path) {
        Ok(RevealTarget::File(resolved)) => match show_item_in_folder(&resolved) {
            Ok(()) => FileActionResult {
                ok: true,
                error: None,
            },
            Err(e) => FileActionResult {
                ok: false,
                error: Some(e),
            },
        },
        Ok(RevealTarget::Dir(dir)) => match open_local_path(&dir) {
            Ok(()) => FileActionResult {
                ok: true,
                error: None,
            },
            Err(e) => FileActionResult {
                ok: false,
                error: Some(e),
            },
        },
        Err(e) => FileActionResult {
            ok: false,
            error: Some(e),
        },
    }
}

#[tauri::command]
fn desktop_get_ollama_accel_state(state: tauri::State<'_, Arc<AppState>>) -> OllamaAccelState {
    state.manager.get_ollama_accel_state()
}

#[tauri::command]
async fn desktop_set_igpu_acceleration(
    state: tauri::State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<OllamaAccelState, String> {
    Ok(state.manager.set_igpu_acceleration(enabled).await)
}

#[tauri::command]
async fn desktop_set_cuda_runner_enabled(
    state: tauri::State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<OllamaAccelState, String> {
    Ok(state.manager.set_cuda_runner_enabled(enabled).await)
}

#[tauri::command]
async fn desktop_download_cuda_runner(
    state: tauri::State<'_, Arc<AppState>>,
    backend: String,
) -> Result<CudaDownloadResult, String> {
    state.manager.start_cuda_runner_download(&backend).await
}

#[tauri::command]
fn desktop_cancel_cuda_runner_download(state: tauri::State<'_, Arc<AppState>>) -> bool {
    state.manager.cancel_cuda_runner_download()
}

#[tauri::command]
async fn desktop_remove_cuda_runner(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<OllamaAccelState, String> {
    state.manager.remove_cuda_runner().await
}

#[tauri::command]
fn desktop_get_update_state(state: tauri::State<'_, Arc<AppState>>) -> DesktopUpdateState {
    state.updater.get_state()
}

#[tauri::command]
async fn desktop_check_for_updates(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<DesktopUpdateState, String> {
    Ok(state.updater.check_for_updates(false).await)
}

#[tauri::command]
fn desktop_set_auto_check_updates(
    state: tauri::State<'_, Arc<AppState>>,
    enabled: bool,
) -> DesktopUpdateState {
    state.updater.set_auto_check_enabled(enabled)
}

#[tauri::command]
async fn desktop_download_update(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<DesktopUpdateState, String> {
    Ok(state.updater.download_update().await)
}

#[tauri::command]
fn desktop_install_update(app: AppHandle, state: tauri::State<'_, Arc<AppState>>) -> bool {
    state.manager.stop_all();
    let ok = state.updater.launch_downloaded_installer();
    if ok {
        app.exit(0);
    }
    ok
}

#[tauri::command]
fn desktop_window_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.minimize();
    }
}

#[tauri::command]
fn desktop_window_toggle_maximize(app: AppHandle) -> bool {
    if let Some(win) = app.get_webview_window("main") {
        let is_max = win.is_maximized().unwrap_or(false);
        if is_max {
            let _ = win.unmaximize();
            dispatch_to_main(&app, "desktop:windowMaximized", &json!(false));
            return false;
        } else {
            let _ = win.maximize();
            dispatch_to_main(&app, "desktop:windowMaximized", &json!(true));
            return true;
        }
    }
    false
}

#[tauri::command]
fn desktop_window_close(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.close();
    }
}

#[tauri::command]
fn desktop_window_is_maximized(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_maximized().ok())
        .unwrap_or(false)
}

#[tauri::command]
fn desktop_window_start_dragging(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.start_dragging();
    }
}

#[tauri::command]
fn desktop_quit(app: AppHandle, state: tauri::State<'_, Arc<AppState>>) {
    state.manager.stop_all();
    app.exit(0);
}

#[tauri::command]
fn desktop_report_smoke_probe(state: tauri::State<'_, Arc<AppState>>, result: Value) {
    if let Ok(mut guard) = state.smoke_tx.lock() {
        if let Some(tx) = guard.take() {
            let _ = tx.send(result);
        }
    }
}

fn create_splash_window(app: &AppHandle, prefs_path: &Path, state: &Arc<AppState>) {
    let prefs = read_desktop_prefs(prefs_path);
    let theme = prefs.get("theme").and_then(|v| v.as_str());
    let palette = resolve_theme_palette(theme, is_windows_dark_mode());
    let (r, g, b) = parse_hex_rgb(palette.card);
    let qs = format!(
        "index.html?card={}&border={}&ink={}&muted={}&track={}&dark={}",
        url::form_urlencoded::byte_serialize(palette.card.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(palette.border.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(palette.ink.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(palette.muted.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(palette.track.as_bytes()).collect::<String>(),
        if palette.is_dark { "1" } else { "0" }
    );
    if let Ok(splash) = WebviewWindowBuilder::new(app, "splash", WebviewUrl::App(PathBuf::from(qs)))
        .title("VoxMind — Starting")
        .inner_size(460.0, 300.0)
        .resizable(false)
        .decorations(false)
        .center()
        .background_color(Color(r, g, b, 255))
        .visible(true)
        .build()
    {
        let app_for_splash = app.clone();
        let mgr_for_splash = Arc::clone(&state.manager);
        splash.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { .. } = event {
                // If the user closes the splash screen before the main window has opened,
                // stop sidecar services and exit cleanly instead of leaving orphan processes.
                if app_for_splash.get_webview_window("main").is_none() {
                    mgr_for_splash.stop_all();
                    app_for_splash.exit(0);
                }
            }
        });
    }
}

fn setup_tray(app: &AppHandle, state: Arc<AppState>) {
    let tray_bytes = include_bytes!("../icons/tray.png");
    let Ok(icon) = Image::from_bytes(tray_bytes) else {
        return;
    };
    let Ok(open_item) = MenuItem::with_id(app, "open", "Open VoxMind", true, None::<&str>) else {
        return;
    };
    let Ok(update_item) =
        MenuItem::with_id(app, "check_updates", "Check for Updates…", true, None::<&str>)
    else {
        return;
    };
    let Ok(sep1) = PredefinedMenuItem::separator(app) else {
        return;
    };
    let Ok(data_item) =
        MenuItem::with_id(app, "open_data", "Open Data Folder", true, None::<&str>)
    else {
        return;
    };
    let Ok(logs_item) = MenuItem::with_id(app, "open_logs", "Open Logs", true, None::<&str>) else {
        return;
    };
    let Ok(sep2) = PredefinedMenuItem::separator(app) else {
        return;
    };
    let Ok(quit_item) = MenuItem::with_id(app, "quit", "Quit VoxMind", true, None::<&str>) else {
        return;
    };
    let Ok(menu) = Menu::with_items(
        app,
        &[
            &open_item,
            &update_item,
            &sep1,
            &data_item,
            &logs_item,
            &sep2,
            &quit_item,
        ],
    ) else {
        return;
    };

    let st_menu = Arc::clone(&state);
    let _ = TrayIconBuilder::new()
        .icon(icon)
        .tooltip("VoxMind — Local AI Studio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open" => focus_main_window(app),
            "check_updates" => {
                focus_main_window(app);
                let upd = Arc::clone(&st_menu.updater);
                tauri::async_runtime::spawn(async move {
                    let _ = upd.check_for_updates(false).await;
                });
            }
            "open_data" => {
                let _ = fs::create_dir_all(&st_menu.manager.data_dir);
                let _ = open_local_path(&st_menu.manager.data_dir);
            }
            "open_logs" => {
                let _ = fs::create_dir_all(&st_menu.manager.logs_dir);
                let _ = open_local_path(&st_menu.manager.logs_dir);
            }
            "quit" => {
                st_menu.manager.stop_all();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        })
        .build(app);
}

fn persist_window_bounds(win: &WebviewWindow, prefs_path: &Path) {
    let is_maximized = win.is_maximized().unwrap_or(false);
    if is_maximized {
        let existing = read_desktop_prefs(prefs_path);
        let mut bounds_map = existing
            .get("windowBounds")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_else(|| {
                let mut m = Map::new();
                m.insert("width".into(), json!(1280));
                m.insert("height".into(), json!(800));
                m
            });
        bounds_map.insert("isMaximized".into(), json!(true));
        let mut patch = Map::new();
        patch.insert("windowBounds".into(), Value::Object(bounds_map));
        update_desktop_prefs(prefs_path, patch);
        return;
    }

    if let (Ok(size), Ok(pos)) = (win.inner_size(), win.outer_position()) {
        let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
        let logical_w = ((size.width as f64) / scale).round() as i32;
        let logical_h = ((size.height as f64) / scale).round() as i32;
        if logical_w >= 600 && logical_h >= 400 {
            let mut patch = Map::new();
            patch.insert(
                "windowBounds".into(),
                json!({
                    "width": logical_w,
                    "height": logical_h,
                    "x": pos.x,
                    "y": pos.y,
                    "isMaximized": false,
                }),
            );
            update_desktop_prefs(prefs_path, patch);
        }
    }
}

fn create_main_window(
    app: &AppHandle,
    state: &Arc<AppState>,
    runtime: &RuntimeOrigins,
    target_path: &str,
    show_window: bool,
    on_finished_load_js: Option<String>,
) -> Result<WebviewWindow, String> {
    let prefs = read_desktop_prefs(&state.desktop_prefs_path);
    let theme = prefs.get("theme").and_then(|v| v.as_str());
    let palette = resolve_theme_palette(theme, is_windows_dark_mode());
    let (r, g, b) = parse_hex_rgb(palette.bg);

    let displays: Vec<DisplayRect> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let pos = m.position();
            let sz = m.size();
            DisplayRect {
                x: pos.x,
                y: pos.y,
                width: sz.width as i32,
                height: sz.height as i32,
            }
        })
        .collect();
    let saved_bounds = if show_window {
        sanitize_window_bounds(prefs.get("windowBounds"), &displays)
    } else {
        None
    };

    let init_w = saved_bounds.as_ref().map(|b| b.width as f64).unwrap_or(1280.0);
    let init_h = saved_bounds.as_ref().map(|b| b.height as f64).unwrap_or(800.0);
    let ram_gb = system_ram_gb();
    let version = app.package_info().version.to_string();
    let shim_script = build_bridge_init_script(&runtime.api_origin, &version, ram_gb);

    let start_url_str = format!("{}{}", runtime.ui_origin, target_path);
    let start_url: url::Url = start_url_str
        .parse()
        .map_err(|e| format!("Invalid UI URL {start_url_str}: {e}"))?;

    let webview_data_dir = runtime.data_dir.join("webview2");
    let _ = fs::create_dir_all(&webview_data_dir);

    let ui_origin_nav = runtime.ui_origin.clone();
    let api_origin_nav = runtime.api_origin.clone();
    let app_for_dl = app.clone();
    let state_for_dl = Arc::clone(state);

    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_url))
        .title("VoxMind")
        .inner_size(init_w, init_h)
        .min_inner_size(960.0, 620.0)
        .decorations(false)
        .visible(false)
        .background_color(Color(r, g, b, 255))
        .theme(Some(if palette.is_dark {
            Theme::Dark
        } else {
            Theme::Light
        }))
        .data_directory(webview_data_dir)
        .disable_drag_drop_handler()
        .initialization_script(&shim_script)
        .on_navigation(move |nav_url| {
            let origin = nav_url.origin().ascii_serialization();
            if origin == ui_origin_nav || origin == api_origin_nav || nav_url.scheme() == "blob" || nav_url.scheme() == "data" {
                return true;
            }
            let raw = nav_url.as_str();
            if is_allowed_external_url(raw) {
                let _ = open_external_url(raw);
            }
            false
        })
        .on_download(move |webview, event| {
            match event {
                DownloadEvent::Requested { destination, .. } => {
                    let dl_prefs = read_download_prefs(&state_for_dl.desktop_prefs_path);
                    if dl_prefs.ask_download_location {
                        let suggested_name = destination
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("download")
                            .to_string();
                        let initial_dir = dl_prefs
                            .last_download_dir
                            .as_deref()
                            .map(PathBuf::from)
                            .filter(|p| p.is_dir())
                            .or_else(|| destination.parent().map(Path::to_path_buf));
                        #[cfg(windows)]
                        let owner_hwnd: isize = webview
                            .window()
                            .hwnd()
                            .map(|h| h.0 as isize)
                            .unwrap_or(0);
                        #[cfg(not(windows))]
                        let owner_hwnd: isize = {
                            let _ = webview;
                            0
                        };
                        match prompt_save_as_dialog(
                            &suggested_name,
                            initial_dir.as_deref(),
                            owner_hwnd,
                        ) {
                            Some(chosen) => {
                                if let Some(parent) = chosen.parent() {
                                    let mut patch = Map::new();
                                    patch.insert(
                                        "lastDownloadDir".into(),
                                        Value::String(parent.to_string_lossy().to_string()),
                                    );
                                    let _ = update_desktop_prefs(
                                        &state_for_dl.desktop_prefs_path,
                                        patch,
                                    );
                                }
                                *destination = chosen;
                                return true;
                            }
                            None => {
                                return false;
                            }
                        }
                    }
                    true
                }
                DownloadEvent::Finished {
                    path: Some(saved_path),
                    success: true,
                    ..
                } => {
                    if let Ok(canon) = fs::canonicalize(&saved_path) {
                        if let Ok(mut guard) = state_for_dl.recorded_downloads.lock() {
                            guard.insert(canon);
                        }
                    }
                    let payload = build_download_payload(&saved_path);
                    if let Ok(val) = serde_json::to_value(payload) {
                        dispatch_to_main(&app_for_dl, "desktop:downloadComplete", &val);
                    }
                    true
                }
                _ => true,
            }
        })
        .on_page_load(move |webview, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                if let Some(ref script) = on_finished_load_js {
                    let _ = webview.eval(script);
                }
            }
        });

    let win = builder
        .build()
        .map_err(|e| format!("Failed creating main window: {e}"))?;

    if show_window {
        // Apply saved physical screen position while the window is still hidden so there
        // is no logical/physical DPI mismatch or visible jump; `inner_size(init_w, init_h)`
        // already configured the exact logical dimensions for the monitor's scale factor.
        if let Some(ref b) = saved_bounds {
            if let (Some(x), Some(y)) = (b.x, b.y) {
                let _ = win.set_position(PhysicalPosition::new(x, y));
            }
        }

        let initial_max = saved_bounds.as_ref().map(|b| b.is_maximized).unwrap_or(true);
        let prefs_for_events = state.desktop_prefs_path.clone();
        let win_for_events = win.clone();
        let app_for_events = app.clone();
        let mgr_for_close = Arc::clone(&state.manager);
        let bounds_gen = Arc::new(AtomicU64::new(0));
        let last_maximized = Arc::new(AtomicBool::new(initial_max));

        win.on_window_event(move |event| match event {
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                let is_max = win_for_events.is_maximized().unwrap_or(false);
                if last_maximized.swap(is_max, Ordering::Relaxed) != is_max {
                    dispatch_to_main(&app_for_events, "desktop:windowMaximized", &json!(is_max));
                }
                let seq = bounds_gen.fetch_add(1, Ordering::SeqCst) + 1;
                let gen_ref = Arc::clone(&bounds_gen);
                let win_ref = win_for_events.clone();
                let prefs_ref = prefs_for_events.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    if gen_ref.load(Ordering::SeqCst) == seq {
                        persist_window_bounds(&win_ref, &prefs_ref);
                    }
                });
            }
            WindowEvent::CloseRequested { .. } => {
                bounds_gen.fetch_add(1, Ordering::SeqCst);
                persist_window_bounds(&win_for_events, &prefs_for_events);
                mgr_for_close.stop_all();
            }
            _ => {}
        });

        if let Some(splash) = app.get_webview_window("splash") {
            let _ = splash.close();
        }
        if initial_max {
            let _ = win.maximize();
            dispatch_to_main(app, "desktop:windowMaximized", &json!(true));
        }
        let _ = win.show();
        let _ = win.set_focus();
    }

    Ok(win)
}

async fn run_smoke_test(
    app: AppHandle,
    state: Arc<AppState>,
    runtime: RuntimeOrigins,
    cli: CliFlags,
    smoke_temp_dir: Option<PathBuf>,
) {
    let outcome: Result<Value, String> = async {
        let (tx, rx) = oneshot::channel::<Value>();
        *state.smoke_tx.lock().unwrap() = Some(tx);

        let probe_js = r#"
          (async () => {
            if (window.__voxmindSmokeRan) return;
            window.__voxmindSmokeRan = true;
            try {
              const bridge = window.voxmindDesktop;
              const healthRes = await fetch(bridge.apiBaseUrl + '/health');
              const healthJson = await healthRes.json();
              const accel = await bridge.getOllamaAccelState();
              await window.__TAURI_INTERNALS__.invoke('desktop_report_smoke_probe', {
                result: {
                  isDesktop: Boolean(bridge && bridge.isDesktop),
                  shell: bridge ? bridge.shell : null,
                  apiBaseUrl: bridge ? bridge.apiBaseUrl : null,
                  systemRamGb: bridge ? bridge.systemRamGb : null,
                  healthStatus: healthRes.status,
                  healthBody: healthJson,
                  title: document.title,
                  accelManaged: Boolean(accel && accel.managed),
                }
              });
            } catch (err) {
              try {
                await window.__TAURI_INTERNALS__.invoke('desktop_report_smoke_probe', {
                  result: { error: String(err && err.message ? err.message : err) }
                });
              } catch (_e2) {}
            }
          })();
        "#;

        let _win = create_main_window(
            &app,
            &state,
            &runtime,
            "/login",
            false,
            Some(probe_js.to_string()),
        )?;

        let mut probe = tokio::time::timeout(Duration::from_secs(25), rx)
            .await
            .map_err(|_| "Timed out waiting for WebView2 smoke probe response.".to_string())?
            .map_err(|_| "Smoke probe channel dropped.".to_string())?;

        if let Some(err) = probe.get("error").and_then(|v| v.as_str()) {
            return Err(format!("WebView2 smoke probe error: {err}"));
        }
        if !probe.get("isDesktop").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err("window.voxmindDesktop bridge missing in Tauri WebView2".into());
        }
        if probe.get("systemRamGb").and_then(|v| v.as_f64()).unwrap_or(0.0) <= 0.0 {
            return Err(format!("Invalid systemRamGb: {probe}"));
        }
        if probe.get("apiBaseUrl").and_then(|v| v.as_str()) != Some(runtime.api_origin.as_str()) {
            return Err(format!(
                "Expected apiBaseUrl={}, got {:?}",
                runtime.api_origin,
                probe.get("apiBaseUrl")
            ));
        }
        if probe.get("healthStatus").and_then(|v| v.as_u64()) != Some(200)
            || probe.pointer("/healthBody/status").and_then(|v| v.as_str()) != Some("ok")
        {
            return Err(format!("Unexpected health check result: {probe}"));
        }

        if cli.verify_ollama {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .no_proxy()
                .build()
                .map_err(|e| format!("HTTP client error: {e}"))?;
            let resp = client
                .get(format!("{}/api/tags", runtime.ollama_origin))
                .send()
                .await
                .map_err(|e| format!("Bundled Ollama probe failed: {e}"))?;
            let status = resp.status().as_u16();
            if status != 200 {
                return Err(format!("Bundled Ollama health check failed with status {status}"));
            }
            if let Some(obj) = probe.as_object_mut() {
                obj.insert("ollamaStatus".into(), json!(status));
                obj.insert("ollamaOrigin".into(), json!(runtime.ollama_origin));
                obj.insert("ollamaBundled".into(), json!(runtime.ollama_bundled));
            }
        }

        if cli.verify_updater {
            let st = state.updater.check_for_updates(false).await;
            if let Some(obj) = probe.as_object_mut() {
                obj.insert("updaterState".into(), serde_json::to_value(st).unwrap_or(Value::Null));
            }
        }

        if let Some(ref result_file) = cli.smoke_result_file {
            let p = PathBuf::from(result_file);
            if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::write(&p, serde_json::to_string_pretty(&probe).unwrap_or_default());
        }

        Ok(probe)
    }
    .await;

    state.manager.stop_all();
    if let Some(tmp) = smoke_temp_dir {
        let _ = fs::remove_dir_all(tmp);
    }

    match outcome {
        Ok(probe) => {
            println!("TAURI_SMOKE_TEST_PASSED {}", serde_json::to_string(&probe).unwrap_or_default());
            app.exit(0);
        }
        Err(err) => {
            eprintln!("TAURI_SMOKE_TEST_FAILED {err}");
            app.exit(1);
        }
    }
}

#[cfg(windows)]
fn attach_parent_console_if_smoke(is_smoke: bool) {
    if is_smoke {
        unsafe {
            windows_sys::Win32::System::Console::AttachConsole(
                windows_sys::Win32::System::Console::ATTACH_PARENT_PROCESS,
            );
        }
    }
}

fn main() {
    let cli = parse_cli_flags();
    #[cfg(windows)]
    attach_parent_console_if_smoke(cli.smoke_test);

    let smoke_temp_dir = if cli.smoke_test && cli.data_dir.is_none() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("voxmind-tauri-smoke-{}-{ts}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        Some(dir)
    } else {
        None
    };

    let effective_override = cli
        .data_dir
        .clone()
        .or_else(|| smoke_temp_dir.as_ref().map(|p| p.to_string_lossy().to_string()));
    let effective_data_dir = resolve_data_dir(effective_override.as_deref());
    let desktop_prefs_path = effective_data_dir.join("desktop-prefs.json");
    let initial_prefs = read_desktop_prefs(&desktop_prefs_path);

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let fallback_cwd = std::env::current_dir().unwrap_or_else(|_| exe_dir.clone());
    let is_packaged = exe_dir.join("resources").join("frontend").join("index.html").is_file()
        || exe_dir.join("frontend").join("index.html").is_file();

    let manager = ProcessManager::new(ProcessManagerOptions {
        exe_dir,
        fallback_cwd,
        data_dir_override: effective_override,
        desktop_prefs_path: Some(desktop_prefs_path.clone()),
        igpu_acceleration: initial_prefs
            .get("igpuAcceleration")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        igpu_fallback_active: initial_prefs
            .get("igpuFallbackActive")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        igpu_fallback_reason: initial_prefs
            .get("igpuFallbackReason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        prefer_cuda_runner: initial_prefs
            .get("preferCudaRunner")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        cuda_fallback_active: initial_prefs
            .get("cudaFallbackActive")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        cuda_fallback_reason: initial_prefs
            .get("cudaFallbackReason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        tier: cli.tier.clone(),
        cpu: cli.cpu,
        smoke_test: cli.smoke_test,
        verify_ollama: cli.verify_ollama,
    });

    let updater = Arc::new(AutoUpdateController::new(
        is_packaged,
        env!("CARGO_PKG_VERSION").to_string(),
        cli.update_feed_url.clone(),
        Some(desktop_prefs_path.clone()),
        effective_data_dir,
    ));

    let state = Arc::new(AppState {
        manager: Arc::clone(&manager),
        updater: Arc::clone(&updater),
        desktop_prefs_path: desktop_prefs_path.clone(),
        smoke_tx: Mutex::new(None),
        recorded_downloads: Mutex::new(HashSet::new()),
    });

    let state_for_setup = Arc::clone(&state);
    let state_for_exit = Arc::clone(&state);
    let cli_for_setup = cli.clone();

    let mut builder = tauri::Builder::default().manage(state);

    if !cli.smoke_test {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }));
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            desktop_set_theme,
            desktop_write_clipboard,
            desktop_open_external,
            desktop_open_data_folder,
            desktop_open_logs_folder,
            desktop_open_file,
            desktop_show_in_folder,
            desktop_get_download_prefs,
            desktop_set_ask_download_location,
            desktop_get_ollama_accel_state,
            desktop_set_igpu_acceleration,
            desktop_set_cuda_runner_enabled,
            desktop_download_cuda_runner,
            desktop_cancel_cuda_runner_download,
            desktop_remove_cuda_runner,
            desktop_get_update_state,
            desktop_check_for_updates,
            desktop_set_auto_check_updates,
            desktop_download_update,
            desktop_install_update,
            desktop_window_minimize,
            desktop_window_toggle_maximize,
            desktop_window_close,
            desktop_window_is_maximized,
            desktop_window_start_dragging,
            desktop_quit,
            desktop_report_smoke_probe,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();

            let h_cuda = handle.clone();
            state_for_setup
                .manager
                .set_cuda_progress_callback(Arc::new(move |st| {
                    if let Ok(val) = serde_json::to_value(st) {
                        dispatch_to_main(&h_cuda, "desktop:cudaRunnerProgress", &val);
                    }
                }));

            let h_upd = handle.clone();
            state_for_setup
                .updater
                .set_status_callback(Arc::new(move |st| {
                    if let Ok(val) = serde_json::to_value(st) {
                        dispatch_to_main(&h_upd, "desktop:updateStatus", &val);
                    }
                }));

            if !cli_for_setup.smoke_test {
                create_splash_window(&handle, &state_for_setup.desktop_prefs_path, &state_for_setup);
                setup_tray(&handle, Arc::clone(&state_for_setup));
            }

            let h_boot = handle.clone();
            let st_boot = Arc::clone(&state_for_setup);
            let cli_boot = cli_for_setup.clone();
            let tmp_boot = smoke_temp_dir.clone();

            tauri::async_runtime::spawn(async move {
                let h_prog = h_boot.clone();
                match st_boot
                    .manager
                    .start_all(|msg| send_splash_status(&h_prog, msg, None))
                    .await
                {
                    Ok(runtime) => {
                        if cli_boot.smoke_test {
                            run_smoke_test(h_boot, st_boot, runtime, cli_boot, tmp_boot).await;
                            return;
                        }
                        if let Err(err) = create_main_window(&h_boot, &st_boot, &runtime, "", true, None) {
                            send_splash_status(
                                &h_boot,
                                "VoxMind could not open desktop window.",
                                Some(&err),
                            );
                            return;
                        }
                        if st_boot.updater.is_auto_check_enabled() {
                            let upd = Arc::clone(&st_boot.updater);
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(Duration::from_secs(15)).await;
                                let _ = upd.check_for_updates(true).await;
                            });
                        }
                    }
                    Err(err) => {
                        eprintln!("[VoxMind Desktop Startup Error] {err}");
                        if cli_boot.smoke_test {
                            st_boot.manager.stop_all();
                            if let Some(tmp) = tmp_boot {
                                let _ = fs::remove_dir_all(tmp);
                            }
                            h_boot.exit(1);
                            return;
                        }
                        send_splash_status(
                            &h_boot,
                            "VoxMind could not start local services.",
                            Some(&err),
                        );
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed building VoxMind Tauri desktop shell");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            state_for_exit.manager.stop_all();
        }
    });
}
