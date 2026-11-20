'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'voxmindSplash',
  Object.freeze({
    onStatus: (handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('splash:status', listener);
      return () => ipcRenderer.removeListener('splash:status', listener);
    },
    openLogs: () => ipcRenderer.invoke('desktop:openLogsFolder'),
    quit: () => ipcRenderer.send('desktop:quit'),
  }),
);
