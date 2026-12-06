'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');
const zlib = require('node:zlib');

const {
  CudaRunnerInstaller,
  crc32Buffer,
  readInstalledCudaRunner,
  selectCudaBackend,
} = require('../src/cudaRunner');
const { ProcessManager } = require('../src/processManager');

/**
 * Build a minimal valid ZIP archive containing STORE (0) and DEFLATE (8) entries.
 */
function buildSyntheticZip(files) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const f of files) {
    const raw = Buffer.from(f.content);
    const method = f.method === 8 ? 8 : 0;
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = typeof f.overrideCrc === 'number' ? f.overrideCrc : crc32Buffer(raw);
    const nameBuf = Buffer.from(f.name, 'utf8');

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc >>> 0, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    localChunks.push(lfh, comp);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc >>> 0, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);
    cdChunks.push(cdh);

    offset += lfh.length + comp.length;
  }

  const cdOffset = offset;
  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

async function withRangeZipServer(zipBuffer, fn) {
  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Length': String(zipBuffer.length),
        'Accept-Ranges': 'bytes',
      });
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d+)/.exec(range);
      if (m) {
        const start = Number(m[1]);
        const end = Math.min(zipBuffer.length - 1, Number(m[2]));
        const slice = zipBuffer.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${zipBuffer.length}`,
          'Content-Length': String(slice.length),
        });
        res.end(slice);
        return;
      }
    }
    res.writeHead(200, { 'Content-Length': String(zipBuffer.length) });
    res.end(zipBuffer);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}/ollama-windows-amd64.zip`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('cudaRunner helper & Range ZIP extractor', () => {
  it('picks cuda_v13 for CUDA >= 13 and cuda_v12 otherwise', () => {
    assert.equal(selectCudaBackend(13), 'cuda_v13');
    assert.equal(selectCudaBackend(14), 'cuda_v13');
    assert.equal(selectCudaBackend(12), 'cuda_v12');
    assert.equal(selectCudaBackend(null), 'cuda_v12');
  });

  it('extracts STORE and DEFLATE entries with CRC-32 verification and writes manifest', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-cuda-ok-'));
    try {
      const fakeBin = path.join(tmpDir, 'bundled-ollama.exe');
      fs.writeFileSync(fakeBin, 'stub');

      const zipBuf = buildSyntheticZip([
        { name: 'lib/ollama/vulkan/ignored.dll', content: 'skip-me', method: 0 },
        { name: 'lib/ollama/cuda_v13/ggml-cuda.dll', content: 'STORE_PAYLOAD_1234', method: 0 },
        {
          name: 'lib/ollama/cuda_v13/cudart64_13.dll',
          content: 'DEFLATE_PAYLOAD_'.repeat(32),
          method: 8,
        },
      ]);

      await withRangeZipServer(zipBuf, async (zipUrl) => {
        const events = [];
        const installer = new CudaRunnerInstaller({
          dataDir: tmpDir,
          onProgress: (st) => events.push({ ...st }),
        });
        const finalState = await installer.downloadAndInstall({
          bundledOllamaBin: fakeBin,
          backend: 'cuda_v13',
          version: '0.40.16',
          zipUrl,
        });

        assert.equal(finalState.status, 'installed');
        assert.equal(finalState.backend, 'cuda_v13');
        assert.equal(finalState.version, '0.40.16');
        assert.ok(events.some((e) => e.status === 'downloading'));
      });

      const installed = readInstalledCudaRunner(tmpDir, '0.40.16');
      assert.equal(installed.installed, true);
      assert.equal(installed.backend, 'cuda_v13');
      assert.equal(installed.versionMatches, true);
      assert.ok(fs.existsSync(path.join(tmpDir, 'ollama-cuda', 'ollama.exe')));
      assert.equal(
        fs.readFileSync(path.join(tmpDir, 'ollama-cuda', 'lib', 'ollama', 'cuda_v13', 'ggml-cuda.dll'), 'utf8'),
        'STORE_PAYLOAD_1234',
      );
      assert.equal(
        fs.readFileSync(path.join(tmpDir, 'ollama-cuda', 'lib', 'ollama', 'cuda_v13', 'cudart64_13.dll'), 'utf8'),
        'DEFLATE_PAYLOAD_'.repeat(32),
      );

      const mismatch = readInstalledCudaRunner(tmpDir, '0.41.0');
      assert.equal(mismatch.installed, true);
      assert.equal(mismatch.versionMatches, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects CRC-32 mismatches and cleans up staging directory', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-cuda-crc-'));
    try {
      const fakeBin = path.join(tmpDir, 'bundled-ollama.exe');
      fs.writeFileSync(fakeBin, 'stub');

      const zipBuf = buildSyntheticZip([
        {
          name: 'lib/ollama/cuda_v13/bad.dll',
          content: 'CORRUPT_CHECK',
          method: 8,
          overrideCrc: 0xdeadbeef,
        },
      ]);

      await withRangeZipServer(zipBuf, async (zipUrl) => {
        const installer = new CudaRunnerInstaller({ dataDir: tmpDir });
        await assert.rejects(
          () =>
            installer.downloadAndInstall({
              bundledOllamaBin: fakeBin,
              backend: 'cuda_v13',
              version: '0.40.16',
              zipUrl,
            }),
          /CRC-32 mismatch/i,
        );
        assert.equal(installer.getState().status, 'error');
      });

      assert.equal(fs.existsSync(path.join(tmpDir, 'ollama-cuda')), false);
      assert.equal(fs.existsSync(path.join(tmpDir, 'ollama-cuda.staging')), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('ProcessManager CUDA vs Vulkan runner selection', () => {
  it('selects installed version-matched CUDA binary and falls back to Vulkan on mismatch/disable', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-pm-cuda-'));
    try {
      const bundledExe = path.join(tmpDir, 'resources', 'ollama', 'ollama.exe');
      fs.mkdirSync(path.dirname(bundledExe), { recursive: true });
      fs.writeFileSync(bundledExe, 'bundled');

      const cudaDir = path.join(tmpDir, 'ollama-cuda');
      const dllDir = path.join(cudaDir, 'lib', 'ollama', 'cuda_v13');
      fs.mkdirSync(dllDir, { recursive: true });
      const cudaExe = path.join(cudaDir, 'ollama.exe');
      fs.writeFileSync(cudaExe, 'cuda');
      fs.writeFileSync(path.join(dllDir, 'ggml-cuda.dll'), 'dll');
      fs.writeFileSync(
        path.join(cudaDir, 'version.json'),
        JSON.stringify({ version: '0.40.16', backend: 'cuda_v13', sizeBytes: 4096 }),
      );

      const pm = new ProcessManager({
        dataDir: tmpDir,
        preferCudaRunner: true,
        runtimePaths: { mode: 'repo', isPackaged: false, dataDir: tmpDir },
      });
      pm.bundledOllamaVersion = '0.40.16';
      const paths = { ollamaBin: bundledExe, ollamaBundled: true };
      pm.ollamaPaths = paths;

      const first = pm._resolveEffectiveOllamaBin(paths);
      assert.equal(first.isCuda, true);
      assert.equal(first.ollamaBin, cudaExe);
      assert.equal(first.cudaBackend, 'cuda_v13');

      pm.preferCudaRunner = false;
      const disabled = pm._resolveEffectiveOllamaBin(paths);
      assert.equal(disabled.isCuda, false);
      assert.equal(disabled.ollamaBin, bundledExe);

      pm.preferCudaRunner = true;
      pm.bundledOllamaVersion = '0.99.0';
      const versionMismatch = pm._resolveEffectiveOllamaBin(paths);
      assert.equal(versionMismatch.isCuda, false);
      assert.equal(versionMismatch.ollamaBin, bundledExe);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
