/**
 * KnOwly's main-process controller: app lifecycle and the actions behind the
 * hotkeys. Feature areas live in their own files and are mixed in:
 *
 *   answers.js         asking the AI, screenshots, delivering answers
 *   voice.js           speech → one request per spoken question
 *   quick-settings.js  overlay bar quick settings and layout
 *   preferences.js     knowledge base, language, settings, live reload
 *   spending.js        cost under each answer, spending limit
 */
const path = require('path');
const { app, session, clipboard, nativeTheme } = require('electron');
const splash = require('./splash');
const speechService = require('../services/speech.service');
const appAudio = require('../services/app-audio.service');
const windowManager = require('../managers/window.manager');
const sessionManager = require('../managers/session.manager');
const { promptLoader } = require('../core/prompt-loader');
const FirstRunManager = require('../core/first-run');
const { ENV_PATH, MIGRATION, prefs } = require('./env');
const { setupPermissions, guardNavigation } = require('./security');
const { applyDefaultIdentity, applyIdentity, DEFAULT_IDENTITY } = require('./app-identity');
const HotkeyRegistry = require('./shortcuts');
const { registerIpc } = require('./ipc');
const logger = require('../core/logger').createServiceLogger('MAIN');
const trace = require('./startup-trace');

class AppController {
  constructor() {
    this.isReady = false;
    this.starting = false;
    this.speechAvailable = false;
    this.appIcon = DEFAULT_IDENTITY;
    this._lastAnswer = '';
    this._aiCheck = null; // last "check connection" result for the status dot
    this.hotkeys = new HotkeyRegistry();
    this.firstRun = new FirstRunManager({
      logger,
      envPath: ENV_PATH,
      sentinelPath: path.join(app.getPath('userData'), '.knowly-firstrun-completed')
    });

    trace.span('ctor: initPreferences', () => this.initPreferences());
    trace.span('ctor: initVoice', () => this.initVoice());
    trace.span('ctor: applyDefaultIdentity', () => applyDefaultIdentity());
    guardNavigation();

    app.whenReady().then(() => this.onAppReady());
    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit();
    });
    app.on('activate', () => this.onActivate());
    app.on('will-quit', () => this.onWillQuit());

    trace.span('ctor: registerIpc', () => registerIpc(this));
    trace.span('ctor: watchConfigFiles', () => this.watchConfigFiles());
    trace.span('ctor: watchKnowledgeBases', () => this.watchKnowledgeBases());
    trace.span('ctor: wireSpeechEvents', () => this.wireSpeechEvents(appAudio, path.join(app.getPath('userData'), 'bin')));
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────

  async onAppReady() {
    if (this.starting || this.isReady) return;
    this.starting = true;
    trace.mark('onAppReady start');
    logger.info('Application starting', { version: app.getVersion(), platform: process.platform });
    // Settings migrations ran in env.js, before the logger existed
    if (MIGRATION.error) logger.warn('Settings migration failed', { error: MIGRATION.error });
    else if (MIGRATION.to !== MIGRATION.from) logger.info('Settings migrated', MIGRATION); // keys only, no values

    try {
      trace.span('setupPermissions', () => setupPermissions(session.defaultSession));

      // First start: only create .env from env.example. The onboarding wizard
      // is archived (archive/onboarding/) and must never open.
      try {
        trace.span('firstRun ensureEnv', () => this.firstRun.ensureEnv());
      } catch (error) {
        logger.warn('First-run check failed', { error: error.message });
      }

      // Ghost mode (KnOwly Settings → Вигляд): decided before the windows
      // exist, so they never flash into a screen share.
      windowManager.contentProtection = this.savedGhostMode();
      // Theme and window material (KnOwly Settings → Вигляд): also fixed
      // before the windows exist.
      this.prepareLook();
      // Start-up window with a progress bar (only on a slow start; never in a screen share)
      this.openSplash();
      // Where the bar was dragged last time (null = centred at the top)
      const savedBar = prefs.get().barPosition;
      if (savedBar && Number.isFinite(savedBar.dx) && Number.isFinite(savedBar.dy)) windowManager.barAnchor = { dx: savedBar.dx, dy: savedBar.dy };
      windowManager.onBarMoved = (anchor) => {
        try { prefs.set({ barPosition: anchor }); } catch (error) { logger.warn('Cannot save the bar position', { error: error.message }); }
      };
      // Creates and shows the bar; the other windows follow in the background.
      await trace.spanAsync('initializeWindows (bar)', () => windowManager.initializeWindows({ showMainWindow: true }));
      // Hotkeys work right away: window actions wait for their window.
      trace.span('setupGlobalShortcuts', () => this.setupGlobalShortcuts());
      trace.span('updateAppIcon', () => this.updateAppIcon(DEFAULT_IDENTITY));
      trace.mark('bar ready');
      splash.barReady();
      splash.progress(0.6);

      await windowManager.whenAllWindows();
      splash.progress(0.9);
      trace.span('applyTextScale', () => this.applyTextScale());
      this.applyLoginItem();
      // Icon and title for the windows created after the bar.
      this.updateAppIcon(this.appIcon);
      this.startDeferredServices();
      this.promptForKeyOnce();

      // Requests (screenshots, AI, voice) need the chat and answer windows.
      this.starting = false;
      this.isReady = true;

      try { this.firstRun.markCompleted(); } catch (_) { /* sentinel only */ }
      sessionManager.addEvent('Application started');
      trace.mark('onAppReady done');
      splash.finish();
      logger.info('Application initialized');
      // Dev aid: KNOWLY_CAPTURE=<dir> saves README screenshots and quits.
      if (process.env.KNOWLY_CAPTURE) {
        require('./dev-capture').runCapture({ windowManager, logger, dir: path.resolve(process.env.KNOWLY_CAPTURE), ctrl: this });
      }
    } catch (error) {
      this.starting = false;
      splash.finish();
      logger.error('Application initialization failed', { error: error.message, stack: error.stack });
      app.quit();
    }
  }

  /** The start-up window (src/main/splash.js), in the user's theme and accent. */
  openSplash() {
    if (process.env.KNOWLY_CAPTURE || prefs.get().startupSplash === false) return;
    try {
      const { normalizeAppearance } = require('../core/appearance');
      const look = normalizeAppearance(prefs.get());
      const dark = nativeTheme.shouldUseDarkColors;
      splash.open({ dark, accent: look.accentColors[dark ? 'dark' : 'light'] });
      splash.progress(0.15);
    } catch (error) {
      logger.warn('Start-up window failed', { error: error.message });
    }
  }

  /**
   * First start without an AI key: open KnOwly Settings → Connections once
   * (a normal settings page; the old onboarding wizard stays archived).
   * Remembered in knowly-settings.json, so it never opens by itself again.
   */
  promptForKeyOnce() {
    if (process.env.KNOWLY_CAPTURE) return; // dev screenshots
    try {
      if (prefs.get().firstKeyPromptShown) return;
      const providers = require('../services/providers');
      const keyEnv = providers.keyEnvFor();
      const hasKey = !keyEnv || String(process.env[keyEnv] || '').trim() && !/^your_/i.test(process.env[keyEnv]);
      if (hasKey) return;
      prefs.set({ firstKeyPromptShown: true });
      setTimeout(() => this.openSettingsApp('connections'), 1200);
    } catch (error) {
      logger.warn('First key prompt failed', { error: error.message });
    }
  }

  /**
   * Work that used to run before the first window: now right after the bar
   * is on screen. The mic button turns on when the speech probe finishes
   * (status event → 'speech-availability').
   */
  startDeferredServices() {
    setImmediate(() => {
      trace.span('deferred: logger file transports', () => require('../core/logger').start());
      trace.span('deferred: speech initializeClient', () => speechService.initializeClient());
      this.checkUsageLimit();
      this.checkAiHealth({ delay: 1500 });
      this.startUpdateChecks();
      this.applyTray();
    });
  }


  handleSecondInstance() {
    const focus = () => {
      const mainWindow = windowManager.getWindow('main');
      if (mainWindow && mainWindow.isMinimized()) mainWindow.restore();
      if (mainWindow || this.isReady) windowManager.showAllWindows();
      if (mainWindow) mainWindow.focus();
    };
    if (app.isReady()) focus();
    else app.whenReady().then(focus);
  }

  onActivate() {
    if (!this.isReady && !this.starting) {
      this.onAppReady();
      return;
    }
    windowManager.windows.forEach((win) => {
      if (!win.isDestroyed() && win.isVisible()) windowManager.showOnCurrentDesktop(win);
    });
  }

  onWillQuit() {
    require('../core/usage').flushSync();
    require('../core/logger').start(); // flush entries still buffered
    appAudio.stop();
    this.hotkeys.unregisterAll();
    speechService.shutdown();
    promptLoader.unwatch();
    if (this._configWatcher) this._configWatcher.close();
    windowManager.destroyAllWindows();
    logger.info('Application shutting down', sessionManager.getMemoryUsage());
  }

  quit() {
    logger.info('Quit requested');
    this.destroyTray();
    windowManager.destroyAllWindows();
    this.hotkeys.unregisterAll();
    app.quit();
    // Native helpers (Whisper, audio capture) can keep the process alive.
    setTimeout(() => process.exit(0), 2000).unref();
  }

  // ── Hotkeys ─────────────────────────────────────────────────────────────

  /** Register the global hotkeys; called again when the overrides change. */
  setupGlobalShortcuts() {
    // Ctrl+←/→ (move the windows) exist only in click-through mode (src/main/shortcuts.js)
    this.hotkeys.clickThrough = !windowManager.isInteractive;
    windowManager.onInteractionChanged = (interactive) => this.hotkeys.setClickThrough(!interactive);
    const moveOrNavigate = (dx, dy, skillDirection) => () => {
      if (windowManager.isInteractive && skillDirection) this.navigateSkill(skillDirection);
      else if (!windowManager.isInteractive) windowManager.moveBoundWindows(dx, dy);
    };
    this.hotkeys.register({
      screenshot: () => this.triggerScreenshot(),
      screenshotToChat: () => this.triggerScreenshot('input'),
      listen: () => this.toggleSpeechRecognition(),
      sendVoice: () => this.sendVoiceNow(),
      voiceMode: () => this.toggleVoiceSendMode(),
      answerStyle: () => this.cycleAnswerStyle(),
      copyAnswer: () => this.copyLastAnswer(),
      saveAnswer: () => this.saveAnswerToKnowledge(),
      stopAnswer: () => this.stopAnswer(),
      chat: () => windowManager.switchToWindow('chat'),
      transcripts: () => windowManager.toggleTranscripts(),
      quickSettings: () => this.openQuickSettings(),
      settings: () => this.openSettingsApp(),
      toggleVisibility: () => windowManager.toggleVisibility(),
      clickThrough: () => windowManager.toggleInteraction(),
      opacityMore: () => this.nudgeOpacity(0.1),
      opacityLess: () => this.nudgeOpacity(-0.1),
      // Arrows move the overlay in click-through mode; up/down switch the
      // knowledge base when the overlay is interactive.
      moveLeft: moveOrNavigate(-20, 0, 0),
      moveRight: moveOrNavigate(20, 0, 0),
      kbPrev: moveOrNavigate(0, -20, -1),
      kbNext: moveOrNavigate(0, 20, 1),
      alwaysOnTop: () => windowManager.enforceAlwaysOnTopForAllWindows(),
      clearHistory: () => this.clearSessionMemory()
    }, prefs.get().shortcuts);
  }

  clearSessionMemory() {
    sessionManager.clear();
    windowManager.broadcastToAllWindows('session-cleared');
  }

  copyLastAnswer() {
    if (!this._lastAnswer) return;
    clipboard.writeText(this._lastAnswer);
    this.toast('Останню відповідь скопійовано');
  }

  updateAppIcon(key) {
    const result = applyIdentity(key, windowManager.windows.values());
    if (result.success) this.appIcon = key;
    return result;
  }

  // ── Knowledge bases (./knowledge/*.md, list is live) ────────────────────

  watchKnowledgeBases() {
    promptLoader.watch();
    promptLoader.on('skills-changed', (skills) => {
      if (!skills.some((s) => s.id === this.activeSkill)) {
        const resolved = this.setActiveSkill(promptLoader.getDefaultSkill());
        windowManager.broadcastToAllWindows('skill-changed', { skill: resolved });
      } else {
        this.refreshSpeechVocabulary(); // the active base may have been edited
      }
      logger.info('Knowledge bases changed', { skills: skills.map((s) => s.id) });
      windowManager.broadcastToAllWindows('skills-changed', { skills, activeSkill: this.activeSkill });
    });
  }
}

Object.assign(
  AppController.prototype,
  require('./answers'),
  require('./voice'),
  require('./quick-settings'),
  require('./preferences'),
  require('./spending'),
  require('./updates'),
  require('./tray')
);

module.exports = AppController;
