/**
 * The start-up window: a small card with the owl and a progress bar while
 * KnOwly starts (windows/splash.html). Always hidden from screen capture
 * (content protection, whatever the ghost mode), never in the taskbar, does
 * not take focus. Off with knowly-settings.json `startupSplash: false`
 * (KnOwly Settings → Запуск).
 *
 * Only a slow start gets it: the window is created SHOW_AFTER_MS after app
 * ready if the bar is not on screen by then. A normal start (bar in ~0.3 s)
 * never creates it, so it costs nothing (creating it up front delayed the
 * bar by ~45 ms in the startup trace).
 *
 *   splash.open({ dark, accent })   at app ready: arms the timer
 *   splash.progress(0..1)           start-up steps
 *   splash.barReady()               the bar is shown: no splash any more unless it is already up
 *   splash.finish()                 all windows ready: fills the bar and fades out
 */
const path = require('path');
const { BrowserWindow, screen } = require('electron');

// Dev aid: KNOWLY_SPLASH_AFTER_MS=0 shows it on every start (design check)
const SHOW_AFTER_MS = Number.isFinite(Number(process.env.KNOWLY_SPLASH_AFTER_MS)) && process.env.KNOWLY_SPLASH_AFTER_MS !== ''
  ? Number(process.env.KNOWLY_SPLASH_AFTER_MS) : 350;
const WIDTH = 300;
const HEIGHT = 92;

let win = null;
let timer = null;
let options = null;
let last = 0;

function set(value) {
  last = Math.max(last, value);
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.setProgress && window.setProgress(${last.toFixed(3)})`).catch(() => {});
}

function create() {
  timer = null;
  if (win || !options) return;
  try {
    const area = screen.getPrimaryDisplay().workArea;
    win = new BrowserWindow({
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: Math.round(area.y + (area.height - HEIGHT) / 2),
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    });
    // never in a screen share or recording (the dev capture below needs it off)
    win.setContentProtection(!process.env.KNOWLY_SPLASH_CAPTURE);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.loadFile(path.join(__dirname, '..', '..', 'windows', 'splash.html'), {
      query: { theme: options.dark ? 'dark' : 'light', accent: options.accent || '', label: require('../i18n').t('запускається…') }
    });
    const w = win;
    w.webContents.once('did-finish-load', () => {
      set(last);
      if (!w.isDestroyed()) w.showInactive();
      // Dev aid: KNOWLY_SPLASH_CAPTURE=<png> saves the card (screen grabs cannot see it)
      if (process.env.KNOWLY_SPLASH_CAPTURE) {
        setTimeout(() => {
          if (!w.isDestroyed()) w.webContents.capturePage().then((img) => require('fs').writeFileSync(process.env.KNOWLY_SPLASH_CAPTURE, img.toPNG())).catch(() => {});
        }, 150);
      }
    });
  } catch (_) {
    win = null; // the splash is decoration only
  }
}

function open({ dark = true, accent = '' } = {}) {
  if (options) return;
  options = { dark, accent };
  timer = setTimeout(create, SHOW_AFTER_MS);
}

function progress(value) {
  set(value);
}

/** The bar is on screen: a splash that has not appeared yet is not needed. */
function barReady() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
    options = null;
  }
}

function finish() {
  clearTimeout(timer);
  timer = null;
  options = null;
  if (!win || win.isDestroyed()) { win = null; return; }
  const w = win;
  win = null;
  w.webContents.executeJavaScript('window.setProgress && window.setProgress(1)').catch(() => {});
  // let the bar fill, then fade out
  let opacity = 1;
  setTimeout(() => {
    const fade = setInterval(() => {
      opacity -= 0.12;
      if (w.isDestroyed() || opacity <= 0) {
        clearInterval(fade);
        if (!w.isDestroyed()) w.destroy();
        return;
      }
      w.setOpacity(opacity);
    }, 16);
  }, 220);
}

module.exports = { open, progress, barReady, finish, SHOW_AFTER_MS };
