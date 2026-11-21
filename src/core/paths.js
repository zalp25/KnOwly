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

/**
 * Knowledge bases (notes): the repo folder when running from source, the
 * writable userData folder in the installed build (app.asar is read-only).
 */
function knowledgeDirFor({ isPackaged, userDataDir, appRoot }) {
  return isPackaged ? path.join(userDataDir, 'knowledge') : path.join(appRoot, 'knowledge');
}

/** Create the notes folder; on first use copy notes bundled with the app. */
function ensureKnowledgeDir(dir, bundledDir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!bundledDir || path.resolve(bundledDir) === path.resolve(dir) || !fs.existsSync(bundledDir)) return;
    if (fs.readdirSync(dir).some((f) => f.endsWith('.md'))) return;
    for (const f of fs.readdirSync(bundledDir)) {
      if (f.endsWith('.md')) fs.copyFileSync(path.join(bundledDir, f), path.join(dir, f));
    }
  } catch (_) {
    // A missing folder shows as "no notes"; the loader logs the error
  }
}

/** knowly-settings.json lives next to the .env that is in use. */
function userSettingsPathFor(envPath) {
  return path.join(path.dirname(envPath), USER_SETTINGS_FILE);
}

module.exports = {
  MAIN_APP_DIR_NAME,
  USER_SETTINGS_FILE,
  resolveEnvPath,
  userSettingsPathFor,
  knowledgeDirFor,
  ensureKnowledgeDir
};
