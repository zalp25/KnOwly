/**
 * API usage log for the «Витрати» page: tokens per model and seconds of
 * cloud speech, aggregated per day in usage.json next to .env.
 *
 * File shape:
 *   { version: 1,
 *     days:   { 'YYYY-MM-DD': { 'llm|anthropic|claude-sonnet-5-5': { n, in, out, cacheRead, cacheWrite },
 *                               'stt|soniox|stt-rt-v6': { n, sec } } },
 *     prices: { '<row key>': { in, out, cacheRead } | { hour } } }   // user overrides
 *
 * Both apps write it: KnOwly adds usage, KnOwly Settings edits prices. KnOwly
 * keeps only its pending increments in memory and merges them into the file
 * as it is on disk, so neither side overwrites the other.
 * Main process only; a no-op until configure() is called (KnOwly Settings
 * reuses the providers for key checks, which are not counted).
 */
const fs = require('fs');
const RequestContext = require('./request-context');

const KEEP_DAYS = 400;
let filePath = null;
let pending = {};
let timer = null;

function configure(path) { filePath = path || null; }

function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function read(path = filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (data && typeof data === 'object') {
      return { version: 1, days: data.days || {}, prices: data.prices || {} };
    }
  } catch (_) { /* missing or broken: start over */ }
  return { version: 1, days: {}, prices: {} };
}

function write(data, path = filePath) {
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, path);
}

function prune(data) {
  const days = Object.keys(data.days).sort();
  days.slice(0, Math.max(0, days.length - KEEP_DAYS)).forEach((d) => delete data.days[d]);
  return data;
}

/** Merge the pending increments into the file. */
function flushSync() {
  clearTimeout(timer);
  timer = null;
  if (!filePath || !Object.keys(pending).length) return;
  const add = pending;
  pending = {};
  try {
    const data = read();
    for (const [day, rows] of Object.entries(add)) {
      const target = data.days[day] || (data.days[day] = {});
      for (const [key, row] of Object.entries(rows)) {
        const t = target[key] || (target[key] = {});
        for (const [f, v] of Object.entries(row)) t[f] = (t[f] || 0) + v;
      }
    }
    write(prune(data));
  } catch (_) { /* usage is best effort */ }
}

function rowKey(kind, provider, model) {
  const clean = (s) => String(s || 'unknown').replace(/\|/g, '/').slice(0, 80);
  return `${kind}|${clean(provider).toLowerCase()}|${clean(model)}`;
}

/** The running answer (core/request-context.js) collects its own usage for the cost under it. */
function collect(key, fields) {
  const ctx = RequestContext.current();
  if (!ctx) return;
  (ctx.usage || (ctx.usage = [])).push({ key, fields: { ...fields } });
}

function add(kind, provider, model, fields) {
  const key = rowKey(kind, provider, model);
  collect(key, fields);
  if (!filePath) return;
  const day = dayKey();
  const rows = pending[day] || (pending[day] = {});
  const row = rows[key] || (rows[key] = {});
  row.n = (row.n || 0) + 1;
  for (const [f, v] of Object.entries(fields)) {
    const n = Math.max(0, Number(v) || 0);
    if (n) row[f] = (row[f] || 0) + n;
  }
  if (!timer) timer = setTimeout(flushSync, 3000);
}

/** Language-model tokens (input = not cached; output includes thinking). */
function recordTokens(provider, model, { input = 0, output = 0, cacheRead = 0, cacheWrite = 0, estimated = false } = {}) {
  const ctx = RequestContext.current();
  if (ctx) ctx.pendingUsage = null; // the provider reported it: no estimate needed
  if (!(input || output || cacheRead || cacheWrite)) return;
  add('llm', provider, model, { in: input, out: output, cacheRead, cacheWrite, ...(estimated ? { est: 1 } : {}) });
}

// ── Estimates: a stopped answer, or a service that reports no usage ───────

const IMAGE_TOKENS = 1500;
/** Rough tokens of text: ~3 characters per token for mixed Ukrainian / English / code. */
const textTokens = (text) => Math.ceil(String(text || '').length / 3);

/** Input tokens of a Gemini-shaped request (all providers get this shape). */
function estimateRequestTokens(request) {
  if (!request || typeof request !== 'object') return 0;
  let tokens = 0;
  const walk = (parts) => (Array.isArray(parts) ? parts : []).forEach((p) => {
    if (!p) return;
    if (typeof p.text === 'string') tokens += textTokens(p.text);
    if (p.inlineData || p.inline_data) tokens += IMAGE_TOKENS;
  });
  if (request.systemInstruction) walk(request.systemInstruction.parts);
  (request.contents || []).forEach((c) => walk(c && c.parts));
  return tokens;
}

