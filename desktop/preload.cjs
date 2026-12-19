// Small bridge from the Life OS page to the desktop app.
// The page can ask the window to check for updates.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lifeOS', {
  checkForUpdates: () => ipcRenderer.invoke('life-os:check-updates'),
});
