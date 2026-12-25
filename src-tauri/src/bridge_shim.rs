/// Generates the synchronous `initialization_script` injected into WebView2 before any page
/// scripts execute, providing 100% API parity with Electron's `preload.js` (`window.voxmindDesktop`).
pub fn build_bridge_init_script(
    api_base_url: &str,
    version: &str,
    system_ram_gb: Option<f64>,
) -> String {
    let api_json = serde_json::to_string(api_base_url).unwrap_or_else(|_| "\"http://127.0.0.1:8000\"".into());
    let ver_json = serde_json::to_string(version).unwrap_or_else(|_| "\"1.0.0\"".into());
    let ram_json = match system_ram_gb {
        Some(gb) if gb.is_finite() && gb > 0.0 => format!("{gb}"),
        _ => "null".into(),
    };

    format!(
        r#"(function () {{
  if (window.voxmindDesktop && window.voxmindDesktop.isDesktop) return;

  var listeners = Object.create(null);
  function addListener(channel, cb) {{
    if (typeof cb !== 'function') return function () {{}};
    if (!listeners[channel]) listeners[channel] = [];
    listeners[channel].push(cb);
    return function () {{
      var arr = listeners[channel];
      if (!arr) return;
      var idx = arr.indexOf(cb);
      if (idx !== -1) arr.splice(idx, 1);
    }};
  }}

  Object.defineProperty(window, '__voxmindDispatch', {{
    value: function (channel, payload) {{
      var arr = listeners[channel];
      if (!arr || arr.length === 0) return;
      var copy = arr.slice();
      for (var i = 0; i < copy.length; i++) {{
        try {{
          copy[i](payload);
        }} catch (_e) {{}}
      }}
    }},
    configurable: false,
    writable: false,
    enumerable: false,
  }});

  function invoke(cmd, args) {{
    var internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') {{
      return Promise.reject(new Error('Tauri IPC bridge unavailable'));
    }}
    return internals.invoke(cmd, args || {{}});
  }}

  var bridge = Object.freeze({{
    isDesktop: true,
    shell: 'tauri',
    apiBaseUrl: {api_json},
    version: {ver_json},
    platform: 'win32',
    systemRamGb: {ram_json},
    setTheme: function (theme) {{
      return invoke('desktop_set_theme', {{ theme: String(theme || 'paper') }});
    }},
    writeClipboard: function (payload) {{
      return invoke('desktop_write_clipboard', {{ payload: payload || {{}} }});
    }},
    openExternal: function (url) {{
      return invoke('desktop_open_external', {{ url: String(url || '') }});
    }},
    openDataFolder: function () {{
      return invoke('desktop_open_data_folder');
    }},
    openLogsFolder: function () {{
      return invoke('desktop_open_logs_folder');
    }},
    openFile: function (filePath) {{
      return invoke('desktop_open_file', {{ filePath: String(filePath || '') }});
    }},
    showInFolder: function (filePath) {{
      return invoke('desktop_show_in_folder', {{ filePath: String(filePath || '') }});
    }},
    getDownloadPrefs: function () {{
      return invoke('desktop_get_download_prefs');
    }},
    setAskDownloadLocation: function (enabled) {{
      return invoke('desktop_set_ask_download_location', {{ enabled: Boolean(enabled) }});
    }},
    getOllamaAccelState: function () {{
      return invoke('desktop_get_ollama_accel_state');
    }},
    setIgpuAcceleration: function (enabled) {{
      return invoke('desktop_set_igpu_acceleration', {{ enabled: Boolean(enabled) }});
    }},
    setCudaRunnerEnabled: function (enabled) {{
      return invoke('desktop_set_cuda_runner_enabled', {{ enabled: Boolean(enabled) }});
    }},
    downloadCudaRunner: function (opts) {{
      var backend = (opts && opts.backend) ? String(opts.backend) : 'cuda_v13';
      return invoke('desktop_download_cuda_runner', {{ backend: backend }});
    }},
    cancelCudaRunnerDownload: function () {{
      return invoke('desktop_cancel_cuda_runner_download');
    }},
    removeCudaRunner: function () {{
      return invoke('desktop_remove_cuda_runner');
    }},
    onCudaRunnerProgress: function (cb) {{
      return addListener('desktop:cudaRunnerProgress', cb);
    }},
    onDownloadComplete: function (cb) {{
      return addListener('desktop:downloadComplete', cb);
    }},
    windowControls: Object.freeze({{
      minimize: function () {{ return invoke('desktop_window_minimize'); }},
      toggleMaximize: function () {{ return invoke('desktop_window_toggle_maximize'); }},
      close: function () {{ return invoke('desktop_window_close'); }},
      isMaximized: function () {{ return invoke('desktop_window_is_maximized'); }},
      startDragging: function () {{ return invoke('desktop_window_start_dragging'); }},
      onMaximizedChange: function (cb) {{
        return addListener('desktop:windowMaximized', cb);
      }},
    }}),
    updater: Object.freeze({{
      getState: function () {{ return invoke('desktop_get_update_state'); }},
      checkForUpdates: function () {{ return invoke('desktop_check_for_updates'); }},
      setAutoCheckEnabled: function (enabled) {{
        return invoke('desktop_set_auto_check_updates', {{ enabled: Boolean(enabled) }});
      }},
      downloadUpdate: function () {{ return invoke('desktop_download_update'); }},
      installUpdate: function () {{ return invoke('desktop_install_update'); }},
      onStatus: function (cb) {{
        return addListener('desktop:updateStatus', cb);
      }},
    }}),
  }});

  Object.defineProperty(window, 'voxmindDesktop', {{
    value: bridge,
    configurable: false,
    writable: false,
    enumerable: true,
  }});
}})();"#
    )
}
