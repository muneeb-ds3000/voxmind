'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadAutoCheckPref(prefsPath) {
  if (!prefsPath) return true;
  try {
    if (!fs.existsSync(prefsPath)) return true;
    const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    return typeof raw?.autoCheckEnabled === 'boolean' ? raw.autoCheckEnabled : true;
  } catch {
    return true;
  }
}

function saveAutoCheckPref(prefsPath, enabled) {
  if (!prefsPath) return;
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    let existing = {};
    if (fs.existsSync(prefsPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) || {};
      } catch {
        existing = {};
      }
    }
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({ ...existing, autoCheckEnabled: Boolean(enabled) }, null, 2),
      'utf8',
    );
  } catch {
    /* ignore write failures */
  }
}

function normalizeReleaseNotes(notes) {
  if (!notes) return null;
  if (typeof notes === 'string') {
    const cleaned = notes.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned || null;
  }
  if (Array.isArray(notes)) {
    const combined = notes
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          return item.note || item.version || '';
        }
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return combined || null;
  }
  return null;
}

function sanitizeUpdateError(err) {
  const raw = err instanceof Error ? err.message : String(err || '');
  const msg = raw.trim();
  if (!msg) return 'Could not check for updates right now.';
  const lower = msg.toLowerCase();
  if (
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('eai_again') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('err_connection') ||
    lower.includes('network')
  ) {
    return 'Unable to reach the update server. Check your internet connection and try again.';
  }
  if (
    lower.includes('404') ||
    lower.includes('no published versions') ||
    lower.includes('cannot find latest.yml')
  ) {
    return 'No published updates found yet.';
  }
  const firstLine = msg.split(/\r?\n/)[0].trim();
  return firstLine.slice(0, 240) || 'Could not check for updates right now.';
}

