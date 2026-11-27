const test = require('node:test');
const assert = require('node:assert/strict');
const pricing = require('../src/core/pricing');

test('exact and prefix model prices', () => {
  assert.deepEqual(pricing.defaultPrice('llm|anthropic|claude-sonnet-5-5'), pricing.LLM_PRICES['claude-sonnet-5-5']);
  // a dated / suffixed id falls back to the longest matching prefix
  assert.deepEqual(pricing.defaultPrice('llm|gemini|gemini-2.5-flash-lite-preview'), pricing.LLM_PRICES['gemini-2.5-flash-lite']);
  assert.equal(pricing.defaultPrice('llm|openai-compatible|totally-unknown-model'), null);
});

test('local providers are free', () => {
  assert.deepEqual(pricing.defaultPrice('llm|ollama|llama3'), { in: 0, out: 0, cacheRead: 0 });
  assert.deepEqual(pricing.defaultPrice('llm|LM Studio (local)|qwen'), { in: 0, out: 0, cacheRead: 0 });
  assert.deepEqual(pricing.defaultPrice('stt|whisper|turbo'), { hour: 0 });
});

test('speech prices per provider and model', () => {
  assert.deepEqual(pricing.defaultPrice('stt|speechmatics|standard'), pricing.STT_PRICES['speechmatics|standard']);
  assert.deepEqual(pricing.defaultPrice('stt|speechmatics|something-new'), pricing.STT_PRICES.speechmatics);
  assert.deepEqual(pricing.defaultPrice('stt|soniox|stt-rt-v6'), pricing.STT_PRICES.soniox);
});

test('user overrides win and are marked', () => {
  const key = 'llm|anthropic|claude-haiku-5-5';
  const price = pricing.priceFor(key, { [key]: { in: 1, out: 2 } });
  assert.deepEqual(price, { in: 1, out: 2, custom: true });
  assert.deepEqual(pricing.priceFor(key, {}), pricing.LLM_PRICES['claude-haiku-5-5']);
});

test('costOf: tokens, cache defaults and speech hours', () => {
  const key = 'llm|x|m';
  const overrides = { [key]: { in: 2, out: 10 } };
  // 1M input at $2 + 0.5M output at $10 + 1M cache read at 10% of input + 1M cache write at 125% of input
  const cost = pricing.costOf(key, { in: 1e6, out: 5e5, cacheRead: 1e6, cacheWrite: 1e6 }, overrides);
  assert.ok(Math.abs(cost - (2 + 5 + 0.2 + 2.5)) < 1e-9);
  assert.ok(Math.abs(pricing.costOf('stt|soniox|v', { sec: 1800 }, {}) - pricing.STT_PRICES.soniox.hour / 2) < 1e-9);
  assert.equal(pricing.costOf('llm|x|unknown-model', { in: 100 }, {}), null);
});
