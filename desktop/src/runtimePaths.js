'use strict';

const fs = require('node:fs');
const path = require('node:path');

function findFirstExisting(paths) {
  for (const p of paths) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function resolveSystemOllama({ env = process.env, platform = process.platform } = {}) {
  const candidates = [];
  const exeName = platform === 'win32' ? 'ollama.exe' : 'ollama';

  if (env.VOXMIND_OLLAMA_BIN) {
    candidates.push(env.VOXMIND_OLLAMA_BIN);
  }
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) {
      candidates.push(path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
    }
    candidates.push('C:\\Program Files\\Ollama\\ollama.exe');
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Ollama.app/Contents/Resources/ollama');
    candidates.push('/usr/local/bin/ollama');
    candidates.push('/opt/homebrew/bin/ollama');
  } else {
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama');
  }

  const pathVar = env.PATH || env.Path || '';
  for (const dir of pathVar.split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, exeName));
  }

  return findFirstExisting(candidates);
}

/**
 * Resolve bundled vs unpacked development runtime locations for backend, frontend,
 * Python interpreter, and Ollama sidecar.
 */
function resolveRuntimePaths({
  isPackaged = false,
  resourcesPath = '',
  repoRoot = path.resolve(__dirname, '..', '..'),
  env = process.env,
  platform = process.platform,
} = {}) {
  const exeName = platform === 'win32' ? 'ollama.exe' : 'ollama';

  if (isPackaged) {
    const frontendDir = path.join(resourcesPath, 'frontend');
    const backendDir = path.join(resourcesPath, 'backend');
    const packagedPy = findFirstExisting([
      path.join(resourcesPath, 'python', platform === 'win32' ? 'python.exe' : 'bin/python3'),
      path.join(resourcesPath, 'python', 'python3'),
      path.join(
        backendDir,
        '.venv',
        platform === 'win32' ? 'Scripts' : 'bin',
        platform === 'win32' ? 'python.exe' : 'python',
      ),
    ]);
    const bundledOllama = findFirstExisting([
      path.join(resourcesPath, 'ollama', exeName),
    ]);

    return {
      mode: 'packaged',
      frontendDir,
      frontendOutDir: frontendDir,
      frontendServer: path.join(frontendDir, 'server.js'),
      backendDir,
      backendRunner: path.join(backendDir, 'run_desktop_backend.py'),
      backendPython: packagedPy,
      ollamaBin: bundledOllama || resolveSystemOllama({ env, platform }),
      ollamaBundled: Boolean(bundledOllama),
    };
  }

  const frontendDir = path.join(repoRoot, 'frontend');
  const backendDir = path.join(repoRoot, 'backend');
  const venvPython = findFirstExisting([
    path.join(
      backendDir,
      '.venv',
      platform === 'win32' ? 'Scripts' : 'bin',
      platform === 'win32' ? 'python.exe' : 'python',
    ),
  ]);
  const stagedOllama = findFirstExisting([
    path.join(repoRoot, 'desktop', 'resources', 'ollama', exeName),
  ]);

  return {
    mode: 'repo',
    frontendDir,
    frontendOutDir: path.join(frontendDir, 'out'),
    frontendServer: path.join(frontendDir, '.next', 'standalone', 'server.js'),
    backendDir,
    backendRunner: path.join(backendDir, 'run_desktop_backend.py'),
    backendPython: venvPython,
    ollamaBin: stagedOllama || resolveSystemOllama({ env, platform }),
    ollamaBundled: Boolean(stagedOllama),
  };
}

/**
 * Next.js `output: 'standalone'` does not copy `.next/static` or `public/`
 * into `.next/standalone` automatically, so ensure they exist side-by-side when
 * running unpacked from the repository.
 */
function syncStandaloneAssets(frontendDir) {
  const standaloneDir = path.join(frontendDir, '.next', 'standalone');
  if (!fs.existsSync(path.join(standaloneDir, 'server.js'))) {
    return false;
  }

  const staticSrc = path.join(frontendDir, '.next', 'static');
  const staticDst = path.join(standaloneDir, '.next', 'static');
  if (fs.existsSync(staticSrc)) {
    fs.mkdirSync(path.dirname(staticDst), { recursive: true });
    fs.cpSync(staticSrc, staticDst, { recursive: true, force: true });
  }

  const publicSrc = path.join(frontendDir, 'public');
  const publicDst = path.join(standaloneDir, 'public');
  if (fs.existsSync(publicSrc)) {
    fs.cpSync(publicSrc, publicDst, { recursive: true, force: true });
  }

  return true;
}

function resolveAssetPath(
  filename,
  {
    isPackaged = false,
    resourcesPath = '',
    desktopRoot = path.resolve(__dirname, '..'),
  } = {},
) {
  if (isPackaged && resourcesPath) {
    const unpacked = path.join(resourcesPath, 'app.asar.unpacked', 'assets', filename);
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
  }
  return path.join(desktopRoot, 'assets', filename);
}

module.exports = {
  resolveRuntimePaths,
  resolveSystemOllama,
  syncStandaloneAssets,
  resolveAssetPath,
};
