/**
 * KnOwly's windows: the overlay bar (main), the answer window under it
 * (llmResponse), the chat, the built-in settings and the onboarding wizard.
 *
 * All windows are frameless, always on top, hidden from the taskbar and
 * protected from screen capture. The bar and the answer window are "bound":
 * they move together as one column at the top of the active display.
 */
const path = require('path');
const { app, BrowserWindow, screen } = require('electron');
const logger = require('../core/logger').createServiceLogger('WINDOW');
const config = require('../core/config');
const trace = require('../main/startup-trace');

const TOP_MARGIN = 20;
const MAIN_MIN_WIDTH = 60;
const ON_TOP_INTERVAL_MS = 1500;
const SCREEN_TRACK_INTERVAL_MS = 2000;
const IS_MAC = process.platform === 'darwin';

const WINDOW_CONFIGS = {
  main: { width: 900, height: 35, file: 'windows/index.html', title: 'KnOwly' }, // width = max; sized to its buttons
  chat: { width: 500, height: 700, file: 'windows/chat.html', title: 'Chat' },
  llmResponse: { width: 840, height: 480, file: 'windows/llm-response.html', title: 'AI Response' },
  settings: { width: 400, height: 380, file: 'windows/settings.html', title: 'Settings' },
  transcripts: { width: 380, height: 480, file: 'windows/transcripts.html', title: 'Transcripts' },
  onboarding: { width: 560, height: 680, file: 'windows/onboarding.html', title: 'Welcome to KnOwly' }
};

/** Per-type BrowserWindow options on top of the shared frameless base. */
function typeOptions(type) {
  const macPanel = IS_MAC ? { type: 'panel', acceptFirstMouse: true, disableAutoHideCursor: true } : {};
  const macHiddenInset = IS_MAC
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: -100, y: -100 }, acceptFirstMouse: true }
    : {};
  switch (type) {
    case 'main':
      return {
        resizable: true, // width only, see lockMainWindowHeight()
        minWidth: MAIN_MIN_WIDTH,
        closable: false,
        hasShadow: false,
        useContentSize: true,
        focusable: true,
        titleBarOverlay: false,
        ...macHiddenInset,
        ...(IS_MAC && { disableAutoHideCursor: true })
      };
    case 'llmResponse':
      return { resizable: true, closable: false, hasShadow: false, ...macHiddenInset };
    case 'chat':
      return {
        minWidth: config.get('window.minWidth'),
        minHeight: config.get('window.minHeight'),
        resizable: true,
        closable: false,
        hasShadow: true,
        ...macHiddenInset
      };
    case 'settings':
      return { resizable: false, closable: false, hasShadow: false, ...macPanel };
    case 'transcripts':
      return { resizable: true, closable: false, hasShadow: true, minWidth: 280, minHeight: 200, ...macHiddenInset };
    case 'onboarding':
      return { resizable: false, closable: true, hasShadow: true, ...macPanel };
    default:
      throw new Error(`Unknown window type: ${type}`);
  }
}

/** Keep a window above everything, including full-screen apps and the taskbar. */
function pinOnTop(win) {
  if (!win || win.isDestroyed()) return;
  try {
    if (IS_MAC) win.setAlwaysOnTop(true, 'screen-saver', 1);
    else win.setAlwaysOnTop(true);
  } catch (error) {
    logger.debug('setAlwaysOnTop failed', { error: error.message });
  }
}

// Created right after the bar is shown, in this order.
const SECONDARY_WINDOWS = ['chat', 'llmResponse', 'settings'];
// Panels that fill their window and can sit on a Windows 11 backdrop.
// (The bar cannot: its window also holds the popovers hanging below it.)
const BACKDROP_WINDOWS = ['chat', 'llmResponse', 'transcripts'];

class WindowManager {
  constructor() {
    this.windows = new Map();
    this.activeWindow = 'main';
    this.isInteractive = true; // clickable by default; Alt+A = click-through
    this.isVisible = false;
    this.isRecording = false;
    this.isInitialized = false;
    this.isInitializing = false;
    this._secondaryWindows = null; // promise: chat, answer and settings windows created
    this.currentDisplay = null;
    this.screenWatcher = null;
    this.hiddenWindowTypes = null;
    this.contentProtection = true; // ghost mode: hidden from screen capture
    this.backdrop = null; // 'acrylic' | 'mica' | null, chosen before the windows exist (core/backdrop.js)
    this.tooltipWindow = null;
    this.bindWindows = true; // bar + answer window move as one column
    // Where the user put the bar: offset from the work area's top-left, or
    // null = centred at the top. Kept across resizes (a resize used to
    // re-centre the bar, so it snapped back after a drag and drifted when
    // its width changed). Saved in knowly-settings.json → barPosition.
    this.barAnchor = null;
    this.onBarMoved = null; // (anchor | null) => void, set by the controller
    this.barSize = null; // { width, height } of the bar itself, without popovers
    this.windowGap = 10;
    this.windowConfigs = WINDOW_CONFIGS;
  }

