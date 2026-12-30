'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('squadPingDesktop', {
  isDesktop: true,
  platform: process.platform,
  getAutoLaunch: () => ipcRenderer.invoke('desktop:get-auto-launch'),
  setAutoLaunch: (enabled) => ipcRenderer.invoke('desktop:set-auto-launch', Boolean(enabled)),
  showNotification: (payload) => ipcRenderer.send('desktop:notify', payload || {}),
  focusWindow: () => ipcRenderer.send('desktop:focus-window'),
  reloadApp: () => ipcRenderer.send('desktop:reload-app'),
});
