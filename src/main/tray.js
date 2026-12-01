/**
 * AppController mixin: KnOwly's icon in the notification area (Windows
 * "hidden icons"), so it can be shown, hidden or closed like any other
 * background app. Left click: show / hide KnOwly; right click: menu.
 * Off with knowly-settings.json `trayIcon: false` (KnOwly Settings → Запуск);
 * live: preferences.js calls applyTray() when the settings file changes.
 */
const path = require('path');
const { Tray, Menu, nativeImage } = require('electron');
const windowManager = require('../managers/window.manager');
const { APP_ROOT, prefs } = require('./env');
const { t } = require('../i18n');
const logger = require('../core/logger').createServiceLogger('TRAY');

module.exports = {
  applyTray() {
    const wanted = prefs.get().trayIcon !== false && !process.env.KNOWLY_CAPTURE && !process.env.KNOWLY_STARTUP_TRACE_QUIT;
    if (!wanted) {
      if (this._tray && !this._tray.isDestroyed()) this._tray.destroy();
      this._tray = null;
      return;
    }
    if (this._tray && !this._tray.isDestroyed()) {
      this.refreshTrayMenu();
      return;
    }
    try {
      const icon = nativeImage.createFromPath(path.join(APP_ROOT, 'assets', 'icons', 'app-icon.ico'));
      this._tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(path.join(APP_ROOT, 'assets', 'icons', 'app-icon.png')) : icon);
      this._tray.setToolTip('KnOwly');
      this._tray.on('click', () => this.toggleFromTray());
      this.refreshTrayMenu();
    } catch (error) {
      logger.warn('Tray icon failed', { error: error.message });
      this._tray = null;
    }
  },

  toggleFromTray() {
    windowManager.toggleVisibility();
  },

  /** Rebuilt on start and when the interface language changes. */
  refreshTrayMenu() {
    if (!this._tray || this._tray.isDestroyed()) return;
    this._tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('Показати / сховати KnOwly'), click: () => this.toggleFromTray() },
      { label: t('Чат'), click: () => windowManager.switchToWindow('chat') },
      { label: t('Налаштування…'), click: () => this.openSettingsApp() },
      { label: t('Перевірити оновлення'), click: () => this.checkForUpdates({ manual: true }).catch(() => {}) },
      { type: 'separator' },
      { label: t('Вийти з KnOwly'), click: () => this.quit() }
    ]));
  },

  destroyTray() {
    if (this._tray && !this._tray.isDestroyed()) this._tray.destroy();
    this._tray = null;
  }
};
