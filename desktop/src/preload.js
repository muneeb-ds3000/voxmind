'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function readArgValue(prefix) {
  const match = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : '';
}

const apiBaseUrl = readArgValue('--voxmind-api-url=') || 'http://127.0.0.1:8000';
const version = readArgValue('--voxmind-version=') || '1.0.0';

contextBridge.exposeInMainWorld(
  'voxmindDesktop',
  Object.freeze({
    isDesktop: true,
    apiBaseUrl,
    version,
    platform: process.platform,
    openExternal: (url) => ipcRenderer.invoke('desktop:openExternal', url),
    openDataFolder: () => ipcRenderer.invoke('desktop:openDataFolder'),
    openLogsFolder: () => ipcRenderer.invoke('desktop:openLogsFolder'),
  }),
);
