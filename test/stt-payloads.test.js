// What each cloud recognizer receives at the start of a stream: model,
// languages and the vocabulary (user terms → note terms → TECH_TERMS).
const test = require('node:test');
const assert = require('node:assert/strict');
const stt = require('../src/services/stt');
const { TECH_TERMS } = require('../src/core/language');
const { SpeechmaticsStream } = require('../src/services/stt/speechmatics');
const { SonioxStream } = require('../src/services/stt/soniox');
const { buildUrl } = require('../src/services/stt/elevenlabs');

const logger = { info() {}, warn() {}, error() {}, debug() {} };

/** The first message a stream sends when its socket opens. */
function openMessage(Stream, settings) {
  const stream = new Stream({ source: 'mic', logger, settings });
  const sent = [];
  stream._send = (data) => { sent.push(JSON.parse(data)); return true; };
  stream._markReady = () => {};
  stream._onOpen();
  return sent[0];
}

test.afterEach(() => stt.setNoteTerms([]));

test('vocabulary order: SPEECH_VOCAB, then note terms, then TECH_TERMS, deduplicated', () => {
  assert.equal(stt.setNoteTerms(['PostgreSQL', 'Первинний ключ', 'sql']), true);
  assert.equal(stt.setNoteTerms(['PostgreSQL', 'Первинний ключ', 'sql']), false, 'same terms: not a change');
  const { terms, languages } = stt.commonSettings({ SPEECH_VOCAB: 'LeetCode, PostgreSQL', SPEECH_LANGUAGES: 'uk,en' });
  assert.deepEqual(terms.slice(0, 3), ['LeetCode', 'PostgreSQL', 'Первинний ключ']);
  assert.equal(terms.filter((t) => t.toLowerCase() === 'sql').length, 1);
  assert.equal(terms.filter((t) => t === 'PostgreSQL').length, 1);
  assert.deepEqual(languages, ['uk', 'en']);
  assert.ok(terms.includes(TECH_TERMS[0]));
});

test('SPEECH_VOCAB_FROM_NOTES=false leaves the notes out', () => {
  stt.setNoteTerms(['Первинний ключ']);
  const { terms } = stt.commonSettings({ SPEECH_VOCAB_FROM_NOTES: 'false' });
  assert.ok(!terms.includes('Первинний ключ'));
  assert.equal(terms[0], TECH_TERMS[0]);
});

test('Speechmatics Enhanced: one language, vocabulary with sounds-like, latency settings', () => {
  stt.setNoteTerms(['Первинний ключ']);
  const settings = stt.settingsFor('speechmatics', { SPEECHMATICS_API_KEY: 'k', SPEECH_LANGUAGES: 'uk,en' });
  const msg = openMessage(SpeechmaticsStream, { ...settings, model: 'enhanced' });
  const cfg = msg.transcription_config;
  assert.equal(msg.message, 'StartRecognition');
  assert.equal(cfg.language, 'uk');
  assert.equal(cfg.max_delay, 1.0);
  assert.equal(cfg.additional_vocab[0].content, 'Первинний ключ');
  const sql = cfg.additional_vocab.find((v) => v.content === 'SQL');
  assert.ok(sql && sql.sounds_like.length > 0);
  assert.ok(sql.sounds_like.every((s) => !/[эыъё]/.test(s)), 'Ukrainian model gets no Russian-only spellings');
  assert.ok(cfg.additional_vocab.length <= 1000);
});

test('Speechmatics Melia / Oak: language "multi", no vocabulary or max_delay (the API rejects them)', () => {
  const settings = stt.settingsFor('speechmatics', { SPEECHMATICS_API_KEY: 'k', SPEECH_LANGUAGES: 'uk,en' });
  for (const model of ['melia-1', 'oak-1']) {
    const cfg = openMessage(SpeechmaticsStream, { ...settings, model }).transcription_config;
    assert.equal(cfg.language, 'multi');
    assert.deepEqual(cfg.language_hints, ['uk', 'en']);
    assert.equal(cfg.additional_vocab, undefined);
    assert.equal(cfg.max_delay, undefined);
    assert.equal(cfg.conversation_config, undefined);
  }
});

test('Soniox: hints, language identification, at most 300 context terms', () => {
  stt.setNoteTerms(Array.from({ length: 400 }, (_, i) => `term${i}`));
  const settings = stt.settingsFor('soniox', { SONIOX_API_KEY: 'k' });
  const cfg = openMessage(SonioxStream, settings);
  assert.equal(cfg.enable_language_identification, true);
  assert.deepEqual(cfg.language_hints, ['en', 'uk', 'ru']);
  assert.equal(cfg.context.terms.length, 300);
  assert.equal(cfg.context.terms[0], 'term0');
  assert.equal(cfg.client_reference_id, 'knowly-mic');
});

test('ElevenLabs: up to 50 keyterms of at most 20 characters, or none when switched off', () => {
  stt.setNoteTerms(['Реляційні бази даних', 'Дуже довгий термін з конспекту', 'B-дерево']);
  const settings = stt.settingsFor('elevenlabs', { ELEVENLABS_API_KEY: 'k' });
  const url = new URL(buildUrl(settings));
  const keyterms = url.searchParams.getAll('keyterms');
  assert.ok(keyterms.length <= 50);
  assert.ok(keyterms.every((t) => t.length <= 20));
  assert.equal(keyterms[0], 'Реляційні бази даних');
  assert.ok(!keyterms.includes('Дуже довгий термін з конспекту'));
  assert.equal(new URL(buildUrl({ ...settings, keyterms: 'off' })).searchParams.getAll('keyterms').length, 0);
});

test('settingsFor rejects unknown providers', () => {
  assert.throws(() => stt.settingsFor('nope', {}), /Unknown speech provider/);
});
