/**
 * AI providers besides Gemini.
 *
 * llm.service.js builds every request in Gemini's shape
 * ({ systemInstruction, contents: [{ role, parts: [{text} | {inlineData}] }] }).
 * When LLM_PROVIDER is not "gemini", that request is converted here and
 * streamed through the chosen provider, so the whole app (chat, voice,
 * screenshots, knowledge bases, history) works the same with any of them.
 *
 *   gemini     native path in llm.service.js (GEMINI_API_KEY, GEMINI_MODEL)
 *   anthropic  Claude via the official SDK (ANTHROPIC_API_KEY, ANTHROPIC_MODEL)
 *   openai     any OpenAI-compatible API (OPENAI_BASE_URL, OPENAI_MODEL); each
 *              preset keeps its own key (OPENROUTER_API_KEY, GROQ_API_KEY...)
 */
const logger = require('../core/logger').createServiceLogger('PROVIDERS');
const AiEffort = require('../core/ai-effort');

const PROVIDERS = {
  gemini: 'Google Gemini',
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI-сумісний API'
};

const ANTHROPIC_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];
// Models with server-side refusal fallback (Haiku has none).
const ANTHROPIC_FALLBACK_MODELS = new Set([
  'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'
]);

// Effort level an Anthropic model accepted after rejecting a higher one (per run)
const ANTHROPIC_EFFORT_CAP = new Map();
// OpenAI-compatible models that rejected reasoning_effort (per run)
const OPENAI_NO_REASONING = new Set();

const GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash'];

