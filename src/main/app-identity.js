/**
 * How KnOwly presents itself to the OS: process title, app name and window
 * icons. The overlay can pose as a neutral system tool ("Terminal",
 * "Activity Monitor", "System Settings") so it does not stand out in the
 * task switcher or Activity Monitor.
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { APP_ROOT } = require('./env');
const config = require('../core/config');
const logger = require('../core/logger').createServiceLogger('IDENTITY');

const IDENTITIES = {
  terminal: { name: 'Terminal ', icon: 'assets/icons/terminal.png' },
  activity: { name: 'Activity Monitor ', icon: 'assets/icons/activity.png' },
  settings: { name: 'System Settings ', icon: 'assets/icons/settings.png' }
};
const DEFAULT_IDENTITY = 'terminal';

/** Early, before windows exist: neutral process name. */
function applyDefaultIdentity() {
  app.setName(IDENTITIES[DEFAULT_IDENTITY].name);
  process.title = IDENTITIES[DEFAULT_IDENTITY].name;
  if (process.platform === 'darwin' && config.get('stealth.noAttachConsole')) {
    process.env.ELECTRON_NO_ATTACH_CONSOLE = '1';
    process.env.ELECTRON_NO_ASAR = '1';
  }
}

/**
 * Switch icon + name. `windows` is an iterable of BrowserWindows.
 * @returns {{success: boolean, error?: string}}
 */
function applyIdentity(key, windows) {
  const identity = IDENTITIES[key];
  if (!identity) {
    logger.warn('Invalid icon key', { key });
    return { success: false, error: 'Invalid icon key' };
  }
  const iconPath = path.join(APP_ROOT, identity.icon);
  if (!fs.existsSync(iconPath)) {
    logger.warn('Icon file not found', { key, iconPath });
    return { success: false, error: 'Icon file not found' };
  }

  try {
    const title = identity.name.trim();
    process.title = identity.name;
    for (const win of windows) {
      if (!win || win.isDestroyed()) continue;
      if (process.platform !== 'darwin') win.setIcon(iconPath);
      win.setTitle(title);
    }
    if (process.platform === 'darwin') {
      app.setName(identity.name);
      if (app.dock) {
        app.dock.setBadge('');
        app.dock.setIcon(iconPath);
      }
    } else if (process.platform === 'win32') {
      app.setAppUserModelId(`${title}-${key}`);
    }
    logger.info('App identity updated', { key });
    return { success: true };
  } catch (error) {
    logger.error('Failed to update app identity', { error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = { IDENTITIES, DEFAULT_IDENTITY, applyDefaultIdentity, applyIdentity };
