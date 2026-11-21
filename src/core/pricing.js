/**
 * Default API prices for the «Витрати» page (KnOwly Settings). USD per 1M
 * tokens for language models, USD per hour of audio for cloud speech.
 * The user can override any row; overrides live in usage.json (see usage.js).
 *
 * Sources (checked 2026-11-21): Anthropic model table (Claude), Google AI
 * Studio pricing page (Gemini, paid tier), the speech catalog (stt/catalog.js).
 * Rows marked `estimate` are not on the provider's price page; they are a
 * best guess and shown as «орієнтовно».
 */

// Language models: matched by exact id first, then by the longest prefix.
const LLM_PRICES = {
  // Anthropic (cache read listed; cache write = 1.25 × input)
  'claude-fable-5-2': { in: 8, out: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { in: 10, out: 50, cacheRead: 1 },
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2 },
  'claude-opus-5': { in: 5, out: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { in: 2, out: 10, cacheRead: 0.2 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01 },
  'claude-haiku-4-5': { in: 1, out: 5, cacheRead: 0.1 },
  // Google Gemini (output includes thinking)
  'gemini-3.5-flash-lite': { in: 0.3, out: 2.5, cacheRead: 0.03 },
  'gemini-3.1-flash-lite': { in: 0.25, out: 1.5, cacheRead: 0.025 },
  'gemini-3.5-flash': { in: 0.75, out: 3.75, cacheRead: 0.075, estimate: true },
  'gemini-3.6-flash': { in: 0.75, out: 3.75, cacheRead: 0.075 },
  'gemini-3.8-flash': { in: 0.75, out: 3.75, cacheRead: 0.075 },
  'gemini-3.1-pro': { in: 2, out: 12, cacheRead: 0.2 },
  'gemini-3-flash': { in: 0.5, out: 3, cacheRead: 0.05 },
  'gemini-2.5-flash-lite': { in: 0.1, out: 0.4, cacheRead: 0.01 },
  'gemini-2.5-flash': { in: 0.3, out: 2.5, cacheRead: 0.03 },
  'gemini-2.5-pro': { in: 1.25, out: 10, cacheRead: 0.125 },
  // OpenAI-compatible defaults of the presets (rates change often)
  'gpt-4o-mini': { in: 0.15, out: 0.6, cacheRead: 0.075, estimate: true },
  'openai/gpt-4o-mini': { in: 0.15, out: 0.6, cacheRead: 0.075, estimate: true },
  'deepseek-chat': { in: 0.27, out: 1.1, cacheRead: 0.07, estimate: true },
  'llama-3.3-70b-versatile': { in: 0.59, out: 0.79, estimate: true }
};

// Local servers cost nothing.
const FREE_PROVIDERS = new Set(['whisper', 'ollama', 'lm studio', 'local']);

// Cloud speech, USD per hour of streamed audio.
const STT_PRICES = {
  soniox: { hour: 0.12 },
  elevenlabs: { hour: 0.22 },
  'speechmatics|enhanced': { hour: 0.8 },
  'speechmatics|standard': { hour: 0.45 },
  'speechmatics|melia-1': { hour: 0.4 },
  speechmatics: { hour: 0.8 },
  azure: { hour: 1, estimate: true }
};

const isFree = (provider) => FREE_PROVIDERS.has(String(provider || '').toLowerCase().replace(/\s*\(.*\)$/, ''));

/** Default price for a usage row key 'kind|provider|model', or null when unknown. */
function defaultPrice(key) {
  const [kind, provider, model = ''] = String(key).split('|');
  if (isFree(provider)) return kind === 'stt' ? { hour: 0 } : { in: 0, out: 0, cacheRead: 0 };
  if (kind === 'stt') return STT_PRICES[`${provider}|${model}`] || STT_PRICES[provider] || null;
  const id = model.toLowerCase();
  if (LLM_PRICES[id]) return LLM_PRICES[id];
  const prefix = Object.keys(LLM_PRICES).filter((p) => id.startsWith(p)).sort((a, b) => b.length - a.length)[0];
  return prefix ? LLM_PRICES[prefix] : null;
}

/** Price with the user's override (usage.json "prices") on top. */
function priceFor(key, overrides = {}) {
  const custom = overrides && overrides[key];
  if (custom) return { ...custom, custom: true };
  return defaultPrice(key);
}

/** USD for one aggregated row ({ in, out, cacheRead, cacheWrite, sec }), or null without a price. */
function costOf(key, row, overrides) {
  const price = priceFor(key, overrides);
  if (!price) return null;
  if (String(key).startsWith('stt|')) return ((row.sec || 0) / 3600) * (price.hour || 0);
  const perTok = (v) => (Number(v) || 0) / 1e6;
  const cacheRead = price.cacheRead != null ? price.cacheRead : (price.in || 0) * 0.1;
  const cacheWrite = price.cacheWrite != null ? price.cacheWrite : (price.in || 0) * 1.25;
  return perTok(row.in) * (price.in || 0) + perTok(row.out) * (price.out || 0) +
    perTok(row.cacheRead) * cacheRead + perTok(row.cacheWrite) * cacheWrite;
}

module.exports = { defaultPrice, priceFor, costOf, LLM_PRICES, STT_PRICES };
