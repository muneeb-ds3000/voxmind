'use strict';

const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { findFreePort, isHttpReachable, waitForHttp } = require('./ports');
const { resolveRuntimePaths, syncStandaloneAssets } = require('./runtimePaths');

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

  if (paths.ollamaKvQuantized === true) {
    env.VOXMIND_OLLAMA_KV_QUANTIZED = '1';
  } else if (paths.ollamaKvQuantized === false) {
    env.VOXMIND_OLLAMA_KV_QUANTIZED = '0';
  }

  return env;
}

function buildOllamaEnv(
  baseEnv = process.env,
  { ollamaHost, ollamaBundled = false, ollamaBin = null, dataDir = null } = {},
) {
  const env = {
    ...baseEnv,
    OLLAMA_HOST: ollamaHost,
    OLLAMA_FLASH_ATTENTION: baseEnv.OLLAMA_FLASH_ATTENTION || '1',
    OLLAMA_KV_CACHE_TYPE: baseEnv.OLLAMA_KV_CACHE_TYPE || 'q8_0',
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

  return env;
}

class ProcessManager {
  constructor(options = {}) {
    this.options = options;
    this.dataDir = resolveDataDir(options.dataDir || null);
    this.logsDir = path.join(this.dataDir, 'logs');
    this.managed = [];
    this.logStreams = [];
    this.stopped = false;
    this.apiOrigin = null;
    this.uiOrigin = null;
    this.ollamaOrigin = null;
    this.ollamaManaged = false;
    this.ollamaKvQuantized = false;
  }

  _spawnLogged({ name, command, args = [], cwd, env }) {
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
      }
    };

    child.stdout?.on('data', recordChunk);
    child.stderr?.on('data', recordChunk);
    child.on('exit', (code, signal) => {
      entry.exited = true;
      entry.exitCode = code;
      entry.signal = signal;
      stream.write(`\n--- [${new Date().toISOString()}] ${name} exited (code=${code}, signal=${signal}) ---\n`);
    });

    this.managed.push(entry);
    return entry;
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
      const ollamaHost = `127.0.0.1:${ollamaPort}`;
      const origin = `http://${ollamaHost}`;

      const env = buildOllamaEnv(process.env, {
        ollamaHost,
        ollamaBundled: Boolean(paths.ollamaBundled),
        ollamaBin: paths.ollamaBin,
        dataDir: this.dataDir,
      });

      const ollamaEntry = this._spawnLogged({
        name: 'ollama',
        command: paths.ollamaBin,
        args: ['serve'],
        cwd: path.dirname(paths.ollamaBin),
        env,
      });

      await waitForHttp(`${origin}/api/tags`, {
        timeoutMs: 25000,
        pollMs: 250,
        abortCheck: () => {
          if (!ollamaEntry.exited) return null;
          const tail = ollamaEntry.recentLines.slice(-8).join('\n');
          return `Ollama process exited (code ${ollamaEntry.exitCode}).\n${tail}`;
        },
      });
      this.ollamaBundled = Boolean(paths.ollamaBundled);
      this.ollamaManaged = true;
      this.ollamaKvQuantized = String(env.OLLAMA_KV_CACHE_TYPE || '')
        .trim()
        .toLowerCase()
        .startsWith('q');
      return origin;
    }

    const defaultOrigin = 'http://127.0.0.1:11434';
    if (await isHttpReachable(`${defaultOrigin}/api/tags`, 1200)) {
      this.ollamaManaged = false;
      this.ollamaKvQuantized = false;
      return defaultOrigin;
    }

    if (!paths.ollamaBin || !fs.existsSync(paths.ollamaBin)) {
      // App still boots (Document reading, OCR, Tier D summarize, TTS all work).
      this.ollamaManaged = false;
      this.ollamaKvQuantized = false;
      return defaultOrigin;
    }

    onProgress?.('Starting local Ollama engine…');
    const ollamaPort = await findFreePort(11434, '127.0.0.1', usedPorts);
    usedPorts.add(ollamaPort);
    const ollamaHost = `127.0.0.1:${ollamaPort}`;
    const origin = `http://${ollamaHost}`;

    const env = buildOllamaEnv(process.env, {
      ollamaHost,
      ollamaBundled: Boolean(paths.ollamaBundled),
      ollamaBin: paths.ollamaBin,
      dataDir: this.dataDir,
    });

    this._spawnLogged({
      name: 'ollama',
      command: paths.ollamaBin,
      args: ['serve'],
      cwd: path.dirname(paths.ollamaBin),
      env,
    });

    try {
      await waitForHttp(`${origin}/api/tags`, { timeoutMs: 12000, pollMs: 250 });
    } catch {
      /* Ollama continues initializing asynchronously; backend handles unreachable gracefully */
    }
    this.ollamaBundled = Boolean(paths.ollamaBundled);
    this.ollamaManaged = true;
    this.ollamaKvQuantized = String(env.OLLAMA_KV_CACHE_TYPE || '')
      .trim()
      .toLowerCase()
      .startsWith('q');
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
      backendArgs.push('--ollama-bin', paths.ollamaBin);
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
        ollamaKvQuantized: this.ollamaManaged ? this.ollamaKvQuantized : false,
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
    let frontendEntry;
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
    } else {
      if (!fs.existsSync(paths.frontendServer)) {
        throw new Error(
          `Compiled Next.js standalone server missing at ${paths.frontendServer}. Run "npm run build" inside frontend/ first.`,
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

    await waitForHttp(`${this.uiOrigin}/login`, {
      timeoutMs: 45000,
      pollMs: 250,
      abortCheck: () => {
        if (!frontendEntry.exited) return null;
        const tail = frontendEntry.recentLines.slice(-8).join('\n');
        return `Frontend server exited (code ${frontendEntry.exitCode}).\n${tail}`;
      },
    });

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
