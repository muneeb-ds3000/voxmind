'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const { findFreePort, isPortFree } = require('../src/ports');
const { resolveRuntimePaths, syncStandaloneAssets } = require('../src/runtimePaths');
const { ProcessManager, resolveDataDir } = require('../src/processManager');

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
});
