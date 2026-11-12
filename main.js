const path = require("path");
const fs = require("fs");
const { fileURLToPath } = require("url");
const { app, BrowserWindow, globalShortcut, session, ipcMain, desktopCapturer } = require("electron");
const { SOURCE_LABELS } = require("./src/core/language");
const { promptLoader, PromptLoader } = require("./prompt-loader");

// ── Resolve a stable .env location ──
// In packaged builds process.cwd() is unstable and frequently read-only
// (NSIS install dir, AppImage mount, .app bundle), so the canonical config
// lives in Electron's userData directory. We still prefer an existing
// project-local .env in development (npm start) so the dev workflow is
// unchanged. Both onboarding (FirstRunManager) and persistEnvUpdates() write
// to this same path so settings survive restarts on every platform.
// The same logic is shared with the separate KnOwly Settings app
// (src/core/paths.js) so both always edit the same files.
const { resolveEnvPath: resolveSharedEnvPath, userSettingsPathFor } = require("./src/core/paths");
const { formatEnvValue, readEnvFile } = require("./src/core/env-file");
const { readUserSettings, writeUserSettings } = require("./src/core/user-settings");
const Shortcuts = require("./src/core/shortcuts");
const BarItems = require("./src/core/bar-items");
const { createStore: createKnowledgeStore } = require("./src/core/knowledge-store");
const { normalizeAppearance } = require("./src/core/appearance");
const AnswerStyle = require("./src/core/answer-style");
function resolveEnvPath() {
  try {
    return resolveSharedEnvPath({ userDataDir: app.getPath("userData"), projectDir: process.cwd() });
  } catch (_) {
    // On packaged macOS builds, process.cwd() may be inside a read-only .app
    // bundle. Fall back to userData so .env writes never fail.
    try {
      return path.join(app.getPath("userData"), ".env");
    } catch (e2) {
      return path.join(process.cwd(), ".env");
    }
  }
}
const ENV_PATH = resolveEnvPath();
require("dotenv").config({ path: ENV_PATH });
// Non-secret preferences (active knowledge base, programming language),
// next to .env; also edited by KnOwly Settings.
const USER_SETTINGS_PATH = userSettingsPathFor(ENV_PATH);

// ── Linux GPU process crash workaround ──
// On many Linux setups (Wayland, X11 without GPU drivers, Docker, headless,
// or systems with broken Mesa/NVIDIA stacks), Chromium's GPU process crashes
// on startup with:
//   FATAL:gpu_data_manager_impl_private.cc(448)] GPU process isn't usable.
// This kills the entire app and can leave orphan helper processes that
// exhaust the X11 client limit, producing "Maximum number of clients reached".
//
// Disabling hardware acceleration and the GPU subprocess forces Chromium to
// render via the CPU (SwiftShader). KnOwly's UI is light enough that
// this is imperceptible, and it eliminates the GPU crash entirely.
if (process.platform === "linux") {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("disable-software-rasterizer");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
  // On X11 only; harmless on Wayland. Prevents Chromium from spawning a
  // compositor process that adds another X11 client.
  app.commandLine.appendSwitch("in-process-gpu");
}

// Keep Chromium network noise out of the terminal; app-level logs still go through Winston.
app.commandLine.appendSwitch("log-level", "3");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-domain-reliability");
app.commandLine.appendSwitch("no-pings");

const logger = require("./src/core/logger").createServiceLogger("MAIN");
const config = require("./src/core/config");
const FirstRunManager = require("./src/core/first-run");

// ── Global crash guard ──
// The speech path spawns external processes (Whisper CLI, and on macOS/Linux
// the sox/rec/arecord recorders via node-record-lpcm16). A missing recorder
// binary makes that library emit an 'error' on its child process with no
// listener, which would otherwise become an uncaughtException and quit the
// entire app the moment the user clicks the mic. We log and stay alive — the
// speech service surfaces a friendly status to the UI instead.
process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception (kept alive)", {
    error: err && err.message,
    stack: err && err.stack,
  });
});
process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled rejection (kept alive)", {
    reason: String((reason && reason.message) || reason),
  });
});

// Services
// Screen capture (image-based)
const captureService = require("./src/services/capture.service");
const speechService = require("./src/services/speech.service");
const llmService = require("./src/services/llm.service");
const providers = require("./src/services/providers");
const appAudio = require("./src/services/app-audio.service");

// Managers
const windowManager = require("./src/managers/window.manager");
const sessionManager = require("./src/managers/session.manager");

class ApplicationController {
  constructor() {
    this.isReady = false;
    this.starting = false;
    // Remembered between runs in knowly-settings.json (also editable in
    // KnOwly Settings). Knowledge bases come from ./knowledge/*.md.
    const prefs = readUserSettings(USER_SETTINGS_PATH);
    this.activeSkill = promptLoader.resolveSkillId(prefs.activeSkill) || promptLoader.getDefaultSkill();
    sessionManager.currentSkill = this.activeSkill;
    // "none" = no programming language enforced
    this.codingLanguage = prefs.codingLanguage || "cpp";
    this.speechAvailable = false;

    // Utterance coalescing: VAD emits a transcript per natural pause, but a
    // single spoken question can still arrive as a few fragments (mid-thought
    // pauses). We buffer fragments and debounce so one question yields one LLM
    // call instead of several slow, half-answered ones.
    this._utteranceBuffer = "";
    this._utteranceTimer = null;
    this._utteranceDispatchInFlight = false;
    // Pause after the last phrase before a voice request counts as finished
    // (VOICE_PAUSE_MS, editable in quick settings) — see voicePauseMs().
    this._utteranceCoalesceMs = 800;
    this._lastAnswer = "";
    this._aiCheck = null; // last "check connection" result for the status dot
    this.hotkeyStatus = {};

    // First-run onboarding: detects missing .env / API key and triggers
    // a settings-window prompt on first launch so users don't have to
    // dig through docs to figure out they need a Gemini API key.
    this.firstRunManager = new FirstRunManager({
      logger: logger,
      // .env and the sentinel both live in userData so they survive cwd
      // changes and read-only install dirs (the app may be launched from
      // any directory). ENV_PATH is the same file dotenv loaded at startup
      // and that persistEnvUpdates() writes to.
      envPath: ENV_PATH,
      sentinelPath: path.join(app.getPath("userData"), ".knowly-firstrun-completed"),
    });
    // Lazily-initialised in getWhisperInstaller() so tests can mock
    // the constructor without polluting main-process startup.
    this._whisperInstaller = null;
    this.isFirstRun = false;

    // Window configurations for reference
    this.windowConfigs = {
      main: { title: "KnOwly" },
      chat: { title: "Chat" },
      llmResponse: { title: "AI Response" },
      settings: { title: "Settings" },
    };

    this.setupStealth();
    this.setupEventHandlers();
  }

  setupStealth() {
    if (config.get("stealth.disguiseProcess")) {
      process.title = config.get("app.processTitle");
    }

    // Set default stealth app name early
    if (app && typeof app.setName === 'function') {
      app.setName("Terminal ");
    }
    process.title = "Terminal ";

    if (
      process.platform === "darwin" &&
      config.get("stealth.noAttachConsole")
    ) {
      process.env.ELECTRON_NO_ATTACH_CONSOLE = "1";
      process.env.ELECTRON_NO_ASAR = "1";
    }
  }

  setupEventHandlers() {
    app.whenReady().then(() => this.onAppReady());
    app.on("window-all-closed", () => this.onWindowAllClosed());
    app.on("activate", () => this.onActivate());
    app.on("will-quit", () => this.onWillQuit());

    this.setupIPCHandlers();
    this.setupServiceEventHandlers();
  }

  handleSecondInstance() {
    logger.info("Second instance launch detected; focusing existing windows");

    const focusExistingWindows = () => {
      try {
        const mainWindow = windowManager.getWindow("main");
        if (mainWindow) {
          if (mainWindow.isMinimized && mainWindow.isMinimized()) {
            mainWindow.restore();
          }
          windowManager.showAllWindows();
          windowManager.showOnCurrentDesktop(mainWindow);
          mainWindow.focus();
          return;
        }

        if (this.isReady) {
          windowManager.showAllWindows();
        }
      } catch (error) {
        logger.error("Failed to focus existing instance", {
          error: error.message,
        });
      }
    };

    if (app.isReady()) {
      focusExistingWindows();
    } else {
      app.whenReady().then(focusExistingWindows);
    }
  }

  async onAppReady() {
    if (this.starting || this.isReady) {
      logger.debug("onAppReady skipped: already starting or ready");
      return;
    }
    this.starting = true;

    // Force stealth mode IMMEDIATELY when app is ready
    app.setName("Terminal ");
    process.title = "Terminal ";

    logger.info("Application starting", {
      version: config.get("app.version"),
      environment: config.get("app.isDevelopment")
        ? "development"
        : "production",
      platform: process.platform,
    });

    try {
      this.setupPermissions();
      this.setupNetworkConfiguration();

      // Small delay to ensure desktop/space detection is accurate
      await new Promise((resolve) => setTimeout(resolve, 200));

      // First-run onboarding: ensure .env exists and read status once
      // so we can decide whether to defer showing the main overlay.
      let status;
      try {
        this.firstRunManager.ensureEnv();
        status = this.firstRunManager.getStatus();
        this.isFirstRun = status.needsOnboarding;
        logger.info("First-run status", status);
      } catch (e) {
        logger.warn("First-run check failed", { error: e.message });
        status = { needsOnboarding: false };
        this.isFirstRun = false;
      }
      const isFirstRun = status.needsOnboarding;

      await windowManager.initializeWindows({ showMainWindow: !isFirstRun });
      this.setupGlobalShortcuts();
      this.applyTextScale();

      // Initialize default stealth mode with terminal icon
      this.updateAppIcon("terminal");

      this.starting = false;
      this.isReady = true;

      // Launch the onboarding wizard if this is the first run.
      if (this.isFirstRun) {
        // Defer slightly so all windows finish loading before we pop
        // the wizard on top of them.
        setTimeout(() => {
          try {
            windowManager.showOnboarding();
            windowManager.broadcastToAllWindows("first-run", status);
            logger.info("First-run onboarding: wizard opened");
          } catch (e) {
            logger.warn("Could not open first-run onboarding window", {
              error: e.message
            });
            // Fallback to legacy settings prompt
            try { this.showSettings(); } catch (_) { /* ignore */ }
          }
        }, 800);
      } else {
        // Already configured — mark completed so we never nag again.
        this.firstRunManager.markCompleted();
      }

      logger.info("Application initialized successfully", {
        windowCount: Object.keys(windowManager.getWindowStats().windows).length,
        currentDesktop: "detected",
      });

      sessionManager.addEvent("Application started");
    } catch (error) {
      this.starting = false;
      logger.error("Application initialization failed", {
        error: error.message,
      });
      app.quit();
    }
  }

