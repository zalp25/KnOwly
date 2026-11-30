/**
 * Settings migrations: keep old .env / knowly-settings.json working when a
 * key or a value changes meaning in a new version.
 *
 * knowly-settings.json carries `settingsVersion` (missing = 0). At start both
 * apps call migrate() before reading anything (main: src/main/env.js, KnOwly
 * Settings: settings-app/main.js). Every migration newer than the stored
 * version runs once, in order, then `settingsVersion` is set to the latest.
 *
 * A migration is { version, note, prefs?(settings) → patch, env?(env) → updates }:
 * pure functions that return only what changes ({} = nothing). Rules:
 *   - never remove a migration or change a released one; add a new version
 *   - a migration must be idempotent and must not lose information
 *   - .env is copied to `.env.bak-v<old version>` before it is changed
 *   - a settingsVersion newer than this build knows is left alone (downgrade)
 */
const fs = require('fs');
const { readEnvFile, writeEnvUpdates } = require('./env-file');
const { writeUserSettings } = require('./user-settings');

const MIGRATIONS = [
  {
    version: 1,
    note: 'Old values still understood at read time, written in their current form: accent amber/mono (before 0.2.0-alpha.15), Whisper language aliases (ua, uk-ua, detect…)',
    prefs(settings) {
      const LEGACY_ACCENTS = { amber: 'orange', mono: 'graphite' };
      return LEGACY_ACCENTS[settings.accent] ? { accent: LEGACY_ACCENTS[settings.accent] } : {};
    },
    env(env) {
      const raw = String(env.WHISPER_LANGUAGE || '').trim();
      if (!raw) return {};
      const value = require('./whisper-models').normalizeLanguage(raw);
      return value !== raw ? { WHISPER_LANGUAGE: value } : {};
    }
  },
  {
    version: 2,
    note: '0.5.0: the «Усі налаштування» (gear) button is on the bar by default; it was hidden by default before, so saved layouts carry it in hidden',
    prefs(settings) {
      const layout = settings.barLayout;
      if (!layout || typeof layout !== 'object' || !Array.isArray(layout.hidden) || !layout.hidden.includes('settings')) return {};
      return { barLayout: { ...layout, hidden: layout.hidden.filter((id) => id !== 'settings') } };
    }
  }
];

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function readJson(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (_) {
    return {};
  }
}

/**
 * Bring the settings files up to LATEST.
 * @returns {{ from: number, to: number, prefs: string[], env: string[] }} keys changed
 */
function migrate({ envPath, settingsPath, migrations = MIGRATIONS }) {
  const latest = migrations.length ? migrations[migrations.length - 1].version : 0;
  const settings = readJson(settingsPath);
  const from = Number(settings.settingsVersion) || 0;
  const result = { from, to: from, prefs: [], env: [] };
  if (from >= latest) return result;

  const hasEnv = !!envPath && fs.existsSync(envPath);
  const env = hasEnv ? readEnvFile(envPath) : {};
  const prefsPatch = {};
  const envUpdates = {};
  for (const m of migrations) {
    if (m.version <= from) continue;
    if (m.prefs) Object.assign(prefsPatch, m.prefs({ ...settings, ...prefsPatch }) || {});
    if (m.env && hasEnv) Object.assign(envUpdates, m.env({ ...env, ...envUpdates }) || {});
  }

  if (Object.keys(envUpdates).length) {
    const backup = `${envPath}.bak-v${from}`;
    if (!fs.existsSync(backup)) fs.copyFileSync(envPath, backup);
    result.env = writeEnvUpdates(envPath, envUpdates);
  }
  writeUserSettings(settingsPath, { ...prefsPatch, settingsVersion: latest });
  result.prefs = Object.keys(prefsPatch);
  result.to = latest;
  return result;
}

/** migrate() that never throws: a broken migration must not stop the app from starting. */
function migrateSafely(opts) {
  try {
    return migrate(opts);
  } catch (error) {
    return { from: null, to: null, prefs: [], env: [], error: error.message };
  }
}

module.exports = { MIGRATIONS, LATEST, migrate, migrateSafely };
