'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const { findFreePort, isPortFree } = require('../src/ports');
const { startStaticServer } = require('../src/staticServer');
const {
  resolveRuntimePaths,
  syncStandaloneAssets,
  resolveAssetPath,
} = require('../src/runtimePaths');
const { ProcessManager, resolveDataDir, buildBackendEnv, buildOllamaEnv } = require('../src/processManager');
const {
  AutoUpdateController,
  normalizeReleaseNotes,
  sanitizeUpdateError,
} = require('../src/updater');
const {
  DESKTOP_TITLEBAR_HEIGHT,
  readDesktopPrefs,
  resolveNativeThemeSource,
  resolveThemeSplashPalette,
  resolveTitleBarOverlay,
  sanitizeWindowBounds,
  updateDesktopPrefs,
} = require('../src/desktopPrefs');
const {
  attachDownloadTracking,
  validateOpenFileTarget,
  validateRevealTarget,
} = require('../src/downloads');

describe('ports helper', () => {
  it('reuses a free preferred port and falls back when preferred port is occupied', async () => {
    const srv = net.createServer();
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const occupiedPort = srv.address().port;

    try {
      assert.equal(await isPortFree(occupiedPort, '127.0.0.1'), false);
      const fallback = await findFreePort(occupiedPort, '127.0.0.1');
      assert.notEqual(fallback, occupiedPort);
      assert.ok(fallback > 0);
      assert.equal(await isPortFree(fallback, '127.0.0.1'), true);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });
});

describe('runtimePaths', () => {
  it('resolves repo and packaged resource directories deterministically', () => {
    const repo = path.resolve(__dirname, '..', '..');
    const repoPaths = resolveRuntimePaths({ isPackaged: false, repoRoot: repo });
    assert.equal(repoPaths.mode, 'repo');
    assert.equal(
      repoPaths.backendRunner,
      path.join(repo, 'backend', 'run_desktop_backend.py'),
    );
    assert.equal(
      repoPaths.frontendServer,
      path.join(repo, 'frontend', '.next', 'standalone', 'server.js'),
    );
    assert.equal(repoPaths.frontendOutDir, path.join(repo, 'frontend', 'out'));

    const tmpRes = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-res-'));
    try {
      const pyExe = path.join(
        tmpRes,
        'python',
        process.platform === 'win32' ? 'python.exe' : 'bin/python3',
      );
      const ollamaExe = path.join(
        tmpRes,
        'ollama',
        process.platform === 'win32' ? 'ollama.exe' : 'ollama',
      );
      fs.mkdirSync(path.dirname(pyExe), { recursive: true });
      fs.mkdirSync(path.dirname(ollamaExe), { recursive: true });
      fs.writeFileSync(pyExe, 'stub');
      fs.writeFileSync(ollamaExe, 'stub');

      const pkgPaths = resolveRuntimePaths({
        isPackaged: true,
        resourcesPath: tmpRes,
      });
      assert.equal(pkgPaths.mode, 'packaged');
      assert.equal(pkgPaths.backendPython, pyExe);
      assert.equal(pkgPaths.ollamaBin, ollamaExe);
      assert.equal(pkgPaths.ollamaBundled, true);
    } finally {
      fs.rmSync(tmpRes, { recursive: true, force: true });
    }
  });

  it('syncStandaloneAssets copies .next/static and public into .next/standalone', () => {
    const fakeFrontend = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-fe-'));
    try {
      fs.mkdirSync(path.join(fakeFrontend, '.next', 'standalone'), { recursive: true });
      fs.writeFileSync(path.join(fakeFrontend, '.next', 'standalone', 'server.js'), '// server');
      fs.mkdirSync(path.join(fakeFrontend, '.next', 'static', 'chunks'), { recursive: true });
      fs.writeFileSync(path.join(fakeFrontend, '.next', 'static', 'chunks', 'app.js'), 'ok');
      fs.mkdirSync(path.join(fakeFrontend, 'public'), { recursive: true });
      fs.writeFileSync(path.join(fakeFrontend, 'public', 'logo.png'), 'png');

      const synced = syncStandaloneAssets(fakeFrontend);
      assert.ok(fs.existsSync(fakeFrontend));
      assert.equal(synced, true);
      assert.ok(
        fs.existsSync(
          path.join(fakeFrontend, '.next', 'standalone', '.next', 'static', 'chunks', 'app.js'),
        ),
      );
      assert.ok(
        fs.existsSync(path.join(fakeFrontend, '.next', 'standalone', 'public', 'logo.png')),
      );
    } finally {
      fs.rmSync(fakeFrontend, { recursive: true, force: true });
    }
  });

  it('resolveAssetPath prefers app.asar.unpacked assets when packaged', () => {
    const tmpRes = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-assets-'));
    try {
      const unpackedTray = path.join(tmpRes, 'app.asar.unpacked', 'assets', 'tray.png');
      fs.mkdirSync(path.dirname(unpackedTray), { recursive: true });
      fs.writeFileSync(unpackedTray, 'png');

      assert.equal(
        resolveAssetPath('tray.png', {
          isPackaged: true,
          resourcesPath: tmpRes,
          desktopRoot: 'C:\\repo\\desktop',
        }),
        unpackedTray,
      );
      assert.equal(
        resolveAssetPath('tray.png', {
          isPackaged: false,
          resourcesPath: tmpRes,
          desktopRoot: 'C:\\repo\\desktop',
        }),
        path.join('C:\\repo\\desktop', 'assets', 'tray.png'),
      );
    } finally {
      fs.rmSync(tmpRes, { recursive: true, force: true });
    }
  });
  it('staticServer serves clean HTML routes, immutable assets, legacy file redirects, and blocks path traversal', async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-static-'));
    try {
      fs.writeFileSync(path.join(tmpOut, 'index.html'), '<html>root</html>');
      fs.writeFileSync(path.join(tmpOut, 'login.html'), '<html>login</html>');
      fs.mkdirSync(path.join(tmpOut, 'app', 'files'), { recursive: true });
      fs.writeFileSync(path.join(tmpOut, 'app', 'files', 'view.html'), '<html>viewer</html>');
      fs.mkdirSync(path.join(tmpOut, '_next', 'static', 'chunks'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpOut, '_next', 'static', 'chunks', 'main.js'),
        'console.log(1);',
      );
      fs.writeFileSync(path.join(tmpOut, '404.html'), '<html>missing</html>');

      const srv = await startStaticServer({ rootDir: tmpOut, host: '127.0.0.1', port: 0 });
      try {
        const loginRes = await fetch(`${srv.origin}/login`);
        assert.equal(loginRes.status, 200);
        assert.equal(await loginRes.text(), '<html>login</html>');

        const viewRes = await fetch(`${srv.origin}/app/files/view?id=42`);
        assert.equal(viewRes.status, 200);
        assert.equal(await viewRes.text(), '<html>viewer</html>');

        const legacyRes = await fetch(`${srv.origin}/app/files/42`, { redirect: 'manual' });
        assert.equal(legacyRes.status, 302);
        assert.equal(legacyRes.headers.get('location'), '/app/files/view?id=42');

        const chunkRes = await fetch(`${srv.origin}/_next/static/chunks/main.js`);
        assert.equal(chunkRes.status, 200);
        assert.match(chunkRes.headers.get('cache-control') || '', /immutable/);

        const travRes = await fetch(`${srv.origin}/..%2f..%2fpackage.json`);
        assert.equal(travRes.status, 404);
      } finally {
        await srv.close();
      }
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});

describe('ProcessManager', () => {
  it('resolves isolated data dirs and stops spawned child processes cleanly', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-pm-'));
    try {
      assert.equal(resolveDataDir(dataDir), path.resolve(dataDir));
      const pm = new ProcessManager({ dataDir });
      const entry = pm._spawnLogged({
        name: 'dummy',
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        cwd: dataDir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(entry.exited, false);
      assert.ok(entry.child.pid > 0);

      pm.stopAll();
      await new Promise((r) => setTimeout(r, 350));
      assert.equal(entry.exited, true);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('buildBackendEnv isolates packaged Python, exposes bundled Ollama, and sets KV flag', () => {
    const baseEnv = {
      Path: 'C:\\Windows\\System32',
      PYTHONHOME: 'C:\\BadPython',
      PYTHONPATH: 'C:\\BadPython\\Lib',
      VIRTUAL_ENV: 'C:\\BadVenv',
    };
    const ollamaBin = path.join('C:', 'VoxMind', 'resources', 'ollama', 'ollama.exe');
    const env = buildBackendEnv(baseEnv, {
      mode: 'packaged',
      ollamaBin,
      ollamaKvQuantized: true,
    });

    assert.equal(env.PYTHONUNBUFFERED, '1');
    assert.equal(env.PYTHONUTF8, '1');
    assert.equal(env.PYTHONNOUSERSITE, '1');
    assert.equal(env.PYTHONHOME, undefined);
    assert.equal(env.PYTHONPATH, undefined);
    assert.equal(env.VIRTUAL_ENV, undefined);
    assert.equal(env.VOXMIND_OLLAMA_BIN, ollamaBin);
    assert.equal(env.VOXMIND_OLLAMA_KV_QUANTIZED, '1');
    assert.ok(env.Path.startsWith(path.dirname(ollamaBin) + path.delimiter));
    assert.equal(env.PATH, undefined);

    const externalEnv = buildBackendEnv(baseEnv, {
      mode: 'packaged',
      ollamaBin,
      ollamaKvQuantized: false,
    });
    assert.equal(externalEnv.VOXMIND_OLLAMA_KV_QUANTIZED, '0');
  });

  it('buildOllamaEnv configures OLLAMA_MODELS, Flash Attention, Q8 KV cache, and Vulkan fallback', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-ol-env-'));
    try {
      const dataDir = path.join(tmpRoot, 'data');
      const ollamaDir = path.join(tmpRoot, 'ollama');
      const ollamaBin = path.join(ollamaDir, 'ollama.exe');
      fs.mkdirSync(path.join(ollamaDir, 'lib', 'ollama', 'vulkan'), { recursive: true });
      fs.writeFileSync(ollamaBin, 'stub');

      const vulkanEnv = buildOllamaEnv({}, {
        ollamaHost: '127.0.0.1:11500',
        ollamaBundled: true,
        ollamaBin,
        dataDir,
      });
      assert.equal(vulkanEnv.OLLAMA_HOST, '127.0.0.1:11500');
      assert.equal(vulkanEnv.OLLAMA_MODELS, path.join(dataDir, 'ollama-models'));
      assert.equal(vulkanEnv.OLLAMA_FLASH_ATTENTION, '1');
      assert.equal(vulkanEnv.OLLAMA_KV_CACHE_TYPE, 'q8_0');
      assert.equal(vulkanEnv.OLLAMA_VULKAN, '1');
      assert.equal(vulkanEnv.OLLAMA_IGPU_ENABLE, '1');
      assert.equal(vulkanEnv.LLAMA_ARG_CACHE_RAM, '0');
      assert.equal(vulkanEnv.OLLAMA_MAX_LOADED_MODELS, '1');
      assert.equal(vulkanEnv.OLLAMA_NO_CLOUD, '1');
      assert.ok(fs.existsSync(vulkanEnv.OLLAMA_MODELS));

      const vulkanDisabledEnv = buildOllamaEnv({}, {
        ollamaHost: '127.0.0.1:11503',
        ollamaBundled: true,
        ollamaBin,
        dataDir,
        igpuAcceleration: false,
      });
      assert.equal(vulkanDisabledEnv.OLLAMA_VULKAN, '1');
      assert.equal(vulkanDisabledEnv.OLLAMA_IGPU_ENABLE, '0');
      assert.equal(vulkanDisabledEnv.LLAMA_ARG_CACHE_RAM, '0');

      const customEnv = buildOllamaEnv(
        { OLLAMA_KV_CACHE_TYPE: 'f16', OLLAMA_FLASH_ATTENTION: '0', LLAMA_ARG_CACHE_RAM: '512' },
        {
          ollamaHost: '127.0.0.1:11502',
          ollamaBundled: true,
          ollamaBin,
          dataDir,
        },
      );
      assert.equal(customEnv.OLLAMA_KV_CACHE_TYPE, 'f16');
      assert.equal(customEnv.OLLAMA_FLASH_ATTENTION, '0');
      assert.equal(customEnv.LLAMA_ARG_CACHE_RAM, '512');

      fs.mkdirSync(path.join(ollamaDir, 'lib', 'ollama', 'cuda_v12'), { recursive: true });
      const cudaEnv = buildOllamaEnv({}, {
        ollamaHost: '127.0.0.1:11501',
        ollamaBundled: true,
        ollamaBin,
        dataDir,
      });
      assert.equal(cudaEnv.OLLAMA_VULKAN, undefined);
      assert.equal(cudaEnv.OLLAMA_IGPU_ENABLE, undefined);
      assert.equal(cudaEnv.LLAMA_ARG_CACHE_RAM, '0');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

class FakeAutoUpdater extends EventEmitter {
  constructor() {
    super();
    this.autoDownload = true;
    this.autoInstallOnAppQuit = false;
    this.allowPrerelease = false;
    this.allowDowngrade = false;
    this.forceDevUpdateConfig = false;
    this.feedConfig = null;
    this.quitCalls = [];
    this.nextCheckBehavior = async () => {
      this.emit('checking-for-update');
      this.emit('update-not-available', { version: '1.0.0' });
    };
    this.nextDownloadBehavior = async () => {
      this.emit('download-progress', {
        percent: 50,
        transferred: 500,
        total: 1000,
        bytesPerSecond: 250,
      });
      this.emit('update-downloaded', { version: '1.1.0' });
    };
  }

  setFeedURL(cfg) {
    this.feedConfig = cfg;
  }

  async checkForUpdates() {
    return this.nextCheckBehavior();
  }

  async downloadUpdate() {
    return this.nextDownloadBehavior();
  }

  quitAndInstall(isSilent, isForceRunAfter) {
    this.quitCalls.push({ isSilent, isForceRunAfter });
  }
}

describe('AutoUpdateController', () => {
  it('marks updates unsupported cleanly when unpackaged without feedUrl or injected updater', async () => {
    const controller = new AutoUpdateController({ isPackaged: false, currentVersion: '1.0.0' });
    const state = await controller.checkForUpdates();
    assert.equal(state.supported, false);
    assert.equal(state.status, 'unsupported');
    assert.equal(controller.installUpdate(), false);
  });

  it('tracks available -> downloading -> downloaded -> installUpdate lifecycle and stops services first', async () => {
    const fake = new FakeAutoUpdater();
    const calls = [];
    const seenStatuses = [];
    const controller = new AutoUpdateController({
      isPackaged: true,
      currentVersion: '1.0.0',
      feedUrl: 'http://127.0.0.1:9999',
      updater: fake,
      onStatus: (s) => seenStatuses.push(s.status),
      onBeforeQuitForUpdate: () => calls.push('stopServices'),
    });

    const origQuit = fake.quitAndInstall.bind(fake);
    fake.quitAndInstall = (s, f) => {
      calls.push('quitAndInstall');
      origQuit(s, f);
    };

    fake.nextCheckBehavior = async () => {
      fake.emit('checking-for-update');
      fake.emit('update-available', {
        version: '1.2.0',
        releaseDate: '2026-11-20T00:00:00Z',
        releaseNotes: '<p>Bug fixes & faster audio.</p>',
      });
    };

    const available = await controller.checkForUpdates();
    assert.equal(available.status, 'available');
    assert.equal(available.availableVersion, '1.2.0');
    assert.equal(available.releaseNotes, 'Bug fixes & faster audio.');
    assert.equal(fake.autoDownload, false);
    assert.deepEqual(fake.feedConfig, { provider: 'generic', url: 'http://127.0.0.1:9999' });

    const downloaded = await controller.downloadUpdate();
    assert.equal(downloaded.status, 'downloaded');
    assert.equal(downloaded.percent, 100);

    assert.equal(controller.installUpdate(), true);
    assert.deepEqual(calls, ['stopServices', 'quitAndInstall']);
    assert.deepEqual(fake.quitCalls, [{ isSilent: false, isForceRunAfter: true }]);
    assert.ok(seenStatuses.includes('downloading'));
    assert.ok(seenStatuses.includes('downloaded'));
  });

  it('sanitizes offline/404 errors for manual checks while ignoring silent startup failures', async () => {
    const fake = new FakeAutoUpdater();
    const controller = new AutoUpdateController({
      isPackaged: true,
      currentVersion: '1.0.0',
      updater: fake,
    });

    fake.nextCheckBehavior = async () => {
      fake.emit('checking-for-update');
      const err = new Error('net::ERR_INTERNET_DISCONNECTED');
      fake.emit('error', err);
      throw err;
    };

    const silentState = await controller.checkForUpdates({ silent: true });
    assert.equal(silentState.status, 'idle');
    assert.equal(silentState.error, null);

    fake.nextCheckBehavior = async () => {
      fake.emit('checking-for-update');
      const err = new Error('HttpError: 404 Cannot find latest.yml');
      fake.emit('error', err);
      throw err;
    };

    const manualState = await controller.checkForUpdates({ silent: false });
    assert.equal(manualState.status, 'error');
    assert.equal(manualState.error, 'No published updates found yet.');
    assert.equal(normalizeReleaseNotes([{ note: '<p>One</p>' }, 'Two']), 'One Two');
    assert.equal(
      sanitizeUpdateError(new Error('connect ECONNREFUSED 127.0.0.1:80')),
      'Unable to reach the update server. Check your internet connection and try again.',
    );
  });

  it('persists autoCheckEnabled preference and respects toggle during initial check scheduling', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-upd-pref-'));
    try {
      const prefsPath = path.join(tmpDir, 'desktop-prefs.json');
      const fake = new FakeAutoUpdater();
      const controller = new AutoUpdateController({
        isPackaged: true,
        currentVersion: '1.0.0',
        updater: fake,
        prefsPath,
        checkDelayMs: 60000,
      });

      assert.equal(controller.getState().autoCheckEnabled, true);
      controller.scheduleInitialCheck();
      assert.ok(controller._initialTimer !== null);

      const disabledState = controller.setAutoCheckEnabled(false);
      assert.equal(disabledState.autoCheckEnabled, false);
      assert.equal(controller._initialTimer, null);

      controller.scheduleInitialCheck();
      assert.equal(controller._initialTimer, null);

      const reloaded = new AutoUpdateController({
        isPackaged: true,
        currentVersion: '1.0.0',
        updater: fake,
        prefsPath,
      });
      assert.equal(reloaded.getState().autoCheckEnabled, false);

      reloaded.setAutoCheckEnabled(true);
      assert.equal(reloaded.getState().autoCheckEnabled, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('desktopPrefs', () => {
  it('merges theme and windowBounds while preserving autoCheckEnabled', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-dprefs-'));
    try {
      const prefsPath = path.join(tmpDir, 'desktop-prefs.json');
      updateDesktopPrefs(prefsPath, { autoCheckEnabled: false });
      const merged = updateDesktopPrefs(prefsPath, {
        theme: 'midnight',
        windowBounds: { width: 1400, height: 900, x: 40, y: 40, isMaximized: false },
      });

      assert.equal(merged.autoCheckEnabled, false);
      assert.equal(merged.theme, 'midnight');
      assert.equal(readDesktopPrefs(prefsPath).windowBounds.width, 1400);

      assert.equal(resolveThemeSplashPalette('midnight', false).isDark, true);
      assert.equal(resolveThemeSplashPalette('midnight', false).bg, '#07090D');
      assert.equal(resolveThemeSplashPalette('sage', false).isDark, false);
      assert.equal(resolveThemeSplashPalette('system', true).bg, '#0F141B');
      assert.equal(resolveThemeSplashPalette('system', false).bg, '#FFFDF7');

      assert.equal(resolveNativeThemeSource('midnight'), 'dark');
      assert.equal(resolveNativeThemeSource('nord'), 'dark');
      assert.equal(resolveNativeThemeSource('dark'), 'dark');
      assert.equal(resolveNativeThemeSource('paper'), 'light');
      assert.equal(resolveNativeThemeSource('sepia'), 'light');
      assert.equal(resolveNativeThemeSource('sage'), 'light');
      assert.equal(resolveNativeThemeSource('system'), 'system');

      assert.deepEqual(resolveTitleBarOverlay('midnight', false), {
        color: '#07090D',
        symbolColor: '#EDF2F8',
        height: DESKTOP_TITLEBAR_HEIGHT,
      });
      assert.deepEqual(resolveTitleBarOverlay('sage', true), {
        color: '#EEF3EE',
        symbolColor: '#1E2D24',
        height: DESKTOP_TITLEBAR_HEIGHT,
      });
      assert.deepEqual(resolveTitleBarOverlay('system', true), {
        color: '#0F141B',
        symbolColor: '#E8EDF4',
        height: DESKTOP_TITLEBAR_HEIGHT,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sanitizes window bounds and drops offscreen coordinates on disconnected displays', () => {
    const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    const visible = sanitizeWindowBounds(
      { width: 800, height: 500, x: 100, y: 80, isMaximized: false },
      displays,
    );
    assert.deepEqual(visible, {
      width: 960,
      height: 620,
      x: 100,
      y: 80,
      isMaximized: false,
    });

    const offscreen = sanitizeWindowBounds(
      { width: 1200, height: 780, x: 3500, y: 200, isMaximized: false },
      displays,
    );
    assert.deepEqual(offscreen, {
      width: 1200,
      height: 780,
      isMaximized: false,
    });
  });
});

describe('downloads helper', () => {
  it('validates existing files for openFile and falls back to parent directory for reveal', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-dl-'));
    try {
      const sampleFile = path.join(tmpDir, 'notes.docx');
      fs.writeFileSync(sampleFile, 'docx-bytes');

      const okOpen = validateOpenFileTarget(sampleFile);
      assert.equal(okOpen.ok, true);
      assert.equal(okOpen.resolvedPath, sampleFile);

      const dirOpen = validateOpenFileTarget(tmpDir);
      assert.equal(dirOpen.ok, false);

      const missingOpen = validateOpenFileTarget(path.join(tmpDir, 'missing.docx'));
      assert.equal(missingOpen.ok, false);

      const okReveal = validateRevealTarget(sampleFile);
      assert.deepEqual(okReveal, { ok: true, resolvedPath: sampleFile, isFile: true });

      fs.unlinkSync(sampleFile);
      const fallbackReveal = validateRevealTarget(sampleFile);
      assert.deepEqual(fallbackReveal, { ok: true, resolvedPath: tmpDir, isFile: false });

      const missingFolderReveal = validateRevealTarget(
        path.join(tmpDir, 'nonexistent-sub', 'file.docx'),
      );
      assert.equal(missingFolderReveal.ok, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks completed downloads on session and stays silent on cancelled downloads', () => {
    const ses = new EventEmitter();
    const sent = [];
    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (channel, payload) => sent.push({ channel, payload }),
      },
    };

    const detach = attachDownloadTracking(ses, () => fakeWin);

    const completedItem = new EventEmitter();
    completedItem.getSavePath = () => 'C:\\Users\\test\\Downloads\\Summary.docx';
    completedItem.getFilename = () => 'Summary.docx';
    completedItem.getTotalBytes = () => 4096;
    completedItem.getReceivedBytes = () => 4096;
    completedItem.getMimeType = () =>
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    ses.emit('will-download', {}, completedItem);
    completedItem.emit('done', {}, 'completed');

    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, 'desktop:downloadComplete');
    assert.equal(sent[0].payload.filename, 'Summary.docx');
    assert.equal(sent[0].payload.filePath, 'C:\\Users\\test\\Downloads\\Summary.docx');
    assert.equal(sent[0].payload.totalBytes, 4096);

    const cancelledItem = new EventEmitter();
    cancelledItem.getSavePath = () => 'C:\\Users\\test\\Downloads\\Cancelled.docx';
    cancelledItem.getFilename = () => 'Cancelled.docx';
    cancelledItem.getTotalBytes = () => 1024;
    ses.emit('will-download', {}, cancelledItem);
    cancelledItem.emit('done', {}, 'cancelled');

    assert.equal(sent.length, 1);
    detach();
  });
});
