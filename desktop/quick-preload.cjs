// Bridge for the small menu bar quick panel. It only exposes the actions the panel needs.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('quickOS', {
  load: () => ipcRenderer.invoke('life-os:quick-load'),
  addTodo: (text) => ipcRenderer.invoke('life-os:quick-add-todo', text),
  toggleHabit: (habit) => ipcRenderer.invoke('life-os:quick-toggle-habit', habit),
  toggleTodo: (id) => ipcRenderer.invoke('life-os:quick-toggle-todo', id),
  openApp: () => ipcRenderer.invoke('life-os:quick-open-app'),
  hide: () => ipcRenderer.invoke('life-os:quick-hide'),
  onShow: (callback) => {
    ipcRenderer.on('life-os:quick-show', () => callback());
  },
});
