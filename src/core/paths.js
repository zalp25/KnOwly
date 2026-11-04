/**
 * Where KnOwly keeps its config. Shared by the main app and the separate
 * KnOwly Settings app so both always read/write the same files.
 */
const path = require('path');
const fs = require('fs');

// Electron derives the main app's userData folder from package.json "name".
const MAIN_APP_DIR_NAME = 'Knowly';
const USER_SETTINGS_FILE = 'knowly-settings.json';

/**
 * Prefer a project-local .env only when it already exists and userData has
 * none (a developer running from the repo); otherwise use userData, which is
 * writable in packaged builds.
 */
function resolveEnvPath({ userDataDir, projectDir }) {
  const userDataEnv = path.join(userDataDir, '.env');
  const projectEnv = path.join(projectDir, '.env');
  try {
    if (!fs.existsSync(userDataEnv) && fs.existsSync(projectEnv)) {
      return projectEnv;
    }
  } catch (_) {
    // fall through to userData
  }
  return userDataEnv;
}

/** knowly-settings.json lives next to the .env that is in use. */
function userSettingsPathFor(envPath) {
  return path.join(path.dirname(envPath), USER_SETTINGS_FILE);
}

module.exports = {
  MAIN_APP_DIR_NAME,
  USER_SETTINGS_FILE,
  resolveEnvPath,
  userSettingsPathFor
};