  // ── Creation ────────────────────────────────────────────────────────────

  /**
   * Creates and shows the bar, then starts creating the chat, answer and
   * settings windows in the background (whenAllWindows()). Showing the bar
   * no longer waits for those three hidden windows (~0.75 s).
   */
  async initializeWindows({ showMainWindow = true } = {}) {
    if (this.isInitialized || this.isInitializing) {
      logger.warn('Windows already initialized or initializing');
      return;
    }
    this.isInitializing = true;
    // The promise exists before the bar is shown, so a request made the
    // instant the bar appears waits for its window instead of being dropped.
    let startSecondary;
    const gate = new Promise((resolve) => { startSecondary = resolve; });
    this._secondaryWindows = gate.then(() => trace.spanAsync('secondary windows (chat, answer, settings)', () => this.createSecondaryWindows()));
    // Failures are reported through whenAllWindows(); avoid an unhandled rejection here.
    this._secondaryWindows.catch(() => {});
    try {
      await this.createAndRegister('main');
      this.setupScreenTracking();
      this.setInteractive(true);
      // The bar stays hidden during first-run onboarding.
      if (showMainWindow) await this.showMainWindow();
      this.isInitialized = true;
      startSecondary();
    } catch (error) {
      logger.error('Failed to initialize windows', { error: error.message });
      throw error;
    } finally {
      this.isInitializing = false;
    }
  }

  async createSecondaryWindows() {
    try {
      for (const type of SECONDARY_WINDOWS) {
        await this.createAndRegister(type);
      }
      logger.info('All windows initialized');
    } catch (error) {
      logger.error('Failed to initialize windows', { error: error.message });
      throw error;
    }
  }

  /** Resolves once the chat, answer and settings windows exist. */
  whenAllWindows() {
    return this._secondaryWindows || Promise.resolve();
  }

  /**
   * Run fn(window) now, or as soon as that window has been created (the
   * secondary windows appear shortly after startup). Every "open window"
   * entry point (hotkeys, bar buttons, IPC, answers) goes through this, so a
   * request in the first moment after launch is delayed instead of lost.
   */
  withWindow(type, fn) {
    const win = this.windows.get(type);
    if (win && !win.isDestroyed()) {
      fn(win);
      return;
    }
    if (!this._secondaryWindows || !SECONDARY_WINDOWS.includes(type)) {
      logger.warn('Window not available', { type });
      return;
    }
    this._secondaryWindows.then(() => {
      const created = this.windows.get(type);
      if (created && !created.isDestroyed()) fn(created);
    }).catch(() => {});
  }

  async createAndRegister(type) {
    if (this.windows.has(type)) return this.windows.get(type);
    const window = await this.createWindow(type);
    this.windows.set(type, window);
    if (type !== 'onboarding') {
      this.setupWindowEventHandlers(window, type);
      // The page learns the click-through state (setInteractive() only
      // reached the windows that existed at the time).
      window.webContents.send('interaction-mode-changed', this.isInteractive);
    }
    return window;
  }

  /**
   * KnOwly Settings → Вигляд → Матеріал. A system backdrop needs an opaque
   * window with a thick frame; Windows then draws the rounded corners and
   * the shadow too. Fixed at creation (transparency cannot change later).
   */
  backdropOptions(type) {
    if (!this.backdrop || !BACKDROP_WINDOWS.includes(type)) return {};
    return { transparent: false, thickFrame: true, backgroundColor: '#00000000', backgroundMaterial: this.backdrop };
  }