  setupNetworkConfiguration() {
    // Configure session to handle network requests better
    const ses = session.defaultSession;
    
    // Allow HTTPS requests to Google APIs
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (details.url.includes('generativelanguage.googleapis.com')) {
        const platformUA = process.platform === 'darwin'
          ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.156 Safari/537.36'
          : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.156 Safari/537.36';
        details.requestHeaders['User-Agent'] = platformUA;
      }
      callback({ requestHeaders: details.requestHeaders });
    });
    
    // Handle certificate errors for Google APIs
    ses.setCertificateVerifyProc((request, callback) => {
      if (request.hostname === 'generativelanguage.googleapis.com') {
        callback(0); // Trust Google's certificates
      } else {
        callback(-2); // Use default verification
      }
    });
    
    logger.debug('Network configuration applied for Gemini API');
  }

  setupPermissions() {
    const appSession = session.defaultSession;
    const isTrustedAppContents = (webContents) => {
      if (!webContents || webContents.isDestroyed()) {
        return false;
      }
      return isTrustedAppUrl(webContents.getURL());
    };
    const isTrustedAppUrl = (url) => {
      try {
        const pagePath = path.resolve(fileURLToPath(url));
        const appRoot = path.resolve(__dirname);
        const normalizeForComparison = (value) => process.platform === "win32"
          ? value.toLowerCase()
          : value;
        const page = normalizeForComparison(pagePath);
        const root = normalizeForComparison(appRoot + path.sep);
        return page.startsWith(root);
      } catch (_) {
        return false;
      }
    };

    // Electron exposes camera/microphone access as the single `media`
    // permission. The requested device type is provided separately in details.
    appSession.setPermissionCheckHandler(
      (webContents, permission, _requestingOrigin, details = {}) => {
        if (!isTrustedAppContents(webContents)) {
          return false;
        }
        if (permission === "media") {
          return !details.mediaType || details.mediaType === "audio";
        }
        return permission === "display-capture";
      }
    );

    appSession.setPermissionRequestHandler(
      (webContents, permission, callback, details = {}) => {
        let granted = false;
        if (isTrustedAppContents(webContents)) {
          if (permission === "media") {
            const mediaTypes = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
            granted = mediaTypes.length === 0 || mediaTypes.includes("audio");
          } else {
            granted = permission === "display-capture";
          }
        }

        logger.debug("Permission request", {
          permission,
          mediaTypes: details.mediaTypes || [],
          granted
        });
        callback(granted);
      }
    );

    // System/desktop sound capture: the renderer calls getDisplayMedia() and
    // we answer with Windows loopback audio (everything the PC plays). A video
    // source is mandatory for getDisplayMedia; the renderer stops that video
    // track immediately and only keeps the audio. Only our own pages may ask.
    appSession.setDisplayMediaRequestHandler((request, callback) => {
      const frameUrl = request && request.frame ? request.frame.url : "";
      if (process.platform !== "win32" || !request.audioRequested || !isTrustedAppUrl(frameUrl)) {
        callback({});
        return;
      }
      desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          if (!sources.length) {
            callback({});
            return;
          }
          callback({ video: sources[0], audio: "loopback" });
        })
        .catch((error) => {
          logger.warn("System audio capture request failed", { error: error.message });
          callback({});
        });
    });
  }

  /**
   * Register the global shortcuts from src/core/shortcuts.js with the user's
   * overrides (knowly-settings.json → shortcuts). Called again whenever the
   * overrides change in KnOwly Settings.
   */
  setupGlobalShortcuts() {
    const handlers = {
      screenshot: () => this.triggerScreenshotOCR(),
      screenshotToChat: () => this.triggerScreenshotOCR("input"),
      listen: () => this.toggleSpeechRecognition(),
      sendVoice: () => this.sendVoiceNow(),
      voiceMode: () => this.toggleVoiceSendMode(),
      answerStyle: () => this.cycleAnswerStyle(),
      copyAnswer: () => this.copyLastAnswer(),
      saveAnswer: () => this.saveAnswerToKnowledge(),
      chat: () => windowManager.switchToWindow("chat"),
      quickSettings: () => this.openQuickSettings(),
      settings: () => windowManager.showSettings(),
      toggleVisibility: () => windowManager.toggleVisibility(),
      clickThrough: () => windowManager.toggleInteraction(),
      opacityMore: () => this.nudgeOpacity(0.1),
      opacityLess: () => this.nudgeOpacity(-0.1),
      moveLeft: () => this.handleLeftArrow(),
      moveRight: () => this.handleRightArrow(),
      alwaysOnTop: () => windowManager.forceAlwaysOnTopForAllWindows(),
      kbPrev: () => this.handleUpArrow(),
      kbNext: () => this.handleDownArrow(),
      clearHistory: () => this.clearSessionMemory(),
    };

    const overrides = readUserSettings(USER_SETTINGS_PATH).shortcuts;
    this._shortcutOverridesJson = JSON.stringify(overrides || {});
    const combos = Shortcuts.effective(overrides);
    globalShortcut.unregisterAll();
    this.hotkeyStatus = {};
    const used = new Set();
    Shortcuts.ACTIONS.forEach((action) => {
      const accelerator = combos[action.id];
      const handler = handlers[action.id];
      if (!accelerator || !handler) {
        this.hotkeyStatus[action.id] = { accelerator: "", ok: true };
        return;
      }
      const norm = Shortcuts.normalize(accelerator);
      let success = false;
      if (!used.has(norm)) {
        try {
          success = globalShortcut.register(accelerator, handler);
        } catch (error) {
          logger.warn("Invalid shortcut", { accelerator, error: error.message });
        }
      }
      used.add(norm);
      this.hotkeyStatus[action.id] = { accelerator, ok: success };
      logger.debug("Global shortcut registered", { action: action.id, accelerator, success });
    });
  }

  /** Shortcut list for the overlay (ℹ) with registration status. */
  getHotkeyList() {
    return Shortcuts.ACTIONS.map((action) => {
      const status = this.hotkeyStatus[action.id] || { accelerator: action.def, ok: true };
      return {
        id: action.id,
        title: action.title,
        group: action.group,
        accelerator: status.accelerator,
        label: Shortcuts.label(status.accelerator),
        ok: status.ok
      };
    });
  }

  setupServiceEventHandlers() {
    // Changes made in the separate KnOwly Settings app apply live.
    this.setupConfigWatchers();

    // A .md file added/removed/renamed in ./knowledge -> update every window.
    promptLoader.watch();
    promptLoader.on("skills-changed", (skills) => {
      const stillExists = skills.some((s) => s.id === this.activeSkill);
      if (!stillExists) {
        const resolved = this.setActiveSkill(promptLoader.getDefaultSkill());
        windowManager.broadcastToAllWindows("skill-updated", { skill: resolved });
      }
      logger.info("Knowledge bases changed", { skills: skills.map((s) => s.id) });
      windowManager.broadcastToAllWindows("skills-changed", {
        skills,
        activeSkill: this.activeSkill
      });
    });

    speechService.on("recording-started", (payload) => {
      windowManager.handleRecordingStarted(payload);
      // Listening to one program: captured here, fed in as the 'system' source.
      if (payload && payload.systemAudioApp) {
        appAudio.setBinDir(path.join(app.getPath("userData"), "bin"));
        appAudio.start(payload.systemAudioApp, (chunk) => speechService.handleAudioChunkFromRenderer(chunk, "system"))
          .then((result) => {
            if (!result.ok) {
              windowManager.broadcastToAllWindows("toast", { text: `Не вдалося слухати «${payload.systemAudioApp}»: ${result.error}` });
            }
          });
      }
    });

    speechService.on("recording-stopped", () => {
      appAudio.stop();
      windowManager.handleRecordingStopped();
    });

    speechService.on("transcription", (text, meta) => {
      this.handleTranscriptionFragment(text, meta && meta.source);
    });

    // Manual (push-to-talk) mode: mic + system transcripts arrive after stop;
    // answer once, after both are in.
    speechService.on("transcription-complete", () => {
      if (speechService.isManualCaptureMode()) {
        this.dispatchCoalescedUtterance();
      }
    });

    speechService.on("interim-transcription", (text, meta) => {
      const label = SOURCE_LABELS[(meta && meta.source) || "mic"] || SOURCE_LABELS.mic;
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("interim-transcription", { text: `${label}: ${text}` });
      });
    });

    speechService.on("status", (status) => {
      this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("speech-status", { status, available: this.speechAvailable });
      });
      // Also broadcast availability specifically
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("speech-availability", { available: this.speechAvailable });
      });
    });

    speechService.on("error", (error) => {
      // In error, still compute availability
      this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("speech-error", { error, available: this.speechAvailable });
      });
    });
  }

  setupIPCHandlers() {
  ipcMain.handle("take-screenshot", (_event, mode) => this.triggerScreenshotOCR(mode || null));
    // ── Quick settings (sliders button on the overlay bar) ──
    ipcMain.handle("get-quick-state", () => this.getQuickState());
    ipcMain.handle("set-quick-setting", (_event, patch) => this.setQuickSetting(patch || {}));
    ipcMain.handle("test-ai-connection", () => this.testAiConnection());
    ipcMain.handle("get-hotkeys", () => this.getHotkeyList());
    ipcMain.handle("save-to-knowledge", (_event, payload) => this.saveAnswerToKnowledge(payload || {}));
    ipcMain.handle("bar-context-menu", (event, itemId) => this.showBarContextMenu(event.sender, itemId));
    ipcMain.handle("bar-action", (_event, action) => this.runBarAction(action));
    ipcMain.handle("send-chat-with-images", (_event, payload) => this.sendChatWithImages(payload || {}));
    ipcMain.handle("send-voice-now", () => this.sendVoiceNow());
    ipcMain.handle("list-audio-apps", () => appAudio.listApps());
  ipcMain.handle("list-displays", () => captureService.listDisplays());
  ipcMain.handle("capture-area", (event, options) => captureService.captureAndProcess(options));
    
    // Provide reliable clipboard write via main process
    ipcMain.handle("copy-to-clipboard", (event, text) => {
      try {
        const { clipboard } = require("electron");
        clipboard.writeText(String(text ?? ""));
        return true;
      } catch (e) {
        logger.error("Failed to write to clipboard", { error: e.message });
        return false;
      }
    });
    
    ipcMain.handle("get-speech-availability", () => {
      return speechService.isAvailable ? speechService.isAvailable() : false;
    });

    ipcMain.handle("start-speech-recognition", () => {
      speechService.startRecording();
      return speechService.getStatus();
    });

    ipcMain.handle("stop-speech-recognition", () => {
      speechService.stopRecording();
      return speechService.getStatus();
    });

    // Raw PCM audio captured by the renderer's Web Audio API (Windows Whisper path)
    ipcMain.on("audio-chunk", (_event, data) => {
      if (data && data.buffer) {
        const source = data.source === "system" ? "system" : "mic";
        speechService.handleAudioChunkFromRenderer(Buffer.from(data.buffer), source);
      }
    });

    // Also handle direct send events for fallback
    ipcMain.on("start-speech-recognition", () => {
      speechService.startRecording();
    });

    ipcMain.on("stop-speech-recognition", () => {
      speechService.stopRecording();
    });

    ipcMain.on("chat-window-ready", () => {
      // Send a test message to confirm communication
      setTimeout(() => {
        windowManager.broadcastToAllWindows("transcription-received", {
          text: "Test message from main process - chat window communication is working!",
        });
      }, 1000);
    });

    ipcMain.on("main-window-ready", () => {
      // Re-check availability whenever the main overlay finishes loading;
      // this covers first-run where the window was hidden during onboarding.
      this.speechAvailable = speechService.isAvailable
        ? speechService.isAvailable()
        : false;
      const { BrowserWindow } = require("electron");
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send("speech-availability", { available: this.speechAvailable });
        }
      });
    });

    ipcMain.on("test-chat-window", () => {
      windowManager.broadcastToAllWindows("transcription-received", {
        text: "IMMEDIATE TEST: Chat window IPC communication test successful!",
      });
    });

    ipcMain.handle("show-all-windows", () => {
      windowManager.showAllWindows();
      return windowManager.getWindowStats();
    });

    ipcMain.handle("hide-all-windows", () => {
      windowManager.hideAllWindows();
      return windowManager.getWindowStats();
    });

    ipcMain.handle("enable-window-interaction", () => {
      windowManager.setInteractive(true);
      return windowManager.getWindowStats();
    });

    ipcMain.handle("disable-window-interaction", () => {
      windowManager.setInteractive(false);
      return windowManager.getWindowStats();
    });

    ipcMain.handle("switch-to-chat", () => {
      windowManager.switchToWindow("chat");
      return windowManager.getWindowStats();
    });

    ipcMain.handle("switch-to-skills", () => {
      windowManager.switchToWindow("skills");
      return windowManager.getWindowStats();
    });

    ipcMain.handle("resize-window", (event, { width, height }) => {
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow) {
        // Enforce horizontal constraints: min ~one icon, max original width
        const minW = 60;
        const maxW = windowManager.windowConfigs?.main?.width || 520;
        const clampedWidth = Math.max(minW, Math.min(maxW, Math.round(width || minW)));
        try {
          // Match content size to the DOM so no extra transparent area remains
          mainWindow.setContentSize(Math.max(1, clampedWidth), Math.max(1, Math.round(height)));
        } catch (e) {
          // Fallback in case setContentSize isn’t available on some platform
          mainWindow.setSize(Math.max(1, clampedWidth), Math.max(1, Math.round(height)));
        }
        logger.debug("Main window resized (content)", { width: clampedWidth, height });
      }
      return { success: true };
    });

    ipcMain.handle("move-window", (event, { deltaX, deltaY }) => {
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow) {
        const [currentX, currentY] = mainWindow.getPosition();
        const newX = currentX + deltaX;
        const newY = currentY + deltaY;
        mainWindow.setPosition(newX, newY);
        logger.debug("Main window moved", {
          deltaX,
          deltaY,
          from: { x: currentX, y: currentY },
          to: { x: newX, y: newY },
        });
      }
      return { success: true };
    });

    ipcMain.handle("get-session-history", () => {
      return sessionManager.getOptimizedHistory();
    });

    ipcMain.handle("clear-session-memory", () => {
      sessionManager.clear();
      windowManager.broadcastToAllWindows("session-cleared");
      return { success: true };
    });

    ipcMain.handle("force-always-on-top", () => {
      windowManager.forceAlwaysOnTopForAllWindows();
      return { success: true };
    });

    ipcMain.handle("test-always-on-top", () => {
      const results = windowManager.testAlwaysOnTopForAllWindows();
      return { success: true, results };
    });

    ipcMain.handle("send-chat-message", async (event, text) => {
      // Add chat message to session memory
      sessionManager.addUserInput(text, 'chat');
      logger.debug('Chat message added to session memory', { textLength: text.length });

      // Typed messages need the full skill pipeline (with history context),
      // NOT the voice "intelligent filter" pipeline. Voice keeps its filter
      // behaviour; typed chat goes through processWithLLM so it gets real
      // answers using the active skill prompt and recent conversation history.
      (async () => {
        try {
          const sessionHistory = sessionManager.getOptimizedHistory();
          await this.processWithLLM(text, sessionHistory);
        } catch (error) {
          logger.error("Failed to process chat message with LLM", {
            error: error.message,
            text: text.substring(0, 100)
          });
        }
      })();

      return { success: true };
    });

    ipcMain.handle("get-skill-prompt", (event, skillName) => {
      try {
        const { promptLoader } = require('./prompt-loader');
        const skillPrompt = promptLoader.getSkillPrompt(skillName);
        return skillPrompt;
      } catch (error) {
        logger.error('Failed to get skill prompt', { skillName, error: error.message });
        return null;
      }
    });

    ipcMain.handle("set-gemini-api-key", (event, apiKey) => {
      llmService.updateApiKey(apiKey);
      return llmService.getStats();
    });

    ipcMain.handle("get-gemini-status", () => {
      return llmService.getStats();
    });

    // Window binding IPC handlers
    ipcMain.handle("set-window-binding", (event, enabled) => {
      return windowManager.setWindowBinding(enabled);
    });

    ipcMain.handle("toggle-window-binding", () => {
      return windowManager.toggleWindowBinding();
    });

    ipcMain.handle("get-window-binding-status", () => {
      return windowManager.getWindowBindingStatus();
    });

    ipcMain.handle("get-window-stats", () => {
      return windowManager.getWindowStats();
    });

    ipcMain.handle("set-window-gap", (event, gap) => {
      return windowManager.setWindowGap(gap);
    });

    ipcMain.handle("move-bound-windows", (event, { deltaX, deltaY }) => {
      windowManager.moveBoundWindows(deltaX, deltaY);
      return windowManager.getWindowBindingStatus();
    });

    ipcMain.handle("test-gemini-connection", async () => {
      return await llmService.testConnection();
    });

    ipcMain.handle("run-gemini-diagnostics", async () => {
      try {
        const connectivity = await llmService.checkNetworkConnectivity();
        const apiTest = await llmService.testConnection();
        
        return {
          success: true,
          connectivity,
          apiTest,
          timestamp: new Date().toISOString()
        };
      } catch (error) {
        return {
          success: false,
          error: error.message,
          timestamp: new Date().toISOString()
        };
      }
    });

    // Settings handlers
    ipcMain.handle("show-settings", () => {
      windowManager.showSettings();

      // Send current settings to the settings window
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        const currentSettings = this.getSettings();
        setTimeout(() => {
          settingsWindow.webContents.send("load-settings", currentSettings);
        }, 100);
      }

      return { success: true };
    });

    ipcMain.handle("get-settings", () => {
      return this.getSettings();
    });

    // First-run onboarding status — renderer can query to know whether
    // to show the welcome banner / prompt for API-key entry.
    ipcMain.handle("get-first-run-status", () => {
      try {
        return this.firstRunManager.getStatus();
      } catch (e) {
        logger.warn("Failed to get first-run status", { error: e.message });
        return { needsOnboarding: false, error: e.message };
      }
    });

    ipcMain.handle("complete-first-run", async () => {
      try {
        this.firstRunManager.markCompleted();
        this.isFirstRun = false;
        // Reinitialize speech service with the latest persisted settings
        // so the mic button reflects the provider/command set during onboarding.
        speechService.initializeClient();
        this.speechAvailable = speechService.isAvailable
          ? speechService.isAvailable()
          : false;
        // Show the main overlay window now that onboarding is done
        // and API keys are configured.
        await windowManager.showMainWindow();
        // Broadcast speech availability so the mic button appears
        const { BrowserWindow } = require("electron");
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed()) {
            win.webContents.send("speech-availability", { available: this.speechAvailable });
          }
        });
        return { success: true };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    // Open a URL in the system browser (used by the GitHub star button
    // in onboarding).
    ipcMain.handle("open-external", async (_event, url) => {
      try {
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
          return { ok: false, error: "Invalid URL" };
        }
        const { shell } = require("electron");
        await shell.openExternal(url);
        return { ok: true };
      } catch (e) {
        logger.warn("Failed to open external URL", { url, error: e.message });
        return { ok: false, error: e.message };
      }
    });

    // Close the onboarding wizard window.
    ipcMain.handle("close-onboarding", () => {
      try {
        windowManager.closeOnboarding();
        return { success: true };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    // Detect an installed Whisper CLI across common locations.
    ipcMain.handle("detect-whisper", async () => {
      try {
        const installer = this.getWhisperInstaller();
        return await installer.detect();
      } catch (e) {
        logger.warn("Whisper detection failed", { error: e.message });
        return { found: false, command: null, version: null, error: e.message };
      }
    });

    // Install Whisper. Streams progress lines back via `webContents.send`
    // so the renderer can paint them as they arrive.
    ipcMain.handle("install-whisper", async (event) => {
      try {
        const installer = this.getWhisperInstaller();
        const sender = event.sender;
        const result = await installer.install({
          onProgress: (line) => {
            try { sender.send("install-progress", line); } catch (_) { /* ignore */ }
          },
        });
        return result;
      } catch (e) {
        logger.error("Whisper install failed", { error: e.message });
        return { ok: false, command: null, message: e.message, logs: "" };
      }
    });

    // Download Whisper model. Streams progress lines back via `webContents.send`
    ipcMain.handle("download-whisper-model", async (event, modelName) => {
      try {
        const installer = this.getWhisperInstaller();
        const sender = event.sender;
        const result = await installer.downloadModel(modelName || 'small', {
          onProgress: (line) => {
            try { sender.send("install-progress", line); } catch (_) { /* ignore */ }
          },
        });
        return result;
      } catch (e) {
        logger.error("Whisper model download failed", { error: e.message });
        return { ok: false, message: e.message, path: null };
      }
    });

    ipcMain.handle("save-settings", (event, settings) => {
      return this.saveSettings(settings);
    });

    ipcMain.handle("update-app-icon", (event, iconKey) => {
      return this.updateAppIcon(iconKey);
    });

    ipcMain.handle("update-active-skill", (event, skill) => {
      const resolved = this.setActiveSkill(skill);
      windowManager.broadcastToAllWindows("skill-changed", { skill: resolved });
      return { success: true, skill: resolved };
    });

    // Knowledge bases = ./knowledge/*.md (the list is live).
    ipcMain.handle("get-skills", () => ({
      skills: promptLoader.getSkills(),
      activeSkill: this.activeSkill
    }));

    ipcMain.handle("restart-app-for-stealth", () => {
      // Force restart the app to ensure stealth name changes take effect
      const { app } = require("electron");
      app.relaunch();
      app.exit();
    });

    ipcMain.handle("close-window", (event) => {
      const webContents = event.sender;
      const window = windowManager.windows.forEach((win, type) => {
        if (win.webContents === webContents) {
          win.hide();
          return true;
        }
      });
      return { success: true };
    });

    // LLM window specific handlers
    ipcMain.handle("expand-llm-window", (event, contentMetrics) => {
      windowManager.expandLLMWindow(contentMetrics);
      return { success: true, contentMetrics };
    });

    ipcMain.handle("resize-llm-window-for-content", (event, contentMetrics) => {
      // Use the same expansion logic for now, can be enhanced later
      windowManager.expandLLMWindow(contentMetrics);
      return { success: true, contentMetrics };
    });

    ipcMain.handle("quit-app", () => {
      logger.info("Quit app requested via IPC");
      try {
        // Force quit the application
        const { app } = require("electron");

        // Close all windows first
        windowManager.destroyAllWindows();

        // Unregister shortcuts
        globalShortcut.unregisterAll();

        // Force quit
        app.quit();

        // If the above doesn't work, force exit
        setTimeout(() => {
          process.exit(0);
        }, 2000);
      } catch (error) {
        logger.error("Error during quit:", error);
        process.exit(1);
      }
    });

    // Handle close settings
    ipcMain.on("close-settings", () => {
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        settingsWindow.hide();
      }
    });

    // Handle save settings (synchronous)
    ipcMain.on("save-settings", (event, settings) => {
      this.saveSettings(settings);
    });

    // Handle update skill
    ipcMain.on("update-skill", (event, skill) => {
      const resolved = this.setActiveSkill(skill);
      windowManager.broadcastToAllWindows("skill-updated", { skill: resolved });
    });

    // Handle quit app (alternative method)
    ipcMain.on("quit-app", () => {
      logger.info("Quit app requested via IPC (on method)");
      try {
        const { app } = require("electron");
        windowManager.destroyAllWindows();
        globalShortcut.unregisterAll();
        app.quit();
        setTimeout(() => process.exit(0), 1000);
      } catch (error) {
        logger.error("Error during quit (on method):", error);
        process.exit(1);
      }
    });
  }

  toggleSpeechRecognition() {
    const isAvailable = typeof speechService.isAvailable === 'function' ? speechService.isAvailable() : !!speechService.getStatus?.().isInitialized;
    if (!isAvailable) {
      logger.warn("Speech recognition unavailable; toggle ignored");
      try {
        windowManager.broadcastToAllWindows("speech-status", { status: 'Speech recognition unavailable', available: false });
        windowManager.broadcastToAllWindows("speech-availability", { available: false });
      } catch (e) {}
      return;
    }
    const currentStatus = speechService.getStatus();
    if (currentStatus.isRecording) {
      try {
        speechService.stopRecording();
        logger.info("Speech recognition stopped via global shortcut");
      } catch (error) {
        logger.error("Error stopping speech recognition:", error);
      }
    } else {
      try {
        speechService.startRecording();
        windowManager.showChatWindow();
        logger.info("Speech recognition started via global shortcut");
      } catch (error) {
        logger.error("Error starting speech recognition:", error);
      }
    }
  }

  clearSessionMemory() {
    try {
      sessionManager.clear();
      windowManager.broadcastToAllWindows("session-cleared");
      logger.info("Session memory cleared via global shortcut");
    } catch (error) {
      logger.error("Error clearing session memory:", error);
    }
  }

  handleUpArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (isInteractive) {
      // Interactive mode: Navigate to previous skill
      this.navigateSkill(-1);
    } else {
      // Non-interactive mode: Move window up
      windowManager.moveBoundWindows(0, -20);
    }
  }

  handleDownArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (isInteractive) {
      // Interactive mode: Navigate to next skill
      this.navigateSkill(1);
    } else {
      // Non-interactive mode: Move window down
      windowManager.moveBoundWindows(0, 20);
    }
  }

  handleLeftArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (!isInteractive) {
      // Non-interactive mode: Move window left
      windowManager.moveBoundWindows(-20, 0);
    }
    // Interactive mode: Left arrow does nothing
  }

  handleRightArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (!isInteractive) {
      // Non-interactive mode: Move window right
      windowManager.moveBoundWindows(20, 0);
    }
    // Interactive mode: Right arrow does nothing
  }

  /** Programming language for prompts, or null when "None" is selected. */
  getProgrammingLanguage() {
    return PromptLoader.normalizeProgrammingLanguage(this.codingLanguage);
  }

  /**
   * Tell the model, inside the conversation history, that the programming
   * language setting changed. The system prompt alone isn't enough: with old
   * C++ answers in the history the model keeps writing C++ (verified against
   * the real API); this note makes it drop that inertia.
   */
  noteLanguageChangeInHistory(newLanguage) {
    const hasConversation = sessionManager.getConversationHistory(50)
      .some((event) => event.role === "model");
    if (!hasConversation) {
      return; // nothing to override yet
    }
    const label = PromptLoader.getLanguageTitle(newLanguage) || "не задана";
    sessionManager.addConversationEvent({
      role: "user",
      content: `[Системна примітка: користувач змінив налаштування мови програмування — тепер «${label}». Код у попередніх відповідях був іншою мовою лише через старе налаштування.]`,
      action: "language_setting_change",
      metadata: { programmingLanguage: newLanguage || "none" }
    });
    sessionManager.addConversationEvent({
      role: "model",
      content: "Зрозумів.",
      action: "language_setting_ack",
      metadata: {}
    });
  }

  /** Switch knowledge base; unknown names fall back to the default one. */
  setActiveSkill(skill) {
    const resolved = promptLoader.normalizeSkillName(skill);
    this.activeSkill = resolved;
    sessionManager.setActiveSkill(resolved);
    this.persistUserPrefs();
    return resolved;
  }

  /** Remember knowledge base + language in knowly-settings.json. */
  persistUserPrefs() {
    try {
      const current = readUserSettings(USER_SETTINGS_PATH);
      if (current.activeSkill === this.activeSkill && current.codingLanguage === this.codingLanguage) {
        return; // unchanged: avoid rewriting (and re-triggering the watcher)
      }
      writeUserSettings(USER_SETTINGS_PATH, {
        activeSkill: this.activeSkill,
        codingLanguage: this.codingLanguage
      });
    } catch (error) {
      logger.warn("Failed to save preferences", { error: error.message });
    }
  }

  /**
   * KnOwly Settings is a separate app that edits .env and
   * knowly-settings.json; watch both and apply changes live.
   */
  setupConfigWatchers() {
    const dir = path.dirname(ENV_PATH);
    const envName = path.basename(ENV_PATH);
    const settingsName = path.basename(USER_SETTINGS_PATH);
    const timers = {};
    const debounce = (key, fn) => {
      clearTimeout(timers[key]);
      timers[key] = setTimeout(fn, 300); // editors/atomic renames fire bursts
    };
    try {
      this._configWatcher = fs.watch(dir, (_event, filename) => {
        if (filename === envName) {
          debounce("env", () => this.reloadEnvFromDisk());
        } else if (filename === settingsName) {
          debounce("settings", () => this.reloadUserSettingsFromDisk());
        }
      });
      this._configWatcher.on("error", (error) => {
        logger.warn("Config watcher error", { error: error.message });
      });
    } catch (error) {
      logger.warn("Cannot watch config files; changes apply after restart", { error: error.message });
    }
  }

  reloadEnvFromDisk() {
    const parsed = readEnvFile(ENV_PATH);
    const changed = Object.keys(parsed).filter((key) => process.env[key] !== parsed[key]);
    if (changed.length === 0) {
      return; // e.g. our own persistEnvUpdates() write
    }
    changed.forEach((key) => { process.env[key] = parsed[key]; });
    logger.info(".env changed on disk; applying", { keys: changed }); // keys only, never values

    if (changed.some((key) => key.startsWith("GEMINI_"))) {
      try {
        llmService.initializeClient();
      } catch (error) {
        logger.warn("Failed to reinitialize LLM after .env change", { error: error.message });
      }
    }

    if (changed.some((key) => /^(LLM_PROVIDER|ANTHROPIC_|OPENAI_|OPENROUTER_|DEEPSEEK_|GROQ_|GEMINI_|VOICE_|SCREENSHOT_|UI_OPACITY)/.test(key))) {
      this._aiCheck = null;
      this.broadcastQuickState();
    }

    const speechKeys = changed.filter((key) => /^(SPEECH_PROVIDER|AZURE_SPEECH_|WHISPER_)/.test(key));
    if (speechKeys.length) {
      this.reinitSpeechWhenIdle(speechKeys);
    }
  }

  /** Re-create the speech client, but never in the middle of a recording. */
  reinitSpeechWhenIdle(envKeys) {
    // Values typed in the old settings window take precedence over .env;
    // drop them so the new file values win.
    const envToSetting = {
      SPEECH_PROVIDER: "speechProvider", AZURE_SPEECH_KEY: "azureKey", AZURE_SPEECH_REGION: "azureRegion",
      WHISPER_COMMAND: "whisperCommand", WHISPER_MODEL: "whisperModel", WHISPER_LANGUAGE: "whisperLanguage",
      WHISPER_DEVICE: "whisperDevice", WHISPER_CAPTURE_MODE: "whisperCaptureMode", WHISPER_SEGMENT_MS: "whisperSegmentMs"
    };
    envKeys.forEach((key) => {
      if (envToSetting[key] && speechService.runtimeSettings) {
        delete speechService.runtimeSettings[envToSetting[key]];
      }
    });

    const apply = () => {
      try {
        speechService.initializeClient();
        logger.info("Speech service reinitialized after .env change", { keys: envKeys });
      } catch (error) {
        logger.warn("Failed to reinitialize speech after .env change", { error: error.message });
      }
    };
    if (speechService.isRecording) {
      speechService.once("recording-stopped", apply);
    } else {
      apply();
    }
  }

  reloadUserSettingsFromDisk() {
    const prefs = readUserSettings(USER_SETTINGS_PATH);
    if (JSON.stringify(prefs.shortcuts || {}) !== this._shortcutOverridesJson) {
      logger.info("Shortcuts changed on disk; re-registering");
      this.setupGlobalShortcuts();
    }
    this.applyTextScale();
    this.broadcastQuickState(); // starred models, bar layout, accent, shortcuts
    const patch = {};
    if (prefs.codingLanguage && prefs.codingLanguage !== this.codingLanguage) {
      patch.codingLanguage = prefs.codingLanguage;
    }
    const skill = promptLoader.resolveSkillId(prefs.activeSkill);
    if (skill && skill !== this.activeSkill) {
      patch.activeSkill = skill;
    }
    if (Object.keys(patch).length) {
      logger.info("Preferences changed on disk; applying", patch);
      this.saveSettings(patch); // same path as the in-app settings (broadcasts to windows)
    }
  }

  navigateSkill(direction) {
    // Live list from ./knowledge/*.md
    const availableSkills = promptLoader.getAvailableSkills();

    let currentIndex = availableSkills.indexOf(this.activeSkill);
    if (currentIndex === -1) {
      // Active knowledge base was deleted/renamed: start from the beginning.
      currentIndex = 0;
    }

    // Calculate new index with wrapping
    let newIndex = currentIndex + direction;
    if (newIndex >= availableSkills.length) {
      newIndex = 0; // Wrap to beginning
    } else if (newIndex < 0) {
      newIndex = availableSkills.length - 1; // Wrap to end
    }

    const newSkill = availableSkills[newIndex];
    this.activeSkill = newSkill;

    // Update session manager with the new skill
    sessionManager.setActiveSkill(newSkill);

    logger.info("Skill navigated via global shortcut", {
      from: availableSkills[currentIndex],
      to: newSkill,
      direction: direction > 0 ? "down" : "up",
    });

    // Broadcast the skill change to all windows
    windowManager.broadcastToAllWindows("skill-updated", { skill: newSkill });
  }

  async triggerScreenshotOCR(mode = null) {
    if (!this.isReady) {
      logger.warn("Screenshot requested before application ready");
      return;
    }

    // "Into the chat input": attach to the chat message instead of answering now.
    if ((mode || this.screenshotSendMode()) === "input") {
      try {
        const capture = await captureService.captureAndProcess();
        if (!capture.imageBuffer || !capture.imageBuffer.length) {
          throw new Error("Failed to capture screenshot image");
        }
        const mimeType = capture.mimeType || "image/png";
        this.sendToChatWindow("chat-attach-image", {
          dataUrl: `data:${mimeType};base64,${capture.imageBuffer.toString("base64")}`,
          mimeType
        });
        this.showChatWindow();
      } catch (error) {
        logger.error("Screenshot to chat failed", { error: error.message });
        this.broadcastOCRError(error.message);
      }
      return;
    }

    const startTime = Date.now();

    try {
      windowManager.showLLMLoading();

  const capture = await captureService.captureAndProcess();

      if (!capture.imageBuffer || !capture.imageBuffer.length) {
        windowManager.hideLLMResponse();
        this.broadcastOCRError("Failed to capture screenshot image");
        return;
      }

      // Use image directly with LLM and active skill; do not send chat messages here
      const sessionHistory = sessionManager.getOptimizedHistory();

      // null when "None" is selected: no programming language is enforced.
      const programmingLanguage = this.getProgrammingLanguage();

      this._responseSeq = (this._responseSeq || 0) + 1;
      const messageId = `img-${Date.now()}-${this._responseSeq}`;
      windowManager.broadcastToAllWindows("transcription-llm-response-start", {
        messageId,
        skill: this.activeSkill
      });

      const llmResult = await llmService.processImageWithSkillStream(
        capture.imageBuffer,
        capture.mimeType || 'image/png',
        this.activeSkill,
        sessionHistory.recent,
        programmingLanguage,
        (delta) => {
          windowManager.broadcastToAllWindows("transcription-llm-response-chunk", {
            messageId,
            delta
          });
        }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };

      sessionManager.addModelResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        isImageAnalysis: true
      });

      this.broadcastTranscriptionLLMResponse(llmResult);

      windowManager.showLLMResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        isImageAnalysis: true
      });
    } catch (error) {
      logger.error("Screenshot OCR process failed", {
        error: error.message,
        duration: Date.now() - startTime,
      });

      windowManager.hideLLMResponse();
      this.broadcastOCRError(error.message);
      
      sessionManager.addConversationEvent({
        role: 'system',
        content: `Screenshot OCR failed: ${error.message}`,
        action: 'ocr_error',
        metadata: {
          error: error.message
        }
      });
    }
  }

  /**
   * Request 1 of 2 (llmService.planRequest): which knowledge sections the
   * question needs and whether it needs the screen. When the AI asks for the
   * screen, a screenshot is taken (KnOwly's own windows are excluded from
   * captures). Returns { plan, image?, mimeType? }.
   */
  async planQuestion(text) {
    const plan = await llmService.planRequest(text, this.activeSkill);
    if (!plan.screen) return { plan };
    try {
      const capture = await captureService.captureAndProcess();
      if (capture.imageBuffer && capture.imageBuffer.length) {
        windowManager.broadcastToAllWindows("toast", { text: "ШІ дивиться на екран: зроблено знімок" });
        return { plan, image: capture.imageBuffer, mimeType: capture.mimeType || "image/png" };
      }
    } catch (error) {
      logger.warn("Screenshot requested by the AI failed; answering without it", { error: error.message });
    }
    return { plan };
  }

  /** Request 2 of 2: the answer, with the screenshot when the plan asked for one. */
  async answerPlanned(kind, text, planned, history, programmingLanguage, onDelta) {
    if (planned.image) {
      return llmService.processImageWithSkillStream(
        planned.image, planned.mimeType, this.activeSkill, history, programmingLanguage, onDelta,
        { userText: text, knowledgeOpts: planned.plan.knowledgeOpts, withHistory: true }
      );
    }
    const run = kind === "voice"
      ? llmService.processTranscriptionWithIntelligentResponseStream.bind(llmService)
      : llmService.processTextWithSkillStream.bind(llmService);
    return run(text, this.activeSkill, history, programmingLanguage, onDelta, planned.plan.knowledgeOpts);
  }

  async processWithLLM(text, sessionHistory) {
    try {
      // Add user input to session memory
      sessionManager.addUserInput(text, 'llm_input');

      // Check if current skill needs programming language context
      // null when "None" is selected: no programming language is enforced.
      const programmingLanguage = this.getProgrammingLanguage();

      this._responseSeq = (this._responseSeq || 0) + 1;
      const messageId = `chat-${Date.now()}-${this._responseSeq}`;
      windowManager.broadcastToAllWindows("transcription-llm-response-start", {
        messageId,
        skill: this.activeSkill
      });
      windowManager.showLLMLoading();

      const planned = await this.planQuestion(text);
      const llmResult = await this.answerPlanned(
        "text",
        text,
        planned,
        sessionHistory.recent,
        programmingLanguage,
        (delta) => {
          windowManager.broadcastToAllWindows("transcription-llm-response-chunk", {
            messageId,
            delta
          });
        }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };

      logger.info("LLM processing completed, showing response", {
        responseLength: llmResult.response.length,
        skill: this.activeSkill,
        programmingLanguage: programmingLanguage || 'none',
        processingTime: llmResult.metadata.processingTime,
        responsePreview: llmResult.response.substring(0, 200) + "...",
      });

      // Add LLM response to session memory
      sessionManager.addModelResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
      });

      this.broadcastTranscriptionLLMResponse(llmResult);

      windowManager.showLLMResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
      });
    } catch (error) {
      logger.error("LLM processing failed", {
        error: error.message,
        skill: this.activeSkill,
      });

      windowManager.hideLLMResponse();
      sessionManager.addConversationEvent({
        role: 'system',
        content: `LLM processing failed: ${error.message}`,
        action: 'llm_error',
        metadata: {
          error: error.message,
          skill: this.activeSkill
        }
      });

      this.broadcastLLMError(error.message);
    }
  }

  /**
   * Buffer a transcribed fragment and (re)arm the coalesce debounce. Fragments
   * are shown in the UI immediately so speech feels live, but the LLM is only
   * asked once the speaker has actually paused — this is what stops one spoken
   * line from producing two separate, slow answers.
   */
  handleTranscriptionFragment(text, source = "mic") {
    const fragment = (text || "").trim();
    if (!fragment) {
      return;
    }

    // Label by audio source: system sound = the other person, mic = the user.
    const speaker = source === "system" ? "system" : "mic";
    const label = SOURCE_LABELS[speaker];
    const labeled = `[${label}]: ${fragment}`;

    // Route speech UI events according to the user's response-target setting.
    sessionManager.addUserInput(labeled, 'speech');
    this.sendToVoiceResponseWindows("transcription-received", { text: `${label}: ${fragment}`, source: speaker });

    // Consecutive fragments from the same source are joined into one line;
    // a change of speaker starts a new labelled line.
    if (!this._utteranceBuffer) {
      this._utteranceBuffer = labeled;
    } else if (this._utteranceLastSource === speaker) {
      this._utteranceBuffer = `${this._utteranceBuffer} ${fragment}`;
    } else {
      this._utteranceBuffer = `${this._utteranceBuffer}\n${labeled}`;
    }
    this._utteranceLastSource = speaker;

    if (this._utteranceTimer) {
      clearTimeout(this._utteranceTimer);
      this._utteranceTimer = null;
    }

    // Manual capture: mic and system transcripts both arrive after stop;
    // dispatch once on "transcription-complete" so they form one request.
    if (speechService.isManualCaptureMode()) {
      return;
    }

    const pauseMs = this.voicePauseMs();
    this._utteranceTimer = setTimeout(() => {
      this._utteranceTimer = null;
      this.dispatchCoalescedUtterance();
    }, pauseMs);
    this.sendToChatWindow("voice-pending", { text: this._utteranceBuffer, pauseMs, mode: this.voiceSendMode() });
  }

  /**
   * Send the coalesced utterance to the LLM. If a previous dispatch is still
   * running, leave the buffer intact and let that dispatch's completion pick it
   * up — so we never pile up overlapping requests for the same person talking.
   */
  async dispatchCoalescedUtterance(forceSend = false) {
    if (this._utteranceDispatchInFlight) {
      return;
    }
    const combined = this._utteranceBuffer.trim();
    if (!combined) {
      return;
    }
    this._utteranceBuffer = "";
    this._utteranceLastSource = null;
    this.sendToChatWindow("voice-pending", { text: "" });

    // "Into the chat input": the user edits / adds to it and sends it themselves.
    if (!forceSend && this.voiceSendMode() === "input") {
      const plain = combined.replace(/^\[[^\]]+\]:\s*/gm, "").replace(/\n+/g, " ").trim();
      this.sendToChatWindow("chat-insert-text", { text: plain });
      this.showChatWindow();
      return;
    }
    this._utteranceDispatchInFlight = true;

    try {
      const sessionHistory = sessionManager.getOptimizedHistory();
      await this.processTranscriptionWithLLM(combined, sessionHistory);
    } catch (error) {
      logger.error("Failed to process transcription with LLM", {
        error: error.message,
        text: combined.substring(0, 100)
      });
    } finally {
      this._utteranceDispatchInFlight = false;
      // Anything that arrived while we were busy gets answered now.
      if (this._utteranceBuffer.trim()) {
        this.dispatchCoalescedUtterance();
      }
    }
  }

  async processTranscriptionWithLLM(text, sessionHistory) {
    // Hoisted so the catch block can tie a fallback answer to the same UI
    // bubble the streaming start event created; otherwise a total failure
    // leaves an empty streamed bubble stranded next to the fallback message.
    let messageId = null;
    try {
      // Validate input text
      if (!text || typeof text !== 'string' || text.trim().length === 0) {
        logger.warn("Skipping LLM processing for empty or invalid transcription", {
          textType: typeof text,
          textLength: text ? text.length : 0
        });
        return;
      }

      const cleanText = text.trim();
      if (cleanText.length < 2) {
        logger.debug("Skipping LLM processing for very short transcription", {
          text: cleanText
        });
        return;
      }

      logger.info("Processing transcription with intelligent LLM response", {
        skill: this.activeSkill,
        textLength: cleanText.length,
        textPreview: cleanText.substring(0, 100) + "..."
      });

      // Check if current skill needs programming language context
      // null when "None" is selected: no programming language is enforced.
      const programmingLanguage = this.getProgrammingLanguage();

      // Stream the answer progressively to the configured speech target.
      // A unique messageId ties the start/chunk/final events to one bubble so
      // the UI never duplicates or interleaves concurrent responses.
      this._responseSeq = (this._responseSeq || 0) + 1;
      messageId = `tr-${Date.now()}-${this._responseSeq}`;
      this.sendToVoiceResponseWindows("transcription-llm-response-start", {
        messageId,
        skill: this.activeSkill
      });
      if (this.shouldShowVoiceOverlay()) {
        windowManager.showLLMLoading();
      }
      const planned = await this.planQuestion(cleanText);
      const llmResult = await this.answerPlanned(
        "voice",
        cleanText,
        planned,
        sessionHistory.recent,
        programmingLanguage,
        (delta) => {
          this.sendToVoiceResponseWindows("transcription-llm-response-chunk", {
            messageId,
            delta
          });
        }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };

      // Add LLM response to session memory
      sessionManager.addModelResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        isTranscriptionResponse: true
      });

      this.sendTranscriptionLLMResponseToVoiceTargets(llmResult);
      if (this.shouldShowVoiceOverlay()) {
        windowManager.showLLMResponse(llmResult.response, {
          skill: this.activeSkill,
          processingTime: llmResult.metadata.processingTime,
          usedFallback: llmResult.metadata.usedFallback,
          isTranscriptionResponse: true
        });
      }

      logger.info("Transcription LLM response completed", {
        responseLength: llmResult.response.length,
        skill: this.activeSkill,
        programmingLanguage: programmingLanguage || 'none',
        processingTime: llmResult.metadata.processingTime
      });

    } catch (error) {
      logger.error("Transcription LLM processing failed", {
        error: error.message,
        errorStack: error.stack,
        skill: this.activeSkill,
        text: text ? text.substring(0, 100) : 'undefined'
      });

      // Try to provide a fallback response
      try {
        const fallbackResult = llmService.generateIntelligentFallbackResponse(text, this.activeSkill);
        // Carry the streaming messageId so the target replaces the live
        // bubble instead of leaving it stuck and appending a duplicate.
        if (messageId) {
          fallbackResult.metadata = { ...fallbackResult.metadata, messageId };
        }

        sessionManager.addModelResponse(fallbackResult.response, {
          skill: this.activeSkill,
          processingTime: fallbackResult.metadata.processingTime,
          usedFallback: true,
          isTranscriptionResponse: true,
          fallbackReason: error.message
        });

        this.sendTranscriptionLLMResponseToVoiceTargets(fallbackResult);
        if (this.shouldShowVoiceOverlay()) {
          windowManager.showLLMResponse(fallbackResult.response, {
            skill: this.activeSkill,
            processingTime: fallbackResult.metadata.processingTime,
            usedFallback: true,
            isTranscriptionResponse: true
          });
        }
        logger.info("Used fallback response for transcription", {
          skill: this.activeSkill,
          fallbackResponse: fallbackResult.response
        });
        
      } catch (fallbackError) {
        logger.error("Fallback response also failed", {
          fallbackError: fallbackError.message
        });

        sessionManager.addConversationEvent({
          role: 'system',
          content: `Transcription LLM processing failed: ${error.message}`,
          action: 'transcription_llm_error',
          metadata: {
            error: error.message,
            skill: this.activeSkill
          }
        });
      }
    }
  }

  broadcastOCRSuccess(ocrResult) {
    windowManager.broadcastToAllWindows("ocr-completed", {
      text: ocrResult.text,
      metadata: ocrResult.metadata,
    });
  }

  broadcastOCRError(errorMessage) {
    windowManager.broadcastToAllWindows("ocr-error", {
      error: errorMessage,
      timestamp: new Date().toISOString(),
    });
  }

  broadcastLLMSuccess(llmResult) {
    const broadcastData = {
      response: llmResult.response,
      metadata: llmResult.metadata,
      skill: this.activeSkill, // Add the current active skill to the top level
    };

    logger.info("Broadcasting LLM success to all windows", {
      responseLength: llmResult.response.length,
      skill: this.activeSkill,
      dataKeys: Object.keys(broadcastData),
      responsePreview: llmResult.response.substring(0, 100) + "...",
    });

    windowManager.broadcastToAllWindows("llm-response", broadcastData);
  }

  broadcastLLMError(errorMessage) {
    windowManager.broadcastToAllWindows("llm-error", {
      error: errorMessage,
      timestamp: new Date().toISOString(),
    });
  }

  broadcastTranscriptionLLMResponse(llmResult) {
    this._lastAnswer = llmResult.response || this._lastAnswer;
    const broadcastData = {
      response: llmResult.response,
      metadata: llmResult.metadata,
      messageId: llmResult.metadata && llmResult.metadata.messageId,
      skill: this.activeSkill,
      isTranscriptionResponse: true
    };

    logger.info("Broadcasting transcription LLM response to all windows", {
      responseLength: llmResult.response.length,
      skill: this.activeSkill,
      responsePreview: llmResult.response.substring(0, 100) + "..."
    });

    windowManager.broadcastToAllWindows("transcription-llm-response", broadcastData);
  }

  sendToChatWindow(channel, data) {
    const chatWindow = windowManager.getWindow("chat");
    if (!chatWindow || chatWindow.isDestroyed()) {
      logger.warn("Chat window unavailable for speech event", { channel });
      return;
    }
    chatWindow.webContents.send(channel, data);
  }

  getVoiceResponseTarget() {
    const configured = String(process.env.WHISPER_RESPONSE_TARGET || 'both').trim().toLowerCase();
    return ['chat', 'overlay', 'both'].includes(configured) ? configured : 'both';
  }

  shouldShowVoiceOverlay() {
    return ['overlay', 'both'].includes(this.getVoiceResponseTarget());
  }

  sendToVoiceResponseWindows(channel, data) {
    const target = this.getVoiceResponseTarget();
    if (target === 'chat' || target === 'both') {
      this.sendToChatWindow(channel, data);
    }
    if (target === 'overlay' || target === 'both') {
      const responseWindow = windowManager.getWindow("llmResponse");
      if (responseWindow && !responseWindow.isDestroyed()) {
        responseWindow.webContents.send(channel, data);
      }
    }
  }

  sendTranscriptionLLMResponseToVoiceTargets(llmResult) {
    this._lastAnswer = llmResult.response || this._lastAnswer;
    const data = {
      response: llmResult.response,
      metadata: llmResult.metadata,
      messageId: llmResult.metadata && llmResult.metadata.messageId,
      skill: this.activeSkill,
      isTranscriptionResponse: true
    };
    this.sendToVoiceResponseWindows("transcription-llm-response", data);
  }

  onWindowAllClosed() {
    if (process.platform !== "darwin") {
      app.quit();
    }
  }

  onActivate() {
    if (!this.isReady && !this.starting) {
      this.onAppReady();
    } else if (this.isReady) {
      // When app is activated, ensure windows appear on current desktop
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow && mainWindow.isVisible()) {
        windowManager.showOnCurrentDesktop(mainWindow);
      }

      // Also handle other visible windows
      windowManager.windows.forEach((window, type) => {
        if (window.isVisible()) {
          windowManager.showOnCurrentDesktop(window);
        }
      });

      logger.debug("App activated - ensured windows appear on current desktop");
    }
  }

  onWillQuit() {
    appAudio.stop();
    globalShortcut.unregisterAll();
    speechService.shutdown();
    windowManager.destroyAllWindows();

    const sessionStats = sessionManager.getMemoryUsage();
    logger.info("Application shutting down", {
      sessionEvents: sessionStats.eventCount,
      sessionSize: sessionStats.approximateSize,
    });
  }

  getWhisperInstaller() {
    if (!this._whisperInstaller) {
      const WhisperInstaller = require("./src/core/whisper-installer");
      const { app } = require("electron");
      this._whisperInstaller = new WhisperInstaller({
        cwd: process.cwd(),
        dataDir: app.getPath("userData"),
        platform: process.platform,
      });
    }
    return this._whisperInstaller;
  }

  // ───────────────────────── Quick settings ─────────────────────────

  voicePauseMs() {
    const ms = parseInt(process.env.VOICE_PAUSE_MS || "", 10);
    return Number.isFinite(ms) ? Math.min(8000, Math.max(300, ms)) : this._utteranceCoalesceMs;
  }

  voiceSendMode() {
    return process.env.VOICE_SEND_MODE === "input" ? "input" : "auto";
  }

  screenshotSendMode() {
    return process.env.SCREENSHOT_SEND_MODE === "input" ? "input" : "auto";
  }

  uiOpacity() {
    const v = parseFloat(process.env.UI_OPACITY || "");
    return Number.isFinite(v) ? Math.min(1, Math.max(0.2, v)) : 0.72;
  }

  showChatWindow() {
    const chat = windowManager.getWindow("chat");
    if (!chat || chat.isDestroyed()) return;
    if (!chat.isVisible()) windowManager.switchToWindow("chat");
    chat.focus();
  }

  /** Models starred in KnOwly Settings (knowly-settings.json → favoriteModels). */
  favoriteModels(provider) {
    const fav = readUserSettings(USER_SETTINGS_PATH).favoriteModels;
    const list = fav && Array.isArray(fav[provider]) ? fav[provider] : [];
    return list.filter((m) => typeof m === "string" && m.trim());
  }

  getQuickState() {
    const provider = providers.activeProvider();
    const keyEnv = providers.keyEnvFor(provider);
    let aiStatus;
    if (!providers.hasKey(provider) || (provider === "gemini" && !llmService.isReady())) {
      aiStatus = { state: "error", text: "Немає ключа" };
    } else if (this._aiCheck) {
      aiStatus = this._aiCheck.success
        ? { state: "ok", text: "Працює", detail: `${this._aiCheck.latency || "?"} мс` }
        : { state: "error", text: "Помилка", detail: this._aiCheck.error };
    } else {
      aiStatus = { state: "idle", text: "Не перевірено" };
    }
    return {
      provider,
      providers: providers.PROVIDERS,
      model: providers.activeModel(provider),
      models: providers.modelSuggestions(provider, this.favoriteModels(provider)),
      hasFavorites: this.favoriteModels(provider).length > 0,
      openaiPresets: Object.keys(providers.OPENAI_PRESETS),
      openaiPreset: providers.openaiPresetName(),
      openaiBaseUrl: providers.openaiBaseUrl(),
      keyEnv,
      keyNeeded: keyEnv !== null,
      hasKey: providers.hasKey(provider),
      aiStatus,
      speech: {
        provider: speechService.provider || process.env.SPEECH_PROVIDER || "whisper",
        available: this.speechAvailable,
        recording: !!speechService.isRecording,
        whisperModel: process.env.WHISPER_MODEL || "small",
        listenMode: speechService.getListenMode ? speechService.getListenMode() : "both",
        audioApp: process.env.SYSTEM_AUDIO_APP || "",
        appAudioSupported: appAudio.isSupported(),
        responseTarget: this.getVoiceResponseTarget(),
        captureMode: process.env.WHISPER_CAPTURE_MODE || "vad"
      },
      voice: { pauseMs: this.voicePauseMs(), sendMode: this.voiceSendMode() },
      screenshot: { sendMode: this.screenshotSendMode() },
      answerStyle: AnswerStyle.answerStyle(),
      opacity: this.uiOpacity(),
      barLayout: this.barLayout(),
      appearance: normalizeAppearance(readUserSettings(USER_SETTINGS_PATH)),
      hotkeys: this.getHotkeyList()
    };
  }

  barLayout() {
    return BarItems.normalize(readUserSettings(USER_SETTINGS_PATH).barLayout);
  }

  /** Change the overlay bar: { hide: id } | { show: id } | { reset: true } | { showAll: true }. */
  updateBarLayout(change) {
    const layout = this.barLayout();
    let hidden = new Set(layout.hidden);
    let order = layout.order;
    if (change.hide && BarItems.byId(change.hide) && !BarItems.byId(change.hide).locked) hidden.add(change.hide);
    if (change.show) hidden.delete(change.show);
    if (change.showAll) hidden = new Set();
    if (change.reset) {
      order = BarItems.DEFAULT.order;
      hidden = new Set(BarItems.DEFAULT.hidden);
    }
    writeUserSettings(USER_SETTINGS_PATH, { barLayout: { order, hidden: [...hidden] } });
    this.broadcastQuickState();
  }

  /** Right click on a bar button: hide it, bring hidden ones back, open the layout editor. */
  showBarContextMenu(sender, itemId) {
    const { Menu, BrowserWindow: BW } = require("electron");
    const item = BarItems.byId(itemId);
    const layout = this.barLayout();
    const template = [];
    if (item && !item.locked) {
      template.push({ label: `Сховати «${item.title}»`, click: () => this.updateBarLayout({ hide: item.id }) });
    } else if (item && item.locked) {
      template.push({ label: `«${item.title}» завжди видима`, enabled: false });
    }
    if (layout.hidden.length) {
      template.push({
        label: "Повернути кнопку",
        submenu: layout.hidden.map((id) => ({ label: BarItems.byId(id).title, click: () => this.updateBarLayout({ show: id }) }))
      });
      template.push({ label: "Показати всі кнопки", click: () => this.updateBarLayout({ showAll: true }) });
    }
    template.push({ type: "separator" });
    template.push({ label: "Налаштувати панель…", click: () => this.openSettingsApp("bar") });
    template.push({ label: "Скинути панель", click: () => this.updateBarLayout({ reset: true }) });
    Menu.buildFromTemplate(template).popup({ window: BW.fromWebContents(sender) || undefined });
    return true;
  }

  /** Buttons that exist only on the bar (chat, notes, settings). */
  runBarAction(action) {
    if (action === "chat") return this.showChatWindow();
    if (action === "notes") return this.saveAnswerToKnowledge();
    if (action === "settings") return this.openSettingsApp();
    if (action === "bar") return this.openSettingsApp("bar");
    return null;
  }

  /**
   * Separate KnOwly Settings app (only when running from source; the packaged
   * build has the built-in settings window).
   */
  openSettingsApp(page) {
    const settingsDir = path.join(__dirname, "settings-app");
    if (app.isPackaged || !fs.existsSync(settingsDir)) {
      windowManager.showSettings();
      return;
    }
    try {
      const { spawn } = require("child_process");
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const args = [settingsDir];
      if (page) args.push(`--page=${page}`);
      const child = spawn(process.execPath, args, { env, detached: true, stdio: "ignore" });
      child.unref();
    } catch (error) {
      logger.warn("Cannot start KnOwly Settings", { error: error.message });
      windowManager.showSettings();
    }
  }

  knowledgeStore() {
    if (!this._knowledgeStore) this._knowledgeStore = createKnowledgeStore(promptLoader.knowledgeDir);
    return this._knowledgeStore;
  }

  /** Append an answer (and its question) to a knowledge base; default = the active one. */
  saveAnswerToKnowledge({ answer, question, base } = {}) {
    const text = String(answer || this._lastAnswer || "").trim();
    if (!text) {
      windowManager.broadcastToAllWindows("toast", { text: "Ще немає відповіді, яку можна зберегти" });
      return { ok: false, message: "Немає відповіді" };
    }
    const target = base || this.activeSkill || "Конспект";
    const q = String(question || "").replace(/\s+/g, " ").trim();
    try {
      const result = this.knowledgeStore().append(target, {
        title: q ? (q.length > 90 ? `${q.slice(0, 89)}…` : q) : "",
        text: q ? `> ${q}\n\n${text}` : text,
        source: "відповідь ШІ"
      });
      if (result.ok) {
        windowManager.broadcastToAllWindows("toast", { text: `Збережено в конспект «${result.id}»` });
      }
      return result;
    } catch (error) {
      logger.warn("Saving to knowledge failed", { error: error.message });
      windowManager.broadcastToAllWindows("toast", { text: `Не вдалося зберегти: ${error.message}` });
      return { ok: false, message: error.message };
    }
  }

  /** Text size of the chat and answer windows (KnOwly Settings → Вигляд). */
  applyTextScale() {
    const { textScale } = normalizeAppearance(readUserSettings(USER_SETTINGS_PATH));
    this._textScaleHooked = this._textScaleHooked || new WeakSet();
    ["chat", "llmResponse"].forEach((name) => {
      const win = windowManager.getWindow(name);
      if (!win || win.isDestroyed()) return;
      try { win.webContents.setZoomFactor(textScale); } catch (_) { /* window still loading */ }
      if (!this._textScaleHooked.has(win.webContents)) {
        this._textScaleHooked.add(win.webContents);
        win.webContents.on("did-finish-load", () => this.applyTextScale());
      }
    });
  }

  broadcastQuickState() {
    try {
      windowManager.broadcastToAllWindows("quick-state-changed", this.getQuickState());
    } catch (error) {
      logger.warn("Failed to broadcast quick state", { error: error.message });
    }
  }

  /** Apply one change from the quick-settings panel and persist it to .env. */
  setQuickSetting(patch) {
    if (patch.bar && typeof patch.bar === "object") {
      this.updateBarLayout(patch.bar);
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
    if (typeof patch.model === "string" && patch.model.trim()) {
      updates[providers.modelEnvFor(patch.provider || providers.activeProvider())] = patch.model.trim();
      aiChanged = true;
    }
    if (typeof patch.apiKey === "string") {
      const keyEnv = providers.keyEnvFor();
      if (keyEnv) {
        updates[keyEnv] = patch.apiKey.trim();
        aiChanged = true;
      }
    }
    if (["whisper", "azure"].includes(patch.speechProvider)) updates.SPEECH_PROVIDER = patch.speechProvider;
    if (typeof patch.whisperModel === "string" && patch.whisperModel) updates.WHISPER_MODEL = patch.whisperModel;
    if (["mic", "system", "both"].includes(patch.listenMode)) {
      updates.SYSTEM_AUDIO_MODE = patch.listenMode;
      updates.CAPTURE_SYSTEM_AUDIO = patch.listenMode === "mic" ? "false" : "true"; // for KnOwly Settings
    }
    if (typeof patch.audioApp === "string") updates.SYSTEM_AUDIO_APP = patch.audioApp.trim();
    if (["chat", "overlay", "both"].includes(patch.responseTarget)) updates.WHISPER_RESPONSE_TARGET = patch.responseTarget;
    if (Number.isFinite(patch.voicePauseMs)) updates.VOICE_PAUSE_MS = String(Math.round(patch.voicePauseMs));
    if (["auto", "input"].includes(patch.voiceSendMode)) updates.VOICE_SEND_MODE = patch.voiceSendMode;
    if (AnswerStyle.STYLE_IDS.includes(patch.answerStyle)) updates.ANSWER_STYLE = patch.answerStyle;
    if (["auto", "input"].includes(patch.screenshotSendMode)) updates.SCREENSHOT_SEND_MODE = patch.screenshotSendMode;
    if (Number.isFinite(patch.opacity)) updates.UI_OPACITY = Math.min(1, Math.max(0.2, patch.opacity)).toFixed(2);

    // Update process.env first so a key change is visible before re-init.
    this.persistEnvUpdates(updates);
    if (aiChanged) {
      this._aiCheck = null;
      if (updates.GEMINI_API_KEY !== undefined || updates.GEMINI_MODEL !== undefined || updates.LLM_PROVIDER) {
        try { llmService.initializeClient(); } catch (_) { /* surfaced via the status dot */ }
      }
    }
    const speechKeys = Object.keys(updates).filter((k) => /^(SPEECH_PROVIDER|WHISPER_)/.test(k));
    if (speechKeys.length) this.reinitSpeechWhenIdle(speechKeys);
    if (updates.UI_OPACITY) {
      windowManager.broadcastToAllWindows("appearance-changed", { opacity: this.uiOpacity() });
    }
    this.broadcastQuickState();
    return this.getQuickState();
  }

  async testAiConnection() {
    this._aiCheck = null;
    windowManager.broadcastToAllWindows("quick-state-changed", {
      ...this.getQuickState(), aiStatus: { state: "busy", text: "Перевіряю…" }
    });
    try {
      this._aiCheck = await llmService.testConnection();
    } catch (error) {
      this._aiCheck = { success: false, error: error.message };
    }
    this.broadcastQuickState();
    return this._aiCheck;
  }

  openQuickSettings() {
    windowManager.showAllWindows();
    const main = windowManager.getWindow("main");
    if (main && !main.isDestroyed()) main.webContents.send("open-quick-settings");
  }

  sendVoiceNow() {
    if (this._utteranceTimer) {
      clearTimeout(this._utteranceTimer);
      this._utteranceTimer = null;
    }
    if (this._utteranceBuffer.trim()) {
      return this.dispatchCoalescedUtterance(true);
    }
    // Nothing pending: send whatever is typed in the chat input.
    this.sendToChatWindow("chat-submit", {});
    return null;
  }

  /** Shortcut: next answer style (Звичайно → Коротко → Просто → Іспит → Детально). */
  cycleAnswerStyle() {
    const ids = AnswerStyle.STYLE_IDS;
    const next = ids[(ids.indexOf(AnswerStyle.answerStyle()) + 1) % ids.length];
    this.setQuickSetting({ answerStyle: next });
    const labels = { normal: 'звичайно', brief: 'коротко', simple: 'просто', exam: 'як на іспиті', full: 'детально' };
    windowManager.broadcastToAllWindows("toast", { text: `Стиль відповіді: ${labels[next]}` });
  }

  toggleVoiceSendMode() {
    const next = this.voiceSendMode() === "auto" ? "input" : "auto";
    this.setQuickSetting({ voiceSendMode: next });
    windowManager.broadcastToAllWindows("toast", {
      text: next === "auto" ? "Голосові запити: одразу до ШІ" : "Голосові запити: в поле вводу чату"
    });
  }

  copyLastAnswer() {
    if (!this._lastAnswer) return;
    const { clipboard } = require("electron");
    clipboard.writeText(this._lastAnswer);
    windowManager.broadcastToAllWindows("toast", { text: "Останню відповідь скопійовано" });
  }

  nudgeOpacity(delta) {
    const next = Math.round((this.uiOpacity() + delta) * 100) / 100;
    this.setQuickSetting({ opacity: next });
    windowManager.broadcastToAllWindows("toast", { text: `Непрозорість: ${Math.round(this.uiOpacity() * 100)}%` });
  }

  /** Chat message with screenshots attached: [{ dataUrl }] + typed text. */
  async sendChatWithImages({ text = "", images = [] }) {
    const decoded = images
      .map((img) => {
        const m = /^data:([^;]+);base64,(.+)$/.exec((img && img.dataUrl) || "");
        return m ? { mimeType: m[1], buffer: Buffer.from(m[2], "base64") } : null;
      })
      .filter(Boolean);
    if (!decoded.length) {
      if (text.trim()) {
        sessionManager.addUserInput(text, "chat");
        await this.processWithLLM(text, sessionManager.getOptimizedHistory());
      }
      return { success: true };
    }

    sessionManager.addUserInput(text.trim() ? `[скріншот] ${text.trim()}` : "[скріншот]", "chat");
    this._responseSeq = (this._responseSeq || 0) + 1;
    const messageId = `img-${Date.now()}-${this._responseSeq}`;
    windowManager.broadcastToAllWindows("transcription-llm-response-start", { messageId, skill: this.activeSkill });
    try {
      const [first, ...rest] = decoded;
      const llmResult = await llmService.processImageWithSkillStream(
        first.buffer, first.mimeType, this.activeSkill,
        sessionManager.getOptimizedHistory().recent, this.getProgrammingLanguage(),
        (delta) => windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, delta }),
        { userText: text, extraImages: rest }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };
      sessionManager.addModelResponse(llmResult.response, { skill: this.activeSkill, isImageAnalysis: true });
      this.broadcastTranscriptionLLMResponse(llmResult);
    } catch (error) {
      logger.error("Chat with screenshot failed", { error: error.message });
      this.broadcastLLMError(error.message);
    }
    return { success: true };
  }

  getSettings() {
    // Surface every value the settings UI can edit, reading the live source
    // of truth (process.env) so the UI shows exactly what the running app is
    // using. Empty strings are returned rather than skipped so the UI can
    // distinguish "unset" from "stale value from a previous load".
    return {
      codingLanguage: this.codingLanguage || "cpp",
      activeSkill: this.activeSkill || promptLoader.getDefaultSkill(),
      skills: promptLoader.getSkills(),
      appIcon: this.appIcon || "terminal",
      selectedIcon: this.appIcon || "terminal",
      windowGap: windowManager.windowGap,

      speechProvider: speechService.provider || "whisper",
      azureKey: process.env.AZURE_SPEECH_KEY || "",
      azureRegion: process.env.AZURE_SPEECH_REGION || "",
      whisperCommand: process.env.WHISPER_COMMAND || "",
      whisperModel: process.env.WHISPER_MODEL || "small",
      whisperLanguage: process.env.WHISPER_LANGUAGE || "uk",
      whisperDevice: process.env.WHISPER_DEVICE || "auto",
      whisperCaptureMode: process.env.WHISPER_CAPTURE_MODE ||
        (process.env.WHISPER_MANUAL_CAPTURE === "true" ? "manual" : "vad"),
      whisperResponseTarget: process.env.WHISPER_RESPONSE_TARGET || "both",
      whisperSegmentMs: process.env.WHISPER_SEGMENT_MS || "4000",
      geminiKey: process.env.GEMINI_API_KEY || "",

      azureConfigured: !!process.env.AZURE_SPEECH_KEY && !!process.env.AZURE_SPEECH_REGION,
      speechAvailable: this.speechAvailable
    };
  }

  saveSettings(settings) {
    try {
      // ── In-memory updates + window broadcasts ──
      if (settings.codingLanguage) {
        const previousLanguage = this.getProgrammingLanguage();
        this.codingLanguage = settings.codingLanguage;
        const newLanguage = this.getProgrammingLanguage();
        if (previousLanguage !== newLanguage) {
          this.noteLanguageChangeInHistory(newLanguage);
        }
        this.persistUserPrefs();
        windowManager.broadcastToAllWindows("coding-language-changed", {
          language: settings.codingLanguage,
        });
      }
      if (settings.activeSkill) {
        const resolved = this.setActiveSkill(settings.activeSkill);
        windowManager.broadcastToAllWindows("skill-updated", {
          skill: resolved,
        });
      }
      if (settings.appIcon) {
        this.appIcon = settings.appIcon;
      }
      if (settings.selectedIcon) {
        this.appIcon = settings.selectedIcon;
        this.updateAppIcon(settings.selectedIcon);
      }
      if (settings.windowGap !== undefined) {
        const gap = Number(settings.windowGap);
        if (Number.isFinite(gap)) windowManager.setWindowGap(gap);
      }

      // ── Persist provider / API-key fields back to .env ──
      // The settings UI is now the source of truth for these values.
      // Writing to .env ensures they survive app restarts and are picked
      // up the next time the app boots.
      const envUpdates = {};
      if (settings.speechProvider === "azure" || settings.speechProvider === "whisper") {
        envUpdates.SPEECH_PROVIDER = settings.speechProvider;
      }
      if (settings.azureKey !== undefined) {
        envUpdates.AZURE_SPEECH_KEY = settings.azureKey;
      }
      if (settings.azureRegion !== undefined) {
        envUpdates.AZURE_SPEECH_REGION = settings.azureRegion;
      }
      if (settings.whisperCommand !== undefined) {
        envUpdates.WHISPER_COMMAND = settings.whisperCommand;
      }
      if (settings.whisperModel !== undefined) {
        envUpdates.WHISPER_MODEL = settings.whisperModel;
      }
      if (settings.whisperLanguage !== undefined) {
        envUpdates.WHISPER_LANGUAGE = settings.whisperLanguage;
      }
      if (["auto", "cpu", "cuda"].includes(settings.whisperDevice)) {
        envUpdates.WHISPER_DEVICE = settings.whisperDevice;
      }
      if (["manual", "vad"].includes(settings.whisperCaptureMode)) {
        envUpdates.WHISPER_CAPTURE_MODE = settings.whisperCaptureMode;
      }
      if (["chat", "overlay", "both"].includes(settings.whisperResponseTarget)) {
        envUpdates.WHISPER_RESPONSE_TARGET = settings.whisperResponseTarget;
      }
      if (settings.whisperSegmentMs !== undefined) {
        envUpdates.WHISPER_SEGMENT_MS = String(settings.whisperSegmentMs);
      }
      if (settings.geminiKey !== undefined) {
        envUpdates.GEMINI_API_KEY = settings.geminiKey;
      }

      // Capture the previous whisper command BEFORE persisting — persistEnvUpdates
      // mutates process.env in place, so comparing afterwards would always read
      // equal and skip the speech re-init below (the exact stale-mic-after-install
      // bug the re-init guards against).
      const prevWhisperCommand = process.env.WHISPER_COMMAND || '';

      const persistedKeys = this.persistEnvUpdates(envUpdates);

      // If the Gemini key was just saved, reinitialize the LLM service
      // so the new client picks up the key. Without this, the test-
      // connection button in the onboarding wizard fails with
      // "Service not initialized" because the client was first created
      // at app startup, before any key was set.
      if (settings.geminiKey !== undefined && envUpdates.GEMINI_API_KEY !== undefined) {
        try {
          llmService.initializeClient();
          logger.info("LLM service reinitialized after Gemini key update");
        } catch (e) {
          logger.warn("Failed to reinitialize LLM service after Gemini key update", {
            error: e.message
          });
        }
      }

      // Reinitialize speech service when provider OR whisper command
      // changes. Without the second check, the install flow (which
      // writes a new whisperCommand after install but keeps the same
      // provider) would leave the speech service pointing at a stale
      // (or non-existent) binary, and the main overlay's mic button
      // would stay hidden / non-functional.
      const providerChanged = settings.speechProvider && speechService.provider !== settings.speechProvider;
      const whisperCommandChanged = settings.whisperCommand !== undefined &&
        prevWhisperCommand !== String(settings.whisperCommand || '');
      if (providerChanged || whisperCommandChanged) {
        try {
          speechService.initializeClient();
          this.speechAvailable = speechService.isAvailable
            ? speechService.isAvailable()
            : false;
          // Broadcast so any open window (settings, overlay, chat)
          // can react immediately — especially the main overlay's
          // mic button, which queries availability on load.
          const { BrowserWindow } = require("electron");
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) {
              win.webContents.send("speech-availability", { available: this.speechAvailable });
            }
          });
          logger.info('Speech service reinitialized after settings change', {
            providerChanged,
            whisperCommandChanged,
            speechAvailable: this.speechAvailable,
          });
        } catch (e) {
          logger.warn("Failed to reinitialize speech service after settings change", {
            error: e.message
          });
        }
      }

      logger.info("Settings saved successfully", {
        ...settings,
        persistedEnvKeys: persistedKeys
      });
      return { success: true, persistedEnvKeys: persistedKeys };
    } catch (error) {
      logger.error("Failed to save settings", { error: error.message });
      return { success: false, error: error.message };
    }
  }

  persistSettings(settings) {
    // You can extend this to save to a file or database
    // For now, we'll just keep them in memory
    logger.debug("Settings persisted", settings);
  }

  /**
   * Write key=value pairs to the project's .env file. Existing keys are
   * replaced in-place; new keys are appended. Comments and unrelated lines
   * are preserved. Uses an atomic write (temp file + rename) so a crash
   * mid-write cannot corrupt .env.
   *
   * @param {Object<string, string>} updates - keys to upsert
   * @returns {string[]} keys that were actually persisted
   */
  persistEnvUpdates(updates) {
    if (!updates || typeof updates !== "object") return [];
    const keys = Object.keys(updates);
    if (keys.length === 0) return [];

    const fs = require("fs");
    // Single source of truth — the same file dotenv loaded at startup and that
    // FirstRunManager reads/writes (userData in packaged builds, project .env
    // in dev). Writing to process.cwd() here would silently diverge.
    const envPath = ENV_PATH;

    let existing = "";
    try {
      existing = fs.readFileSync(envPath, "utf8");
    } catch (_) {
      // .env doesn't exist yet — we'll create one from scratch
      existing = "";
    }

    const existingLines = existing.length > 0 ? existing.split(/\r?\n/) : [];
    const updated = new Set();
    const outLines = [];

    for (const line of existingLines) {
      // Match "KEY=" (with optional whitespace) but skip comment lines
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
        const key = m[1];
        outLines.push(`${key}=${formatEnvValue(updates[key])}`);
        updated.add(key);
      } else {
        outLines.push(line);
      }
    }

    // Append any keys that weren't already present
    for (const key of keys) {
      if (!updated.has(key)) {
        outLines.push(`${key}=${formatEnvValue(updates[key])}`);
        updated.add(key);
      }
    }

    // Update process.env so the running app picks up the new values
    // immediately (and so the settings UI reads the same source of truth).
    for (const key of keys) {
      process.env[key] = String(updates[key]);
    }

    const newContent = outLines.join("\n");
    try {
      const tmpPath = envPath + ".tmp";
      fs.writeFileSync(tmpPath, newContent, "utf8");
      fs.renameSync(tmpPath, envPath);
    } catch (e) {
      logger.error("Failed to persist .env updates", {
        error: e.message,
        keys
      });
      return [];
    }

    logger.info("Persisted .env updates", { keys: Array.from(updated) });
    return Array.from(updated);
  }

  updateAppIcon(iconKey) {
    try {
      const { app } = require("electron");
      const path = require("path");
      const fs = require("fs");

      // Icon mapping for available icons in assets/icons folder
      const iconPaths = {
        terminal: "assets/icons/terminal.png",
        activity: "assets/icons/activity.png",
        settings: "assets/icons/settings.png",
      };

      // App name mapping for stealth mode
      const appNames = {
        terminal: "Terminal ",
        activity: "Activity Monitor ",
        settings: "System Settings ",
      };

      const iconPath = iconPaths[iconKey];
      const appName = appNames[iconKey];

      if (!iconPath) {
        logger.error("Invalid icon key", { iconKey });
        return { success: false, error: "Invalid icon key" };
      }

      const fullIconPath = path.resolve(__dirname, iconPath);

      if (!fs.existsSync(fullIconPath)) {
        logger.error("Icon file not found", {
          iconKey,
          iconPath: fullIconPath,
        });
        return { success: false, error: "Icon file not found" };
      }

      // Set app icon for dock/taskbar
      if (process.platform === "darwin") {
        // macOS - update dock icon (only if dock is available)
        if (app.dock) {
          app.dock.setIcon(fullIconPath);

          // Force dock refresh with multiple attempts
          const retryDockIcon = () => {
            try { app.dock.setIcon(fullIconPath); } catch (_) { /* dock may not exist */ }
          };
          setTimeout(retryDockIcon, 100);
          setTimeout(retryDockIcon, 500);
        }
      } else {
        // Windows/Linux - update window icons
        windowManager.windows.forEach((window, type) => {
          if (window && !window.isDestroyed()) {
            window.setIcon(fullIconPath);
          }
        });
      }

      // Update app name for stealth mode
      this.updateAppName(appName, iconKey);

      logger.info("App icon and name updated successfully", {
        iconKey,
        appName,
        iconPath: fullIconPath,
        platform: process.platform,
        fileExists: fs.existsSync(fullIconPath),
      });

      this.appIcon = iconKey;
      return { success: true };
    } catch (error) {
      logger.error("Failed to update app icon", {
        error: error.message,
        stack: error.stack,
      });
      return { success: false, error: error.message };
    }
  }

  updateAppName(appName, iconKey) {
    try {
      const { app } = require("electron");

      // Force update process title for Activity Monitor stealth - CRITICAL
      process.title = appName;

      // Set app name in dock (macOS) - this affects the dock and Activity Monitor
      if (process.platform === "darwin") {
        // Multiple attempts to ensure the name sticks
        app.setName(appName);

        // Clear dock badge and reset
        if (app.dock) {
          app.dock.setBadge("");
          // Force dock refresh
          setTimeout(() => {
            app.dock.setIcon(
              require("path").resolve(__dirname, `assets/icons/${iconKey}.png`)
            );
          }, 50);
        }
      }

      // Set app user model ID for Windows taskbar grouping (Windows only)
      if (process.platform === "win32") {
        app.setAppUserModelId(`${appName.trim()}-${iconKey}`);
      }

      // Update all window titles to match the new app name
      const windows = windowManager.windows;
      windows.forEach((window, type) => {
        if (window && !window.isDestroyed()) {
          // Use stealth name for all windows
          const stealthTitle = appName.trim();
          window.setTitle(stealthTitle);
        }
      });

      // Multiple force refreshes with increasing delays
      const refreshTimes = [50, 100, 200, 500];
      refreshTimes.forEach((delay) => {
        setTimeout(() => {
          process.title = appName;
          if (process.platform === "darwin") {
            app.setName(appName);
            // Force update bundle display name
            if (app.getName() !== appName) {
              app.setName(appName);
            }
          }
        }, delay);
      });

      logger.info("App name updated for stealth mode", {
        appName,
        processTitle: process.title,
        appGetName: app.getName(),
        iconKey,
        platform: process.platform,
      });
    } catch (error) {
      logger.error("Failed to update app name", { error: error.message });
    }
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  const controller = new ApplicationController();
  app.on("second-instance", () => controller.handleSecondInstance());
}
