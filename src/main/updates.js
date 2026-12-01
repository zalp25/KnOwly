/**
 * AppController mixin: updates from GitHub Releases (electron-updater), always
 * with the user's confirmation.
 *
 *   start → 40 s later (then every 6 h) a check; nothing is downloaded by itself
 *   available   → a ↓ badge on the bar: «KnOwly <version>: клік — завантажити»
 *   downloading → the badge shows the percent
 *   ready       → «клік — перезапустити й оновити» (silent NSIS install, KnOwly
 *                  starts again); otherwise it is installed on the next quit
 *
 * Only the installed app (not from source, not the portable exe) and only when
 * knowly-settings.json `autoUpdate` is not false (KnOwly Settings → Про програму).
 * Unsigned builds: electron-updater skips the publisher check when the app has
 * no signature; the update is downloaded by the app, so SmartScreen does not
 * stop it. Dev aid: KNOWLY_UPDATE_FEED=<url of a folder with latest.yml> checks
 * a local feed (works from source too).
 */
const { app } = require('electron');
const { prefs } = require('./env');
const logger = require('../core/logger').createServiceLogger('UPDATES');

const FIRST_CHECK_MS = 40 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;

module.exports = {
  updatesEnabled() {
    if (process.env.KNOWLY_UPDATE_FEED) return true;
    if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return false;
    if (process.env.KNOWLY_CAPTURE || process.env.KNOWLY_STARTUP_TRACE_QUIT) return false;
    return prefs.get().autoUpdate !== false;
  },

  /** electron-updater, loaded only when it is used (startup stays light). */
  updater() {
    if (this._updater) return this._updater;
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false; // always ask first
    autoUpdater.autoInstallOnAppQuit = true; // a downloaded update is installed on quit
    autoUpdater.allowPrerelease = /-/.test(app.getVersion()); // alphas follow pre-releases
    autoUpdater.logger = {
      info: (m) => logger.info(String(m)),
      warn: (m) => logger.warn(String(m)),
      error: (m) => logger.warn(String(m)),
      debug: () => {}
    };
    if (process.env.KNOWLY_UPDATE_FEED) {
      autoUpdater.forceDevUpdateConfig = true;
      autoUpdater.setFeedURL({ provider: 'generic', url: process.env.KNOWLY_UPDATE_FEED });
    }
    autoUpdater.on('update-available', (info) => this.setUpdateState({ state: 'available', version: info.version }));
    autoUpdater.on('update-not-available', () => this.setUpdateState({ state: 'none' }));
    autoUpdater.on('download-progress', (p) => this.setUpdateState({ state: 'downloading', percent: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', (info) => {
      this.setUpdateState({ state: 'ready', version: info.version });
      this.toast(`Оновлення KnOwly ${info.version} готове: клік по ↓ на панелі — перезапустити й оновити`);
    });
    autoUpdater.on('error', (error) => {
      // No release yet, a private repository, offline: not worth a message
      logger.warn('Update check failed', { error: String(error && error.message).slice(0, 200) });
      const was = this._update && this._update.state;
      this.setUpdateState({ state: was === 'downloading' ? 'available' : 'none' });
      if (was === 'downloading' || this._manualCheck) this.toast('Не вдалося перевірити або завантажити оновлення');
      this._manualCheck = false;
    });
    this._updater = autoUpdater;
    return autoUpdater;
  },

  startUpdateChecks() {
    if (!this.updatesEnabled()) return;
    const run = () => this.checkForUpdates().catch(() => {});
    this._updateTimer = setTimeout(run, process.env.KNOWLY_UPDATE_FEED ? 3000 : FIRST_CHECK_MS);
    this._updateInterval = setInterval(run, EVERY_MS);
    [this._updateTimer, this._updateInterval].forEach((t) => t && t.unref && t.unref());
  },

  async checkForUpdates({ manual = false } = {}) {
    if (!this.updatesEnabled()) {
      if (manual) this.toast(app.isPackaged ? 'Оновлення вимкнено (KnOwly Settings → Про програму)' : 'Оновлення працюють лише у встановленій версії');
      return null;
    }
    const state = this._update && this._update.state;
    if (state === 'downloading' || state === 'ready') return this._update;
    this._manualCheck = manual;
    const result = await this.updater().checkForUpdates();
    if (manual && this._update && this._update.state === 'none') this.toast(`У вас остання версія KnOwly (${app.getVersion()})`);
    this._manualCheck = false;
    return result;
  },

  setUpdateState(update) {
    this._update = { ...(this._update || {}), ...update };
    if (update.state === 'none') this._update = { state: 'none' };
    this.broadcastQuickState();
  },

  updateForQuickState() {
    const u = this._update;
    return u && u.state !== 'none' ? { ...u, current: app.getVersion() } : null;
  },

  /** Click on the ↓ badge: download, or restart and install. */
  updateAction() {
    const u = this._update;
    if (!u) return null;
    if (u.state === 'available') {
      this.setUpdateState({ state: 'downloading', percent: 0 });
      this.updater().downloadUpdate().catch(() => {});
    } else if (u.state === 'ready') {
      logger.info('Installing the update', { version: u.version });
      // silent NSIS install, then KnOwly starts again
      setImmediate(() => this.updater().quitAndInstall(true, true));
    }
    return this._update;
  }
};
