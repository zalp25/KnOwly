/**
 * Where the main process keeps its configuration, and how it reads/writes it.
 *
 * .env holds secrets and provider settings; knowly-settings.json holds
 * non-secret preferences. Both live in userData in packaged builds, or in the
 * project folder when a developer already has a .env there (src/core/paths.js,
 * shared with KnOwly Settings so both apps edit the same files).
 *
 * Must be required before any module that reads process.env at load time.
 */
const path = require('path');
const { app } = require('electron');
const { resolveEnvPath, userSettingsPathFor, knowledgeDirFor, ensureKnowledgeDir } = require('../core/paths');
const { readEnvFile, writeEnvUpdates } = require('../core/env-file');
const { readUserSettings, writeUserSettings } = require('../core/user-settings');

/** Root of the app (folder with package.json, or app.asar when packaged). */
const APP_ROOT = app.getAppPath();

function resolveMainEnvPath() {
  try {
    // The project folder is where the app lives, not wherever it was started
    // from: launched from another folder, the repo .env was missed and the
    // first-run wizard wrote a blank template into userData.
    return resolveEnvPath({ userDataDir: app.getPath('userData'), projectDir: APP_ROOT });
  } catch (_) {
    // A packaged macOS build may run from a read-only .app bundle.
    try {
      return path.join(app.getPath('userData'), '.env');
    } catch (e2) {
      return path.join(process.cwd(), '.env');
    }
  }
}

const ENV_PATH = resolveMainEnvPath();
const USER_SETTINGS_PATH = userSettingsPathFor(ENV_PATH);
// Old settings → current form, before anything reads them (src/core/migrations.js)
const MIGRATION = require('../core/migrations').migrateSafely({ envPath: ENV_PATH, settingsPath: USER_SETTINGS_PATH });
require('dotenv').config({ path: ENV_PATH });
// Notes folder (writable in the installed build); read by core/prompt-loader.js
if (!process.env.KNOWLY_KNOWLEDGE_DIR) {
  process.env.KNOWLY_KNOWLEDGE_DIR = knowledgeDirFor({ isPackaged: app.isPackaged, userDataDir: app.getPath('userData'), appRoot: APP_ROOT });
}
ensureKnowledgeDir(process.env.KNOWLY_KNOWLEDGE_DIR, require('path').join(APP_ROOT, 'knowledge'));
// API usage for «Витрати» (KnOwly Settings) lives next to .env
require('../core/usage').configure(require('path').join(require('path').dirname(ENV_PATH), 'usage.json'));

/**
 * Write key=value pairs to .env (atomic) and apply them to process.env right
 * away so the running app sees the new values.
 * @returns {string[]} keys written ([] on failure)
 */
function persistEnv(updates, logger) {
  if (!updates || typeof updates !== 'object' || !Object.keys(updates).length) return [];
  Object.entries(updates).forEach(([key, value]) => { process.env[key] = String(value); });
  try {
    const written = writeEnvUpdates(ENV_PATH, updates);
    if (logger) logger.info('Persisted .env updates', { keys: written }); // keys only, never values
    return written;
  } catch (error) {
    if (logger) logger.error('Failed to persist .env updates', { error: error.message, keys: Object.keys(updates) });
    return [];
  }
}

/** Keys whose value on disk differs from process.env (applied to process.env). */
function reloadEnvChanges() {
  const parsed = readEnvFile(ENV_PATH);
  const changed = Object.keys(parsed).filter((key) => process.env[key] !== parsed[key]);
  changed.forEach((key) => { process.env[key] = parsed[key]; });
  return changed;
}

/**
 * knowly-settings.json, cached in memory. The overlay asks for it on every
 * quick-state broadcast and hotkey; reading the file each time was wasteful.
 * The config watcher calls invalidate() when another app edits the file.
 */
const prefs = {
  _cache: null,
  get() {
    if (!this._cache) this._cache = readUserSettings(USER_SETTINGS_PATH);
    return this._cache;
  },
  set(patch) {
    this._cache = writeUserSettings(USER_SETTINGS_PATH, patch);
    return this._cache;
  },
  invalidate() {
    this._cache = null;
  }
};

module.exports = { APP_ROOT, ENV_PATH, USER_SETTINGS_PATH, MIGRATION, persistEnv, reloadEnvChanges, prefs };
