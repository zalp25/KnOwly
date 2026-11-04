const { contextBridge, ipcRenderer } = require('electron');

// Minimal, explicit API for the settings page (no generic IPC passthrough).
contextBridge.exposeInMainWorld('knowly', {
  load: () => ipcRenderer.invoke('state:load'),
  save: (payload) => ipcRenderer.invoke('state:save', payload),
  geminiModels: (key) => ipcRenderer.invoke('gemini:models', key),
  geminiProbe: (key, model) => ipcRenderer.invoke('gemini:probe', key, model),
  azureTest: (key, region) => ipcRenderer.invoke('azure:test', key, region),
  openPath: (kind) => ipcRenderer.invoke('open:path', kind),
  openUrl: (url) => ipcRenderer.invoke('open:url', url)
});
