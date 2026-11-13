/**
 * Renderer security: which pages may use the microphone / system sound, and
 * where windows may navigate. Only KnOwly's own pages (files inside the app
 * folder) get any permission at all.
 */
const path = require('path');
const { fileURLToPath } = require('url');
const { app, desktopCapturer, shell } = require('electron');
const { APP_ROOT } = require('./env');
const logger = require('../core/logger').createServiceLogger('SECURITY');

const sameCase = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
const ROOT_PREFIX = sameCase(path.resolve(APP_ROOT) + path.sep);

/** True for file:// pages that belong to this app. */
function isTrustedAppUrl(url) {
  try {
    if (!/^file:/i.test(url || '')) return false;
    return sameCase(path.resolve(fileURLToPath(url))).startsWith(ROOT_PREFIX);
  } catch (_) {
    return false;
  }
}

function isTrustedContents(webContents) {
  return !!webContents && !webContents.isDestroyed() && isTrustedAppUrl(webContents.getURL());
}

function setupPermissions(appSession) {
  // Electron reports microphone access as the `media` permission; the device
  // type comes separately. Audio only: KnOwly never needs the camera.
  appSession.setPermissionCheckHandler((webContents, permission, _origin, details = {}) => {
    if (!isTrustedContents(webContents)) return false;
    if (permission === 'media') return !details.mediaType || details.mediaType === 'audio';
    return permission === 'display-capture';
  });

  appSession.setPermissionRequestHandler((webContents, permission, callback, details = {}) => {
    let granted = false;
    if (isTrustedContents(webContents)) {
      if (permission === 'media') {
        const mediaTypes = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
        granted = mediaTypes.length === 0 || mediaTypes.includes('audio');
      } else {
        granted = permission === 'display-capture';
      }
    }
    logger.debug('Permission request', { permission, mediaTypes: details.mediaTypes || [], granted });
    callback(granted);
  });

  // System sound (Windows loopback): the renderer calls getDisplayMedia() and
  // gets everything the PC plays. A video source is mandatory there; the
  // renderer stops that video track at once and keeps only the audio.
  appSession.setDisplayMediaRequestHandler((request, callback) => {
    const frameUrl = request && request.frame ? request.frame.url : '';
    if (process.platform !== 'win32' || !request.audioRequested || !isTrustedAppUrl(frameUrl)) {
      callback({});
      return;
    }
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => callback(sources.length ? { video: sources[0], audio: 'loopback' } : {}))
      .catch((error) => {
        logger.warn('System audio capture request failed', { error: error.message });
        callback({});
      });
  });
}

/**
 * Every window: links open in the user's browser, never inside KnOwly, and a
 * page can only navigate to another KnOwly page.
 */
function guardNavigation() {
  const openInBrowser = (url) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  };
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      openInBrowser(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (isTrustedAppUrl(url)) return;
      event.preventDefault();
      openInBrowser(url);
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

module.exports = { isTrustedAppUrl, setupPermissions, guardNavigation };
