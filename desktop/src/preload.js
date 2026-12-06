'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function readArgValue(prefix) {
  const match = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : '';
}

const apiBaseUrl = readArgValue('--voxmind-api-url=') || 'http://127.0.0.1:8000';
const version = readArgValue('--voxmind-version=') || '1.0.0';
const rawRamGb = Number(readArgValue('--voxmind-ram-gb='));
const systemRamGb = Number.isFinite(rawRamGb) && rawRamGb > 0 ? rawRamGb : null;

contextBridge.exposeInMainWorld(
  'voxmindDesktop',
  Object.freeze({
    isDesktop: true,
    apiBaseUrl,
    version,
    platform: process.platform,
    systemRamGb,
    setTheme: (theme) => ipcRenderer.invoke('desktop:setTheme', String(theme || 'paper')),
    writeClipboard: (payload) => ipcRenderer.invoke('desktop:writeClipboard', payload),
    openExternal: (url) => ipcRenderer.invoke('desktop:openExternal', url),
    openDataFolder: () => ipcRenderer.invoke('desktop:openDataFolder'),
    openLogsFolder: () => ipcRenderer.invoke('desktop:openLogsFolder'),
    openFile: (filePath) => ipcRenderer.invoke('desktop:openFile', filePath),
    showInFolder: (filePath) => ipcRenderer.invoke('desktop:showInFolder', filePath),
    getOllamaAccelState: () => ipcRenderer.invoke('desktop:getOllamaAccelState'),
    setIgpuAcceleration: (enabled) =>
      ipcRenderer.invoke('desktop:setIgpuAcceleration', Boolean(enabled)),
    setCudaRunnerEnabled: (enabled) =>
      ipcRenderer.invoke('desktop:setCudaRunnerEnabled', Boolean(enabled)),
    downloadCudaRunner: (opts) => ipcRenderer.invoke('desktop:downloadCudaRunner', opts || {}),
    cancelCudaRunnerDownload: () => ipcRenderer.invoke('desktop:cancelCudaRunnerDownload'),
    removeCudaRunner: () => ipcRenderer.invoke('desktop:removeCudaRunner'),
    onCudaRunnerProgress: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('desktop:cudaRunnerProgress', listener);
      return () => ipcRenderer.removeListener('desktop:cudaRunnerProgress', listener);
    },
    onDownloadComplete: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('desktop:downloadComplete', listener);
      return () => ipcRenderer.removeListener('desktop:downloadComplete', listener);
    },
    updater: Object.freeze({
      getState: () => ipcRenderer.invoke('desktop:getUpdateState'),
      checkForUpdates: () => ipcRenderer.invoke('desktop:checkForUpdates'),
      setAutoCheckEnabled: (enabled) =>
        ipcRenderer.invoke('desktop:setAutoCheckUpdates', Boolean(enabled)),
      downloadUpdate: () => ipcRenderer.invoke('desktop:downloadUpdate'),
      installUpdate: () => ipcRenderer.invoke('desktop:installUpdate'),
      onStatus: (callback) => {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('desktop:updateStatus', listener);
        return () => ipcRenderer.removeListener('desktop:updateStatus', listener);
      },
    }),
  }),
);
