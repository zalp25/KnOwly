/**
 * The overlay bar's quick settings (sliders button): AI provider / model /
 * key, speech, answer style, opacity, bar layout. Mixed into AppController.
 * Values live in .env (secrets, provider settings) and knowly-settings.json
 * (bar layout, starred models, appearance); KnOwly Settings edits the same.
 */
const { app, Menu, BrowserWindow, nativeTheme } = require('electron');
const llmService = require('../services/llm.service');
const speechService = require('../services/speech.service');
const providers = require('../services/providers');
const stt = require('../services/stt');
const sttCatalog = require('../services/stt/catalog');
const appAudio = require('../services/app-audio.service');
const windowManager = require('../managers/window.manager');
const BarItems = require('../core/bar-items');
const AnswerStyle = require('../core/answer-style');
const AiEffort = require('../core/ai-effort');
const { normalizeAppearance } = require('../core/appearance');
const I18n = require('../i18n');
const { t } = I18n;
const { APP_ROOT, persistEnv, prefs } = require('./env');
const logger = require('../core/logger').createServiceLogger('QUICK');

const STYLE_LABELS = { normal: 'звичайно', brief: 'коротко', simple: 'просто', exam: 'як на іспиті', full: 'детально' };

const clampOpacity = (v) => Math.min(1, Math.max(0, v)); // 0 % = only text and icons (glass.js keeps the window clickable)

