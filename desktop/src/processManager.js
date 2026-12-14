'use strict';

const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { findFreePort, isHttpReachable, waitForHttp } = require('./ports');
const { resolveRuntimePaths, syncStandaloneAssets } = require('./runtimePaths');
const { startStaticServer } = require('./staticServer');
const { updateDesktopPrefs } = require('./desktopPrefs');
const {
  CudaRunnerInstaller,
  detectBundledOllamaVersion,
  readInstalledCudaRunner,
} = require('./cudaRunner');

const _VULKAN_FATAL_RE =
  /VK_ERROR_DEVICE_LOST|device lost|ggml_vulkan.*(?:error|failed)|llama runner process has terminated|exit status 0xc0000005/i;
const _CUDA_FATAL_RE =
  /CUDA error|no CUDA-capable device|cublas.*(?:error|failed)|cudaGetDeviceCount.*failed|exit status 0xc0000005/i;

function resolveDataDir(overrideDir = null) {
  if (overrideDir && String(overrideDir).trim()) {
    return path.resolve(String(overrideDir).trim());
  }
  if (process.env.VOXMIND_DATA_DIR && process.env.VOXMIND_DATA_DIR.trim()) {
    return path.resolve(process.env.VOXMIND_DATA_DIR.trim());
  }
  if (process.platform === 'win32') {
    const base =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'VoxMind');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'VoxMind');
  }
  const xdg =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'voxmind');
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5000,
      });
      return;
    } catch {
      /* fallback below */
    }
  }
  try {
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      if (child.exitCode === null) child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }, 800);
}

function buildBackendEnv(baseEnv = process.env, paths = {}) {
  const env = {
    ...baseEnv,
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
  };

  if (paths.mode === 'packaged') {
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase();
      if (
        upper === 'PYTHONHOME' ||
        upper === 'PYTHONPATH' ||
        upper === 'VIRTUAL_ENV' ||
        upper === 'CONDA_PREFIX' ||
        upper === 'PIP_REQUIRE_VIRTUALENV'
      ) {
        delete env[key];
      }
    }
    env.PYTHONNOUSERSITE = '1';
  }

  if (paths.ollamaBin) {
    env.VOXMIND_OLLAMA_BIN = paths.ollamaBin;
    const ollamaDir = path.dirname(paths.ollamaBin);
    const bundledLlama = path.join(ollamaDir, 'lib', 'ollama', 'llama-server.exe');
    if (fs.existsSync(bundledLlama)) {
      env.VOXMIND_LLAMA_SERVER_BIN = bundledLlama;
    }
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const currentPath = env[pathKey] || '';
    const segments = currentPath.split(path.delimiter).filter(Boolean);
    const alreadyFirst =
      segments.length > 0 &&
      path.resolve(segments[0]).toLowerCase() === path.resolve(ollamaDir).toLowerCase();
    if (!alreadyFirst) {
      env[pathKey] = [ollamaDir, ...segments].join(path.delimiter);
    }
  }

  if (paths.dataDir) {
    const modelsDir = path.join(paths.dataDir, 'ollama-models');
    if (!env.OLLAMA_MODELS_DIR) {
      env.OLLAMA_MODELS_DIR = modelsDir;
    }
  }

  // Enable OGG/Opus compression (~8x smaller disk storage) for long audiobooks in desktop runs (A2)
  if (env.AUDIO_COMPRESS_OPUS === undefined) {
    env.AUDIO_COMPRESS_OPUS = 'true';
  }

  if (paths.ollamaKvQuantized === true) {
    env.VOXMIND_OLLAMA_KV_QUANTIZED = '1';
  } else if (paths.ollamaKvQuantized === false) {
    env.VOXMIND_OLLAMA_KV_QUANTIZED = '0';
  }

  return env;
}

