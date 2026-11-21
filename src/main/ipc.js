/**
 * IPC between the windows (src/preload/preload.js) and the main process.
 * Only channels the windows actually use are registered.
 */
const { ipcMain, clipboard } = require('electron');
const captureService = require('../services/capture.service');
const speechService = require('../services/speech.service');
const llmService = require('../services/llm.service');
const appAudio = require('../services/app-audio.service');
const windowManager = require('../managers/window.manager');
const sessionManager = require('../managers/session.manager');
const { isTrustedAppUrl } = require('./security');
const logger = require('../core/logger').createServiceLogger('IPC');

const MAX_AUDIO_CHUNK = 1 << 20; // 1 MB; renderer chunks are ~8 KB

/** ipcMain.handle that ignores senders other than KnOwly's own pages. */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedAppUrl(event.senderFrame && event.senderFrame.url)) {
      logger.warn('Rejected IPC from an untrusted page', { channel });
      return null;
    }
    return fn(event, ...args);
  });
}

function on(channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    if (!isTrustedAppUrl(event.senderFrame && event.senderFrame.url)) return;
    fn(event, ...args);
  });
}

function registerIpc(ctrl) {
  // ── Answers ──
  handle('take-screenshot', (_e, mode) => ctrl.triggerScreenshot(mode === 'input' ? 'input' : null));
  handle('send-chat-message', (_e, text) => {
    const message = String(text || '').trim();
    if (!message) return { success: false };
    sessionManager.addUserInput(message, 'chat');
    ctrl.processWithLLM(message, sessionManager.getOptimizedHistory())
      .catch((error) => logger.error('Chat message failed', { error: error.message }));
    return { success: true };
  });
  handle('send-chat-with-images', (_e, payload) => ctrl.sendChatWithImages(payload || {}));
  on('chat-attachments', (_e, list) => ctrl.setChatAttachments(list));
  handle('send-voice-now', () => ctrl.sendVoiceNow());
  handle('save-to-knowledge', (_e, payload) => ctrl.saveAnswerToKnowledge(payload || {}));
  handle('copy-to-clipboard', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  // ── Quick settings / overlay bar ──
  handle('get-quick-state', () => ctrl.getQuickState());
  handle('set-quick-setting', (_e, patch) => ctrl.setQuickSetting(patch && typeof patch === 'object' ? patch : {}));
  handle('test-ai-connection', () => ctrl.testAiConnection());
  handle('get-hotkeys', () => ctrl.hotkeys.list());
  handle('bar-context-menu', (event, itemId) => ctrl.showBarContextMenu(event.sender, itemId));
  handle('bar-action', (_e, action) => ctrl.runBarAction(action));
  handle('list-audio-apps', () => appAudio.listApps());

  // ── Speech ──
  handle('get-speech-availability', () => speechService.isAvailable());
  handle('start-speech-recognition', () => {
    speechService.startRecording();
    return speechService.getStatus();
  });
  handle('stop-speech-recognition', () => {
    speechService.stopRecording();
    return speechService.getStatus();
  });
  // Raw 16 kHz PCM from the renderer's Web Audio capture.
  on('audio-chunk', (_e, data) => {
    if (!data || !data.buffer || data.buffer.byteLength > MAX_AUDIO_CHUNK) return;
    speechService.handleAudioChunkFromRenderer(Buffer.from(data.buffer), data.source === 'system' ? 'system' : 'mic');
  });
  on('main-window-ready', () => ctrl.broadcastSpeechAvailability());

  // ── Windows ──
  handle('resize-window', (_e, size) => {
    // size.bar = the bar's own box (the window may be larger for popovers)
    windowManager.resizeMainWindow(size && size.width, size && size.height, size && size.bar);
    return { success: true };
  });
  handle('get-transcript-log', () => ctrl.getTranscriptLog());
  handle('toggle-transcripts', (_e, show) => windowManager.toggleTranscripts(typeof show === 'boolean' ? show : undefined));
  on('clear-transcript-log', () => ctrl.clearTranscriptLog());
  handle('transcript-action', (_e, payload) => ctrl.transcriptAction(payload || {}));
  handle('reset-bar-position', () => {
    windowManager.resetBarPosition();
    return { success: true };
  });
  handle('move-window', (_e, delta) => {
    windowManager.moveMainWindow(Number(delta && delta.deltaX) || 0, Number(delta && delta.deltaY) || 0);
    return { success: true };
  });
  handle('get-window-stats', () => windowManager.getWindowStats());
  // Tooltips drawn in a capture-protected window (src/ui/glass.js)
  on('tooltip-show', (event, data) => {
    const r = data && data.rect;
    if (!r || typeof data.text !== 'string') return;
    const rect = { left: Number(r.left) || 0, top: Number(r.top) || 0, width: Number(r.width) || 0, height: Number(r.height) || 0 };
    windowManager.showTooltip(event.sender, data.text, rect).catch(() => {});
  });
  on('tooltip-hide', () => windowManager.hideTooltip());
  // Idle fade (KnOwly Settings → Вигляд): the page says how opaque its window should be
  on('window-opacity', (event, value) => windowManager.setWindowOpacity(event.sender, Number(value)));
  handle('close-window', (event) => {
    windowManager.windows.forEach((win) => {
      if (!win.isDestroyed() && win.webContents === event.sender) win.hide();
    });
    return { success: true };
  });
  handle('resize-llm-window-for-content', (_e, metrics) => {
    windowManager.expandLLMWindow(metrics);
    return { success: true };
  });

  // ── Settings window, AI key, knowledge base ──
  handle('show-settings', () => {
    windowManager.showSettings();
    windowManager.withWindow('settings', (settingsWindow) => {
      setTimeout(() => {
        if (!settingsWindow.isDestroyed()) settingsWindow.webContents.send('load-settings', ctrl.getSettings());
      }, 100);
    });
    return { success: true };
  });
  handle('get-settings', () => ctrl.getSettings());
  handle('save-settings', (_e, settings) => ctrl.saveSettings(settings && typeof settings === 'object' ? settings : {}));
  handle('update-active-skill', (_e, skill) => {
    const resolved = ctrl.setActiveSkill(skill);
    windowManager.broadcastToAllWindows('skill-changed', { skill: resolved });
    return { success: true, skill: resolved };
  });
  handle('set-gemini-api-key', (_e, apiKey) => {
    llmService.updateApiKey(String(apiKey || ''));
    return llmService.getStats();
  });
  handle('get-gemini-status', () => llmService.getStats());
  handle('test-gemini-connection', () => llmService.testConnection());

  // Send-style channels (preload `api` / electronAPI.quit).
  on('close-settings', () => windowManager.hideSettings());
  on('quit-app', () => ctrl.quit());

  // ── First-run onboarding ──
  handle('get-first-run-status', () => ctrl.firstRunStatus());
  handle('complete-first-run', () => ctrl.completeFirstRun());
  handle('close-onboarding', () => {
    windowManager.closeOnboarding();
    return { success: true };
  });
  handle('detect-whisper', () => ctrl.whisperInstaller().detect()
    .catch((error) => ({ found: false, command: null, version: null, error: error.message })));
  handle('install-whisper', (event) => ctrl.whisperInstaller()
    .install({ onProgress: (line) => safeSend(event.sender, 'install-progress', line) })
    .catch((error) => ({ ok: false, command: null, message: error.message, logs: '' })));
  handle('download-whisper-model', (event, modelName) => {
    const model = typeof modelName === 'string' && /^[\w.-]{1,40}$/.test(modelName) ? modelName : 'auto';
    return ctrl.whisperInstaller()
      .downloadModel(model, { onProgress: (line) => safeSend(event.sender, 'install-progress', line) })
      .catch((error) => ({ ok: false, message: error.message, path: null }));
  });
}

function safeSend(webContents, channel, data) {
  try {
    if (!webContents.isDestroyed()) webContents.send(channel, data);
  } catch (_) { /* window closed */ }
}

module.exports = { registerIpc };
