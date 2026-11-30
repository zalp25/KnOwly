/**
 * «Скопіювати діагностику» (KnOwly Settings → Про програму): a plain-text
 * report to paste into a bug report. Never contains a key: key settings are
 * shown only as set / not set, every secret value and anything that looks
 * like a token is cut from the log lines, the user's home folder becomes ~.
 * Pure: the caller gathers the facts (settings-app/main.js).
 */
const SECRET_KEY = /(_KEY|_TOKEN|_SECRET|PASSWORD)$/i;
// API-key shaped strings (Google AIza…, sk-…, long base64/hex runs)
const TOKENISH = /\b(AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{16,}|[A-Za-z0-9_-]{32,})\b/g;

function redact(text, { secrets = [], home = '' } = {}) {
  let out = String(text || '');
  for (const value of secrets) {
    if (value && value.length >= 6) out = out.split(value).join('[ключ]');
  }
  out = out.replace(TOKENISH, '[…]');
  if (home) {
    const variants = [home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\')];
    for (const h of variants) out = out.split(h).join('~');
  }
  return out;
}

function secretValues(env = {}) {
  return Object.entries(env).filter(([k, v]) => SECRET_KEY.test(k) && v).map(([, v]) => String(v));
}

/**
 * @param {object} facts
 *   version, packaged, versions {electron, chrome, node}, os {release, arch, locale},
 *   env (.env object), prefs (knowly-settings.json), ai {provider, model}, speech {provider, model},
 *   knowledge [{id, size}], usage {day, month} (USD), paths {config, knowledge, logs}, logs [lines], home
 */
function buildReport(facts) {
  const env = facts.env || {};
  const prefs = facts.prefs || {};
  const lines = [];
  const add = (label, value) => lines.push(`${label}: ${value === undefined || value === null || value === '' ? '—' : value}`);
  lines.push('KnOwly — діагностика');
  lines.push('');
  add('Версія', `${facts.version}${facts.packaged ? '' : ' (з вихідного коду)'}`);
  const v = facts.versions || {};
  add('Electron / Chromium / Node', `${v.electron || '?'} / ${v.chrome || '?'} / ${v.node || '?'}`);
  const os = facts.os || {};
  add('Windows', `${os.release || '?'} ${os.arch || ''}`.trim());
  add('Мова системи', os.locale);
  add('Версія налаштувань', prefs.settingsVersion);
  lines.push('');
  add('ШІ', facts.ai ? `${facts.ai.provider} · ${facts.ai.model}` : '');
  add('Рівень роздумів', env.AI_EFFORT || 'auto');
  add('Розпізнавання', facts.speech ? `${facts.speech.provider}${facts.speech.model ? ' · ' + facts.speech.model : ''}` : '');
  add('Що слухати', env.SYSTEM_AUDIO_MODE || 'mic');
  add('Режим-привид', prefs.ghostMode === false ? 'вимкнено' : 'увімкнено');
  const keys = Object.keys(env).filter((k) => SECRET_KEY.test(k)).sort();
  add('Ключі', keys.length ? keys.map((k) => `${k}=${env[k] ? 'задано' : 'немає'}`).join(', ') : 'немає');
  lines.push('');
  const kb = facts.knowledge || [];
  add('Бази знань', kb.length ? `${kb.length} (${Math.round(kb.reduce((s, k) => s + (k.size || 0), 0) / 1024)} КБ)` : '0');
  if (facts.usage) add('Витрати сьогодні / за місяць', `$${(facts.usage.day || 0).toFixed(4)} / $${(facts.usage.month || 0).toFixed(4)}`);
  const p = facts.paths || {};
  add('Налаштування', p.config);
  add('Конспекти', p.knowledge);
  add('Логи', p.logs);
  const logs = (facts.logs || []).filter(Boolean);
  if (logs.length) {
    lines.push('');
    lines.push(`Останні записи журналу (${logs.length}):`);
    lines.push(...logs);
  }
  return redact(lines.join('\n'), { secrets: secretValues(env), home: facts.home });
}

module.exports = { buildReport, redact, secretValues };
