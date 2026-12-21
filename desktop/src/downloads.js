'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BLOCKED_EXECUTABLE_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse',
  '.wsf', '.wsh', '.msi', '.msp', '.scr', '.hta', '.lnk', '.pif', '.cpl', '.reg',
  '.dll', '.jar', '.msc', '.inf', '.scf', '.url',
]);

function isBlockedExecutableExt(filePath) {
  return BLOCKED_EXECUTABLE_EXTS.has(path.extname(String(filePath || '')).toLowerCase());
}

/**
 * Validate that a file path exists, points to a regular non-executable file,
 * and (when ``allowedPaths`` is provided) was downloaded in the current session.
 *
 * @param {unknown} filePath
 * @param {Set<string> | null} [allowedPaths]
 * @returns {{ ok: true, resolvedPath: string } | { ok: false, error: string }}
 */
function validateOpenFileTarget(filePath, allowedPaths = null) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return { ok: false, error: 'File path is missing.' };
  }
  let resolvedPath = path.resolve(filePath.trim());
  try {
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      return { ok: false, error: 'File no longer exists at this location.' };
    }
    try {
      resolvedPath = fs.realpathSync(resolvedPath);
    } catch {
      // Fall back to path.resolve if realpath fails on virtual mount.
    }
    if (isBlockedExecutableExt(resolvedPath)) {
      return {
        ok: false,
        error:
          'Opening executable or script files directly is blocked for safety. Use Show in folder instead.',
      };
    }
    if (allowedPaths instanceof Set && !allowedPaths.has(resolvedPath)) {
      return {
        ok: false,
        error: 'Only files downloaded in this VoxMind session can be opened directly.',
      };
    }
    return { ok: true, resolvedPath };
  } catch {
    return { ok: false, error: 'File could not be accessed at this location.' };
  }
}

/**
 * Validate a target path before revealing it in the OS file explorer. If the
 * file was moved or deleted, fall back to its parent folder if that exists.
 *
 * @param {unknown} filePath
 * @returns {{ ok: true, resolvedPath: string, isFile: boolean } | { ok: false, error: string }}
 */
function validateRevealTarget(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return { ok: false, error: 'File path is missing.' };
  }
  const resolvedPath = path.resolve(filePath.trim());
  try {
    if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()) {
      return { ok: true, resolvedPath, isFile: true };
    }
    const parentDir = path.dirname(resolvedPath);
    if (fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory()) {
      return { ok: true, resolvedPath: parentDir, isFile: false };
    }
    return { ok: false, error: 'Download folder no longer exists.' };
  } catch {
    return { ok: false, error: 'Download location could not be accessed.' };
  }
}

/**
 * Normalize a completed Electron DownloadItem into the renderer payload shape.
 *
 * @param {import('electron').DownloadItem} item
 */
function buildDownloadPayload(item) {
  const filePath =
    typeof item?.getSavePath === 'function' ? String(item.getSavePath() || '') : '';
  const rawFilename =
    typeof item?.getFilename === 'function' ? String(item.getFilename() || '') : '';
  const filename = rawFilename || (filePath ? path.basename(filePath) : 'Download');

  let totalBytes = 0;
  if (typeof item?.getTotalBytes === 'function' && item.getTotalBytes() > 0) {
    totalBytes = item.getTotalBytes();
  } else if (
    typeof item?.getReceivedBytes === 'function' &&
    item.getReceivedBytes() > 0
  ) {
    totalBytes = item.getReceivedBytes();
  } else if (filePath) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile()) totalBytes = stat.size;
    } catch {
      totalBytes = 0;
    }
  }

  const mimeType =
    typeof item?.getMimeType === 'function' ? String(item.getMimeType() || '') : '';

  return {
    filename,
    filePath,
    totalBytes,
    mimeType,
    completedAt: new Date().toISOString(),
  };
}

/**
 * Listen for completed downloads on the Electron session and notify the main
 * window once each download finishes cleanly.
 *
 * @param {import('electron').Session} ses
 * @param {() => import('electron').BrowserWindow | null | undefined} getWindow
 * @returns {() => void}
 */
function attachDownloadTracking(ses, getWindow, recordedDownloads = null) {
  if (!ses || typeof ses.on !== 'function') return () => {};

  const onWillDownload = (_event, item) => {
    if (!item || typeof item.once !== 'function') return;
    item.once('done', (_doneEvent, state) => {
      if (state !== 'completed') return;
      const payload = buildDownloadPayload(item);
      if (!payload.filePath) return;
      if (recordedDownloads instanceof Set) {
        try {
          recordedDownloads.add(fs.realpathSync(path.resolve(payload.filePath)));
        } catch {
          recordedDownloads.add(path.resolve(payload.filePath));
        }
      }
      const win = typeof getWindow === 'function' ? getWindow() : null;
      if (
        win &&
        !win.isDestroyed() &&
        win.webContents &&
        !win.webContents.isDestroyed()
      ) {
        win.webContents.send('desktop:downloadComplete', payload);
      }
    });
  };

  ses.on('will-download', onWillDownload);
  return () => {
    if (typeof ses.removeListener === 'function') {
      ses.removeListener('will-download', onWillDownload);
    }
  };
}

module.exports = {
  attachDownloadTracking,
  buildDownloadPayload,
  isBlockedExecutableExt,
  validateOpenFileTarget,
  validateRevealTarget,
};
