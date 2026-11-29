const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('native', {
  hostLocal: () => ipcRenderer.invoke('host-local')
});