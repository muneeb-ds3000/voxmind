'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

/**
 * Probe whether a TCP port is currently free on `host`.
 */
function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

/**
 * Allocate `preferredPort` if available, else let the OS assign an ephemeral port.
 */
async function findFreePort(preferredPort = 0, host = '127.0.0.1') {
  if (preferredPort > 0 && (await isPortFree(preferredPort, host))) {
    return preferredPort;
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.once('listening', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    srv.listen(0, host);
  });
}

/**
 * Return true if an HTTP/HTTPS endpoint responds with status < 500.
 */
function isHttpReachable(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let client;
    try {
      client = url.startsWith('https:') ? https : http;
    } catch {
      resolve(false);
      return;
    }
    const req = client.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

/**
 * Poll `url` until reachable, `abortCheck()` returns a reason string, or timeout elapses.
 */
async function waitForHttp(
  url,
  { timeoutMs = 45000, pollMs = 250, abortCheck = null } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (typeof abortCheck === 'function') {
      const abortReason = abortCheck();
      if (abortReason) {
        throw new Error(abortReason);
      }
    }
    if (await isHttpReachable(url, Math.min(1500, pollMs * 4))) {
      return;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  throw new Error(`Timed out waiting for service at ${url}`);
}

module.exports = {
  isPortFree,
  findFreePort,
  isHttpReachable,
  waitForHttp,
};
