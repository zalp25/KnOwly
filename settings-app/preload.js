const { contextBridge, ipcRenderer } = require('electron');

// Minimal, explicit API for the settings page (no generic IPC passthrough).
contextBridge.exposeInMainWorld('knowly', {
  load: () => ipcRenderer.invoke('state:load'),
  save: (payload) => ipcRenderer.invoke('state:save', payload),
  listModels: (provider, key, baseUrl) => ipcRenderer.invoke('models:list', provider, key, baseUrl),
  probeModel: (provider, key, model, baseUrl) => ipcRenderer.invoke('models:probe', provider, key, model, baseUrl),
  azureTest: (key, region) => ipcRenderer.invoke('azure:test', key, region),
  listApps: () => ipcRenderer.invoke('apps:list'),
  listKnowledge: () => ipcRenderer.invoke('kb:list'),
  createKnowledge: (name) => ipcRenderer.invoke('kb:create', name),
  openKnowledge: (id) => ipcRenderer.invoke('kb:open', id),
  openPath: (kind) => ipcRenderer.invoke('open:path', kind),
  openUrl: (url) => ipcRenderer.invoke('open:url', url)
});