function buildOllamaEnv(
  baseEnv = process.env,
  {
    ollamaHost,
    ollamaBundled = false,
    ollamaBin = null,
    dataDir = null,
    igpuAcceleration = true,
  } = {},
) {
  const env = {
    ...baseEnv,
    OLLAMA_HOST: ollamaHost,
    OLLAMA_FLASH_ATTENTION: baseEnv.OLLAMA_FLASH_ATTENTION || '1',
    OLLAMA_KV_CACHE_TYPE: baseEnv.OLLAMA_KV_CACHE_TYPE || 'q8_0',
    OLLAMA_MAX_LOADED_MODELS: baseEnv.OLLAMA_MAX_LOADED_MODELS || '1',
    OLLAMA_NO_CLOUD: baseEnv.OLLAMA_NO_CLOUD || '1',
    LLAMA_ARG_CACHE_RAM:
      baseEnv.LLAMA_ARG_CACHE_RAM !== undefined ? baseEnv.LLAMA_ARG_CACHE_RAM : '0',
  };

  if (ollamaBundled && dataDir) {
    const modelsDir = path.join(dataDir, 'ollama-models');
    fs.mkdirSync(modelsDir, { recursive: true });
    env.OLLAMA_MODELS = modelsDir;

    if (ollamaBin && !baseEnv.OLLAMA_VULKAN) {
      const ollamaLibDir = path.join(path.dirname(ollamaBin), 'lib', 'ollama');
      const hasVulkan = fs.existsSync(path.join(ollamaLibDir, 'vulkan'));
      const hasCuda =
        fs.existsSync(path.join(ollamaLibDir, 'cuda_v12')) ||
        fs.existsSync(path.join(ollamaLibDir, 'cuda_v13'));
      if (hasVulkan && !hasCuda) {
        env.OLLAMA_VULKAN = '1';
      }
    }
  }

  if (env.OLLAMA_VULKAN === '1') {
    env.OLLAMA_IGPU_ENABLE =
      baseEnv.OLLAMA_IGPU_ENABLE !== undefined
        ? baseEnv.OLLAMA_IGPU_ENABLE
        : igpuAcceleration === false
          ? '0'
          : '1';
  }

  return env;
}

class ProcessManager {
  constructor(options = {}) {
    this.options = options;
    this.dataDir = resolveDataDir(options.dataDir || null);
    this.logsDir = path.join(this.dataDir, 'logs');
    this.desktopPrefsPath = options.desktopPrefsPath || null;
    this.managed = [];
    this.logStreams = [];
    this.staticServer = null;
    this.stopped = false;
    this.apiOrigin = null;
    this.uiOrigin = null;
    this.ollamaOrigin = null;
    this.ollamaPort = 11434;
    this.ollamaManaged = false;
    this.ollamaBundled = false;
    this.ollamaKvQuantized = false;
    this.ollamaVulkanEnabled = false;
    this.ollamaUsingCuda = false;
    this.ollamaCudaBackend = null;
    this.bundledOllamaVersion = null;
    this.effectiveOllamaBin = null;
    this.ollamaEntry = null;
    this.ollamaPaths = null;
    this.igpuAcceleration = options.igpuAcceleration !== false;
    this.igpuFallbackActive = Boolean(options.igpuFallbackActive);
    this.igpuFallbackReason = options.igpuFallbackReason || null;
    this._igpuFallbackTriggered = false;
    this._vulkanErrorTimestamps = [];
    this.preferCudaRunner = options.preferCudaRunner !== false;
    this.cudaFallbackActive = Boolean(options.cudaFallbackActive);
    this.cudaFallbackReason = options.cudaFallbackReason || null;
    this._cudaFallbackTriggered = false;
    this._cudaErrorTimestamps = [];
    this._restartingOllama = false;
    this.cudaInstaller = new CudaRunnerInstaller({
      dataDir: this.dataDir,
      onProgress: options.onCudaRunnerProgress || null,
    });
  }

