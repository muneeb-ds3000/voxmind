fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_set_theme",
            "desktop_write_clipboard",
            "desktop_open_external",
            "desktop_open_data_folder",
            "desktop_open_logs_folder",
            "desktop_open_file",
            "desktop_show_in_folder",
            "desktop_get_download_prefs",
            "desktop_set_ask_download_location",
            "desktop_get_ollama_accel_state",
            "desktop_set_igpu_acceleration",
            "desktop_set_cuda_runner_enabled",
            "desktop_download_cuda_runner",
            "desktop_cancel_cuda_runner_download",
            "desktop_remove_cuda_runner",
            "desktop_get_update_state",
            "desktop_check_for_updates",
            "desktop_set_auto_check_updates",
            "desktop_download_update",
            "desktop_install_update",
            "desktop_window_minimize",
            "desktop_window_toggle_maximize",
            "desktop_window_close",
            "desktop_window_is_maximized",
            "desktop_window_start_dragging",
            "desktop_quit",
            "desktop_report_smoke_probe",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