module.exports = {
  /** "auto" = answer at once, "input" = attach the shot to the chat input. */
  screenshotSendMode() {
    return process.env.SCREENSHOT_SEND_MODE === 'input' ? 'input' : 'auto';
  },

  /** VOICE_WITH_SHOTS: screenshots attached in the chat go with the next voice request (default on). */
  shotsWithVoice() {
    return String(process.env.VOICE_WITH_SHOTS || 'true').toLowerCase() !== 'false';
  },

  uiOpacity() {
    const v = parseFloat(process.env.UI_OPACITY || '');
    return Number.isFinite(v) ? clampOpacity(v) : 0.72;
  },

  /** Models starred in KnOwly Settings (knowly-settings.json → favoriteModels). */
  favoriteModels(provider) {
    const fav = prefs.get().favoriteModels;
    const list = fav && Array.isArray(fav[provider]) ? fav[provider] : [];
    return list.filter((m) => typeof m === 'string' && m.trim());
  },

  aiStatus(provider) {
    if (!providers.hasKey(provider) || (provider === 'gemini' && !llmService.isReady())) {
      return { state: 'error', text: 'Немає ключа', problem: true, detail: 'Вставте ключ у поле вище або в KnOwly Settings → Підключення.' };
    }
    // "Перевірити з'єднання" (a real request) wins over the background check
    if (this._aiCheck) {
      return this._aiCheck.success
        ? { state: 'ok', text: 'Працює', detail: `${this._aiCheck.latency || '?'} мс` }
        : { state: 'error', text: 'Помилка', detail: this._aiCheck.error, problem: true };
    }
    const health = this._aiHealth;
    if (!health) return { state: 'idle', text: 'Не перевірено' };
    return {
      state: health.state === 'ok' ? 'ok' : health.state === 'warn' ? 'busy' : 'error',
      text: health.text,
      detail: health.detail,
      problem: health.state === 'error'
    };
  },

  /**
   * Free background check of the active AI provider (services/ai-health.js:
   * the model list, no tokens): at start, after a provider / model / key
   * change, every minute while offline. A failure turns the AI chip red and
   * shows one toast per kind of problem.
   */
  checkAiHealth({ delay = 0 } = {}) {
    if (process.env.KNOWLY_CAPTURE || process.env.KNOWLY_STARTUP_TRACE_QUIT || process.env.KNOWLY_NO_HEALTH_CHECK) return;
    clearTimeout(this._aiHealthTimer);
    this._aiHealthTimer = setTimeout(() => {
      const seq = (this._aiHealthSeq = (this._aiHealthSeq || 0) + 1);
      require('../services/ai-health').checkAi().then((health) => {
        if (seq !== this._aiHealthSeq) return; // a newer check is running
        const before = this._aiHealth;
        this._aiHealth = health;
        logger.info('AI check', { state: health.state, reason: health.reason });
        this.broadcastQuickState();
        if (health.state === 'error' && (!before || before.reason !== health.reason)) {
          this.toast(`ШІ не працюватиме — ${health.text}. ${health.detail}`);
        }
        if (health.reason === 'offline') this.checkAiHealth({ delay: 60000 });
      }).catch((error) => logger.warn('AI check failed', { error: error.message }));
    }, delay);
    if (this._aiHealthTimer.unref) this._aiHealthTimer.unref();
  },

  /** Speech engine problems for the bar chip (no key, Whisper not found). */
  speechProblem(speechProvider) {
    if (speechProvider !== 'whisper' && stt.PROVIDERS[speechProvider] && !stt.hasCredentials(speechProvider)) {
      return `Немає ключа ${stt.PROVIDERS[speechProvider].label}: додайте його в KnOwly Settings → Підключення.`;
    }
    if (!this.speechAvailable && !speechService.isRecording && this._speechChecked) {
      return speechProvider === 'whisper'
        ? 'Whisper не знайдено: потрібні Python і пакет openai-whisper (KnOwly Settings → Слухання).'
        : 'Розпізнавання недоступне: перевірте ключ і з\'єднання в KnOwly Settings → Слухання.';
    }
    return '';
  },

  /** Speech engines for the quick-settings list: Whisper + the streaming registry. */
  speechProviders() {
    return [
      { id: 'whisper', label: 'Whisper (локально)', ready: true },
      ...Object.entries(stt.PROVIDERS).map(([id, p]) => ({ id, label: p.label, ready: stt.hasCredentials(id) }))
    ];
  },

  /**
   * Models of the active cloud recognizer for the quick-settings list: the
   * catalog list, or the provider's own list when its API has one (Soniox;
   * fetched once in the background, then broadcast). null for Whisper.
   */
  cloudSpeechModels(provider) {
    const p = sttCatalog.CATALOG[provider];
    if (!p) return null;
    const current = process.env[p.modelEnv] || p.defaultModel;
    this._sttModels = this._sttModels || {};
    this._sttModelsLoading = this._sttModelsLoading || {};
    const key = process.env[p.keyEnv];
    if (p.dynamicModels && key && !this._sttModels[provider] && !this._sttModelsLoading[provider]) {
      this._sttModelsLoading[provider] = true;
      p.listModels(key).then((res) => {
        if (res && res.ok && Array.isArray(res.models) && res.models.length) {
          this._sttModels[provider] = res.models;
          this.broadcastQuickState();
        }
      }).catch(() => {}).finally(() => { this._sttModelsLoading[provider] = false; });
    }
    let list = (this._sttModels[provider] || p.models || []).map(({ id, name }) => ({ id, name: name || id }));
    if (!list.some((m) => m.id === current)) list = [{ id: current, name: current }, ...list];
    return { current, models: list };
  },

  getQuickState() {
    const provider = providers.activeProvider();
    const keyEnv = providers.keyEnvFor(provider);
    const favorites = this.favoriteModels(provider);
    const settings = prefs.get();
    return {
      provider,
      providers: providers.PROVIDERS,
      model: providers.activeModel(provider),
      models: providers.modelSuggestions(provider, favorites),
      hasFavorites: favorites.length > 0,
      openaiPresets: Object.keys(providers.OPENAI_PRESETS),
      openaiPreset: providers.openaiPresetName(),
      openaiBaseUrl: providers.openaiBaseUrl(),
      keyEnv,
      keyNeeded: keyEnv !== null,
      hasKey: providers.hasKey(provider),
      aiStatus: this.aiStatus(provider),
      aiEffort: AiEffort.level(),
      usageLimit: this.usageLimitForQuickState(),
      update: this.updateForQuickState(),
      speech: {
        provider: speechService.provider || process.env.SPEECH_PROVIDER || 'whisper',
        providers: this.speechProviders(),
        available: this.speechAvailable,
        recording: !!speechService.isRecording,
        problem: this.speechProblem(speechService.provider || process.env.SPEECH_PROVIDER || 'whisper'),
        whisperModel: process.env.WHISPER_MODEL || 'auto',
        cloud: this.cloudSpeechModels(process.env.SPEECH_PROVIDER),
        whisperModelInUse: speechService.getWhisperModelInUse ? speechService.getWhisperModelInUse() : null,
        listenMode: speechService.getListenMode(),
        audioApp: process.env.SYSTEM_AUDIO_APP || '',
        appAudioSupported: appAudio.isSupported(),
        responseTarget: this.getResponseTarget(),
        captureMode: process.env.WHISPER_CAPTURE_MODE || 'vad'
      },
      voice: { pauseMs: this.voicePauseMs(), sendMode: this.voiceSendMode() },
      screenshot: { sendMode: this.screenshotSendMode(), withVoice: this.shotsWithVoice() },
      answerStyle: AnswerStyle.answerStyle(),
      opacity: this.uiOpacity(),
      barLayout: BarItems.normalize(settings.barLayout),
      appearance: normalizeAppearance(settings),
      uiLanguage: I18n.getLanguage(), // set from prefs in prepareLook / applyLook
      ghostMode: windowManager.contentProtection,
      hotkeys: this.hotkeys.list()
    };
  },

  broadcastQuickState() {
    try {
      windowManager.broadcastToAllWindows('quick-state-changed', this.getQuickState());
    } catch (error) {
      logger.warn('Failed to broadcast quick state', { error: error.message });
    }
  },

  /** Apply one change from the quick-settings panel and persist it to .env. */
  setQuickSetting(patch = {}) {
    if (patch.bar && typeof patch.bar === 'object') {
      this.updateBarLayout(patch.bar);
      return this.getQuickState();
    }
    if (typeof patch.ghostMode === 'boolean') {
      this.setGhostMode(patch.ghostMode);
      return this.getQuickState();
    }

    const updates = {};
    let aiChanged = false;
    if (patch.provider && providers.PROVIDERS[patch.provider]) {
      updates.LLM_PROVIDER = patch.provider;
      aiChanged = true;
    }
    if (patch.openaiPreset && providers.OPENAI_PRESETS[patch.openaiPreset]) {
      const preset = providers.OPENAI_PRESETS[patch.openaiPreset];
      updates.OPENAI_BASE_URL = preset.url;
      updates.OPENAI_MODEL = preset.model;
      aiChanged = true;
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      updates[providers.modelEnvFor(patch.provider || providers.activeProvider())] = patch.model.trim();
      aiChanged = true;
    }
    if (typeof patch.apiKey === 'string') {
      const keyEnv = providers.keyEnvFor();
      if (keyEnv) {
        updates[keyEnv] = patch.apiKey.trim();
        aiChanged = true;
      }
    }
    if (this.speechProviders().some((p) => p.id === patch.speechProvider)) updates.SPEECH_PROVIDER = patch.speechProvider;
    if (typeof patch.whisperModel === 'string' && /^[\w.-]{1,40}$/.test(patch.whisperModel)) updates.WHISPER_MODEL = patch.whisperModel;
    // Model of the active cloud recognizer (Soniox, ElevenLabs, Speechmatics)
    let sttModelEnv = null;
    const cloud = sttCatalog.CATALOG[process.env.SPEECH_PROVIDER];
    if (cloud && typeof patch.sttModel === 'string' && /^[\w.:-]{1,60}$/.test(patch.sttModel)) {
      sttModelEnv = cloud.modelEnv;
      updates[sttModelEnv] = patch.sttModel;
    }
    if (['mic', 'system', 'both'].includes(patch.listenMode)) {
      updates.SYSTEM_AUDIO_MODE = patch.listenMode;
      updates.CAPTURE_SYSTEM_AUDIO = patch.listenMode === 'mic' ? 'false' : 'true'; // read by KnOwly Settings
    }
    if (typeof patch.audioApp === 'string') updates.SYSTEM_AUDIO_APP = patch.audioApp.trim();
    if (['chat', 'overlay', 'both'].includes(patch.responseTarget)) updates.WHISPER_RESPONSE_TARGET = patch.responseTarget;
    if (Number.isFinite(patch.voicePauseMs)) updates.VOICE_PAUSE_MS = String(Math.round(patch.voicePauseMs));
    if (['auto', 'input'].includes(patch.voiceSendMode)) updates.VOICE_SEND_MODE = patch.voiceSendMode;
    if (AnswerStyle.STYLE_IDS.includes(patch.answerStyle)) updates.ANSWER_STYLE = patch.answerStyle;
    if (AiEffort.LEVELS.includes(patch.aiEffort)) updates.AI_EFFORT = patch.aiEffort;
    if (['auto', 'input'].includes(patch.screenshotSendMode)) updates.SCREENSHOT_SEND_MODE = patch.screenshotSendMode;
    if (typeof patch.shotsWithVoice === 'boolean') updates.VOICE_WITH_SHOTS = patch.shotsWithVoice ? 'true' : 'false';
    if (Number.isFinite(patch.opacity)) updates.UI_OPACITY = clampOpacity(patch.opacity).toFixed(2);

    const sourcesChanged = ['SYSTEM_AUDIO_MODE', 'SYSTEM_AUDIO_APP']
      .some((key) => updates[key] !== undefined && updates[key] !== (process.env[key] || ''));
    persistEnv(updates, logger);
    if (sourcesChanged) this.restartListeningIfActive();
    if (aiChanged) {
      this._aiCheck = null;
      this._aiHealth = null;
      this.checkAiHealth({ delay: 400 });
      if (updates.GEMINI_API_KEY !== undefined || updates.GEMINI_MODEL !== undefined || updates.LLM_PROVIDER) {
        try { llmService.initializeClient(); } catch (_) { /* surfaced via the status dot */ }
      }
    }
    const speechKeys = Object.keys(updates).filter((k) => /^(SPEECH_|WHISPER_)/.test(k) || k === sttModelEnv);
    if (speechKeys.length) this.reinitSpeechWhenIdle(speechKeys);
    if (updates.UI_OPACITY) {
      windowManager.broadcastToAllWindows('appearance-changed', { opacity: this.uiOpacity() });
    }
    this.broadcastQuickState();
    return this.getQuickState();
  },

  async testAiConnection() {
    this._aiCheck = null;
    windowManager.broadcastToAllWindows('quick-state-changed', {
      ...this.getQuickState(), aiStatus: { state: 'busy', text: 'Перевіряю…' }
    });
    try {
      this._aiCheck = await llmService.testConnection();
    } catch (error) {
      this._aiCheck = { success: false, error: error.message };
    }
    this.broadcastQuickState();
    return this._aiCheck;
  },

  openQuickSettings() {
    windowManager.showAllWindows();
    const main = windowManager.getWindow('main');
    if (main && !main.isDestroyed()) main.webContents.send('open-quick-settings');
  },

  /** Hotkey: next answer style (Звичайно → Коротко → Просто → Іспит → Детально). */
  cycleAnswerStyle() {
    const ids = AnswerStyle.STYLE_IDS;
    const next = ids[(ids.indexOf(AnswerStyle.answerStyle()) + 1) % ids.length];
    this.setQuickSetting({ answerStyle: next });
    this.toast(`Стиль відповіді: ${STYLE_LABELS[next]}`);
  },

  nudgeOpacity(delta) {
    this.setQuickSetting({ opacity: Math.round((this.uiOpacity() + delta) * 100) / 100 });
    this.toast(`Непрозорість: ${Math.round(this.uiOpacity() * 100)}%`);
  },

  /** Text size of the chat and answer windows (KnOwly Settings → Вигляд). */
  applyTextScale() {
    const { textScale } = normalizeAppearance(prefs.get());
    this._textScaleHooked = this._textScaleHooked || new WeakSet();
    ['chat', 'llmResponse'].forEach((name) => {
      const win = windowManager.getWindow(name);
      if (!win || win.isDestroyed()) return;
      try { win.webContents.setZoomFactor(textScale); } catch (_) { /* window still loading */ }
      if (!this._textScaleHooked.has(win.webContents)) {
        this._textScaleHooked.add(win.webContents);
        win.webContents.on('did-finish-load', () => this.applyTextScale());
      }
    });
  },

  // ── Look: theme, window material, launch at login ───────────────────────

  /**
   * Before the windows exist: theme source (also colours native menus and
   * tooltips). The overlay windows never get a Windows backdrop (Acrylic /
   * Mica): Windows blurs only the active window and draws the others solid
   * grey, and a backdrop window cannot be see-through, so «Непрозорість»
   * would stop working. They stay transparent windows whose background
   * follows UI_OPACITY (text always fully opaque); the material setting is
   * for KnOwly Settings (settings-app/main.js).
   */
  prepareLook() {
    let saved = prefs.get();
    if (process.env.KNOWLY_CAPTURE && process.env.KNOWLY_CAPTURE_LOOK) {
      // Dev aid (dev-capture.js): review another look without touching the user's settings
      try { saved = { ...saved, ...JSON.parse(process.env.KNOWLY_CAPTURE_LOOK) }; } catch (_) { /* ignore */ }
    }
    const look = normalizeAppearance(saved);
    nativeTheme.themeSource = look.theme;
    // Interface language: native menus here, ?lang= for the pages (window.manager)
    windowManager.uiLanguage = I18n.setLanguage(saved.uiLanguage);
  },

  /** KnOwly Settings changed the look on disk (preferences.js live reload). */
  applyLook() {
    const look = normalizeAppearance(prefs.get());
    nativeTheme.themeSource = look.theme;
    windowManager.uiLanguage = I18n.setLanguage(prefs.get().uiLanguage);
    this.applyLoginItem();
  },

  /** knowly-settings.json → launchAtLogin (KnOwly Settings → Запуск). */
  applyLoginItem() {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return;
    const want = prefs.get().launchAtLogin === true;
    // From source the login item runs electron.exe with the app folder.
    const target = app.isPackaged ? {} : { path: process.execPath, args: [APP_ROOT] };
    try {
      if (app.getLoginItemSettings(target).openAtLogin === want) return;
      app.setLoginItemSettings({ openAtLogin: want, ...target });
      logger.info('Launch at login updated', { openAtLogin: want });
    } catch (error) {
      logger.warn('Cannot update launch at login', { error: error.message });
    }
  },

  // ── Ghost mode: hidden from screen capture ──────────────────────────────

  /** knowly-settings.json → ghostMode (KnOwly Settings → Вигляд). On unless turned off. */
  savedGhostMode() {
    return prefs.get().ghostMode !== false;
  },

  /** On: KnOwly's windows are invisible in screenshots and screen shares. Off: they show. */
  setGhostMode(on, { persist = true } = {}) {
    const ghost = !!on;
    windowManager.setContentProtection(ghost);
    if (persist && this.savedGhostMode() !== ghost) {
      try { prefs.set({ ghostMode: ghost }); } catch (error) { logger.warn('Failed to save ghost mode', { error: error.message }); }
    }
    this.broadcastQuickState();
    return ghost;
  },

  // ── Bar layout ──────────────────────────────────────────────────────────

  /** { hide: id } | { show: id } | { reset: true } | { showAll: true } */
  updateBarLayout(change) {
    const layout = BarItems.normalize(prefs.get().barLayout);
    let hidden = new Set(layout.hidden);
    let order = layout.order;
    const item = change.hide && BarItems.byId(change.hide);
    if (item && !item.locked) hidden.add(change.hide);
    if (change.show) hidden.delete(change.show);
    if (change.showAll) hidden = new Set();
    if (change.reset) {
      order = BarItems.DEFAULT.order;
      hidden = new Set(BarItems.DEFAULT.hidden);
    }
    prefs.set({ barLayout: { order, hidden: [...hidden] } });
    this.broadcastQuickState();
  },

  /** Right click on a bar button: hide it, bring hidden ones back, open the layout editor. */
  showBarContextMenu(sender, itemId) {
    const item = BarItems.byId(itemId);
    const layout = BarItems.normalize(prefs.get().barLayout);
    const template = [];
    if (item && !item.locked) {
      template.push({ label: t('Сховати «{0}»', t(item.title)), click: () => this.updateBarLayout({ hide: item.id }) });
    } else if (item && item.locked) {
      template.push({ label: t('«{0}» завжди видима', t(item.title)), enabled: false });
    }
    if (layout.hidden.length) {
      template.push({
        label: t('Повернути кнопку'),
        submenu: layout.hidden.map((id) => ({ label: t(BarItems.byId(id).title), click: () => this.updateBarLayout({ show: id }) }))
      });
      template.push({ label: t('Показати всі кнопки'), click: () => this.updateBarLayout({ showAll: true }) });
    }
    template.push({ type: 'separator' });
    template.push({ label: t('Налаштувати панель…'), click: () => this.openSettingsApp('bar') });
    template.push({ label: t('Скинути панель'), click: () => this.updateBarLayout({ reset: true }) });
    template.push({ type: 'separator' });
    template.push({ label: t('Перевірити оновлення'), click: () => this.checkForUpdates({ manual: true }).catch(() => {}) });
    Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(sender) || undefined });
    return true;
  },

  /** Buttons that exist only on the bar (chat, notes, settings). */
  runBarAction(action) {
    if (action === 'chat') return this.showChatWindow();
    if (action === 'transcripts') return windowManager.toggleTranscripts();
    if (action === 'notes') return this.saveAnswerToKnowledge();
    if (action === 'settings') return this.openSettingsApp();
    if (action === 'bar') return this.openSettingsApp('bar');
    if (action === 'ghostOn') return this.setGhostMode(true);
    if (action === 'update') return this.updateAction();
    if (action === 'checkUpdates') return this.checkForUpdates({ manual: true }).catch(() => null);
    return null;
  }
};
