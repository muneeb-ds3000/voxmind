'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  Tray,
  ipcMain,
  nativeTheme,
  screen,
  session,
  shell,
} = require('electron');

const {
  readDesktopPrefs,
  resolveNativeThemeSource,
  resolveThemeSplashPalette,
  resolveTitleBarOverlay,
  sanitizeWindowBounds,
  updateDesktopPrefs,
} = require('./desktopPrefs');
const {
  attachDownloadTracking,
  validateOpenFileTarget,
  validateRevealTarget,
} = require('./downloads');
const { isAllowedExternalUrl } = require('./externalUrl');
const { ProcessManager, resolveDataDir } = require('./processManager');
const { resolveAssetPath } = require('./runtimePaths');
const { AutoUpdateController } = require('./updater');

function desktopAssetPath(filename) {
  return resolveAssetPath(filename, {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    desktopRoot: path.resolve(__dirname, '..'),
  });
}

function parseCliFlags(argv) {
  const args = argv.slice(app.isPackaged ? 1 : 2);
  let tier = null;
  let cpu = false;
  let devMode = false;
  let smokeTest = false;
  let verifyOllama = false;
  let verifyUpdater = false;
  let dataDir = null;
  let smokeResultFile = null;
  let updateFeedUrl = process.env.VOXMIND_UPDATE_FEED_URL || null;

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--dev') devMode = true;
    else if (a === '--cpu') cpu = true;
    else if (a === '--smoke-test') smokeTest = true;
    else if (a === '--verify-ollama') verifyOllama = true;
    else if (a === '--verify-updater') verifyUpdater = true;
    else if (a.startsWith('--tier=')) tier = a.slice('--tier='.length).toUpperCase();
    else if (a === '--tier' && args[i + 1]) {
      tier = args[i + 1].toUpperCase();
      i += 1;
    } else if (a.startsWith('--data-dir=')) dataDir = a.slice('--data-dir='.length);
    else if (a === '--data-dir' && args[i + 1]) {
      dataDir = args[i + 1];
      i += 1;
    } else if (a.startsWith('--smoke-result-file=')) {
      smokeResultFile = a.slice('--smoke-result-file='.length);
    } else if (a === '--smoke-result-file' && args[i + 1]) {
      smokeResultFile = args[i + 1];
      i += 1;
    } else if (a.startsWith('--update-feed-url=')) {
      updateFeedUrl = a.slice('--update-feed-url='.length);
    } else if (a === '--update-feed-url' && args[i + 1]) {
      updateFeedUrl = args[i + 1];
      i += 1;
    }
  }

  if (tier && !['A', 'B', 'C', 'D'].includes(tier)) tier = null;
  return {
    tier,
    cpu,
    devMode,
    smokeTest,
    verifyOllama,
    verifyUpdater,
    dataDir,
    smokeResultFile,
    updateFeedUrl,
  };
}

const cli = parseCliFlags(process.argv);

let splashWindow = null;
let mainWindow = null;
let tray = null;
let manager = null;
let updater = null;
let desktopPrefsPath = null;
const recordedDownloads = new Set();

if (!cli.smokeTest) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }
}

function sendSplashStatus(message, error = null) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.send('splash:status', { message, error });
  }
}

function sendUpdateStatus(state) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:updateStatus', state);
  }
}

function sendCudaRunnerProgress(state) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:cudaRunnerProgress', state);
  }
}

function createSplashWindow(palette = resolveThemeSplashPalette('paper', false)) {
  splashWindow = new BrowserWindow({
    width: 460,
    height: 300,
    frame: false,
    transparent: true,
    resizable: false,
    center: true,
    show: !cli.smokeTest,
    icon: desktopAssetPath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'splashPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'), {
    query: {
      card: palette.card,
      border: palette.border,
      ink: palette.ink,
      muted: palette.muted,
      track: palette.track,
      dark: palette.isDark ? '1' : '0',
    },
  });
}

function isLocalOrigin(urlString, allowedOrigins) {
  try {
    const parsed = new URL(urlString);
    return allowedOrigins.some((orig) => parsed.origin === orig);
  } catch {
    return false;
  }
}

function applyNativeWindowTheme(theme) {
  const normalizedSource = resolveNativeThemeSource(theme);
  if (nativeTheme.themeSource !== normalizedSource) {
    nativeTheme.themeSource = normalizedSource;
  }
  const palette = resolveThemeSplashPalette(theme, nativeTheme.shouldUseDarkColors);
  const overlay = resolveTitleBarOverlay(theme, nativeTheme.shouldUseDarkColors);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(palette.bg);
    if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
      try {
        mainWindow.setTitleBarOverlay(overlay);
      } catch {
        /* ignore unsupported platform/window overlay error */
      }
    }
  }
  return { palette, overlay };
}

