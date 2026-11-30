const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrate, migrateSafely, LATEST, MIGRATIONS } = require('../src/core/migrations');

function setup({ env, settings } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowly-migrate-'));
  const envPath = path.join(dir, '.env');
  const settingsPath = path.join(dir, 'knowly-settings.json');
  if (env != null) fs.writeFileSync(envPath, env);
  if (settings != null) fs.writeFileSync(settingsPath, JSON.stringify(settings));
  const read = () => ({
    env: fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : null,
    settings: JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  });
  return { dir, envPath, settingsPath, read };
}

test('migrations are numbered 1, 2, 3… in order', () => {
  MIGRATIONS.forEach((m, i) => assert.equal(m.version, i + 1));
  assert.equal(LATEST, MIGRATIONS.length);
});

test('v1: legacy accent and Whisper language are written in their current form', () => {
  const s = setup({
    env: 'GEMINI_API_KEY=secret\nWHISPER_LANGUAGE=ua\nOTHER=1',
    settings: { accent: 'amber', activeSkill: 'DSA' }
  });
  const result = migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  assert.deepEqual(result, { from: 0, to: LATEST, prefs: ['accent'], env: ['WHISPER_LANGUAGE'] });
  const after = s.read();
  assert.equal(after.settings.accent, 'orange');
  assert.equal(after.settings.activeSkill, 'DSA', 'other preferences are kept');
  assert.equal(after.settings.settingsVersion, LATEST);
  assert.match(after.env, /^WHISPER_LANGUAGE=uk$/m);
  assert.match(after.env, /^GEMINI_API_KEY=secret$/m, 'other keys are kept');
  assert.equal(fs.readFileSync(`${s.envPath}.bak-v0`, 'utf8'), 'GEMINI_API_KEY=secret\nWHISPER_LANGUAGE=ua\nOTHER=1');
});

test('v2: the settings (gear) button comes back on the bar; the rest of the layout is kept', () => {
  const s = setup({ settings: { barLayout: { order: ['mic', 'settings', 'chat'], hidden: ['chat', 'settings'] } } });
  const result = migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  assert.deepEqual(result.prefs, ['barLayout']);
  assert.deepEqual(s.read().settings.barLayout, { order: ['mic', 'settings', 'chat'], hidden: ['chat'] });
  const none = setup({ settings: { barLayout: { order: [], hidden: ['chat'] } } });
  assert.deepEqual(migrate({ envPath: none.envPath, settingsPath: none.settingsPath }).prefs, []);
});

test('nothing to change: only the version is recorded, .env is not touched', () => {
  const s = setup({ env: 'WHISPER_LANGUAGE=uk', settings: { accent: 'blue' } });
  const before = fs.statSync(s.envPath).mtimeMs;
  const result = migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  assert.deepEqual(result.env, []);
  assert.deepEqual(result.prefs, []);
  assert.equal(s.read().settings.settingsVersion, LATEST);
  assert.equal(fs.statSync(s.envPath).mtimeMs, before);
  assert.ok(!fs.existsSync(`${s.envPath}.bak-v0`));
});

test('runs once: a second start changes nothing', () => {
  const s = setup({ env: 'WHISPER_LANGUAGE=detect', settings: {} });
  migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  const second = migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  assert.deepEqual(second, { from: LATEST, to: LATEST, prefs: [], env: [] });
  assert.match(s.read().env, /^WHISPER_LANGUAGE=auto$/m);
});

test('fresh install: no files yet', () => {
  const s = setup();
  const result = migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  assert.equal(result.to, LATEST);
  assert.equal(s.read().settings.settingsVersion, LATEST);
  assert.equal(s.read().env, null, 'no .env is created');
});

test('a newer settingsVersion (downgrade) is left alone', () => {
  const s = setup({ env: 'WHISPER_LANGUAGE=ua', settings: { settingsVersion: LATEST + 5, accent: 'amber' } });
  const result = migrate({ envPath: s.envPath, settingsPath: s.settingsPath });
  assert.equal(result.to, LATEST + 5);
  assert.equal(s.read().settings.accent, 'amber');
  assert.match(s.read().env, /WHISPER_LANGUAGE=ua/);
});

test('later migrations see the result of earlier ones; only newer ones run', () => {
  const s = setup({ env: 'A=1', settings: { settingsVersion: 1, n: 0 } });
  const fake = [
    { version: 1, prefs: () => ({ n: 100 }) },
    { version: 2, prefs: (p) => ({ n: p.n + 1 }), env: (e) => ({ A: String(Number(e.A) + 1) }) },
    { version: 3, prefs: (p) => ({ n: p.n * 10 }), env: (e) => ({ A: String(Number(e.A) * 10) }) }
  ];
  const result = migrate({ envPath: s.envPath, settingsPath: s.settingsPath, migrations: fake });
  assert.equal(result.to, 3);
  assert.equal(s.read().settings.n, 10, 'v1 skipped, v2 then v3');
  assert.match(s.read().env, /^A=20$/m);
  assert.ok(fs.existsSync(`${s.envPath}.bak-v1`));
});

test('migrateSafely never throws', () => {
  const s = setup({ settings: {} });
  const broken = [{ version: 1, prefs: () => { throw new Error('boom'); } }];
  const result = migrateSafely({ envPath: s.envPath, settingsPath: s.settingsPath, migrations: broken });
  assert.equal(result.error, 'boom');
});
