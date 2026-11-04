/**
 * Non-secret preferences (knowly-settings.json): things that should survive a
 * restart, like the active knowledge base and programming language. Secrets
 * (API keys) stay in .env. Shared by the main app and KnOwly Settings.
 */
const fs = require('fs');

const DEFAULTS = {
  activeSkill: null,      // null = first knowledge base in knowledge/
  codingLanguage: 'cpp'   // 'none' = no programming language enforced
};

function readUserSettings(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { ...DEFAULTS, ...(data && typeof data === 'object' ? data : {}) };
  } catch (_) {
    return { ...DEFAULTS };
  }
}

/** Merge `patch` into the file. Returns the merged settings. */
function writeUserSettings(filePath, patch) {
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(filePath, 'utf8')) || {};
  } catch (_) {
    current = {};
  }
  const merged = { ...current, ...patch };
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
  return { ...DEFAULTS, ...merged };
}

module.exports = { DEFAULTS, readUserSettings, writeUserSettings };