class AutoUpdateController {
  constructor({
    isPackaged = false,
    currentVersion = '1.0.0',
    feedUrl = null,
    updater = null,
    prefsPath = null,
    autoCheckEnabled,
    checkDelayMs = 15000,
    onStatus = null,
    onBeforeQuitForUpdate = null,
  } = {}) {
    this.isPackaged = Boolean(isPackaged);
    this.currentVersion = String(currentVersion || '1.0.0');
    this.feedUrl = feedUrl && String(feedUrl).trim() ? String(feedUrl).trim() : null;
    this.updater = updater || null;
    this.prefsPath = prefsPath ? String(prefsPath) : null;
    this.autoCheckEnabled =
      typeof autoCheckEnabled === 'boolean'
        ? autoCheckEnabled
        : loadAutoCheckPref(this.prefsPath);
    this.checkDelayMs = Number.isFinite(checkDelayMs) ? Math.max(0, checkDelayMs) : 15000;
    this.onStatus = typeof onStatus === 'function' ? onStatus : null;
    this.onBeforeQuitForUpdate =
      typeof onBeforeQuitForUpdate === 'function' ? onBeforeQuitForUpdate : null;

    this.supported = Boolean(this.isPackaged || this.feedUrl || this.updater);
    this._listenersAttached = false;
    this._silentCheck = false;
    this._inFlightCheck = null;
    this._inFlightDownload = null;
    this._initialTimer = null;

    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion,
      availableVersion: null,
      releaseNotes: null,
      releaseDate: null,
      percent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      checkedAt: null,
      error: null,
      supported: this.supported,
      autoCheckEnabled: this.autoCheckEnabled,
    };
  }

  getState() {
    return { ...this.state };
  }

  _setState(patch) {
    this.state = {
      ...this.state,
      ...patch,
      supported: this.supported,
      autoCheckEnabled: this.autoCheckEnabled,
    };
    if (this.onStatus) {
      this.onStatus(this.getState());
    }
    return this.getState();
  }

  setAutoCheckEnabled(enabled) {
    this.autoCheckEnabled = Boolean(enabled);
    if (!this.autoCheckEnabled && this._initialTimer) {
      clearTimeout(this._initialTimer);
      this._initialTimer = null;
    }
    saveAutoCheckPref(this.prefsPath, this.autoCheckEnabled);
    return this._setState({ autoCheckEnabled: this.autoCheckEnabled });
  }

  _ensureUpdater() {
    if (!this.supported) return null;
    if (!this.updater) {
      const { autoUpdater } = require('electron-updater');
      this.updater = autoUpdater;
    }

    if (!this._listenersAttached) {
      this._listenersAttached = true;
      const u = this.updater;

      u.autoDownload = false;
      u.autoInstallOnAppQuit = true;
      u.allowPrerelease = false;
      u.allowDowngrade = false;
      if (this.feedUrl) {
        if (!this.isPackaged) {
          u.forceDevUpdateConfig = true;
        }
        if (typeof u.setFeedURL === 'function') {
          u.setFeedURL({ provider: 'generic', url: this.feedUrl });
        }
      }

      u.on('checking-for-update', () => {
        this._setState({
          status: 'checking',
          error: null,
        });
      });

      u.on('update-available', (info) => {
        this._setState({
          status: 'available',
          availableVersion: info?.version ? String(info.version) : null,
          releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
          releaseDate: info?.releaseDate ? String(info.releaseDate) : null,
          percent: 0,
          transferredBytes: 0,
          totalBytes: 0,
          bytesPerSecond: 0,
          checkedAt: new Date().toISOString(),
          error: null,
        });
      });

      u.on('update-not-available', () => {
        this._setState({
          status: 'not-available',
          availableVersion: null,
          releaseNotes: null,
          releaseDate: null,
          percent: 0,
          transferredBytes: 0,
          totalBytes: 0,
          bytesPerSecond: 0,
          checkedAt: new Date().toISOString(),
          error: null,
        });
      });

      u.on('download-progress', (progress) => {
        const pct = Number(progress?.percent ?? 0);
        this._setState({
          status: 'downloading',
          percent: Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 0,
          transferredBytes: Number(progress?.transferred ?? 0) || 0,
          totalBytes: Number(progress?.total ?? 0) || 0,
          bytesPerSecond: Number(progress?.bytesPerSecond ?? 0) || 0,
          error: null,
        });
      });

      u.on('update-downloaded', (info) => {
        this._setState({
          status: 'downloaded',
          availableVersion: info?.version ? String(info.version) : this.state.availableVersion,
          releaseNotes:
            normalizeReleaseNotes(info?.releaseNotes) || this.state.releaseNotes,
          releaseDate: info?.releaseDate ? String(info.releaseDate) : this.state.releaseDate,
          percent: 100,
          bytesPerSecond: 0,
          error: null,
        });
      });

      u.on('error', (err) => {
        if (this._silentCheck) {
          this._setState({
            status: 'idle',
            checkedAt: new Date().toISOString(),
            error: null,
          });
          return;
        }
        this._setState({
          status: 'error',
          checkedAt: new Date().toISOString(),
          error: sanitizeUpdateError(err),
        });
      });
    }

    return this.updater;
  }

  scheduleInitialCheck() {
    if (!this.supported || !this.autoCheckEnabled || this._initialTimer) return;
    this._initialTimer = setTimeout(() => {
      this._initialTimer = null;
      void this.checkForUpdates({ silent: true });
    }, this.checkDelayMs);
    if (typeof this._initialTimer.unref === 'function') {
      this._initialTimer.unref();
    }
  }

  async checkForUpdates({ silent = false } = {}) {
    if (!this.supported) {
      return this._setState({
        status: 'unsupported',
        error: null,
      });
    }

    if (this._inFlightCheck) {
      return this._inFlightCheck;
    }

    const updater = this._ensureUpdater();
    this._silentCheck = Boolean(silent);
    this._setState({ status: 'checking', error: null });

    this._inFlightCheck = (async () => {
      try {
        await updater.checkForUpdates();
        if (this.state.status === 'checking') {
          this._setState({
            status: 'not-available',
            checkedAt: new Date().toISOString(),
          });
        }
      } catch (err) {
        if (this._silentCheck) {
          if (this.state.status !== 'idle') {
            this._setState({
              status: 'idle',
              checkedAt: new Date().toISOString(),
              error: null,
            });
          }
        } else if (this.state.status !== 'error') {
          this._setState({
            status: 'error',
            checkedAt: new Date().toISOString(),
            error: sanitizeUpdateError(err),
          });
        }
      } finally {
        this._silentCheck = false;
        this._inFlightCheck = null;
      }
      return this.getState();
    })();

    return this._inFlightCheck;
  }

  async downloadUpdate() {
    if (!this.supported) {
      return this._setState({ status: 'unsupported', error: null });
    }
    if (this.state.status === 'downloaded') {
      return this.getState();
    }
    if (this._inFlightDownload) {
      return this._inFlightDownload;
    }

    const updater = this._ensureUpdater();
    this._silentCheck = false;
    this._setState({
      status: 'downloading',
      percent: 0,
      error: null,
    });

    this._inFlightDownload = (async () => {
      try {
        await updater.downloadUpdate();
      } catch (err) {
        this._setState({
          status: 'error',
          error: sanitizeUpdateError(err),
        });
      } finally {
        this._inFlightDownload = null;
      }
      return this.getState();
    })();

    return this._inFlightDownload;
  }

  installUpdate() {
    if (!this.supported || this.state.status !== 'downloaded') {
      return false;
    }
    const updater = this._ensureUpdater();
    if (this.onBeforeQuitForUpdate) {
      this.onBeforeQuitForUpdate();
    }
    updater.quitAndInstall(false, true);
    return true;
  }

  dispose() {
    if (this._initialTimer) {
      clearTimeout(this._initialTimer);
      this._initialTimer = null;
    }
  }
}

module.exports = {
  AutoUpdateController,
  normalizeReleaseNotes,
  sanitizeUpdateError,
};