  _resolveEffectiveOllamaBin(paths) {
    if (!paths?.ollamaBin) {
      return { ollamaBin: null, isCuda: false, cudaBackend: null };
    }
    if (!this.bundledOllamaVersion && paths.ollamaBundled) {
      this.bundledOllamaVersion = detectBundledOllamaVersion(paths.ollamaBin);
    }
    if (paths.ollamaBundled && !this.options.verifyOllama && this.preferCudaRunner) {
      const cudaInfo = readInstalledCudaRunner(this.dataDir, this.bundledOllamaVersion);
      if (cudaInfo.installed && cudaInfo.versionMatches && cudaInfo.ollamaBin) {
        return {
          ollamaBin: cudaInfo.ollamaBin,
          isCuda: true,
          cudaBackend: cudaInfo.backend,
        };
      }
    }
    return { ollamaBin: paths.ollamaBin, isCuda: false, cudaBackend: null };
  }

  getOllamaAccelState() {
    const cudaInfo = readInstalledCudaRunner(this.dataDir, this.bundledOllamaVersion);
    let activeBackend = 'external';
    if (this.ollamaManaged) {
      if (this.ollamaUsingCuda) {
        activeBackend = 'cuda';
      } else if (this.ollamaVulkanEnabled) {
        activeBackend = 'vulkan';
      } else {
        activeBackend = 'cpu';
      }
    }
    return {
      managed: this.ollamaManaged,
      activeBackend,
      vulkanEnabled: this.ollamaVulkanEnabled,
      igpuAcceleration: this.igpuAcceleration,
      igpuFallbackActive: this.igpuFallbackActive,
      igpuFallbackReason: this.igpuFallbackReason,
      cacheRamDisabled: true,
      cudaInstalled: cudaInfo.installed,
      cudaEnabled: this.preferCudaRunner,
      cudaBackend: cudaInfo.backend,
      cudaVersion: cudaInfo.version,
      cudaVersionMatches: cudaInfo.versionMatches,
      cudaSizeBytes: cudaInfo.sizeBytes,
      cudaFallbackActive: this.cudaFallbackActive,
      cudaFallbackReason: this.cudaFallbackReason,
      bundledOllamaVersion: this.bundledOllamaVersion,
      cudaDownload: this.cudaInstaller.getState(),
    };
  }

  _spawnLogged({ name, command, args = [], cwd, env, onLine = null, onExit = null }) {
    fs.mkdirSync(this.logsDir, { recursive: true });
    const logPath = path.join(this.logsDir, `${name}.log`);
    const stream = fs.createWriteStream(logPath, { flags: 'a' });
    this.logStreams.push(stream);
    stream.write(`\n--- [${new Date().toISOString()}] spawning ${command} ${args.join(' ')} ---\n`);

    const recentLines = [];
    const entry = {
      name,
      child: null,
      exited: false,
      exitCode: null,
      signal: null,
      recentLines,
    };

    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.child = child;

    const recordChunk = (buf) => {
      const text = buf.toString('utf8');
      stream.write(text);
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        recentLines.push(trimmed);
        if (recentLines.length > 25) recentLines.shift();
        if (onLine) {
          try {
            onLine(trimmed, entry);
          } catch {
            /* ignore watcher errors */
          }
        }
      }
    };

    child.stdout?.on('data', recordChunk);
    child.stderr?.on('data', recordChunk);
    child.on('exit', (code, signal) => {
      entry.exited = true;
      entry.exitCode = code;
      entry.signal = signal;
      stream.write(`\n--- [${new Date().toISOString()}] ${name} exited (code=${code}, signal=${signal}) ---\n`);
      if (onExit) {
        try {
          onExit(code, signal, entry);
        } catch {
          /* ignore watcher errors */
        }
      }
    });

