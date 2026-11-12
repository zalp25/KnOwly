#!/usr/bin/env node
/**
 * Release guard: fails (exit 1) if an API key could end up on GitHub or in a
 * build.
 *
 *   node scripts/check-secrets.js          check files tracked by git
 *   node scripts/check-secrets.js --dist   also check built app.asar files in dist/
 *
 * Checks for: a committed .env, well-known key formats (Gemini, OpenAI,
 * Anthropic), and the exact key values from your local .env (if present).
 * Key values are never printed.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SECRET_ENV_KEYS = ['GEMINI_API_KEY', 'AZURE_SPEECH_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GROQ_API_KEY'];
const PATTERNS = [
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'Anthropic key', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI key', re: /sk-(proj-)?[A-Za-z0-9]{32,}/ }
];
const SKIP = new Set(['package-lock.json']);

const problems = [];

function localSecretValues() {
  const values = [];
  for (const file of ['.env']) {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) continue;
    for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*['"]?([^'"#\s]+)/);
      if (m && SECRET_ENV_KEYS.includes(m[1]) && m[2].length >= 16 && !/your_|_here/.test(m[2])) {
        values.push({ key: m[1], value: m[2] });
      }
    }
  }
  return values;
}

const secrets = localSecretValues();

function scanText(label, text) {
  for (const { name, re } of PATTERNS) {
    if (re.test(text)) problems.push(`${label}: схоже на ${name}`);
  }
  for (const { key, value } of secrets) {
    if (text.includes(value)) problems.push(`${label}: містить значення ${key} з вашого .env`);
  }
}

// 1. Files tracked by git (what goes to GitHub)
const tracked = execSync('git ls-files -z', { cwd: ROOT }).toString().split('\0').filter(Boolean);
for (const file of tracked) {
  const base = path.basename(file);
  if (base === '.env' || /^\.env\./.test(base) || base === 'knowly-settings.json') {
    problems.push(`${file}: цей файл не можна комітити (git rm --cached "${file}")`);
    continue;
  }
  if (SKIP.has(base)) continue;
  const full = path.join(ROOT, file);
  let buf;
  try { buf = fs.readFileSync(full); } catch (_) { continue; }
  if (buf.length > 5 * 1024 * 1024 || buf.includes(0)) continue; // skip big/binary
  scanText(file, buf.toString('utf8'));
}

// 2. Built packages (what goes into the release)
if (process.argv.includes('--dist')) {
  const asar = require('@electron/asar');
  const distDir = path.join(ROOT, 'dist');
  const asars = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'app.asar') asars.push(full);
      else if (entry.name === '.env') problems.push(`${path.relative(ROOT, full)}: .env у збірці`);
    }
  };
  walk(distDir);
  if (!asars.length) console.warn('dist/: app.asar не знайдено (спершу зберіть: npm run pack)');
  for (const archive of asars) {
    const rel = path.relative(ROOT, archive);
    for (const file of asar.listPackage(archive)) {
      const base = path.basename(file);
      if (base === '.env' || base === 'knowly-settings.json') {
        problems.push(`${rel}${file}: потрапив у збірку`);
        continue;
      }
      if (file.includes('node_modules') || !/\.(js|json|html|md|txt|env|ya?ml|sh|py)$/i.test(base)) continue;
      try {
        scanText(`${rel}${file}`, asar.extractFile(archive, file.replace(/^[\\/]/, '')).toString('utf8'));
      } catch (_) { /* directory or unpacked file */ }
    }
  }
}

if (problems.length) {
  console.error('\n✖ Знайдено можливі секрети — реліз зупинено:\n');
  for (const p of problems) console.error('  - ' + p);
  console.error('\nКлючі мають бути лише в .env (він у .gitignore і не пакується).\n');
  process.exit(1);
}
console.log(`✔ Секретів не знайдено (перевірено ${tracked.length} файлів git${process.argv.includes('--dist') ? ' і збірку' : ''}).`);
