// core/errors.js: provider errors → what happened, what to do, which page fixes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { explain, message } = require('../src/core/errors');

const cases = [
  ['Anthropic: невірний API-ключ (401)', 'key', 'connections'],
  ['Невірний API-ключ (401)', 'key', 'connections'],
  ['[400 Bad Request] API key not valid. Please pass a valid API key. API_KEY_INVALID', 'key', 'connections'],
  ['Не задано ключ Anthropic (швидкі налаштування → ШІ → API-ключ)', 'key', 'connections'],
  ['Помилка API (402): {"error":"Insufficient credits"}', 'billing', 'model'],
  ['Anthropic: ліміт запитів (429), спробуйте пізніше', 'rate', 'model'],
  ['[429 Too Many Requests] RESOURCE_EXHAUSTED', 'rate', 'model'],
  ['Anthropic: модель «claude-x» не знайдено (404)', 'model', 'model'],
  ['fetch failed', 'offline', null],
  ["Anthropic: немає з'єднання з API", 'offline', null],
  ['Помилка API (503): upstream', 'server', null],
  ['something odd', 'unknown', null]
];

for (const [raw, kind, page] of cases) {
  test(`${kind}: ${raw.slice(0, 50)}`, () => {
    const info = explain(new Error(raw));
    assert.equal(info.kind, kind);
    assert.equal(info.page, page);
    assert.equal(info.detail, raw, 'the original text is kept for the details');
  });
}

test('message(): one readable line', () => {
  assert.equal(message(explain('fetch failed')), "Немає з'єднання з сервісом ШІ. Перевірте інтернет. Для локального сервера (Ollama, LM Studio) — чи він запущений.");
  assert.equal(message(explain('odd')), 'odd');
});