// name -> { url, model, keyEnv (null = no key needed) }
const OPENAI_PRESETS = {
  'OpenAI': { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyEnv: 'OPENAI_API_KEY' },
  'OpenRouter': { url: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', keyEnv: 'OPENROUTER_API_KEY' },
  'DeepSeek': { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keyEnv: 'DEEPSEEK_API_KEY' },
  'Groq': { url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyEnv: 'GROQ_API_KEY' },
  'Ollama (локально)': { url: 'http://localhost:11434/v1', model: 'qwen2.5:7b', keyEnv: null },
  'LM Studio (локально)': { url: 'http://localhost:1234/v1', model: 'local-model', keyEnv: null }
};

const env = (name, fallback = '') => String(process.env[name] || fallback).trim();
const usage = require('../core/usage');
const RequestContext = require('../core/request-context');
const USAGE_HOSTS = /^https:\/\/(api\.openai\.com|openrouter\.ai|api\.deepseek\.com|api\.groq\.com)\//;

function activeProvider() {
  const p = env('LLM_PROVIDER', 'gemini').toLowerCase();
  return PROVIDERS[p] ? p : 'gemini';
}

function openaiBaseUrl() {
  return env('OPENAI_BASE_URL', OPENAI_PRESETS.OpenAI.url).replace(/\/+$/, '');
}

function openaiPresetName(url = openaiBaseUrl()) {
  const clean = String(url || '').replace(/\/+$/, '');
  return Object.keys(OPENAI_PRESETS).find((n) => OPENAI_PRESETS[n].url === clean) || null;
}

/** .env variable holding the key for a provider (and OpenAI-compatible service). */
function keyEnvFor(provider = activeProvider(), url = openaiBaseUrl()) {
  if (provider === 'gemini') return 'GEMINI_API_KEY';
  if (provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  const preset = openaiPresetName(url);
  if (preset) return OPENAI_PRESETS[preset].keyEnv; // null for local servers
  return 'OPENAI_API_KEY';
}

function modelEnvFor(provider = activeProvider()) {
  return { gemini: 'GEMINI_MODEL', anthropic: 'ANTHROPIC_MODEL', openai: 'OPENAI_MODEL' }[provider];
}

function activeModel(provider = activeProvider()) {
  if (provider === 'gemini') return env('GEMINI_MODEL', GEMINI_MODELS[0]);
  if (provider === 'anthropic') return env('ANTHROPIC_MODEL', 'claude-haiku-5-5');
  const preset = openaiPresetName();
  return env('OPENAI_MODEL', preset ? OPENAI_PRESETS[preset].model : 'gpt-4o-mini');
}

function hasKey(provider = activeProvider()) {
  const keyEnv = keyEnvFor(provider);
  return keyEnv === null || !!env(keyEnv);
}

/** Model suggestions for the quick-settings dropdown. */
/**
 * Models offered in quick settings. `favorites` — models starred in
 * KnOwly Settings for this provider; when there are any, only they are shown.
 */
function modelSuggestions(provider = activeProvider(), favorites = []) {
  const current = activeModel(provider);
  let list = [];
  if (favorites && favorites.length) list = [...favorites];
  else if (provider === 'gemini') list = [...GEMINI_MODELS];
  else if (provider === 'anthropic') list = [...ANTHROPIC_MODELS];
  else {
    const preset = openaiPresetName();
    if (preset) list = [OPENAI_PRESETS[preset].model];
  }
  if (current && !list.includes(current)) list.unshift(current);
  return list;
}

/** PROMPT_CACHE=false turns Claude prompt caching off (on by default). */
const PROMPT_CACHE = () => String(process.env.PROMPT_CACHE || 'true').toLowerCase() !== 'false';

// ---------- request conversion ----------

function systemText(geminiRequest) {
  const parts = (geminiRequest.systemInstruction && geminiRequest.systemInstruction.parts) || [];
  return parts.map((p) => p.text || '').filter(Boolean).join('\n\n');
}

/** Gemini contents -> [{ role: 'user'|'assistant', text, images: [{data, mimeType}] }] */
function toTurns(geminiRequest) {
  const turns = [];
  for (const c of geminiRequest.contents || []) {
    const role = c.role === 'model' ? 'assistant' : 'user';
    const text = (c.parts || []).map((p) => p.text || '').filter(Boolean).join('\n');
    const images = (c.parts || []).filter((p) => p.inlineData).map((p) => p.inlineData);
    if (!text && !images.length) continue;
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role) {
      prev.text = [prev.text, text].filter(Boolean).join('\n');
      prev.images.push(...images);
    } else {
      turns.push({ role, text, images });
    }
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();
  return turns;
}

// ---------- Anthropic ----------

let _anthropic = null;
let _anthropicKey = null;

function anthropicClient() {
  const key = env('ANTHROPIC_API_KEY');
  if (!key) throw new Error('Не задано ключ Anthropic (швидкі налаштування → ШІ → API-ключ)');
  if (!_anthropic || _anthropicKey !== key) {
    const Anthropic = require('@anthropic-ai/sdk');
    // Runs only in Electron's main (Node) process, never in a renderer, so the
    // key never reaches a web page. The SDK's browser check is a false positive:
    // speech.service.js polyfills global window/document/navigator for the
    // Azure Speech SDK.
    _anthropic = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
    _anthropicKey = key;
  }
  return _anthropic;
}

async function streamAnthropic(geminiRequest, onDelta, opts = {}) {
  const client = anthropicClient();
  const Anthropic = require('@anthropic-ai/sdk');
  const model = activeModel('anthropic');
  const messages = toTurns(geminiRequest).map((t) => {
    if (t.role === 'user' && t.images.length) {
      return {
        role: 'user',
        content: [
          ...t.images.map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType || 'image/png', data: img.data }
          })),
          { type: 'text', text: t.text || 'Що на зображенні?' }
        ]
      };
    }
    return { role: t.role, content: t.text };
  });

  const params = {
    model,
    max_tokens: opts.maxTokens || 16000,
    messages,
    // AI_EFFORT (core/ai-effort.js); "auto" and the short helper requests
    // stay on low: quick overlay answers (adaptive thinking is on by default).
    output_config: { effort: opts.maxTokens ? 'low' : AiEffort.anthropicEffort() }
  };
  // A model that rejected an effort level once gets the next lower one.
  const lowered = ANTHROPIC_EFFORT_CAP.get(model);
  if (lowered && params.output_config.effort !== 'low') params.output_config.effort = lowered;
  const system = systemText(geminiRequest);
  if (system) {
    // Prompt caching: the system prompt (rules + knowledge base) is the same
    // from request to request, so repeats are read from cache at ~10% of the
    // price. Too short prompts are simply not cached (no error, no extra cost).
    params.system = PROMPT_CACHE() && !opts.maxTokens
      ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }]
      : system;
  }
  // Also cache the conversation so far (the breakpoint moves with each turn).
  if (PROMPT_CACHE() && !opts.maxTokens && messages.length > 1) params.cache_control = { type: 'ephemeral' };

  const useFallback = ANTHROPIC_FALLBACK_MODELS.has(model);
  if (useFallback) {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }

  let full = '';
  try {
    const signal = RequestContext.signal();
    const reqOpts = signal ? { signal } : undefined;
    const thinkingBlocks = new Set();
    const open = () => {
      const stream = useFallback ? client.beta.messages.stream(params, reqOpts) : client.messages.stream(params, reqOpts);
      stream.on('streamEvent', (event) => {
        const type = event && event.content_block && event.content_block.type;
        if (event.type === 'content_block_start' && /thinking/.test(type || '')) { thinkingBlocks.add(event.index); markThinking('start'); }
        if (event.type === 'content_block_stop' && thinkingBlocks.has(event.index)) markThinking('end');
      });
      stream.on('text', (delta) => {
        full += delta;
        if (onDelta) onDelta(delta);
      });
      return stream;
    };
    let final;
    try {
      final = await open().finalMessage();
    } catch (error) {
      // 400 about the effort level (e.g. "max" on a model without it), before
      // any text: retry once a level lower and remember it for this model.
      const next = { max: 'high', high: 'medium', medium: 'low' }[params.output_config.effort];
      if (full || !next || !(error instanceof Anthropic.BadRequestError) || !/effort/i.test(error.message || '')) throw error;
      logger.info('Model rejects this effort level; retrying lower', { model, effort: params.output_config.effort, next });
      ANTHROPIC_EFFORT_CAP.set(model, next);
      params.output_config.effort = next;
      final = await open().finalMessage();
    }
    usage.recordAnthropic(final.model || model, final.usage);
    if (final.stop_reason === 'refusal') {
      const note = '\n\n_Модель відмовилась відповідати на це питання._';
      full += note;
      if (onDelta) onDelta(note);
    }
    return full;
  } catch (error) {
    const signal = RequestContext.signal();
    if (RequestContext.isAbort(error) || (signal && signal.aborted)) throw new RequestContext.AbortedError();
    if (error instanceof Anthropic.AuthenticationError) throw new Error('Anthropic: невірний API-ключ (401)');
    if (error instanceof Anthropic.NotFoundError) throw new Error(`Anthropic: модель «${model}» не знайдено (404)`);
    if (error instanceof Anthropic.RateLimitError) throw new Error('Anthropic: ліміт запитів (429), спробуйте пізніше');
    if (error instanceof Anthropic.APIConnectionError) throw new Error('Anthropic: немає з\'єднання з API');
    if (error instanceof Anthropic.APIError) throw new Error(`Anthropic: помилка API (${error.status}): ${error.message}`);
    throw error;
  }
}

