'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const zlib = require('node:zlib');

const DEFAULT_OLLAMA_VERSION = '0.40.16';
const CUDA_RUNNER_DIR_NAME = 'ollama-cuda';
const APPROX_DOWNLOAD_BYTES = Object.freeze({
  cuda_v13: Math.round(609.5 * 1024 * 1024),
  cuda_v12: Math.round(893.7 * 1024 * 1024),
});

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, buf) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function crc32Buffer(buf) {
  return crc32Update(0, buf);
}

function buildOllamaReleaseZipUrl(version = DEFAULT_OLLAMA_VERSION) {
  const clean = String(version || DEFAULT_OLLAMA_VERSION).trim().replace(/^v/i, '');
  return `https://github.com/ollama/ollama/releases/download/v${clean}/ollama-windows-amd64.zip`;
}

function detectBundledOllamaVersion(ollamaBin) {
  if (!ollamaBin || !fs.existsSync(ollamaBin)) return DEFAULT_OLLAMA_VERSION;
  try {
    const out = execFileSync(ollamaBin, ['--version'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    const m = /(\d+\.\d+\.\d+)/.exec(String(out || ''));
    return m ? m[1] : DEFAULT_OLLAMA_VERSION;
  } catch {
    return DEFAULT_OLLAMA_VERSION;
  }
}

function selectCudaBackend(cudaDriverMajor) {
  const major = Number(cudaDriverMajor);
  if (Number.isFinite(major) && major >= 13) {
    return 'cuda_v13';
  }
  return 'cuda_v12';
}

function readInstalledCudaRunner(dataDir, expectedVersion = null) {
  const empty = {
    installed: false,
    version: null,
    backend: null,
    versionMatches: false,
    sizeBytes: 0,
    ollamaBin: null,
  };
  if (!dataDir) return empty;
  const rootDir = path.join(dataDir, CUDA_RUNNER_DIR_NAME);
  const metaFile = path.join(rootDir, 'version.json');
  const ollamaBin = path.join(rootDir, 'ollama.exe');
  if (!fs.existsSync(metaFile) || !fs.existsSync(ollamaBin)) return empty;

  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const backend = meta?.backend;
    const version = meta?.version ? String(meta.version) : null;
    if (backend !== 'cuda_v12' && backend !== 'cuda_v13') return empty;
    const libBackendDir = path.join(rootDir, 'lib', 'ollama', backend);
    if (!fs.existsSync(libBackendDir)) return empty;
    const dlls = fs
      .readdirSync(libBackendDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.dll'));
    if (dlls.length === 0) return empty;

    let sizeBytes = Number(meta?.sizeBytes || 0);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      sizeBytes = dlls.reduce((sum, d) => {
        try {
          return sum + fs.statSync(path.join(libBackendDir, d.name)).size;
        } catch {
          return sum;
        }
      }, 0);
    }

    const versionMatches = expectedVersion ? version === String(expectedVersion) : true;
    return {
      installed: true,
      version,
      backend,
      versionMatches,
      sizeBytes,
      ollamaBin,
    };
  } catch {
    return empty;
  }
}

/**
 * Parse EOCD and Central Directory records from a ZIP tail buffer.
 * Returns `{ entries }` or `{ needRange: { start, end } }` if the Central
 * Directory starts before `bufferStartOffset`.
 */
function parseZipCentralDirectory(tailBuf, totalFileSize, bufferStartOffset = 0) {
  let eocdIdx = -1;
  for (let i = tailBuf.length - 22; i >= 0; i -= 1) {
    if (
      tailBuf[i] === 0x50 &&
      tailBuf[i + 1] === 0x4b &&
      tailBuf[i + 2] === 0x05 &&
      tailBuf[i + 3] === 0x06
    ) {
      eocdIdx = i;
      break;
    }
  }
  if (eocdIdx < 0) {
    throw new Error('ZIP End-of-Central-Directory signature not found.');
  }

  const cdSize = tailBuf.readUInt32LE(eocdIdx + 12);
  const cdOffset = tailBuf.readUInt32LE(eocdIdx + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported by range installer.');
  }
  if (cdOffset + cdSize > totalFileSize) {
    throw new Error('Corrupt ZIP central directory bounds.');
  }

  const relOffset = cdOffset - bufferStartOffset;
  if (relOffset < 0 || relOffset + cdSize > tailBuf.length) {
    return { needRange: { start: cdOffset, end: cdOffset + cdSize - 1 } };
  }

  const entries = parseCentralDirectorySlice(tailBuf.subarray(relOffset, relOffset + cdSize));
  return { entries };
}

function parseCentralDirectorySlice(cdBuf) {
  const entries = [];
  let pos = 0;
  while (pos + 46 <= cdBuf.length) {
    if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = cdBuf.readUInt16LE(pos + 10);
    const crc32 = cdBuf.readUInt32LE(pos + 16) >>> 0;
    const compressedSize = cdBuf.readUInt32LE(pos + 20);
    const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
    const fnLen = cdBuf.readUInt16LE(pos + 28);
    const exLen = cdBuf.readUInt16LE(pos + 30);
    const cmLen = cdBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
    const name = cdBuf.subarray(pos + 46, pos + 46 + fnLen).toString('utf8');
    entries.push({
      name,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + fnLen + exLen + cmLen;
  }
  return entries;
}

function _isAllowedHttpTarget(parsedUrl) {
  if (parsedUrl.protocol === 'https:') return true;
  return (
    parsedUrl.protocol === 'http:' &&
    (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost')
  );
}

function _requestWithRedirects(
  targetUrl,
  { method = 'GET', headers = {}, signal = null, onActiveReq = null } = {},
  redirectsLeft = 8,
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Download cancelled.'));
      return;
    }
    const parsed = new URL(targetUrl);
    if (!_isAllowedHttpTarget(parsed)) {
      reject(new Error(`Refusing non-HTTPS URL: ${parsed.protocol}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(
      parsed,
      {
        method,
        headers: {
          'User-Agent': 'VoxMind/1.0',
          ...headers,
        },
        timeout: 30000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects while contacting download mirror.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          _requestWithRedirects(
            nextUrl,
            { method, headers, signal, onActiveReq },
            redirectsLeft - 1,
          ).then(resolve, reject);
          return;
        }
        resolve({ res, finalUrl: parsed.toString() });
      },
    );
    onActiveReq?.(req);
    const onAbort = () => {
      req.destroy(new Error('Download cancelled.'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('timeout', () => {
      req.destroy(new Error('Network timeout contacting Ollama release server.'));
    });
    req.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    resCleanupOnAbort();
    function resCleanupOnAbort() {
      req.on('response', (r) => {
        if (signal) {
          r.once('close', () => signal.removeEventListener('abort', onAbort));
        }
      });
    }
    req.end();
  });
}

async function _readResponseBuffer(res, signal = null) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const onAbort = () => reject(new Error('Download cancelled.'));
    if (signal) {
      if (signal.aborted) return reject(new Error('Download cancelled.'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(Buffer.concat(chunks));
    });
    res.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
  });
}

function _stageBaseFromBundled(bundledOllamaBin, stagingDir) {
  if (!bundledOllamaBin || !fs.existsSync(bundledOllamaBin)) {
    throw new Error('Bundled Ollama binary is missing; cannot stage CUDA runner.');
  }
  const bundledDir = path.dirname(bundledOllamaBin);
  const bundledLibDir = path.join(bundledDir, 'lib', 'ollama');
  const stageLibDir = path.join(stagingDir, 'lib', 'ollama');
  fs.mkdirSync(stageLibDir, { recursive: true });
  fs.copyFileSync(bundledOllamaBin, path.join(stagingDir, 'ollama.exe'));

  if (fs.existsSync(bundledLibDir)) {
    for (const entry of fs.readdirSync(bundledLibDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        fs.copyFileSync(
          path.join(bundledLibDir, entry.name),
          path.join(stageLibDir, entry.name),
        );
      }
    }
  }
}

async function _extractZipEntryToFile(
  finalUrl,
  entry,
  destPath,
  { signal, onActiveReq, onBytes } = {},
) {
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`);
  }
  const safeName = path.basename(entry.name);
  if (!safeName || safeName !== entry.name.split('/').pop() || entry.name.includes('..')) {
    throw new Error(`Unsafe archive entry name: ${entry.name}`);
  }

  // Read the 30-byte Local File Header to determine exact variable header size.
  const { res: lfhRes } = await _requestWithRedirects(finalUrl, {
    headers: { Range: `bytes=${entry.localHeaderOffset}-${entry.localHeaderOffset + 29}` },
    signal,
    onActiveReq,
  });
  if (lfhRes.statusCode !== 206 && lfhRes.statusCode !== 200) {
    lfhRes.resume();
    throw new Error(`Range request failed for ${safeName} (HTTP ${lfhRes.statusCode})`);
  }
  const lfhBuf = await _readResponseBuffer(lfhRes, signal);
  if (lfhBuf.length < 30 || lfhBuf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error(`Invalid ZIP local file header for ${safeName}`);
  }
  const fnLen = lfhBuf.readUInt16LE(26);
  const exLen = lfhBuf.readUInt16LE(28);
  const dataStart = entry.localHeaderOffset + 30 + fnLen + exLen;

  if (entry.compressedSize === 0) {
    fs.writeFileSync(destPath, Buffer.alloc(0));
    if (entry.uncompressedSize !== 0 || entry.crc32 !== 0) {
      throw new Error(`Size/CRC mismatch on empty entry ${safeName}`);
    }
    return;
  }

  const dataEnd = dataStart + entry.compressedSize - 1;
  const { res: dataRes } = await _requestWithRedirects(finalUrl, {
    headers: { Range: `bytes=${dataStart}-${dataEnd}` },
    signal,
    onActiveReq,
  });
  if (dataRes.statusCode !== 206 && dataRes.statusCode !== 200) {
    dataRes.resume();
    throw new Error(`Range payload failed for ${safeName} (HTTP ${dataRes.statusCode})`);
  }

  let runningCrc = 0;
  let totalOutBytes = 0;

  await new Promise((resolve, reject) => {
    const outStream = fs.createWriteStream(destPath);
    const inflater = entry.method === 8 ? zlib.createInflateRaw() : null;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      dataRes.destroy();
      inflater?.destroy();
      outStream.destroy();
      reject(err);
    };

    const onAbort = () => fail(new Error('Download cancelled.'));
    if (signal) {
      if (signal.aborted) return fail(new Error('Download cancelled.'));
      signal.addEventListener('abort', onAbort, { once: true });
    }

    dataRes.on('data', (compressedChunk) => {
      onBytes?.(compressedChunk.length);
    });
    dataRes.on('error', fail);

    const decodedStream = inflater ? dataRes.pipe(inflater) : dataRes;
    if (inflater) {
      inflater.on('error', fail);
    }

    decodedStream.on('data', (plainChunk) => {
      runningCrc = crc32Update(runningCrc, plainChunk);
      totalOutBytes += plainChunk.length;
    });
    decodedStream.pipe(outStream);
    outStream.on('error', fail);
    outStream.on('finish', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        resolve();
      }
    });
  });

  if (totalOutBytes !== entry.uncompressedSize) {
    throw new Error(
      `Size mismatch for ${safeName}: expected ${entry.uncompressedSize}, got ${totalOutBytes}`,
    );
  }
  if ((runningCrc >>> 0) !== (entry.crc32 >>> 0)) {
    throw new Error(
      `CRC-32 mismatch for ${safeName}: expected ${entry.crc32}, got ${runningCrc}`,
    );
  }
}

async function swapStagingDirectory(stagingDir, finalDir) {
  const backupDir = `${finalDir}.prev`;
  const removeWithRetry = async (dir) => {
    if (!fs.existsSync(dir)) return;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        return;
      } catch (err) {
        if (attempt === 7) throw err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  };

  await removeWithRetry(backupDir);
  if (fs.existsSync(finalDir)) {
    fs.renameSync(finalDir, backupDir);
  }
  try {
    fs.renameSync(stagingDir, finalDir);
  } catch (err) {
    if (fs.existsSync(backupDir) && !fs.existsSync(finalDir)) {
      fs.renameSync(backupDir, finalDir);
    }
    throw err;
  }
  await removeWithRetry(backupDir);
}

class CudaRunnerInstaller {
  constructor({ dataDir, onProgress = null } = {}) {
    this.dataDir = dataDir;
    this.onProgress = onProgress;
    this._abortController = null;
    this._activeReq = null;
    this._running = false;
    this.state = {
      status: 'idle',
      backend: null,
      version: null,
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      etaSeconds: null,
      currentFile: null,
      error: null,
    };
  }

  getState() {
    return { ...this.state };
  }

  _emit(patch = {}) {
    this.state = { ...this.state, ...patch };
    if (typeof this.onProgress === 'function') {
      try {
        this.onProgress(this.getState());
      } catch {
        /* ignore listener errors */
      }
    }
  }

  cancel() {
    if (!this._running || !this._abortController) return false;
    this._abortController.abort();
    if (this._activeReq) {
      try {
        this._activeReq.destroy(new Error('Download cancelled.'));
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  async remove({ beforeSwap = null } = {}) {
    if (this._running) {
      throw new Error('Cannot remove CUDA accelerator while a download is running.');
    }
    if (beforeSwap) {
      await beforeSwap();
    }
    const finalDir = path.join(this.dataDir, CUDA_RUNNER_DIR_NAME);
    const stagingDir = path.join(this.dataDir, `${CUDA_RUNNER_DIR_NAME}.staging`);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
        if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (attempt === 7) throw err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    this._emit({
      status: 'idle',
      backend: null,
      version: null,
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      etaSeconds: null,
      currentFile: null,
      error: null,
    });
    return this.getState();
  }

  async downloadAndInstall({
    bundledOllamaBin,
    backend = 'cuda_v13',
    version = null,
    zipUrl = null,
    beforeSwap = null,
  }) {
    if (this._running) {
      throw new Error('A CUDA accelerator download is already in progress.');
    }
    if (backend !== 'cuda_v12' && backend !== 'cuda_v13') {
      throw new Error(`Invalid CUDA backend: ${backend}`);
    }

    const resolvedVersion = version || detectBundledOllamaVersion(bundledOllamaBin);
    const url = zipUrl || buildOllamaReleaseZipUrl(resolvedVersion);
    const approxBytes = APPROX_DOWNLOAD_BYTES[backend] || APPROX_DOWNLOAD_BYTES.cuda_v13;

    this._running = true;
    this._abortController = new AbortController();
    const signal = this._abortController.signal;
    const stagingDir = path.join(this.dataDir, `${CUDA_RUNNER_DIR_NAME}.staging`);
    const finalDir = path.join(this.dataDir, CUDA_RUNNER_DIR_NAME);

    this._emit({
      status: 'downloading',
      backend,
      version: resolvedVersion,
      percent: 0,
      downloadedBytes: 0,
      totalBytes: approxBytes,
      bytesPerSecond: 0,
      etaSeconds: null,
      currentFile: 'Connecting to Ollama release…',
      error: null,
    });

    const onActiveReq = (req) => {
      this._activeReq = req;
    };

    try {
      const { res: headRes, finalUrl } = await _requestWithRedirects(url, {
        method: 'HEAD',
        signal,
        onActiveReq,
      });
      headRes.resume();
      if (headRes.statusCode !== 200) {
        throw new Error(`Could not inspect Ollama release archive (HTTP ${headRes.statusCode}).`);
      }
      const totalArchiveBytes = Number(headRes.headers['content-length'] || 0);
      if (!Number.isFinite(totalArchiveBytes) || totalArchiveBytes <= 100) {
        throw new Error('Release archive size unavailable.');
      }

      const tailLen = Math.min(65536, totalArchiveBytes);
      const tailStart = totalArchiveBytes - tailLen;
      const { res: tailRes } = await _requestWithRedirects(finalUrl, {
        headers: { Range: `bytes=${tailStart}-${totalArchiveBytes - 1}` },
        signal,
        onActiveReq,
      });
      if (tailRes.statusCode !== 206) {
        tailRes.resume();
        throw new Error('Download mirror does not support HTTP byte-range requests.');
      }
      const tailBuf = await _readResponseBuffer(tailRes, signal);

      let parsedCd = parseZipCentralDirectory(tailBuf, totalArchiveBytes, tailStart);
      if (parsedCd.needRange) {
        const { start, end } = parsedCd.needRange;
        const { res: cdRes } = await _requestWithRedirects(finalUrl, {
          headers: { Range: `bytes=${start}-${end}` },
          signal,
          onActiveReq,
        });
        if (cdRes.statusCode !== 206) {
          cdRes.resume();
          throw new Error('Could not read archive directory.');
        }
        const cdBuf = await _readResponseBuffer(cdRes, signal);
        parsedCd = { entries: parseCentralDirectorySlice(cdBuf) };
      }

      const entryRegex = new RegExp(`^lib/ollama/${backend}/([^/]+)$`);
      const targetEntries = parsedCd.entries.filter(
        (e) => entryRegex.test(e.name) && e.uncompressedSize > 0,
      );
      if (targetEntries.length === 0) {
        throw new Error(`Archive contained no ${backend} libraries.`);
      }

      const totalCompBytes = targetEntries.reduce((acc, e) => acc + e.compressedSize, 0);
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });
      this._emit({ currentFile: 'Preparing local Ollama host binaries…', totalBytes: totalCompBytes });
      _stageBaseFromBundled(bundledOllamaBin, stagingDir);

      const destLibDir = path.join(stagingDir, 'lib', 'ollama', backend);
      fs.mkdirSync(destLibDir, { recursive: true });

      let downloadedBytes = 0;
      const startedAt = Date.now();
      let lastEmitAt = startedAt;
      let emaBps = 0;
      let lastWindowAt = startedAt;
      let lastWindowBytes = 0;

      for (const entry of targetEntries) {
        const fileName = path.basename(entry.name);
        this._emit({
          status: 'downloading',
          currentFile: fileName,
          totalBytes: totalCompBytes,
        });
        const destFile = path.join(destLibDir, fileName);
        await _extractZipEntryToFile(finalUrl, entry, destFile, {
          signal,
          onActiveReq,
          onBytes: (n) => {
            downloadedBytes += n;
            const now = Date.now();
            if (now - lastEmitAt >= 200) {
              const dt = Math.max(0.05, (now - lastWindowAt) / 1000);
              const instBps = (downloadedBytes - lastWindowBytes) / dt;
              emaBps = emaBps > 0 ? 0.3 * instBps + 0.7 * emaBps : instBps;
              lastWindowAt = now;
              lastWindowBytes = downloadedBytes;
              lastEmitAt = now;
              const pct = totalCompBytes > 0
                ? Math.min(99.9, Math.round((downloadedBytes / totalCompBytes) * 1000) / 10)
                : 0;
              const remaining = Math.max(0, totalCompBytes - downloadedBytes);
              const eta = emaBps > 0 ? Math.round(remaining / emaBps) : null;
              this._emit({
                downloadedBytes,
                totalBytes: totalCompBytes,
                percent: pct,
                bytesPerSecond: Math.round(emaBps),
                etaSeconds: eta,
              });
            }
          },
        });
      }

      const installedBytes = targetEntries.reduce((sum, e) => sum + e.uncompressedSize, 0);
      fs.writeFileSync(
        path.join(stagingDir, 'version.json'),
        JSON.stringify(
          {
            version: resolvedVersion,
            backend,
            installedAt: new Date().toISOString(),
            fileCount: targetEntries.length,
            sizeBytes: installedBytes,
          },
          null,
          2,
        ),
        'utf8',
      );

      this._emit({ status: 'extracting', currentFile: 'Activating CUDA accelerator…', percent: 99.9 });
      if (beforeSwap) {
        await beforeSwap();
      }
      await swapStagingDirectory(stagingDir, finalDir);

      this._emit({
        status: 'installed',
        downloadedBytes: totalCompBytes,
        totalBytes: totalCompBytes,
        percent: 100,
        bytesPerSecond: 0,
        etaSeconds: 0,
        currentFile: null,
        error: null,
      });
      return this.getState();
    } catch (err) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      const aborted = Boolean(signal.aborted);
      this._emit({
        status: aborted ? 'cancelled' : 'error',
        bytesPerSecond: 0,
        etaSeconds: null,
        currentFile: null,
        error: aborted ? null : err?.message || 'CUDA download failed.',
      });
      throw err;
    } finally {
      this._running = false;
      this._abortController = null;
      this._activeReq = null;
    }
  }
}

module.exports = {
  DEFAULT_OLLAMA_VERSION,
  CUDA_RUNNER_DIR_NAME,
  APPROX_DOWNLOAD_BYTES,
  crc32Buffer,
  crc32Update,
  parseZipCentralDirectory,
  parseCentralDirectorySlice,
  detectBundledOllamaVersion,
  selectCudaBackend,
  readInstalledCudaRunner,
  buildOllamaReleaseZipUrl,
  CudaRunnerInstaller,
};
