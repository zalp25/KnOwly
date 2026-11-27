/**
 * Streaming speech-to-text providers: registry, settings from .env, factory.
 * Provider modules (and their SDK / `ws`) load only when a stream is created.
 *
 * Shared settings (.env):
 *   SPEECH_LANGUAGES  languages spoken, most frequent first (default "en,uk,ru"):
 *                     used as hints / auto-detect candidates for code-switching
 *   SPEECH_VOCAB      extra terms, comma separated, on top of language.js TECH_TERMS
 *   SPEECH_VOCAB_FROM_NOTES  terms of the active knowledge base (default on),
 *                     set by the main process via setNoteTerms()
 *
 * Term order matters: providers keep only the first N (ElevenLabs 50, Soniox
 * 300, Azure 500, Speechmatics 1000), so the user's terms come first, then
 * the notes, then the generic TECH_TERMS.
 */
const { TECH_TERMS } = require('../../core/language');
const { CATALOG } = require('./catalog');

const STREAMS = {
  soniox: () => require('./soniox').SonioxStream,
  elevenlabs: () => require('./elevenlabs').ElevenLabsStream,
  speechmatics: () => require('./speechmatics').SpeechmaticsStream
};

const PROVIDERS = {
  azure: {
    label: 'Azure',
    load: () => require('./azure').AzureStream,
    keyEnv: 'AZURE_SPEECH_KEY',
    settings: (env) => ({ key: env.AZURE_SPEECH_KEY, region: env.AZURE_SPEECH_REGION }),
    hasCredentials: (env) => !!(clean(env.AZURE_SPEECH_KEY) && clean(env.AZURE_SPEECH_REGION))
  }
};

// Cloud providers described in catalog.js: key + model (+ extra) from .env.
for (const [id, c] of Object.entries(CATALOG)) {
  if (!STREAMS[id]) continue;
  PROVIDERS[id] = {
    label: c.label,
    load: STREAMS[id],
    keyEnv: c.keyEnv,
    settings: (env) => ({
      key: clean(env[c.keyEnv]),
      model: clean(env[c.modelEnv]) || c.defaultModel,
      ...Object.fromEntries((c.extraEnv || []).map((e) => [e.setting, clean(env[e.env]) || e.default]))
    }),
    hasCredentials: (env) => !!clean(env[c.keyEnv])
  };
}

let noteTerms = [];

/** Terms of the active knowledge base (core/knowledge-terms.js); [] clears them. Returns true when they changed. */
function setNoteTerms(terms) {
  const next = Array.isArray(terms) ? terms.filter(Boolean) : [];
  const changed = next.join('\n') !== noteTerms.join('\n');
  noteTerms = next;
  return changed;
}

function getNoteTerms() {
  return noteTerms;
}

function clean(value) {
  return String(value || '').trim();
}

function list(value, fallback) {
  const items = clean(value).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  return items.length ? items : fallback;
}

function isStreamingProvider(provider) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
}

function hasCredentials(provider, env = process.env) {
  const p = PROVIDERS[provider];
  return !!p && p.hasCredentials(env);
}

function label(provider) {
  return (PROVIDERS[provider] && PROVIDERS[provider].label) || provider;
}

/** Languages (ISO 639-1, primary first) and vocabulary shared by all providers. */
function commonSettings(env = process.env) {
  const languages = list(env.SPEECH_LANGUAGES, ['en', 'uk', 'ru']).map((l) => l.toLowerCase().slice(0, 5));
  const extra = list(env.SPEECH_VOCAB, []);
  const fromNotes = require('../../core/knowledge-terms').enabled(env) ? noteTerms : [];
  const seen = new Set();
  const terms = [...extra, ...fromNotes, ...TECH_TERMS].filter((term) => {
    const key = term.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { languages, terms };
}

function settingsFor(provider, env = process.env) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown speech provider: ${provider}`);
  return { ...commonSettings(env), ...p.settings(env) };
}

/** A new stream for one audio source of one recording session. */
function createStream(provider, { source, logger, env = process.env }) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown speech provider: ${provider}`);
  const Stream = p.load();
  return new Stream({ source, logger, settings: settingsFor(provider, env) });
}

module.exports = {
  PROVIDERS, isStreamingProvider, hasCredentials, label, commonSettings, settingsFor, createStream,
  setNoteTerms, getNoteTerms
};
