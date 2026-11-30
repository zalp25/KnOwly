// services/ai-health.js: the free provider check behind the red AI chip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkAi } = require('../src/services/ai-health');

const json = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
function withEnv(env, fn) {
  const keys = ['LLM_PROVIDER', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  keys.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  return Promise.resolve(fn()).finally(() => keys.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }));
}

test('no key: error without any request', () => withEnv({ LLM_PROVIDER: 'gemini' }, async () => {
  let called = false;
  const r = await checkAi({ fetch: async () => { called = true; } });
  assert.equal(r.state, 'error');
  assert.equal(r.reason, 'key');
  assert.equal(called, false);
}));

test('Gemini: wrong key (400), ok, model missing', () => withEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-3.5-flash' }, async () => {
  assert.equal((await checkAi({ fetch: json(400, {}) })).reason, 'key');
  assert.equal((await checkAi({ fetch: json(200, { models: [{ name: 'models/gemini-3.5-flash' }] }) })).state, 'ok');
  const missing = await checkAi({ fetch: json(200, { models: [{ name: 'models/gemini-2.5-pro' }] }) });
  assert.equal(missing.state, 'warn');
  assert.equal(missing.reason, 'model');
}));

test('offline: network errors are reported as no connection', () => withEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'k' }, async () => {
  const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  const r = await checkAi({ fetch: async () => { throw err; } });
  assert.equal(r.reason, 'offline');
  assert.equal(r.state, 'error');
}));

test('OpenAI-compatible: 401 is a key problem; a server without /models is fine', () => withEnv({ LLM_PROVIDER: 'openai', OPENAI_BASE_URL: 'http://127.0.0.1:9/v1', OPENAI_MODEL: 'm', OPENAI_API_KEY: 'k' }, async () => {
  assert.equal((await checkAi({ fetch: json(401, {}) })).reason, 'key');
  assert.equal((await checkAi({ fetch: json(404, {}) })).state, 'ok');
  assert.equal((await checkAi({ fetch: json(200, { data: [{ id: 'm' }] }) })).state, 'ok');
}));

test('Anthropic: rejected key through the SDK error classes', () => withEnv({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k', ANTHROPIC_MODEL: 'claude-haiku-5-5' }, async () => {
  class APIError extends Error {}
  class AuthenticationError extends APIError { constructor() { super('401'); this.status = 401; } }
  class PermissionDeniedError extends APIError {}
  class APIConnectionError extends APIError {}
  function Fake() { this.models = { list: () => ({ [Symbol.asyncIterator]: async function* () { throw new AuthenticationError(); } }) }; }
  Object.assign(Fake, { APIError, AuthenticationError, PermissionDeniedError, APIConnectionError });
  assert.equal((await checkAi({ Anthropic: Fake })).reason, 'key');
  function Ok() { this.models = { list: () => ({ [Symbol.asyncIterator]: async function* () { yield { id: 'claude-haiku-5-5' }; } }) }; }
  Object.assign(Ok, { APIError, AuthenticationError, PermissionDeniedError, APIConnectionError });
  assert.equal((await checkAi({ Anthropic: Ok })).state, 'ok');
}));
