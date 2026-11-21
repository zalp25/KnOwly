/**
 * The bridge between KnOwly's windows and the main process (src/main/ipc.js).
 * Windows get named functions only, never ipcRenderer itself.
 *
 * Listener callbacks keep the (event, data) signature the pages use, but the
 * event is an empty object: the real IpcRendererEvent exposes `sender`
 * (ipcRenderer), which would let a page send on any channel.
 */
const { contextBridge, ipcRenderer } = require('electron');

const NO_EVENT = Object.freeze({});
const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const listen = (channel) => (callback) => {
  ipcRenderer.on(channel, (_event, ...args) => callback(NO_EVENT, ...args));
};

// Channels pages may subscribe to by name (electronAPI.receive / removeAllListeners).
const RECEIVE_CHANNELS = new Set(['settings-window-shown', 'install-progress']);

contextBridge.exposeInMainWorld('electronAPI', {
  // Answers
  takeScreenshot: invoke('take-screenshot'),
  sendChatMessage: invoke('send-chat-message'),
  sendChatWithImages: invoke('send-chat-with-images'),
  // Screenshots attached in the chat input, mirrored to main for voice requests.
  setChatAttachments: (list) => ipcRenderer.send('chat-attachments', Array.isArray(list) ? list : []),
  sendVoiceNow: invoke('send-voice-now'),
  saveToKnowledge: invoke('save-to-knowledge'),
  copyToClipboard: (text) => ipcRenderer.invoke('copy-to-clipboard', String(text ?? '')),

  // Quick settings, hotkeys, overlay bar
  getQuickState: invoke('get-quick-state'),
  setQuickSetting: invoke('set-quick-setting'),
  testAiConnection: invoke('test-ai-connection'),
  getHotkeys: invoke('get-hotkeys'),
  barContextMenu: invoke('bar-context-menu'),
  barAction: invoke('bar-action'),
  listAudioApps: invoke('list-audio-apps'),

  // Speech
  startSpeechRecognition: invoke('start-speech-recognition'),
  stopSpeechRecognition: invoke('stop-speech-recognition'),
  getSpeechAvailability: invoke('get-speech-availability'),
  // source: 'mic' (default) or 'system' (desktop sound loopback)
  sendAudioChunk: (buffer, source = 'mic') => ipcRenderer.send('audio-chunk', { buffer, source }),
  notifyMainWindowReady: () => ipcRenderer.send('main-window-ready'),

  // Windows
  resizeWindow: (width, height, bar) => ipcRenderer.invoke('resize-window', { width, height, bar }),
  moveWindow: (deltaX, deltaY) => ipcRenderer.invoke('move-window', { deltaX, deltaY }),
  resetBarPosition: () => ipcRenderer.invoke('reset-bar-position'),
  getWindowStats: invoke('get-window-stats'),
  showTooltip: (text, rect) => ipcRenderer.send('tooltip-show', { text: String(text ?? ''), rect }),
  hideTooltip: () => ipcRenderer.send('tooltip-hide'),
  setWindowOpacity: (value) => ipcRenderer.send('window-opacity', Number(value)),
  closeWindow: invoke('close-window'),
  resizeLlmWindowForContent: invoke('resize-llm-window-for-content'),
  quit: () => ipcRenderer.send('quit-app'),

  // Settings window, AI key, knowledge base
  showSettings: invoke('show-settings'),
  getSettings: invoke('get-settings'),
  saveSettings: invoke('save-settings'),
  updateActiveSkill: invoke('update-active-skill'),
  setGeminiApiKey: invoke('set-gemini-api-key'),
  getGeminiStatus: invoke('get-gemini-status'),
  testGeminiConnection: invoke('test-gemini-connection'),

  // First-run onboarding
  getFirstRunStatus: invoke('get-first-run-status'),
  completeFirstRun: invoke('complete-first-run'),
  closeOnboarding: invoke('close-onboarding'),
  detectWhisper: invoke('detect-whisper'),
  installWhisper: invoke('install-whisper'),
  downloadWhisperModel: invoke('download-whisper-model'),
  onInstallProgress: (callback) => {
    const wrapped = (_event, line) => {
      try { callback(line); } catch (e) { console.error('onInstallProgress error:', e); }
    };
    ipcRenderer.on('install-progress', wrapped);
    return () => ipcRenderer.removeListener('install-progress', wrapped);
  },

  // Events from the main process
  onQuickStateChanged: listen('quick-state-changed'),
  onAppearanceChanged: listen('appearance-changed'),
  onToast: listen('toast'),
  onTranscriptLog: listen('transcript-log'),
  getTranscriptLog: () => ipcRenderer.invoke('get-transcript-log'),
  toggleTranscripts: (show) => ipcRenderer.invoke('toggle-transcripts', show),
  clearTranscriptLog: () => ipcRenderer.send('clear-transcript-log'),
  transcriptAction: (payload) => ipcRenderer.invoke('transcript-action', payload),
  onOpenQuickSettings: listen('open-quick-settings'),
  onChatInsertText: listen('chat-insert-text'),
  onChatAttachImage: listen('chat-attach-image'),
  onChatSubmit: listen('chat-submit'),
  onChatAttachmentsSent: listen('chat-attachments-sent'),
  onVoicePending: listen('voice-pending'),
  onSkillsChanged: listen('skills-changed'),
  onTranscriptionReceived: listen('transcription-received'),
  onInterimTranscription: listen('interim-transcription'),
  onSpeechStatus: listen('speech-status'),
  onSpeechError: listen('speech-error'),
  onSpeechAvailability: listen('speech-availability'),
  onSessionCleared: listen('session-cleared'),
  // Streamed answer: start → chunk(s) { messageId, delta } → final
  // transcription-llm-response (full text, same messageId).
  onLlmResponseStart: listen('transcription-llm-response-start'),
  onLlmResponseChunk: listen('transcription-llm-response-chunk'),
  onTranscriptionLlmResponse: listen('transcription-llm-response'),
  onLlmError: listen('llm-error'),
  onOcrError: listen('ocr-error'),
  onDisplayLlmResponse: listen('display-llm-response'),
  onShowLoading: listen('show-loading'),
  onSkillChanged: listen('skill-changed'),
  onInteractionModeChanged: listen('interaction-mode-changed'),
  onRecordingStarted: listen('recording-started'),
  onRecordingStopped: listen('recording-stopped'),
  onCodingLanguageChanged: listen('coding-language-changed'),
  onMainWindowShown: listen('main-window-shown'),

  receive: (channel, callback) => {
    if (RECEIVE_CHANNELS.has(channel)) listen(channel)(callback);
  },
  removeAllListeners: (channel) => {
    if (RECEIVE_CHANNELS.has(channel)) ipcRenderer.removeAllListeners(channel);
  }
});

// Legacy bridge used by the built-in settings window.
const LEGACY_SEND = new Set(['close-settings', 'quit-app']);
const LEGACY_RECEIVE = new Set(['load-settings']);

contextBridge.exposeInMainWorld('api', {
  send: (channel, data) => {
    if (LEGACY_SEND.has(channel)) ipcRenderer.send(channel, data);
    else console.warn('Invalid IPC channel:', channel);
  },
  receive: (channel, func) => {
    if (LEGACY_RECEIVE.has(channel)) ipcRenderer.on(channel, (_event, ...args) => func(...args));
  }
});