// ---------- Stream stats (answer metrics) ----------
// Thinking time of the last stream, when the provider shows it: Anthropic
// thinking blocks, reasoning deltas of OpenAI-compatible services (DeepSeek,
// OpenRouter). answers.js takes it right after the answer.
let streamStats = {};
function resetStreamStats() { streamStats = {}; }
function takeStreamStats() { const s = streamStats; streamStats = {}; return s; }
function markThinking(phase) {
  const now = Date.now();
  if (phase === 'start' && !streamStats.thinkStart) streamStats.thinkStart = now;
  if (phase === 'end' && streamStats.thinkStart) streamStats.thinkingMs = now - streamStats.thinkStart;
}

// ---------- OpenAI-compatible ----------

async function streamOpenAI(geminiRequest, onDelta, opts = {}) {
  const url = `${openaiBaseUrl()}/chat/completions`;
  const keyEnv = keyEnvFor('openai');
  const key = keyEnv ? env(keyEnv) : '';
  if (keyEnv && !key) throw new Error(`Не задано ключ ${openaiPresetName() || 'API'} (швидкі налаштування → ШІ)`);

  const messages = [];
  const system = systemText(geminiRequest);
  if (system) messages.push({ role: 'system', content: system });
  for (const t of toTurns(geminiRequest)) {
    if (t.role === 'user' && t.images.length) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: t.text || 'Що на зображенні?' },
          ...t.images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType || 'image/png'};base64,${img.data}` }
          }))
        ]
      });
    } else {
      messages.push({ role: t.role, content: t.text });
    }
  }

  const signal = RequestContext.signal();
  const model = activeModel('openai');
  // AI_EFFORT → reasoning_effort for answers (never for the short helper requests)
  const effort = opts.maxTokens || OPENAI_NO_REASONING.has(model) ? null : AiEffort.openaiEffort();
  const send = (withEffort) => fetch(url, {
    ...(signal ? { signal } : {}),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {})
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      // Token usage in the last chunk (only services known to accept it)
      ...(USAGE_HOSTS.test(url) ? { stream_options: { include_usage: true } } : {}),
      ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      ...(withEffort ? { reasoning_effort: effort } : {})
    })
  });
  let res = await send(!!effort);
  if (!res.ok && effort && res.status === 400) {
    // Models without reasoning reject the field: once more without it.
    const body = await res.text().catch(() => '');
    if (/reasoning/i.test(body)) {
      logger.info('Model rejects reasoning_effort; retrying without it', { model });
      OPENAI_NO_REASONING.add(model);
      res = await send(false);
    } else {
      throw new Error(`Помилка API (400): ${body.slice(0, 200)}`);
    }
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401) throw new Error('Невірний API-ключ (401)');
    throw new Error(`Помилка API (${res.status}): ${body.slice(0, 200)}`);
  }

  // Server-sent events: "data: {...}\n\n", ends with "data: [DONE]"
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return full;
      try {
        const json = JSON.parse(data);
        if (json.usage) usage.recordOpenAI(openaiPresetName() || 'openai-compatible', json.model || activeModel('openai'), json.usage);
        const d = json.choices?.[0]?.delta || {};
        if (d.reasoning_content || d.reasoning) markThinking('start');
        const delta = d.content;
        if (delta && streamStats.thinkStart && !streamStats.thinkingMs) markThinking('end');
        if (delta) {
          full += delta;
          if (onDelta) onDelta(delta);
        }
      } catch (_) { /* keep-alive or partial line */ }
    }
  }
  return full;
}

/** Stream a Gemini-shaped request through the active non-Gemini provider. */
async function streamGeminiRequest(geminiRequest, onDelta, opts = {}) {
  const provider = activeProvider();
  logger.debug('Streaming via provider', { provider, model: activeModel(provider) });
  // Usage the provider never reports (Stop before the last chunk, services
  // without stream usage) is estimated from the request and the streamed text.
  usage.expect(provider === 'anthropic' ? 'anthropic' : (openaiPresetName() || 'openai-compatible'), activeModel(provider), geminiRequest);
  let streamed = '';
  const counted = (delta) => {
    streamed += delta || '';
    if (onDelta) onDelta(delta);
  };
  let text;
  try {
    text = provider === 'anthropic'
      ? await streamAnthropic(geminiRequest, counted, opts)
      : await streamOpenAI(geminiRequest, counted, opts);
    usage.settle(text);
  } catch (error) {
    const signal = RequestContext.signal();
    // Billed: a stopped request, or one that failed after streaming. A request
    // rejected up front (bad key, 404) costs nothing.
    if (streamed || RequestContext.isAbort(error) || (signal && signal.aborted)) usage.settle(streamed);
    if (RequestContext.isAbort(error) || (signal && signal.aborted)) throw new RequestContext.AbortedError();
    throw error;
  }
  if (!text) throw new Error('Порожня відповідь моделі');
  return text;
}

/** Short real request to check key + model. */
async function testActive() {
  const started = Date.now();
  const reply = await streamGeminiRequest({
    systemInstruction: { parts: [{ text: 'Відповідай одним словом.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Скажи «Привіт».' }] }]
  });
  return { success: true, response: reply.trim().slice(0, 80), latency: Date.now() - started, model: activeModel() };
}

module.exports = {
  resetStreamStats,
  takeStreamStats,
  PROVIDERS,
  OPENAI_PRESETS,
  ANTHROPIC_MODELS,
  GEMINI_MODELS,
  activeProvider,
  activeModel,
  openaiBaseUrl,
  openaiPresetName,
  keyEnvFor,
  modelEnvFor,
  hasKey,
  modelSuggestions,
  streamGeminiRequest,
  testActive,
  _toTurns: toTurns
};
