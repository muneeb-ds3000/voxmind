'use strict';

/**
 * Lightweight zero-dependency in-process static HTTP server for Next.js
 * `output: 'export'` (`frontend/out`) inside Electron's main process (A7).
 *
 * Eliminates the entire Next.js standalone Node.js child process (~100-150 MB
 * idle RAM & ~1.5s startup savings) while keeping the exact `http://127.0.0.1:3000`
 * origin so existing Chromium `localStorage` tokens, local profiles, themes,
 * and FastAPI CORS origins remain 100% preserved.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
});

const LEGACY_FILE_ROUTE_RE = /^\/app\/files\/(\d+)\/?$/;

function safeResolve(rootResolved, relPath) {
  const cleaned = String(relPath || '').replace(/^\/+/, '');
  const resolved = path.resolve(rootResolved, cleaned);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return null;
  }
  return resolved;
}

function isFile(p) {
  try {
    return Boolean(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function resolveStaticTarget(rootResolved, rawPathname) {
  let pathname;
  try {
    pathname = decodeURIComponent(rawPathname || '/');
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;

  if (pathname === '/' || pathname === '') {
    const idx = safeResolve(rootResolved, 'index.html');
    return isFile(idx) ? idx : null;
  }

  const trimmed = pathname.replace(/\/+$/, '');
  const candidates = [
    safeResolve(rootResolved, trimmed),
    safeResolve(rootResolved, `${trimmed}.html`),
    safeResolve(rootResolved, path.join(trimmed, 'index.html')),
  ];
  for (const cand of candidates) {
    if (isFile(cand)) return cand;
  }
  return null;
}

function startStaticServer({ rootDir, host = '127.0.0.1', port = 0 }) {
  const rootResolved = path.resolve(rootDir);
  if (!isFile(path.join(rootResolved, 'index.html'))) {
    throw new Error(
      `Compiled static frontend missing at ${path.join(rootResolved, 'index.html')}. Run "npm run build" inside frontend/ first.`,
    );
  }

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `http://${host}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    // Transparently redirect legacy `/app/files/<id>` bookmarks/links to static `/app/files/view?id=<id>`
    const legacyMatch = parsedUrl.pathname.match(LEGACY_FILE_ROUTE_RE);
    if (legacyMatch) {
      const qs = new URLSearchParams(parsedUrl.search);
      qs.set('id', legacyMatch[1]);
      res.writeHead(302, { Location: `/app/files/view?${qs.toString()}` });
      res.end();
      return;
    }

    let target = resolveStaticTarget(rootResolved, parsedUrl.pathname);
    let statusCode = 200;

    if (!target) {
      statusCode = 404;
      const notFoundPage = safeResolve(rootResolved, '404.html');
      if (isFile(notFoundPage)) {
        target = notFoundPage;
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
    }

    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isImmutable = parsedUrl.pathname.startsWith('/_next/static/');
    const cacheControl = isImmutable
      ? 'public, max-age=31536000, immutable'
      : ext === '.html' || ext === '.txt'
        ? 'no-cache'
        : 'public, max-age=3600';

    fs.stat(target, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(statusCode, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Cache-Control': cacheControl,
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(target);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      const origin = `http://${host}:${boundPort}`;
      resolve({
        server,
        origin,
        port: boundPort,
        close: () =>
          new Promise((done) => {
            try {
              server.close(() => done());
              if (typeof server.closeAllConnections === 'function') {
                server.closeAllConnections();
              }
            } catch {
              done();
            }
          }),
      });
    });
  });
}

module.exports = {
  startStaticServer,
  resolveStaticTarget,
};