  async createWindow(type) {
    const windowConfig = WINDOW_CONFIGS[type];
    if (!windowConfig) throw new Error(`Unknown window type: ${type}`);

    const options = {
      width: windowConfig.width,
      height: windowConfig.height,
      title: windowConfig.title,
      show: false, // shown via showOnCurrentDesktop()
      frame: false,
      titleBarStyle: 'hidden',
      transparent: true,
      backgroundColor: '#00000000',
      thickFrame: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      visibleOnAllWorkspaces: true,
      ...(IS_MAC && { level: 'floating' }),
      ...typeOptions(type),
      ...this.backdropOptions(type),
      webPreferences: {
        ...config.get('window.webPreferences'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        backgroundThrottling: false
      }
    };

    const window = trace.span(`window ${type}: new BrowserWindow`, () => new BrowserWindow(options));
    if (trace.enabled) {
      window.once('ready-to-show', () => trace.mark(`window ${type}: ready-to-show`));
      if (type === 'main') {
        window.once('show', () => trace.mark('window main: shown'));
        window.once('show', () => trace.tracePaint(window, 'main', logger));
      }
    }

    if (process.platform === 'win32') {
      // Electron's default 'floating' level on Windows keeps the window
      // behind the taskbar and re-inserts it there on every call, so after
      // Alt+Tab the bar could stay covered. 'screen-saver' is a plain
      // topmost window above it.
      const setTop = window.setAlwaysOnTop.bind(window);
      window.setAlwaysOnTop = (flag, level, relative) =>
        (flag ? setTop(true, !level || level === 'floating' ? 'screen-saver' : level, relative) : setTop(false));
    }
    // Click-through mode turns resizing off (the edges would keep the resize
    // cursor and swallow clicks); this remembers whether to turn it back on.
    window._knowlyResizable = !!options.resizable;

    await trace.spanAsync(`window ${type}: loadFile (did-finish-load)`, () => window.loadFile(path.join(app.getAppPath(), windowConfig.file)));

    this.positionWindow(window, type);
    this.applyStealthMeasures(window);
    this.applyInteraction(window);
    if (type === 'main') this.lockMainWindowHeight(window);

    logger.debug('Window created', { type });
    return window;
  }

  /** The bar: user resizing changes the width only; it re-aligns the column. */
  lockMainWindowHeight(window) {
    window.setMinimumSize(MAIN_MIN_WIDTH, WINDOW_CONFIGS.main.height);
    window.on('will-resize', (event, newBounds) => {
      event.preventDefault();
      const [, height] = window.getContentSize();
      window.setContentSize(this.clampMainWidth(newBounds.width), Math.max(1, height));
    });
    window.on('resize', () => {
      // Our own moves/resizes re-enter here synchronously: ignore those
      if (this._placing || this._sizingBar) return;
      if (this.bindWindows) this.positionBoundWindows();
    });
    // A drag by the user (not our own moves): follow it while it happens,
    // so a resize in the middle of a drag cannot pull the bar back, and
    // save the place when it ends.
    window.on('move', () => {
      if (this._placing) return;
      this.rememberBarPosition({ save: false });
    });
    window.on('moved', () => {
      if (this._placing) return;
      this.rememberBarPosition();
    });
  }

  /** Transcript history window: created on first use; show = true / false / toggle. */
  async toggleTranscripts(show) {
    let win = this.windows.get('transcripts');
    if (!win || win.isDestroyed()) {
      if (show === false) return;
      win = await this.createAndRegister('transcripts');
    }
    const visible = win.isVisible();
    if (show === false || (show !== true && visible)) { win.hide(); return; }
    this.showOnCurrentDesktop(win);
  }

  /** Whole-window opacity (idle fade); works for translucent and backdrop windows alike. */
  setWindowOpacity(sender, value) {
    const win = BrowserWindow.fromWebContents(sender);
    if (!win || win.isDestroyed() || !Number.isFinite(value)) return;
    const target = Math.min(1, Math.max(0.1, value));
    // ~16 ms steps with an ease-out curve: fading in is quick (it reacts to
    // the cursor), fading out is slower and calmer. A few setOpacity calls,
    // no rendering work.
    clearInterval(win._knowlyFade);
    let from;
    try { from = win.getOpacity(); } catch (_) { return; }
    const duration = target > from ? 140 : 320;
    const started = Date.now();
    win._knowlyFade = setInterval(() => {
      if (win.isDestroyed()) { clearInterval(win._knowlyFade); return; }
      const t = Math.min(1, (Date.now() - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      try { win.setOpacity(from + (target - from) * eased); } catch (_) { clearInterval(win._knowlyFade); return; }
      if (t >= 1) clearInterval(win._knowlyFade);
    }, 16);
  }

  /**
   * Moves a window without it counting as the user's drag. Never setPosition:
   * on a frameless thickFrame:false window (Windows, fractional scaling) it
   * re-applies the outer size as the content size, so every move made the
   * window 1 px wider. The bar crept up to its 900 px cap that way and then
   * ignored every smaller size (popovers hung past it, the bar was cut).
   */
  placeWindow(win, x, y) {
    if (!win || win.isDestroyed() || this._placing) return;
    const c = win.getContentBounds();
    // Within a pixel is "there" (fractional scaling rounds both ways)
    if (Math.abs(c.x - x) <= 1 && Math.abs(c.y - y) <= 1) return;
    this._placing = true;
    try { win.setContentBounds({ x: Math.round(x), y: Math.round(y), width: c.width, height: c.height }); }
    finally { this._placing = false; }
  }

  /** The bar is where the user left it (relative to its display's work area). */
  rememberBarPosition({ save = true } = {}) {
    const mainWindow = this.windows.get('main');
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { x, y } = mainWindow.getContentBounds();
    this.currentDisplay = screen.getDisplayNearestPoint({ x, y });
    const area = this.workArea();
    this.barAnchor = { dx: x - area.x, dy: y - area.y };
    if (save && this.onBarMoved) this.onBarMoved(this.barAnchor);
    // The answer window follows the bar
    if (this.bindWindows) this.positionBoundWindows();
  }

  /** Back to the default place: centred at the top of the display. */
  resetBarPosition() {
    this.barAnchor = null;
    if (this.onBarMoved) this.onBarMoved(null);
    this.positionBoundWindows();
  }

  /** Up to the display's width (a fixed 900 px cut off a bar with many buttons). */
  clampMainWidth(width) {
    const max = Math.max(MAIN_MIN_WIDTH, this.workArea().width - 16);
    return Math.max(MAIN_MIN_WIDTH, Math.min(max, Math.round(width || MAIN_MIN_WIDTH)));
  }

  /** The bar asks to fit its content (buttons shown / hidden, panels open). */
  resizeMainWindow(width, height, bar) {
    const mainWindow = this.windows.get('main');
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (bar && Number(bar.width) > 0) this.barSize = { width: Math.round(bar.width), height: Math.round(bar.height) || 0 };
    const h = Math.max(1, Math.round(Number(height) || 1));
    this._sizingBar = true;
    try { mainWindow.setContentSize(this.clampMainWidth(Number(width)), h); }
    finally { this._sizingBar = false; }
    if (this.bindWindows) this.positionBoundWindows();
  }

  /** Dragging the bar by its handle. */
  moveMainWindow(deltaX, deltaY) {
    const mainWindow = this.windows.get('main');
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { x, y } = mainWindow.getContentBounds();
    this.placeWindow(mainWindow, x + deltaX, y + deltaY);
    this.rememberBarPosition();
  }

  /** Always on top, on every desktop, out of the taskbar and out of screen captures. */
  applyStealthMeasures(window) {
    pinOnTop(window);
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.setSkipTaskbar(true);
    try {
      window.setContentProtection(this.contentProtection);
      if (process.platform === 'linux' && !this._warnedNoContentProtection) {
        this._warnedNoContentProtection = true;
        logger.warn('Screen-capture protection is unavailable on Linux (Electron limitation): the overlay is visible in screen shares.');
      }
    } catch (_) {
      logger.debug('Content protection not supported on this platform');
    }

    // Other apps (and Alt+Tab) can push the window down: re-pin it after the
    // events that cause that, and periodically while it is visible.
    const repin = () => pinOnTop(window);
    window.on('blur', () => setTimeout(repin, 50));
    window.on('show', () => setTimeout(repin, 50));
    window.on('focus', () => setTimeout(repin, 50));
    window.on('restore', () => setTimeout(repin, 50));
    const timer = setInterval(() => {
      if (window.isDestroyed()) {
        clearInterval(timer);
        return;
      }
      if (window.isVisible()) repin();
    }, ON_TOP_INTERVAL_MS);
  }

  /** Ghost mode on / off: KnOwly hidden from (or shown in) screenshots and screen shares. */
  setContentProtection(on) {
    this.contentProtection = !!on;
    const all = [...this.windows.values(), this.tooltipWindow];
    all.forEach((win) => {
      if (!win || win.isDestroyed()) return;
      try { win.setContentProtection(this.contentProtection); } catch (_) { /* unsupported platform */ }
    });
    logger.info('Content protection changed', { on: this.contentProtection });
  }

  // ── Tooltips ────────────────────────────────────────────────────────────
  // Native `title` tooltips are separate OS windows without content
  // protection: they showed up in screen shares even in ghost mode. The
  // pages hand their tooltips over (src/ui/glass.js) and this window, which
  // is protected like the rest, draws them. It is a window of its own because
  // the bar is only 35px tall.

  async ensureTooltipWindow() {
    if (this.tooltipWindow && !this.tooltipWindow.isDestroyed()) return this.tooltipWindow;
    if (this._tooltipLoading) return this._tooltipLoading;
    this._tooltipLoading = (async () => {
      const win = new BrowserWindow({
        width: 10, height: 10, show: false, frame: false, transparent: true,
        backgroundColor: '#00000000', resizable: false, movable: false, focusable: false,
        skipTaskbar: true, alwaysOnTop: true, hasShadow: false, thickFrame: false,
        minimizable: false, maximizable: false, fullscreenable: false,
        ...(IS_MAC && { type: 'panel' }),
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false }
      });
      win.setIgnoreMouseEvents(true);
      try { win.setContentProtection(this.contentProtection); } catch (_) { /* unsupported platform */ }
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      await win.loadFile(path.join(app.getAppPath(), 'windows/tooltip.html'));
      this.tooltipWindow = win;
      win.on('closed', () => { this.tooltipWindow = null; });
      return win;
    })();
    try {
      return await this._tooltipLoading;
    } finally {
      this._tooltipLoading = null;
    }
  }

  /**
   * Show `text` next to an element of the window that owns `sender`.
   * rect: the element's bounding box in CSS pixels of that page.
   */
  async showTooltip(sender, text, rect) {
    const token = (this._tooltipToken = (this._tooltipToken || 0) + 1);
    const owner = BrowserWindow.fromWebContents(sender);
    if (!owner || owner.isDestroyed() || !owner.isVisible() || !text) return this.hideTooltip();
    const tip = await this.ensureTooltipWindow();
    if (token !== this._tooltipToken || tip.isDestroyed() || owner.isDestroyed()) return;

    let size;
    try {
      size = await tip.webContents.executeJavaScript(`window.renderTip(${JSON.stringify(String(text).slice(0, 2000))})`);
    } catch (_) {
      return;
    }
    if (token !== this._tooltipToken || tip.isDestroyed() || owner.isDestroyed()) return;

    const zoom = sender.getZoomFactor ? sender.getZoomFactor() : 1;
    const content = owner.getContentBounds();
    const anchor = {
      x: content.x + rect.left * zoom,
      y: content.y + rect.top * zoom,
      width: rect.width * zoom,
      height: rect.height * zoom
    };
    const area = screen.getDisplayMatching({
      x: Math.round(anchor.x), y: Math.round(anchor.y), width: Math.max(1, Math.round(anchor.width)), height: Math.max(1, Math.round(anchor.height))
    }).workArea;
    const width = Math.ceil(size.width);
    const height = Math.ceil(size.height);
    const GAP = 8;
    let x = anchor.x + anchor.width / 2 - width / 2;
    let y = anchor.y + anchor.height + GAP;
    if (y + height > area.y + area.height) y = anchor.y - height - GAP; // no room below: above
    x = Math.max(area.x + 4, Math.min(area.x + area.width - width - 4, x));
    y = Math.max(area.y, y);

    tip.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
    pinOnTop(tip);
    tip.showInactive();
  }

  hideTooltip() {
    this._tooltipToken = (this._tooltipToken || 0) + 1;
    const tip = this.tooltipWindow;
    if (tip && !tip.isDestroyed() && tip.isVisible()) tip.hide();
  }

  setupWindowEventHandlers(window, type) {
    window.on('closed', () => {
      if (this.windows.get(type) === window) this.windows.delete(type);
    });
    window.on('hide', () => this.hideTooltip());
    window.on('focus', () => { this.activeWindow = type; });
    window.on('minimize', (event) => event.preventDefault());
  }

  // ── Showing / hiding ────────────────────────────────────────────────────

  async showMainWindow() {
    const mainWindow = this.windows.get('main');
    if (!mainWindow) return;
    pinOnTop(mainWindow);
    this.showOnCurrentDesktop(mainWindow);
    this.isVisible = true;
    // The renderer refreshes speech availability when it sees this.
    mainWindow.webContents.send('main-window-shown', {});
  }

  showOnCurrentDesktop(win) {
    if (!win || win.isDestroyed()) return;
    const llmWin = this.windows.get('llmResponse');
    const isLLM = !!llmWin && !llmWin.isDestroyed() && win.id === llmWin.id;

    // Visible on all workspaces while showing, so the window appears on the
    // current desktop instead of switching to the one it was created on.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    pinOnTop(win);

    const finish = () => {
      if (win.isDestroyed()) return;
      // The answer window follows the user across desktops; the others stay.
      if (!isLLM) win.setVisibleOnAllWorkspaces(false);
      pinOnTop(win);
    };

    if (IS_MAC) {
      win.hide(); // prevents macOS from switching Spaces
      setTimeout(() => {
        if (win.isDestroyed()) return;
        win.show();
        win.focus();
        pinOnTop(win);
        setTimeout(finish, 300);
      }, 50);
    } else {
      win.show();
      win.focus();
      setTimeout(finish, 500);
    }
  }

  switchToWindow(windowType) {
    const chat = this.windows.get('chat');
    if (chat && !chat.isDestroyed() && chat.isVisible()) {
      this.hideChatWindow();
      return;
    }
    if (!WINDOW_CONFIGS[windowType]) {
      logger.warn('Attempted to switch to unknown window type', { windowType });
      return;
    }
    this.withWindow(windowType, (target) => {
      this.showOnCurrentDesktop(target);
      this.activeWindow = windowType;
    });
  }

  showAllWindows() {
    // Bring back exactly the windows that were open before hideAllWindows();
    // otherwise only the bar (plus whatever is already visible).
    const restore = this.hiddenWindowTypes && this.hiddenWindowTypes.length ? this.hiddenWindowTypes : ['main'];
    this.hiddenWindowTypes = null;
    restore.forEach((type) => {
      const window = this.windows.get(type);
      if (window && !window.isDestroyed() && !window.isVisible()) this.showOnCurrentDesktop(window);
    });
    this.isVisible = true;
    const active = this.windows.get(this.activeWindow);
    if (active && !active.isDestroyed()) active.focus();
  }

  hideAllWindows() {
    // Hide everything (the answer window too) and remember what was open.
    this.hideTooltip();
    const visible = [];
    this.windows.forEach((window, type) => {
      if (!window.isDestroyed() && window.isVisible()) {
        visible.push(type);
        window.hide();
      }
    });
    if (visible.length) this.hiddenWindowTypes = visible;
    this.isVisible = false;
  }

  toggleVisibility() {
    // Real state, not the flag: another hotkey may have opened a window
    // while KnOwly was hidden.
    const anyVisible = Array.from(this.windows.values()).some((w) => !w.isDestroyed() && w.isVisible());
    if (anyVisible) this.hideAllWindows();
    else this.showAllWindows();
    return this.isVisible;
  }

  showChatWindow() {
    this.withWindow('chat', (chat) => this.showOnCurrentDesktop(chat));
  }

  hideChatWindow() {
    const chat = this.windows.get('chat');
    if (chat && !chat.isDestroyed()) chat.hide();
  }

  showLLMResponse(content, metadata = {}) {
    const timestamp = new Date().toISOString();
    this.withWindow('llmResponse', (llmWindow) => {
      llmWindow.webContents.send('display-llm-response', { content, metadata, timestamp });
      this.showOnCurrentDesktop(llmWindow);
      if (this.bindWindows) this.positionBoundWindows();
    });
  }

  showLLMLoading() {
    this.withWindow('llmResponse', (llmWindow) => {
      llmWindow.webContents.send('show-loading');
      this.showOnCurrentDesktop(llmWindow);
      if (this.bindWindows) this.positionBoundWindows();
    });
  }

  hideLLMResponse() {
    const llmWindow = this.windows.get('llmResponse');
    if (llmWindow && !llmWindow.isDestroyed()) llmWindow.hide();
  }

  showSettings() {
    this.withWindow('settings', (settingsWindow) => {
      this.showOnCurrentDesktop(settingsWindow);
      this.centerWindow(settingsWindow);
      setTimeout(() => {
        if (!settingsWindow.isDestroyed()) settingsWindow.webContents.send('settings-window-shown');
      }, 50);
    });
  }

  hideSettings() {
    const settingsWindow = this.windows.get('settings');
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.hide();
  }

  async showOnboarding() {
    const onboarding = await this.createAndRegister('onboarding');
    this.showOnCurrentDesktop(onboarding);
    this.centerWindow(onboarding);
    return onboarding;
  }

  closeOnboarding() {
    const onboarding = this.windows.get('onboarding');
    if (onboarding && !onboarding.isDestroyed()) onboarding.close();
    this.windows.delete('onboarding');
  }

  // ── Click-through and always-on-top ─────────────────────────────────────

  setInteractive(interactive) {
    this.isInteractive = interactive;
    this.windows.forEach((window) => {
      if (window.isDestroyed()) return;
      this.applyInteraction(window);
      window.webContents.send('interaction-mode-changed', interactive);
    });
    logger.info('Window interaction mode changed', { interactive });
  }

  /** Click-through on/off for one window, including its resize edges. */
  applyInteraction(window) {
    if (!window || window.isDestroyed()) return;
    if (this.isInteractive) {
      window.setIgnoreMouseEvents(false);
      if (window._knowlyResizable) window.setResizable(true);
    } else {
      // A resizable frameless window keeps its resize border even when it
      // ignores mouse events: the edges would swallow clicks.
      window.setResizable(false);
      // No forwarding: forwarded mouse moves make the page react to hover,
      // so the cursor turned into a hand / text cursor over buttons and
      // fields, and native `title` tooltips popped up. Those tooltips are
      // separate OS windows without content protection, so they showed up
      // in screen shares. Without forwarding the window is fully inert.
      window.setIgnoreMouseEvents(true);
    }
  }

  toggleInteraction() {
    this.setInteractive(!this.isInteractive);
    this.enforceAlwaysOnTopForAllWindows();
    return this.isInteractive;
  }

  enforceAlwaysOnTopForAllWindows() {
    this.windows.forEach((window) => {
      pinOnTop(window);
      setTimeout(() => pinOnTop(window), 100);
    });
  }

  // ── Layout ──────────────────────────────────────────────────────────────

  workArea() {
    const display = this.currentDisplay || screen.getPrimaryDisplay();
    return display.workArea;
  }

  positionWindow(window, type) {
    if (this.bindWindows && (type === 'main' || type === 'llmResponse')) {
      // Register now: positionBoundWindows() looks the window up by type, and
      // the caller registers it only after createWindow() returns.
      if (!this.windows.has(type)) this.windows.set(type, window);
      this.positionBoundWindows();
      return;
    }
    const { x, y, width, height } = this.workArea();
    const [windowWidth] = window.getSize();
    const positions = {
      chat: { x: x + width - windowWidth - 50, y: y + TOP_MARGIN },
      settings: { x: x + Math.round((width - windowWidth) / 2), y: y + TOP_MARGIN },
      transcripts: { x: x + 24, y: y + Math.round(height / 3) }
    };
    const position = positions[type] || { x: x + 100, y: y + TOP_MARGIN };
    this.placeWindow(window, position.x, position.y);
  }

  /**
   * Bar where the user put it (or centred at the top), answer window centred
   * under the bar. Sizes are the bar's own (an open popover makes the
   * window larger but must not move the bar or push the answer down).
   */
  positionBoundWindows() {
    const mainWindow = this.windows.get('main');
    const llmWindow = this.windows.get('llmResponse');
    if (!mainWindow || mainWindow.isDestroyed()) return;

    const { x: areaX, y: areaY, width: areaWidth, height: areaHeight } = this.workArea();
    const [winWidth, winHeight] = mainWindow.getSize();
    const barWidth = Math.min(winWidth, (this.barSize && this.barSize.width) || winWidth);
    const barHeight = Math.min(winHeight, (this.barSize && this.barSize.height) || winHeight);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    let x = this.barAnchor ? areaX + this.barAnchor.dx : areaX + Math.round((areaWidth - barWidth) / 2);
    let y = this.barAnchor ? areaY + this.barAnchor.dy : areaY + TOP_MARGIN;
    x = clamp(x, areaX, areaX + areaWidth - barWidth);
    y = clamp(y, areaY, areaY + areaHeight - barHeight);
    this.placeWindow(mainWindow, x, y);

    if (!llmWindow || llmWindow.isDestroyed()) return;
    const [llmWidth] = llmWindow.getSize();
    const llmX = clamp(x + Math.round((barWidth - llmWidth) / 2), areaX, areaX + areaWidth - llmWidth);
    this.placeWindow(llmWindow, llmX, y + barHeight + this.windowGap);
  }

  /** Arrow hotkeys in click-through mode: move the column, keep it on screen. */
  moveBoundWindows(deltaX, deltaY) {
    if (!this.bindWindows) return;
    const mainWindow = this.windows.get('main');
    const llmWindow = this.windows.get('llmResponse');
    if (!mainWindow || !llmWindow || mainWindow.isDestroyed() || llmWindow.isDestroyed()) return;

    const { x: areaX, y: areaY, width: areaWidth, height: areaHeight } = this.workArea();
    const [mainX, mainY] = mainWindow.getPosition();
    const [llmX] = llmWindow.getPosition();
    const [mainWidth, mainHeight] = mainWindow.getSize();
    const [llmWidth, llmHeight] = llmWindow.getSize();
    const totalHeight = mainHeight + this.windowGap + llmHeight;

    const newMainX = Math.max(areaX, Math.min(areaX + areaWidth - mainWidth, mainX + deltaX));
    const newMainY = Math.max(areaY + TOP_MARGIN, Math.min(areaY + areaHeight - totalHeight, mainY + deltaY));
    const newLlmX = Math.max(areaX, Math.min(areaX + areaWidth - llmWidth, llmX + deltaX));
    this.placeWindow(mainWindow, newMainX, newMainY);
    this.placeWindow(llmWindow, newLlmX, newMainY + mainHeight + this.windowGap);
    this.rememberBarPosition();
  }

  setWindowGap(gap) {
    this.windowGap = Math.max(0, gap);
    if (this.bindWindows) this.positionBoundWindows();
    return this.windowGap;
  }

  /** The answer window grows with its content, within 80% of the display. */
  expandLLMWindow(contentMetrics = null) {
    const llmWindow = this.windows.get('llmResponse');
    if (!llmWindow || llmWindow.isDestroyed()) return;
    const { width: areaWidth, height: areaHeight } = this.workArea();
    let width = 840;
    let height = 480;
    if (contentMetrics && typeof contentMetrics === 'object') {
      const lineCount = Number(contentMetrics.lineCount) || 20;
      const avgLineLength = Number(contentMetrics.avgLineLength) || 80;
      width = Math.min(Math.max(avgLineLength * 8, 500), areaWidth * 0.8);
      height = Math.min(Math.max(lineCount * 25 + 100, 300), areaHeight * 0.8);
    }
    llmWindow.setSize(Math.round(width) || 840, Math.round(height) || 480);
    if (this.bindWindows) this.positionBoundWindows();
    else this.centerWindow(llmWindow);
  }

  /** Centred horizontally, at the top of the display. */
  centerWindow(window) {
    const { x, y, width } = this.workArea();
    const [windowWidth] = window.getSize();
    this.placeWindow(window, x + Math.round((width - windowWidth) / 2), y + TOP_MARGIN);
  }

  // ── Following the active display ────────────────────────────────────────

  setupScreenTracking() {
    this.currentDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const onDisplayChange = () => setTimeout(() => this.moveWindowsToActiveScreen(), 500);
    screen.on('display-added', onDisplayChange);
    screen.on('display-removed', onDisplayChange);
    screen.on('display-metrics-changed', onDisplayChange);
    // Follow the cursor to another monitor (cheap: geometry only, no capture).
    this.screenWatcher = setInterval(() => this.trackActiveScreen(), SCREEN_TRACK_INTERVAL_MS);
  }

  trackActiveScreen() {
    const activeDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (!this.currentDisplay || activeDisplay.id !== this.currentDisplay.id) {
      this.currentDisplay = activeDisplay;
      this.moveWindowsToActiveScreen();
    }
  }

  moveWindowsToActiveScreen() {
    if (!this.currentDisplay) return;
    const { x, y, width } = this.currentDisplay.workArea;

    this.windows.forEach((window, type) => {
      if (!window || window.isDestroyed()) return;
      if (this.bindWindows && (type === 'main' || type === 'llmResponse')) return;
      const [windowWidth] = window.getSize();
      const newX = type === 'chat'
        ? x + width - windowWidth - 50
        : x + Math.round((width - windowWidth) / 2);
      this.placeWindow(window, newX, y + TOP_MARGIN);
      pinOnTop(window);
      if (window.isVisible()) this.showOnCurrentDesktop(window);
    });

    if (this.bindWindows) {
      this.positionBoundWindows();
      ['main', 'llmResponse'].forEach((type) => {
        const window = this.windows.get(type);
        if (window && !window.isDestroyed() && window.isVisible()) this.showOnCurrentDesktop(window);
      });
    }
  }

  // ── Messaging and state ─────────────────────────────────────────────────

  /** Send to every open window. Called per streamed answer chunk: keep it cheap. */
  broadcastToAllWindows(channel, data) {
    this.windows.forEach((window) => {
      if (!window.isDestroyed()) window.webContents.send(channel, data);
    });
  }

  handleRecordingStarted(payload = {}) {
    this.isRecording = true;
    this.showChatWindow();
    // payload carries capture options (e.g. whether to capture system sound).
    this.broadcastToAllWindows('recording-started', payload);
  }

  handleRecordingStopped() {
    this.isRecording = false;
    this.broadcastToAllWindows('recording-stopped');
  }

  getWindow(type) {
    return this.windows.get(type);
  }

  getWindowStats() {
    const windows = {};
    this.windows.forEach((window, type) => {
      if (window.isDestroyed()) return;
      windows[type] = {
        isVisible: window.isVisible(),
        isFocused: window.isFocused(),
        position: window.getPosition(),
        size: window.getSize()
      };
    });
    return {
      windows,
      activeWindow: this.activeWindow,
      isInteractive: this.isInteractive,
      isVisible: this.isVisible
    };
  }

  destroyAllWindows() {
    this.windows.forEach((window) => {
      if (!window.isDestroyed()) window.destroy();
    });
    this.windows.clear();
    if (this.tooltipWindow && !this.tooltipWindow.isDestroyed()) this.tooltipWindow.destroy();
    this.tooltipWindow = null;
    if (this.screenWatcher) {
      clearInterval(this.screenWatcher);
      this.screenWatcher = null;
    }
  }
}

module.exports = new WindowManager();