function createMainWindow({ uiOrigin, apiOrigin, showWindow = true }) {
  const systemRamGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const prefs = desktopPrefsPath ? readDesktopPrefs(desktopPrefsPath) : {};
  const nativeSource = resolveNativeThemeSource(prefs.theme);
  if (nativeTheme.themeSource !== nativeSource) {
    nativeTheme.themeSource = nativeSource;
  }
  const palette = resolveThemeSplashPalette(prefs.theme, nativeTheme.shouldUseDarkColors);
  const titleBarOverlay = resolveTitleBarOverlay(prefs.theme, nativeTheme.shouldUseDarkColors);
  const savedBounds =
    showWindow && desktopPrefsPath
      ? sanitizeWindowBounds(prefs.windowBounds, screen.getAllDisplays())
      : null;

  mainWindow = new BrowserWindow({
    width: savedBounds?.width ?? 1280,
    height: savedBounds?.height ?? 800,
    ...(savedBounds?.x !== undefined && savedBounds?.y !== undefined
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    minWidth: 960,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: palette.bg,
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay,
        }
      : {}),
    title: 'VoxMind',
    icon: desktopAssetPath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        `--voxmind-api-url=${apiOrigin}`,
        `--voxmind-version=${app.getVersion()}`,
        `--voxmind-ram-gb=${systemRamGb}`,
      ],
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocalOrigin(url, [uiOrigin, apiOrigin])) {
      return { action: 'allow' };
    }
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url.trim());
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const template = [];
    if (params.isEditable) {
      template.push(
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { role: 'selectAll' },
      );
    } else if (params.selectionText && params.selectionText.trim()) {
      template.push({ role: 'copy' }, { type: 'separator' }, { role: 'selectAll' });
    }
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: mainWindow });
    }
  });

  if (showWindow && desktopPrefsPath) {
    let boundsSaveTimer = null;
    const persistBounds = () => {
      if (!mainWindow || mainWindow.isDestroyed() || !desktopPrefsPath) return;
      const isMaximized = mainWindow.isMaximized();
      const rect = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
      updateDesktopPrefs(desktopPrefsPath, {
        windowBounds: {
          width: rect.width,
          height: rect.height,
          x: rect.x,
          y: rect.y,
          isMaximized,
        },
      });
    };
    const scheduleSaveBounds = () => {
      if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
      boundsSaveTimer = setTimeout(persistBounds, 250);
    };
    mainWindow.on('resize', scheduleSaveBounds);
    mainWindow.on('move', scheduleSaveBounds);
    mainWindow.on('maximize', scheduleSaveBounds);
    mainWindow.on('unmaximize', scheduleSaveBounds);
    mainWindow.on('close', () => {
      if (boundsSaveTimer) {
        clearTimeout(boundsSaveTimer);
        boundsSaveTimer = null;
      }
      persistBounds();
    });
  }

  if (showWindow) {
    mainWindow.once('ready-to-show', () => {
      if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.close();
        splashWindow = null;
      }
      if (!savedBounds || savedBounds.isMaximized) {
        mainWindow.maximize();
      }
      mainWindow.show();
      mainWindow.focus();
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

function setupTray() {
  const trayIcon = desktopAssetPath('tray.png');
  if (!fs.existsSync(trayIcon)) return;

  tray = new Tray(trayIcon);
  tray.setToolTip('VoxMind — Local AI Studio');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open VoxMind',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Check for Updates…',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        if (updater) {
          void updater.checkForUpdates({ silent: false });
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Open Data Folder',
      click: () => {
        if (manager) void shell.openPath(manager.dataDir);
      },
    },
    {
      label: 'Open Logs',
      click: () => {
        if (manager) void shell.openPath(manager.logsDir);
      },
    },
    { type: 'separator' },
    {
      label: 'Quit VoxMind',
      click: () => app.quit(),
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function registerIpc() {
  ipcMain.handle('desktop:openExternal', async (_event, url) => {
    if (isAllowedExternalUrl(url)) {
      await shell.openExternal(url.trim());
    }
  });
  ipcMain.handle('desktop:openDataFolder', async () => {
    if (manager) await shell.openPath(manager.dataDir);
  });
  ipcMain.handle('desktop:openLogsFolder', async () => {
    if (manager) await shell.openPath(manager.logsDir);
  });
  ipcMain.handle('desktop:getUpdateState', () => (updater ? updater.getState() : null));
  ipcMain.handle('desktop:checkForUpdates', () =>
    updater ? updater.checkForUpdates({ silent: false }) : null,
  );
  ipcMain.handle('desktop:setAutoCheckUpdates', (_event, enabled) =>
    updater ? updater.setAutoCheckEnabled(Boolean(enabled)) : null,
  );
  ipcMain.handle('desktop:setTheme', (_event, theme) => {
    const nextTheme = String(theme || 'paper');
    if (desktopPrefsPath) {
      updateDesktopPrefs(desktopPrefsPath, { theme: nextTheme });
    }
    applyNativeWindowTheme(nextTheme);
    return true;
  });
  ipcMain.handle('desktop:writeClipboard', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return false;
    const data = {};
    if (typeof payload.text === 'string') data.text = payload.text;
    if (typeof payload.html === 'string') data.html = payload.html;
    if (typeof payload.rtf === 'string') data.rtf = payload.rtf;
    if (Object.keys(data).length === 0) return false;
    clipboard.write(data);
    return true;
  });
  ipcMain.handle('desktop:openFile', async (_event, filePath) => {
    const check = validateOpenFileTarget(filePath, recordedDownloads);
    if (!check.ok) return { ok: false, error: check.error };
    const err = await shell.openPath(check.resolvedPath);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('desktop:showInFolder', async (_event, filePath) => {
    const check = validateRevealTarget(filePath);
    if (!check.ok) return { ok: false, error: check.error };
    if (check.isFile) {
      shell.showItemInFolder(check.resolvedPath);
      return { ok: true };
    }
    const err = await shell.openPath(check.resolvedPath);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('desktop:downloadUpdate', () =>
    updater ? updater.downloadUpdate() : null,
  );
  ipcMain.handle('desktop:installUpdate', () =>
    updater ? updater.installUpdate() : false,
  );
  ipcMain.handle('desktop:getOllamaAccelState', () =>
    manager ? manager.getOllamaAccelState() : null,
  );
  ipcMain.handle('desktop:setIgpuAcceleration', async (_event, enabled) =>
    manager ? manager.setIgpuAcceleration(Boolean(enabled)) : null,
  );
  ipcMain.handle('desktop:setCudaRunnerEnabled', async (_event, enabled) =>
    manager ? manager.setCudaRunnerEnabled(Boolean(enabled)) : null,
  );
  ipcMain.handle('desktop:downloadCudaRunner', async (_event, opts) =>
    manager ? manager.startCudaRunnerDownload(opts || {}) : null,
  );
  ipcMain.handle('desktop:cancelCudaRunnerDownload', () =>
    manager ? manager.cancelCudaRunnerDownload() : false,
  );
  ipcMain.handle('desktop:removeCudaRunner', async () =>
    manager ? manager.removeCudaRunner() : null,
  );
  ipcMain.on('desktop:quit', () => {
    app.quit();
  });
}

function shutdownServices() {
  if (updater) {
    updater.dispose();
  }
  if (manager) {
    manager.stopAll();
  }
}

app.on('before-quit', shutdownServices);
app.on('will-quit', shutdownServices);
process.on('SIGINT', () => {
  shutdownServices();
  process.exit(0);
});
process.on('SIGTERM', () => {
  shutdownServices();
  process.exit(0);
});

app.on('window-all-closed', () => {
  app.quit();
});

async function runSmokeTest(runtime) {
  const win = createMainWindow({
    uiOrigin: runtime.uiOrigin,
    apiOrigin: runtime.apiOrigin,
    showWindow: false,
  });

  await win.loadURL(`${runtime.uiOrigin}/login`);
  const probe = await win.webContents.executeJavaScript(`
    (async () => {
      const bridge = window.voxmindDesktop;
      const healthRes = await fetch(bridge.apiBaseUrl + '/health');
      const healthJson = await healthRes.json();
      return {
        isDesktop: Boolean(bridge && bridge.isDesktop),
        apiBaseUrl: bridge ? bridge.apiBaseUrl : null,
        systemRamGb: bridge ? bridge.systemRamGb : null,
        healthStatus: healthRes.status,
        healthBody: healthJson,
        title: document.title,
      };
    })();
  `);

  if (!probe.isDesktop) {
    throw new Error('window.voxmindDesktop bridge missing in Electron renderer');
  }
  if (typeof probe.systemRamGb !== 'number' || probe.systemRamGb <= 0) {
    throw new Error(`window.voxmindDesktop.systemRamGb missing or invalid: ${probe.systemRamGb}`);
  }
  if (probe.apiBaseUrl !== runtime.apiOrigin) {
    throw new Error(`Expected apiBaseUrl=${runtime.apiOrigin}, got ${probe.apiBaseUrl}`);
  }
  if (probe.healthStatus !== 200 || probe.healthBody?.status !== 'ok') {
    throw new Error(`Unexpected health check result: ${JSON.stringify(probe)}`);
  }

  if (cli.verifyOllama) {
    const ollamaRes = await fetch(`${runtime.ollamaOrigin}/api/tags`);
    if (ollamaRes.status !== 200) {
      throw new Error(`Bundled Ollama health check failed with status ${ollamaRes.status}`);
    }
    probe.ollamaStatus = ollamaRes.status;
    probe.ollamaOrigin = runtime.ollamaOrigin;
    probe.ollamaBundled = Boolean(runtime.ollamaBundled);
  }

  if (cli.verifyUpdater && updater) {
    const updaterState = await updater.checkForUpdates({ silent: false });
    const rendererState = await win.webContents.executeJavaScript(`
      window.voxmindDesktop.updater.getState()
    `);
    if (!rendererState || rendererState.status !== updaterState.status) {
      throw new Error(
        `Renderer updater state mismatch: expected=${updaterState.status}, got=${JSON.stringify(rendererState)}`,
      );
    }
    probe.updaterState = rendererState;
  }

  if (cli.smokeResultFile) {
    fs.mkdirSync(path.dirname(cli.smokeResultFile), { recursive: true });
    fs.writeFileSync(cli.smokeResultFile, JSON.stringify(probe, null, 2), 'utf8');
  }
  console.log('ELECTRON_SMOKE_TEST_PASSED', JSON.stringify(probe));
}

app.whenReady().then(async () => {
  let smokeDir = null;
  if (cli.smokeTest && !cli.dataDir) {
    smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-smoke-'));
  }

  const effectiveDataDir = resolveDataDir(cli.dataDir || smokeDir);
  desktopPrefsPath = path.join(effectiveDataDir, 'desktop-prefs.json');
  updater = new AutoUpdateController({
    isPackaged: app.isPackaged,
    currentVersion: app.getVersion(),
    feedUrl: cli.updateFeedUrl,
    prefsPath: desktopPrefsPath,
    onStatus: sendUpdateStatus,
    onBeforeQuitForUpdate: shutdownServices,
  });
  registerIpc();

  const initialPrefs = readDesktopPrefs(desktopPrefsPath);
  const initialSource = resolveNativeThemeSource(initialPrefs.theme);
  if (nativeTheme.themeSource !== initialSource) {
    nativeTheme.themeSource = initialSource;
  }
  nativeTheme.on('updated', () => {
    if (!desktopPrefsPath || !mainWindow || mainWindow.isDestroyed()) return;
    const currentPrefs = readDesktopPrefs(desktopPrefsPath);
    if ((currentPrefs.theme || 'paper') === 'system') {
      applyNativeWindowTheme('system');
    }
  });
  if (!cli.smokeTest) {
    attachDownloadTracking(session.defaultSession, () => mainWindow, recordedDownloads);
    const splashPalette = resolveThemeSplashPalette(
      initialPrefs.theme,
      nativeTheme.shouldUseDarkColors,
    );
    createSplashWindow(splashPalette);
    setupTray();
  }

  const repoRoot = path.resolve(__dirname, '..', '..');
  manager = new ProcessManager({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot,
    dataDir: cli.dataDir || smokeDir,
    desktopPrefsPath,
    igpuAcceleration: initialPrefs.igpuAcceleration !== false,
    igpuFallbackActive: Boolean(initialPrefs.igpuFallbackActive),
    igpuFallbackReason: initialPrefs.igpuFallbackReason || null,
    preferCudaRunner: initialPrefs.preferCudaRunner !== false,
    cudaFallbackActive: Boolean(initialPrefs.cudaFallbackActive),
    cudaFallbackReason: initialPrefs.cudaFallbackReason || null,
    onCudaRunnerProgress: sendCudaRunnerProgress,
    tier: cli.tier,
    cpu: cli.cpu,
    devMode: cli.devMode,
    smokeTest: cli.smokeTest,
    verifyOllama: cli.verifyOllama,
  });

  try {
    const runtime = await manager.startAll({
      onProgress: (msg) => sendSplashStatus(msg),
    });

    if (cli.smokeTest) {
      await runSmokeTest(runtime);
      shutdownServices();
      if (smokeDir) {
        fs.rmSync(smokeDir, { recursive: true, force: true });
      }
      app.exit(0);
      return;
    }

    const win = createMainWindow({
      uiOrigin: runtime.uiOrigin,
      apiOrigin: runtime.apiOrigin,
      showWindow: true,
    });
    await win.loadURL(runtime.uiOrigin);
    updater.scheduleInitialCheck();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[VoxMind Desktop Startup Error]', msg);
    if (cli.smokeTest) {
      shutdownServices();
      if (smokeDir) {
        fs.rmSync(smokeDir, { recursive: true, force: true });
      }
      app.exit(1);
      return;
    }
    sendSplashStatus('VoxMind could not start local services.', msg);
  }
});
