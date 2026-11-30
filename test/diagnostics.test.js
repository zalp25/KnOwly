// core/diagnostics.js: the report never carries a key.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, redact } = require('../src/core/diagnostics');

const KEY = 'AIzaSyD-very-secret-key-1234567890abcd';
const facts = {
  version: '0.5.0', packaged: true,
  versions: { electron: '45.5.0', chrome: '142', node: '22' },
  os: { release: '10.0.26200', arch: 'x64', locale: 'uk' },
  env: { GEMINI_API_KEY: KEY, ANTHROPIC_API_KEY: '', LLM_PROVIDER: 'gemini', AI_EFFORT: 'high' },
  prefs: { settingsVersion: 2, ghostMode: true },
  ai: { provider: 'gemini', model: 'gemini-3.5-flash' },
  speech: { provider: 'soniox', model: 'stt-rt' },
  knowledge: [{ id: 'A', size: 2048 }, { id: 'B', size: 1024 }],
  usage: { day: 0.0123, month: 0.5 },
  paths: { config: 'C:\Users\me\AppData\Roaming\Knowly', knowledge: 'C:\Users\me\AppData\Roaming\Knowly\knowledge', logs: 'C:\Users\me\.KnOwly\logs' },
  logs: [`2026-12-01 ERROR [LLM] request failed key=${KEY}`, '2026-12-01 INFO started token sk-abcdefghijklmnopqrstuvwxyz'],
  home: 'C:\Users\me'
};

test('keys are only "set" / "not set"; values never appear', () => {
  const text = buildReport(facts);
  assert.ok(!text.includes(KEY), 'the key value is not in the report');
  assert.ok(!text.includes('sk-abcdefghijklmnopqrstuvwxyz'));
  assert.match(text, /GEMINI_API_KEY=задано/);
  assert.match(text, /ANTHROPIC_API_KEY=немає/);
  assert.match(text, /\[ключ\]/);
});

test('facts are listed and the home folder is hidden', () => {
  const text = buildReport(facts);
  assert.match(text, /Версія: 0\.5\.0/);
  assert.match(text, /gemini · gemini-3\.5-flash/);
  assert.match(text, /Рівень роздумів: high/);
  assert.match(text, /Бази знань: 2 \(3 КБ\)/);
  assert.ok(!text.includes('C:\Users\me'), 'home folder replaced');
  assert.match(text, /~\AppData\Roaming\Knowly/);
});

test('redact(): long token-like strings are cut, normal text stays', () => {
  assert.equal(redact('ok AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345 done'), 'ok […] done');
  assert.equal(redact('Помилка 401 від Gemini'), 'Помилка 401 від Gemini');
});