/**
 * A streamed request starts: remember what it would cost if the provider
 * never reports usage (Stop closes the connection before the final usage
 * chunk). recordTokens() cancels it; settle() records the estimate.
 */
function expect(provider, model, request) {
  const ctx = RequestContext.current();
  if (ctx) ctx.pendingUsage = { provider, model, input: estimateRequestTokens(request) };
}

/** The stream ended (or was stopped) without usage: record the estimate from what was streamed. */
function settle(streamedText = '') {
  const ctx = RequestContext.current();
  const p = ctx && ctx.pendingUsage;
  if (!p) return;
  ctx.pendingUsage = null;
  recordTokens(p.provider, p.model, { input: p.input, output: textTokens(streamedText), estimated: true });
}

/**
 * Totals of one answer's usage rows (ctx.usage) in USD with the user's prices.
 * @returns {{ cost: number|null, input: number, output: number, cacheRead: number, estimated: boolean, free: boolean }}
 */
function summarize(rows, overrides) {
  const pricing = require('./pricing');
  const sum = { cost: 0, input: 0, output: 0, cacheRead: 0, estimated: false, free: true, unknown: false };
  for (const { key, fields } of rows || []) {
    sum.input += fields.in || 0;
    sum.output += fields.out || 0;
    sum.cacheRead += fields.cacheRead || 0;
    if (fields.est) sum.estimated = true;
    const cost = pricing.costOf(key, fields, overrides);
    if (cost == null) sum.unknown = true;
    else sum.cost += cost;
    if (cost == null || cost > 0) sum.free = false;
  }
  if (!rows || !rows.length) sum.free = false;
  if (sum.unknown && !sum.cost) sum.cost = null;
  return sum;
}

/** Spent today and this month in USD (priced rows only), including pending increments. */
function totals(now = new Date()) {
  const pricing = require('./pricing');
  const data = filePath ? read() : { days: {}, prices: {} };
  for (const [day, rows] of Object.entries(pending)) {
    const target = data.days[day] || (data.days[day] = {});
    for (const [key, row] of Object.entries(rows)) {
      const t = target[key] || (target[key] = {});
      for (const [f, v] of Object.entries(row)) t[f] = (t[f] || 0) + v;
    }
  }
  const today = dayKey(now);
  const month = today.slice(0, 7);
  let day = 0;
  let monthSum = 0;
  for (const [d, rows] of Object.entries(data.days)) {
    if (!d.startsWith(month)) continue;
    for (const [key, row] of Object.entries(rows)) {
      const cost = pricing.costOf(key, row, data.prices) || 0;
      monthSum += cost;
      if (d === today) day += cost;
    }
  }
  return { day, month: monthSum, today, monthKey: month };
}

/** User prices (usage.json "prices"), for summarize(). */
function prices() {
  return filePath ? read().prices : {};
}

/** Gemini usageMetadata (promptTokenCount includes the cached part). */
function recordGemini(model, meta) {
  if (!meta) return;
  const cached = meta.cachedContentTokenCount || 0;
  recordTokens('gemini', model, {
    input: Math.max(0, (meta.promptTokenCount || 0) - cached),
    output: (meta.candidatesTokenCount || 0) + (meta.thoughtsTokenCount || 0),
    cacheRead: cached
  });
}

/** Anthropic message usage (input_tokens excludes the cache). */
function recordAnthropic(model, usage) {
  if (!usage) return;
  recordTokens('anthropic', model, {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cacheRead: usage.cache_read_input_tokens,
    cacheWrite: usage.cache_creation_input_tokens
  });
}

/** OpenAI-compatible usage (prompt_tokens includes cached tokens). */
function recordOpenAI(provider, model, usage) {
  if (!usage) return;
  const cached = (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || usage.prompt_cache_hit_tokens || 0;
  recordTokens(provider, model, {
    input: Math.max(0, (usage.prompt_tokens || 0) - cached),
    output: usage.completion_tokens,
    cacheRead: cached
  });
}

/** Seconds of audio streamed to a cloud recognizer. */
function recordSpeech(provider, model, seconds) {
  if (seconds > 0.5) add('stt', provider, model, { sec: Math.round(seconds) });
}

/** Prices: set (object) or reset (null) the user's price for a row key. */
function setPrice(path, key, price) {
  const data = read(path);
  if (price) data.prices[key] = price; else delete data.prices[key];
  write(data, path);
  return data;
}

function clear(path) {
  const data = read(path);
  write({ version: 1, days: {}, prices: data.prices }, path);
}

module.exports = {
  configure, flushSync, read, setPrice, clear, dayKey, rowKey,
  recordTokens, recordGemini, recordAnthropic, recordOpenAI, recordSpeech,
  expect, settle, estimateRequestTokens, summarize, totals, prices
};
