// Small bridge from the Life OS page to the desktop app.
// The page can check for updates, choose the photo folder and show a Mac notification.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lifeOS', {
  checkForUpdates: () => ipcRenderer.invoke('life-os:check-updates'),
  choosePhotoFolder: (current) => ipcRenderer.invoke('life-os:choose-photo-folder', current),
  chooseBackupFolder: (current) => ipcRenderer.invoke('life-os:choose-backup-folder', current),
  showNotification: (title, body) =>
    ipcRenderer.invoke('life-os:show-notification', { title, body }),
});
