/**
 * Read / update the .env file without touching unrelated lines or comments.
 * Shared by the main app (settings window, onboarding) and KnOwly Settings.
 */
const fs = require('fs');
const dotenv = require('dotenv');

/**
 * Format a value for a single .env line. Newlines collapse to spaces and
 * backslashes stay verbatim (doubling them corrupts Windows paths). Values
 * with whitespace, a double quote or '#' are single-quoted so dotenv reads
 * them as one token, e.g. "C:\Users\Jane Doe\...\python.exe" -m whisper
 */
function formatEnvValue(raw) {
  const v = String(raw).replace(/[\r\n]+/g, ' ').trim();
  if (!/[\s"#]/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  return `"${v.replace(/"/g, '\\"')}"`;
}

/** Parsed key/value map of the .env file ({} when missing). */
function readEnvFile(envPath) {
  try {
    return dotenv.parse(fs.readFileSync(envPath, 'utf8'));
  } catch (_) {
    return {};
  }
}

/**
 * Set the given keys in the .env file (existing lines are replaced in place,
 * new keys appended). Written atomically via a temp file.
 * @returns {string[]} the keys written
 */
function writeEnvUpdates(envPath, updates) {
  const keys = Object.keys(updates || {});
  if (keys.length === 0) return [];

  let existing = '';
  try {
    existing = fs.readFileSync(envPath, 'utf8');
  } catch (_) {
    existing = '';
  }

  const lines = existing.length ? existing.split(/\r?\n/) : [];
  const written = new Set();
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
      written.add(m[1]);
      return `${m[1]}=${formatEnvValue(updates[m[1]])}`;
    }
    return line;
  });
  for (const key of keys) {
    if (!written.has(key)) {
      out.push(`${key}=${formatEnvValue(updates[key])}`);
      written.add(key);
    }
  }

  const tmpPath = `${envPath}.tmp`;
  fs.writeFileSync(tmpPath, out.join('\n'), 'utf8');
  fs.renameSync(tmpPath, envPath);
  return Array.from(written);
}

module.exports = { formatEnvValue, readEnvFile, writeEnvUpdates };
