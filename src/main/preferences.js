/**
 * Knowledge base, programming language and the settings that the built-in
 * settings window edits; live reload of changes made in
 * the separate KnOwly Settings app. Mixed into AppController.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const llmService = require('../services/llm.service');
const speechService = require('../services/speech.service');
const windowManager = require('../managers/window.manager');
const sessionManager = require('../managers/session.manager');
const { promptLoader, PromptLoader } = require('../core/prompt-loader');
const { createStore: createKnowledgeStore } = require('../core/knowledge-store');
const knowledgeTerms = require('../core/knowledge-terms');
const stt = require('../services/stt');
const { APP_ROOT, ENV_PATH, USER_SETTINGS_PATH, persistEnv, reloadEnvChanges, prefs } = require('./env');
const logger = require('../core/logger').createServiceLogger('PREFS');

// .env keys edited by the built-in settings window (settings field → env key).
const SETTINGS_ENV_FIELDS = {
  azureKey: 'AZURE_SPEECH_KEY',
  azureRegion: 'AZURE_SPEECH_REGION',
  whisperCommand: 'WHISPER_COMMAND',
  whisperModel: 'WHISPER_MODEL',
  whisperLanguage: 'WHISPER_LANGUAGE',
  whisperSegmentMs: 'WHISPER_SEGMENT_MS',
  geminiKey: 'GEMINI_API_KEY'
};

// Values typed in the old settings window override .env inside the speech
// service; a newer .env value must drop them.
const SPEECH_ENV_TO_SETTING = {
  SPEECH_PROVIDER: 'speechProvider', AZURE_SPEECH_KEY: 'azureKey', AZURE_SPEECH_REGION: 'azureRegion',
  WHISPER_COMMAND: 'whisperCommand', WHISPER_MODEL: 'whisperModel', WHISPER_LANGUAGE: 'whisperLanguage',
  WHISPER_DEVICE: 'whisperDevice', WHISPER_CAPTURE_MODE: 'whisperCaptureMode', WHISPER_SEGMENT_MS: 'whisperSegmentMs'
};

const AI_ENV = /^(LLM_PROVIDER|AI_EFFORT|ANTHROPIC_|OPENAI_|OPENROUTER_|DEEPSEEK_|GROQ_|GEMINI_|VOICE_|SCREENSHOT_|UI_OPACITY|ANSWER_STYLE|ANSWER_LANGUAGE)/;
const SPEECH_ENV = /^(SPEECH_|AZURE_SPEECH_|WHISPER_|SONIOX_|ELEVENLABS_|SPEECHMATICS_)/;

module.exports = {
  /** Remembered between runs in knowly-settings.json. */
  initPreferences() {
    const saved = prefs.get();
    this.activeSkill = promptLoader.resolveSkillId(saved.activeSkill) || promptLoader.getDefaultSkill();
    sessionManager.currentSkill = this.activeSkill;
    this.codingLanguage = saved.codingLanguage || 'cpp'; // "none" = no language enforced
    this.refreshSpeechVocabulary();
  },

  /**
   * Speech vocabulary from the active knowledge base (core/knowledge-terms.js).
   * Streams take their terms when they start, so a recording in progress is
   * restarted at the next pause (voice.js#dispatchCoalescedUtterance), never
   * in the middle of a phrase. Whisper reads them for every phrase.
   */
  refreshSpeechVocabulary() {
    let terms = [];
    try {
      terms = knowledgeTerms.termsFor(this.activeSkill);
    } catch (error) {
      logger.warn('Cannot read terms of the knowledge base', { error: error.message });
    }
    const changed = stt.setNoteTerms(terms);
    if (changed && knowledgeTerms.enabled() && speechService.isRecording && stt.isStreamingProvider(speechService.provider)) {
      this._vocabularyRestartPending = true;
    }
    return terms;
  },

  /** Programming language for prompts, or null when "None" is selected. */
  getProgrammingLanguage() {
    return PromptLoader.normalizeProgrammingLanguage(this.codingLanguage);
  },

  /** Switch knowledge base; unknown names fall back to the default one. */
  setActiveSkill(skill) {
    const resolved = promptLoader.normalizeSkillName(skill);
    this.activeSkill = resolved;
    sessionManager.setActiveSkill(resolved);
    this.persistUserPrefs();
    this.refreshSpeechVocabulary();
    return resolved;
  },

  persistUserPrefs() {
    try {
      const current = prefs.get();
      if (current.activeSkill === this.activeSkill && current.codingLanguage === this.codingLanguage) return;
      prefs.set({ activeSkill: this.activeSkill, codingLanguage: this.codingLanguage });
    } catch (error) {
      logger.warn('Failed to save preferences', { error: error.message });
    }
  },

  /** Hotkey: previous / next knowledge base (wraps around). */
  navigateSkill(direction) {
    const skills = promptLoader.getAvailableSkills();
    if (!skills.length) return;
    const current = Math.max(0, skills.indexOf(this.activeSkill));
    const next = skills[(current + direction + skills.length) % skills.length];
    const resolved = this.setActiveSkill(next);
    windowManager.broadcastToAllWindows('skill-changed', { skill: resolved });
  },

  /**
   * Tell the model, inside the conversation, that the programming language
   * changed. The system prompt alone is not enough: with old C++ answers in
   * the history the model keeps writing C++ (verified against the real API).
   */
  noteLanguageChangeInHistory(newLanguage) {
    const hasConversation = sessionManager.getConversationHistory(50).some((event) => event.role === 'model');
    if (!hasConversation) return;
    const label = PromptLoader.getLanguageTitle(newLanguage) || 'не задана';
    sessionManager.addConversationEvent({
      role: 'user',
      content: `[Системна примітка: користувач змінив налаштування мови програмування — тепер «${label}». Код у попередніх відповідях був іншою мовою лише через старе налаштування.]`,
      action: 'language_setting_change',
      metadata: { programmingLanguage: newLanguage || 'none' }
    });
    sessionManager.addConversationEvent({ role: 'model', content: 'Зрозумів.', action: 'language_setting_ack', metadata: {} });
  },

  // ── Built-in settings window ───────────────────────────────

  /** Every value the built-in settings UI can edit, from process.env. */
  getSettings() {
    return {
      codingLanguage: this.codingLanguage || 'cpp',
      activeSkill: this.activeSkill || promptLoader.getDefaultSkill(),
      skills: promptLoader.getSkills(),
      appIcon: this.appIcon,
      selectedIcon: this.appIcon,
      windowGap: windowManager.windowGap,

      speechProvider: speechService.provider || 'whisper',
      azureKey: process.env.AZURE_SPEECH_KEY || '',
      azureRegion: process.env.AZURE_SPEECH_REGION || '',
      whisperCommand: process.env.WHISPER_COMMAND || '',
      whisperModel: process.env.WHISPER_MODEL || 'auto',
      whisperLanguage: process.env.WHISPER_LANGUAGE || 'en',
      whisperDevice: process.env.WHISPER_DEVICE || 'auto',
      whisperCaptureMode: process.env.WHISPER_CAPTURE_MODE ||
        (process.env.WHISPER_MANUAL_CAPTURE === 'true' ? 'manual' : 'vad'),
      whisperResponseTarget: process.env.WHISPER_RESPONSE_TARGET || 'chat',
      whisperSegmentMs: process.env.WHISPER_SEGMENT_MS || '4000',
      geminiKey: process.env.GEMINI_API_KEY || '',

      azureConfigured: !!process.env.AZURE_SPEECH_KEY && !!process.env.AZURE_SPEECH_REGION,
      speechAvailable: this.speechAvailable
    };
  },

  saveSettings(settings = {}) {
    try {
      if (settings.codingLanguage) {
        const previous = this.getProgrammingLanguage();
        this.codingLanguage = String(settings.codingLanguage);
        const next = this.getProgrammingLanguage();
        if (previous !== next) this.noteLanguageChangeInHistory(next);
        this.persistUserPrefs();
        windowManager.broadcastToAllWindows('coding-language-changed', { language: this.codingLanguage });
      }
      if (settings.activeSkill) {
        const resolved = this.setActiveSkill(settings.activeSkill);
        windowManager.broadcastToAllWindows('skill-changed', { skill: resolved });
      }
      const icon = settings.selectedIcon || settings.appIcon;
      if (icon) this.updateAppIcon(icon);
      if (settings.windowGap !== undefined) {
        const gap = Number(settings.windowGap);
        if (Number.isFinite(gap)) windowManager.setWindowGap(gap);
      }

      const envUpdates = {};
      if (['azure', 'whisper'].includes(settings.speechProvider)) envUpdates.SPEECH_PROVIDER = settings.speechProvider;
      Object.entries(SETTINGS_ENV_FIELDS).forEach(([field, key]) => {
        if (settings[field] !== undefined) envUpdates[key] = String(settings[field]);
      });
      if (['auto', 'cpu', 'cuda'].includes(settings.whisperDevice)) envUpdates.WHISPER_DEVICE = settings.whisperDevice;
      if (['manual', 'vad'].includes(settings.whisperCaptureMode)) envUpdates.WHISPER_CAPTURE_MODE = settings.whisperCaptureMode;
      if (['chat', 'overlay', 'both'].includes(settings.whisperResponseTarget)) {
        envUpdates.WHISPER_RESPONSE_TARGET = settings.whisperResponseTarget;
      }

      // Read before persisting: persistEnv updates process.env in place.
      const prevWhisperCommand = process.env.WHISPER_COMMAND || '';
      const persistedKeys = persistEnv(envUpdates, logger);

      // A new Gemini key needs a new client.
      if (envUpdates.GEMINI_API_KEY !== undefined) {
        try {
          llmService.initializeClient();
        } catch (error) {
          logger.warn('Failed to reinitialize LLM after key update', { error: error.message });
        }
      }

      // New provider or a freshly installed Whisper: re-create the speech
      // client, otherwise the mic button keeps pointing at the old one.
      const providerChanged = settings.speechProvider && speechService.provider !== settings.speechProvider;
      const whisperCommandChanged = settings.whisperCommand !== undefined &&
        prevWhisperCommand !== String(settings.whisperCommand || '');
      if (providerChanged || whisperCommandChanged) {
        try {
          speechService.initializeClient();
          this.broadcastSpeechAvailability();
        } catch (error) {
          logger.warn('Failed to reinitialize speech after settings change', { error: error.message });
        }
      }

      logger.info('Settings saved', { fields: Object.keys(settings), persistedEnvKeys: persistedKeys });
      return { success: true, persistedEnvKeys: persistedKeys };
    } catch (error) {
      logger.error('Failed to save settings', { error: error.message });
      return { success: false, error: error.message };
    }
  },

  // ── Live reload of files edited by KnOwly Settings ──────────────────────

  watchConfigFiles() {
    const envName = path.basename(ENV_PATH);
    const settingsName = path.basename(USER_SETTINGS_PATH);
    const timers = {};
    const debounce = (key, fn) => {
      clearTimeout(timers[key]);
      timers[key] = setTimeout(fn, 300); // editors / atomic renames fire bursts
    };
    try {
      this._configWatcher = fs.watch(path.dirname(ENV_PATH), (_event, filename) => {
        if (filename === envName) debounce('env', () => this.reloadEnvFromDisk());
        else if (filename === settingsName) debounce('settings', () => this.reloadUserSettingsFromDisk());
      });
      this._configWatcher.on('error', (error) => logger.warn('Config watcher error', { error: error.message }));
    } catch (error) {
      logger.warn('Cannot watch config files; changes apply after restart', { error: error.message });
    }
  },

  reloadEnvFromDisk() {
    const changed = reloadEnvChanges();
    if (!changed.length) return; // e.g. our own write
    logger.info('.env changed on disk; applying', { keys: changed }); // keys only, never values

    if (changed.some((key) => key.startsWith('GEMINI_'))) {
      try {
        llmService.initializeClient();
      } catch (error) {
        logger.warn('Failed to reinitialize LLM after .env change', { error: error.message });
      }
    }
    if (changed.some((key) => AI_ENV.test(key))) {
      this._aiCheck = null;
      if (changed.some((key) => /^(LLM_PROVIDER|GEMINI_|ANTHROPIC_|OPENAI_|OPENROUTER_|DEEPSEEK_|GROQ_)/.test(key))) {
        this._aiHealth = null;
        this.checkAiHealth({ delay: 400 });
      }
      this.broadcastQuickState();
    }
    // Spending limit (KnOwly Settings → Витрати): chip colour at once
    if (changed.some((key) => /^USAGE_LIMIT_/.test(key))) this.checkUsageLimit();
    const speechKeys = changed.filter((key) => SPEECH_ENV.test(key));
    if (speechKeys.length) this.reinitSpeechWhenIdle(speechKeys);
    // "Що слухати" changed in KnOwly Settings: apply to a running recording.
    if (changed.some((key) => /^(SYSTEM_AUDIO_MODE|SYSTEM_AUDIO_APP|CAPTURE_SYSTEM_AUDIO)$/.test(key))) {
      this.broadcastQuickState();
      this.restartListeningIfActive();
    }
  },

  /** Re-create the speech client, but never in the middle of a recording. */
  reinitSpeechWhenIdle(envKeys) {
    envKeys.forEach((key) => {
      if (SPEECH_ENV_TO_SETTING[key] && speechService.runtimeSettings) {
        delete speechService.runtimeSettings[SPEECH_ENV_TO_SETTING[key]];
      }
    });
    const apply = () => {
      try {
        speechService.initializeClient();
        logger.info('Speech service reinitialized', { keys: envKeys });
      } catch (error) {
        logger.warn('Failed to reinitialize speech', { error: error.message });
      }
    };
    if (speechService.isRecording) speechService.once('recording-stopped', apply);
    else apply();
  },

  reloadUserSettingsFromDisk() {
    prefs.invalidate();
    const saved = prefs.get();
    if (this.hotkeys.changed(saved.shortcuts)) {
      logger.info('Shortcuts changed on disk; re-registering');
      this.setupGlobalShortcuts();
    }
    this.applyTextScale();
    this.applyLook(); // theme, material notice, launch at login
    this.applyTray(); // icon in the notification area on / off, menu language
    // Ghost mode switched in KnOwly Settings → Вигляд.
    const ghost = saved.ghostMode !== false;
    if (ghost !== windowManager.contentProtection) this.setGhostMode(ghost, { persist: false });
    this.broadcastQuickState(); // starred models, bar layout, accent, shortcuts
    const patch = {};
    if (saved.codingLanguage && saved.codingLanguage !== this.codingLanguage) patch.codingLanguage = saved.codingLanguage;
    const skill = promptLoader.resolveSkillId(saved.activeSkill);
    if (skill && skill !== this.activeSkill) patch.activeSkill = skill;
    if (Object.keys(patch).length) {
      logger.info('Preferences changed on disk; applying', patch);
      this.saveSettings(patch);
    }
  },

  // ── Knowledge bases ─────────────────────────────────────────────────────

  knowledgeStore() {
    if (!this._knowledgeStore) this._knowledgeStore = createKnowledgeStore(promptLoader.knowledgeDir);
    return this._knowledgeStore;
  },

  /** Append an answer (and its question) to a knowledge base; default = the active one. */
  saveAnswerToKnowledge({ answer, question, base } = {}) {
    const text = String(answer || this._lastAnswer || '').trim();
    if (!text) {
      this.toast('Ще немає відповіді, яку можна зберегти');
      return { ok: false, message: 'Немає відповіді' };
    }
    const target = (typeof base === 'string' && base) || this.activeSkill || 'Конспект';
    const q = String(question || '').replace(/\s+/g, ' ').trim();
    try {
      const result = this.knowledgeStore().append(target, {
        title: q ? (q.length > 90 ? `${q.slice(0, 89)}…` : q) : '',
        text: q ? `> ${q}\n\n${text}` : text,
        source: 'відповідь ШІ'
      });
      if (result.ok) this.toast(`Збережено в конспект «${result.id}»`);
      return result;
    } catch (error) {
      logger.warn('Saving to knowledge failed', { error: error.message });
      this.toast(`Не вдалося зберегти: ${error.message}`);
      return { ok: false, message: error.message };
    }
  },

  /**
   * KnOwly Settings. From source it is the settings-app folder run by
   * electron; in the installed build it is this same exe with
   * --knowly-settings (src/main/boot.js). It is single-instance: a second
   * launch only focuses it and switches the page.
   */
  openSettingsApp(page) {
    const args = app.isPackaged ? ['--knowly-settings'] : [path.join(APP_ROOT, 'settings-app')];
    if (!app.isPackaged && !fs.existsSync(args[0])) {
      logger.warn('KnOwly Settings folder not found', { path: args[0] });
      return;
    }
    if (typeof page === 'string' && /^[a-z-]+$/.test(page)) args.push(`--page=${page}`);
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      spawn(process.execPath, args, { env, detached: true, stdio: 'ignore' }).unref();
    } catch (error) {
      logger.warn('Cannot start KnOwly Settings', { error: error.message });
      this.toast('Не вдалося відкрити KnOwly Settings');
    }
  }
};
