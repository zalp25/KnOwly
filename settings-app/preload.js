const { contextBridge, ipcRenderer } = require('electron');

// Minimal, explicit API for the settings page (no generic IPC passthrough).
contextBridge.exposeInMainWorld('knowly', {
  load: () => ipcRenderer.invoke('state:load'),
  save: (payload) => ipcRenderer.invoke('state:save', payload),
  listModels: (provider, key, baseUrl) => ipcRenderer.invoke('models:list', provider, key, baseUrl),
  probeModel: (provider, key, model, baseUrl) => ipcRenderer.invoke('models:probe', provider, key, model, baseUrl),
  azureTest: (key, region) => ipcRenderer.invoke('azure:test', key, region),
  sttTest: (provider, key, model) => ipcRenderer.invoke('stt:test', provider, key, model),
  sttModels: (provider, key) => ipcRenderer.invoke('stt:models', provider, key),
  listApps: () => ipcRenderer.invoke('apps:list'),
  listKnowledge: () => ipcRenderer.invoke('kb:list'),
  createKnowledge: (name) => ipcRenderer.invoke('kb:create', name),
  openKnowledge: (id) => ipcRenderer.invoke('kb:open', id),
  readKnowledge: (id) => ipcRenderer.invoke('kb:read', id),
  writeKnowledge: (id, content) => ipcRenderer.invoke('kb:write', id, content),
  appendKnowledge: (id, note) => ipcRenderer.invoke('kb:append', id, note),
  renameKnowledge: (id, name) => ipcRenderer.invoke('kb:rename', id, name),
  deleteKnowledge: (id) => ipcRenderer.invoke('kb:delete', id),
  importKnowledge: (files) => ipcRenderer.invoke('kb:import', files),
  pickKnowledgeFiles: () => ipcRenderer.invoke('kb:pick'),
  probeShortcut: (accelerator) => ipcRenderer.invoke('shortcut:probe', accelerator),
  setLook: (prefs) => ipcRenderer.invoke('window:look', prefs),
  reopen: (page, draft) => ipcRenderer.invoke('window:reopen', page, draft),
  onMaterial: (callback) => ipcRenderer.on('window:material', (_e, info) => callback(info)),
  onReopenRequest: (callback) => ipcRenderer.on('window:reopen-request', () => callback()),
  onGoPage: (callback) => ipcRenderer.on('go-page', (_e, page) => callback(page)),
  openPath: (kind) => ipcRenderer.invoke('open:path', kind),
  openUrl: (url) => ipcRenderer.invoke('open:url', url),
  whisperStatus: () => ipcRenderer.invoke('whisper:status'),
  whisperDownload: (model) => ipcRenderer.invoke('whisper:download', model),
  onWhisperProgress: (callback) => ipcRenderer.on('whisper:progress', (_e, info) => callback(info))
});