    this.managed.push(entry);
    return entry;
  }

  async _stopOllamaProcess() {
    const prevEntry = this.ollamaEntry;
    if (prevEntry && prevEntry.child && !prevEntry.exited) {
      killProcessTree(prevEntry.child);
      for (let i = 0; i < 12; i += 1) {
        if (prevEntry.exited) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    this.ollamaEntry = null;
  }

  _spawnManagedOllama(paths, ollamaPort, igpuAccel) {
    const ollamaHost = `127.0.0.1:${ollamaPort}`;
    const origin = `http://${ollamaHost}`;
    const resolved = this._resolveEffectiveOllamaBin(paths);
    const activeBin = resolved.ollamaBin || paths.ollamaBin;
    const isCuda = resolved.isCuda;
    this.effectiveOllamaBin = activeBin;
    this.ollamaUsingCuda = isCuda;
    this.ollamaCudaBackend = resolved.cudaBackend;

    const env = buildOllamaEnv(process.env, {
      ollamaHost,
      ollamaBundled: Boolean(paths.ollamaBundled),
      ollamaBin: activeBin,
      dataDir: this.dataDir,
      igpuAcceleration: igpuAccel,
    });
    this.ollamaVulkanEnabled = env.OLLAMA_VULKAN === '1';
    this.ollamaKvQuantized = String(env.OLLAMA_KV_CACHE_TYPE || '')
      .trim()
      .toLowerCase()
      .startsWith('q');

    const entry = this._spawnLogged({
      name: 'ollama',
      command: activeBin,
      args: ['serve'],
      cwd: path.dirname(activeBin),
      env,
      onLine: (line, curEntry) => {
        if (curEntry !== this.ollamaEntry || this.stopped || this._restartingOllama || !this.ollamaManaged) {
          return;
        }
        if (this.ollamaUsingCuda && !this._cudaFallbackTriggered) {
          if (_CUDA_FATAL_RE.test(line)) {
            const now = Date.now();
            this._cudaErrorTimestamps = this._cudaErrorTimestamps.filter(
              (t) => now - t <= 60000,
            );
            this._cudaErrorTimestamps.push(now);
            if (this._cudaErrorTimestamps.length >= 2) {
              void this._triggerCudaFallback(`CUDA error (${line.slice(0, 120)})`);
            }
          }
          return;
        }
        if (
          this._igpuFallbackTriggered ||
          !this.ollamaVulkanEnabled ||
          !this.igpuAcceleration
        ) {
          return;
        }
        if (_VULKAN_FATAL_RE.test(line)) {
          const now = Date.now();
          this._vulkanErrorTimestamps = this._vulkanErrorTimestamps.filter(
            (t) => now - t <= 60000,
          );
          this._vulkanErrorTimestamps.push(now);
          if (this._vulkanErrorTimestamps.length >= 2) {
            void this._triggerIgpuFallback(`Vulkan iGPU error (${line.slice(0, 120)})`);
          }
        }
      },
      onExit: (code, _signal, curEntry) => {
        if (curEntry !== this.ollamaEntry || this.stopped || this._restartingOllama || !this.ollamaManaged) {
          return;
        }
        if (this.ollamaUsingCuda && !this._cudaFallbackTriggered) {
          if (code !== 0) {
            void this._triggerCudaFallback(`Ollama CUDA process exited (code ${code})`);
          }
          return;
        }
        if (
          this._igpuFallbackTriggered ||
          !this.ollamaVulkanEnabled ||
          !this.igpuAcceleration
        ) {
          return;
        }
        if (code !== 0) {
          void this._triggerIgpuFallback(`Ollama iGPU process exited (code ${code})`);
        }
      },
    });
    this.ollamaEntry = entry;
    return { entry, origin, env };
  }

  async _restartOllamaOnPort({ igpuAcceleration, preferCudaRunner } = {}) {
    if (!this.ollamaPaths?.ollamaBin || !this.ollamaManaged || this.stopped) {
      return this.getOllamaAccelState();
    }
    if (typeof igpuAcceleration === 'boolean') {
      this.igpuAcceleration = igpuAcceleration;
    }
    if (typeof preferCudaRunner === 'boolean') {
      this.preferCudaRunner = preferCudaRunner;
    }
    this._restartingOllama = true;
    try {
      await this._stopOllamaProcess();
      const port = this.ollamaPort || 11434;
      const { origin } = this._spawnManagedOllama(
        this.ollamaPaths,
        port,
        this.igpuAcceleration,
      );
      this.ollamaOrigin = origin;
      try {
        await waitForHttp(`${origin}/api/tags`, { timeoutMs: 12000, pollMs: 250 });
      } catch {
        /* continues initializing asynchronously */
      }
      return this.getOllamaAccelState();
    } finally {
      this._restartingOllama = false;
    }
  }

  async _triggerCudaFallback(reason) {
    if (
      this._cudaFallbackTriggered ||
      this._restartingOllama ||
      this.stopped ||
      !this.ollamaManaged ||
      !this.ollamaUsingCuda
    ) {
      return;
    }
    this._cudaFallbackTriggered = true;
    this.preferCudaRunner = false;
    this.cudaFallbackActive = true;
    this.cudaFallbackReason = reason || 'NVIDIA CUDA runner error';
    if (this.desktopPrefsPath) {
      updateDesktopPrefs(this.desktopPrefsPath, {
        preferCudaRunner: false,
        cudaFallbackActive: true,
        cudaFallbackReason: this.cudaFallbackReason,
      });
    }
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      fs.appendFileSync(
        path.join(this.logsDir, 'ollama.log'),
        `\n--- [${new Date().toISOString()}] Auto-falling back Ollama from CUDA to Vulkan: ${this.cudaFallbackReason} ---\n`,
      );
    } catch {
      /* ignore log failure */
    }
    await this._restartOllamaOnPort({ preferCudaRunner: false });
  }

  async _triggerIgpuFallback(reason) {
    if (
      this._igpuFallbackTriggered ||
      this._restartingOllama ||
      this.stopped ||
      !this.ollamaManaged ||
      !this.ollamaVulkanEnabled ||
      !this.igpuAcceleration
    ) {
      return;
    }
    this._igpuFallbackTriggered = true;
    this.igpuAcceleration = false;
    this.igpuFallbackActive = true;
    this.igpuFallbackReason = reason || 'Integrated GPU acceleration error';
    if (this.desktopPrefsPath) {
      updateDesktopPrefs(this.desktopPrefsPath, {
        igpuAcceleration: false,
        igpuFallbackActive: true,
        igpuFallbackReason: this.igpuFallbackReason,
      });
    }
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      fs.appendFileSync(
        path.join(this.logsDir, 'ollama.log'),
        `\n--- [${new Date().toISOString()}] Auto-falling back Ollama from iGPU Vulkan to CPU: ${this.igpuFallbackReason} ---\n`,
      );
    } catch {
      /* ignore log failure */
    }
    await this._restartOllamaOnPort({ igpuAcceleration: false });
  }

  async setCudaRunnerEnabled(enabled) {
    const next = Boolean(enabled);
    this._cudaFallbackTriggered = false;
    this._cudaErrorTimestamps = [];
    this.preferCudaRunner = next;
    this.cudaFallbackActive = false;
    this.cudaFallbackReason = null;
    if (this.desktopPrefsPath) {
      updateDesktopPrefs(this.desktopPrefsPath, {
        preferCudaRunner: next,
        cudaFallbackActive: false,
        cudaFallbackReason: null,
      });
    }
    if (this.ollamaManaged && this.ollamaPaths) {
      return this._restartOllamaOnPort({ preferCudaRunner: next });
    }
    return this.getOllamaAccelState();
  }

  async startCudaRunnerDownload({ backend = 'cuda_v13' } = {}) {
    if (!this.ollamaPaths?.ollamaBin) {
      throw new Error('Bundled Ollama binary unavailable.');
    }
    const version =
      this.bundledOllamaVersion || detectBundledOllamaVersion(this.ollamaPaths.ollamaBin);
    this.bundledOllamaVersion = version;

    const resultState = await this.cudaInstaller.downloadAndInstall({
      bundledOllamaBin: this.ollamaPaths.ollamaBin,
      backend,
      version,
      beforeSwap: async () => {
        if (this.ollamaManaged && this.ollamaUsingCuda) {
          this._restartingOllama = true;
          await this._stopOllamaProcess();
        }
      },
    });

    this._cudaFallbackTriggered = false;
    this._cudaErrorTimestamps = [];
    this.preferCudaRunner = true;
    this.cudaFallbackActive = false;
    this.cudaFallbackReason = null;
    if (this.desktopPrefsPath) {
      updateDesktopPrefs(this.desktopPrefsPath, {
        preferCudaRunner: true,
        cudaFallbackActive: false,
        cudaFallbackReason: null,
      });
    }
    if (this.ollamaManaged && this.ollamaPaths) {
      try {
        await this._restartOllamaOnPort({ preferCudaRunner: true });
      } finally {
        this._restartingOllama = false;
      }
    }
    return { state: resultState, accel: this.getOllamaAccelState() };
  }

  cancelCudaRunnerDownload() {
    return this.cudaInstaller.cancel();
  }

  async removeCudaRunner() {
    await this.cudaInstaller.remove({
      beforeSwap: async () => {
        if (this.ollamaManaged && this.ollamaUsingCuda) {
          await this._restartOllamaOnPort({ preferCudaRunner: false });
        }
      },
    });
    this.preferCudaRunner = false;
    this.cudaFallbackActive = false;
    this.cudaFallbackReason = null;
    if (this.desktopPrefsPath) {
      updateDesktopPrefs(this.desktopPrefsPath, {
        preferCudaRunner: false,
        cudaFallbackActive: false,
        cudaFallbackReason: null,
      });
    }
    return this.getOllamaAccelState();
  }

  async setIgpuAcceleration(enabled) {
    const next = Boolean(enabled);
    this._igpuFallbackTriggered = false;
    this._vulkanErrorTimestamps = [];
    this.igpuAcceleration = next;
    this.igpuFallbackActive = false;
    this.igpuFallbackReason = null;
    if (this.desktopPrefsPath) {
      updateDesktopPrefs(this.desktopPrefsPath, {
        igpuAcceleration: next,
        igpuFallbackActive: false,
        igpuFallbackReason: null,
      });
    }
    if (this.ollamaManaged && this.ollamaPaths) {
      return this._restartOllamaOnPort({ igpuAcceleration: next });
    }
    return this.getOllamaAccelState();
  }

  async _ensureOllama(paths, onProgress, usedPorts) {
    if (this.options.skipOllama || (this.options.smokeTest && !this.options.verifyOllama)) {
      return 'http://127.0.0.1:11434';
    }

    if (this.options.verifyOllama) {
      if (!paths.ollamaBin || !fs.existsSync(paths.ollamaBin)) {
        throw new Error(
          `Bundled Ollama binary missing under ${paths.ollamaBin || 'resources/ollama'}.`,
        );
      }

      onProgress?.('Verifying bundled Ollama engine…');
      const ollamaPort = await findFreePort(0, '127.0.0.1', usedPorts);
      usedPorts.add(ollamaPort);
      this.ollamaPort = ollamaPort;
      this.ollamaPaths = paths;
      this.ollamaBundled = Boolean(paths.ollamaBundled);
      this.ollamaManaged = true;

      const { entry: ollamaEntry, origin } = this._spawnManagedOllama(
        paths,
        ollamaPort,
        this.igpuAcceleration,
      );

      await waitForHttp(`${origin}/api/tags`, {
        timeoutMs: 25000,
        pollMs: 250,
        abortCheck: () => {
          if (!ollamaEntry.exited) return null;
          const tail = ollamaEntry.recentLines.slice(-8).join('\n');
          return `Ollama process exited (code ${ollamaEntry.exitCode}).\n${tail}`;
        },
      });
      return origin;
    }

    const defaultOrigin = 'http://127.0.0.1:11434';
    if (await isHttpReachable(`${defaultOrigin}/api/tags`, 1200)) {
      this.ollamaManaged = false;
      this.ollamaKvQuantized = false;
      this.ollamaVulkanEnabled = false;
      return defaultOrigin;
    }

    if (!paths.ollamaBin || !fs.existsSync(paths.ollamaBin)) {
      // App still boots (Document reading, OCR, Tier D summarize, TTS all work).
      this.ollamaManaged = false;
      this.ollamaKvQuantized = false;
      this.ollamaVulkanEnabled = false;
      return defaultOrigin;
    }

    onProgress?.('Starting local Ollama engine…');
    const ollamaPort = await findFreePort(11434, '127.0.0.1', usedPorts);
    usedPorts.add(ollamaPort);
    this.ollamaPort = ollamaPort;
    this.ollamaPaths = paths;
    this.ollamaBundled = Boolean(paths.ollamaBundled);
    this.ollamaManaged = true;

    const { entry: initialEntry, origin } = this._spawnManagedOllama(
      paths,
      ollamaPort,
      this.igpuAcceleration,
    );

    try {
      await waitForHttp(`${origin}/api/tags`, {
        timeoutMs: 12000,
        pollMs: 250,
        abortCheck: () => {
          if (!initialEntry.exited) return null;
          return `Ollama exited early with code ${initialEntry.exitCode}`;
        },
      });
    } catch {
      if (initialEntry.exited && this.ollamaVulkanEnabled && this.igpuAcceleration) {
        await this._triggerIgpuFallback(
          `Ollama iGPU exited during startup (code ${initialEntry.exitCode})`,
        );
        return this.ollamaOrigin || origin;
      }
      /* Ollama continues initializing asynchronously; backend handles unreachable gracefully */
    }
    return origin;
  }

  async startAll({ onProgress } = {}) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.logsDir, { recursive: true });

    const paths = resolveRuntimePaths({
      isPackaged: Boolean(this.options.isPackaged),
      resourcesPath: this.options.resourcesPath || '',
      repoRoot: this.options.repoRoot,
      env: process.env,
    });

    const usedPorts = new Set();
    this.ollamaOrigin = await this._ensureOllama(paths, onProgress, usedPorts);

    const apiPreferred = this.options.smokeTest ? 0 : 8000;
    const uiPreferred = this.options.smokeTest ? 0 : 3000;

    const apiPort = await findFreePort(apiPreferred, '127.0.0.1', usedPorts);
    usedPorts.add(apiPort);
    const uiPort = await findFreePort(uiPreferred, '127.0.0.1', usedPorts);
    usedPorts.add(uiPort);

    this.apiOrigin = `http://127.0.0.1:${apiPort}`;
    this.uiOrigin = `http://127.0.0.1:${uiPort}`;

    if (!paths.backendPython || !fs.existsSync(paths.backendPython)) {
      throw new Error(
        `Bundled Python runtime not found cleanly (checked under ${paths.backendDir}).`,
      );
    }
    if (!fs.existsSync(paths.backendRunner)) {
      throw new Error(`Desktop backend runner missing: ${paths.backendRunner}`);
    }

    onProgress?.('Preparing local database & AI backend…');
    const backendArgs = [
      paths.backendRunner,
      '--host',
      '127.0.0.1',
      '--port',
      String(apiPort),
      '--frontend-origin',
      this.uiOrigin,
      '--data-dir',
      this.dataDir,
      '--ollama-host',
      this.ollamaOrigin,
    ];
    if (paths.ollamaBin) {
      backendArgs.push('--ollama-bin', this.effectiveOllamaBin || paths.ollamaBin);
    }
    if (this.options.tier) {
      backendArgs.push('--tier', String(this.options.tier));
    }
    if (this.options.cpu) {
      backendArgs.push('--cpu');
    }

    const backendEntry = this._spawnLogged({
      name: 'backend',
      command: paths.backendPython,
      args: backendArgs,
      cwd: paths.backendDir,
      env: buildBackendEnv(process.env, {
        ...paths,
        ollamaBin: this.effectiveOllamaBin || paths.ollamaBin,
        ollamaKvQuantized: this.ollamaManaged ? this.ollamaKvQuantized : false,
        dataDir: this.dataDir,
      }),
    });

    await waitForHttp(`${this.apiOrigin}/health`, {
      timeoutMs: 60000,
      pollMs: 250,
      abortCheck: () => {
        if (!backendEntry.exited) return null;
        const tail = backendEntry.recentLines.slice(-8).join('\n');
        return `Backend process exited (code ${backendEntry.exitCode}).\n${tail}`;
      },
    });

    onProgress?.('Starting VoxMind desktop workspace…');
    let frontendEntry = null;
    if (this.options.devMode) {
      const npmExe =
        process.platform === 'win32'
          ? 'cmd.exe'
          : 'npm';
      const npmArgs =
        process.platform === 'win32'
          ? ['/c', 'npm.cmd', 'run', 'dev', '--', '--port', String(uiPort), '--hostname', '127.0.0.1']
          : ['run', 'dev', '--', '--port', String(uiPort), '--hostname', '127.0.0.1'];
      frontendEntry = this._spawnLogged({
        name: 'frontend',
        command: npmExe,
        args: npmArgs,
        cwd: paths.frontendDir,
        env: {
          ...process.env,
          PORT: String(uiPort),
          NEXT_PUBLIC_API_BASE_URL: this.apiOrigin,
        },
      });
    } else if (paths.frontendOutDir && fs.existsSync(path.join(paths.frontendOutDir, 'index.html'))) {
      // Zero-Node in-process static server serving Next.js `output: 'export'` (A7)
      this.staticServer = await startStaticServer({
        rootDir: paths.frontendOutDir,
        host: '127.0.0.1',
        port: uiPort,
      });
      this.uiOrigin = this.staticServer.origin;
    } else {
      if (!fs.existsSync(paths.frontendServer)) {
        throw new Error(
          `Compiled static frontend (${paths.frontendOutDir}) or standalone server (${paths.frontendServer}) missing. Run "npm run build" inside frontend/ first.`,
        );
      }
      if (paths.mode === 'repo') {
        syncStandaloneAssets(paths.frontendDir);
      }
      const nodeExec = this.options.nodeExecutable || process.execPath;
      frontendEntry = this._spawnLogged({
        name: 'frontend',
        command: nodeExec,
        args: [paths.frontendServer],
        cwd: path.dirname(paths.frontendServer),
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          NODE_ENV: 'production',
          PORT: String(uiPort),
          HOSTNAME: '127.0.0.1',
          NEXT_PUBLIC_API_BASE_URL: this.apiOrigin,
        },
      });
    }

    if (frontendEntry) {
      await waitForHttp(`${this.uiOrigin}/login`, {
        timeoutMs: 45000,
        pollMs: 250,
        abortCheck: () => {
          if (!frontendEntry.exited) return null;
          const tail = frontendEntry.recentLines.slice(-8).join('\n');
          return `Frontend server exited (code ${frontendEntry.exitCode}).\n${tail}`;
        },
      });
    }

    return {
      apiOrigin: this.apiOrigin,
      uiOrigin: this.uiOrigin,
      ollamaOrigin: this.ollamaOrigin,
      ollamaBundled: Boolean(paths.ollamaBundled),
      ollamaBin: paths.ollamaBin || null,
      dataDir: this.dataDir,
      logsDir: this.logsDir,
    };
  }

  stopAll() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.staticServer) {
      void this.staticServer.close();
      this.staticServer = null;
    }
    for (let i = this.managed.length - 1; i >= 0; i -= 1) {
      killProcessTree(this.managed[i].child);
    }
    for (const stream of this.logStreams) {
      try {
        stream.end();
      } catch {
        /* ignore */
      }
    }
    this.logStreams = [];
  }
}

module.exports = {
  ProcessManager,
  resolveDataDir,
  killProcessTree,
  buildBackendEnv,
  buildOllamaEnv,
};
