// Characterization of src/services/speech.service.js: settings getters, VAD
// numbers, Whisper prompt, the hallucination filter and the WAV header,
// recorded in a JSON snapshot before the service is split into modules.
// Re-record only when behaviour is meant to change:
//   UPDATE_SNAPSHOTS=1 npm test speech
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ENV_KEYS = /^(SPEECH_|WHISPER_|AZURE_SPEECH_|SONIOX_|ELEVENLABS_|SPEECHMATICS_|SYSTEM_AUDIO_|CAPTURE_SYSTEM_AUDIO)/;
for (const k of Object.keys(process.env)) if (ENV_KEYS.test(k)) delete process.env[k];

const speech = require('../src/services/speech.service');
const stt = require('../src/services/stt');

const SNAPSHOT = path.join(__dirname, 'fixtures', 'speech-characterization.json');

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally {
    for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

function asPlatform(platform, fn) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', original); }
}

const safe = (fn) => { try { const v = fn(); return v === undefined ? '<undefined>' : v; } catch (e) { return { error: e.message }; } };

function getters() {
  return {
    provider: safe(() => speech._getConfiguredProvider()),
    whisperModel: safe(() => speech._getWhisperModel()),
    whisperLanguage: safe(() => speech._getWhisperLanguage()),
    whisperDevice: safe(() => speech._getWhisperDevice()),
    captureMode: safe(() => speech._getWhisperCaptureMode()),
    manual: safe(() => speech._isManualCaptureMode()),
    manualMaxMs: safe(() => speech._getManualCaptureMaxMs()),
    segmentMs: safe(() => speech._getWhisperSegmentMs()),
    vadEnabled: safe(() => speech._isVadEnabled()),
    silenceHangoverMs: safe(() => speech._getSilenceHangoverMs()),
    minUtteranceMs: safe(() => speech._getMinUtteranceMs()),
    maxUtteranceMs: safe(() => speech._getMaxUtteranceMs()),
    preRollMs: safe(() => speech._getPreRollMs()),
    energyFloor: safe(() => speech._getVadEnergyFloor()),
    listenModeWin: asPlatform('win32', () => safe(() => speech.getListenMode())),
    listenModeLinux: asPlatform('linux', () => safe(() => speech.getListenMode())),
    startedPayloadWin: asPlatform('win32', () => safe(() => speech._recordingStartedPayload())),
    systemAudioApp: safe(() => speech.getSystemAudioApp()),
    initialPrompt: safe(() => speech._getWhisperInitialPrompt())
  };
}

function pcm(samples) {
  const buf = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => buf.writeInt16LE(Math.round(s * 32767), i * 2));
  return buf;
}

function collect() {
  const out = {};
  stt.setNoteTerms([]);
  out.defaults = getters();
  out.custom = withEnv({
    SPEECH_PROVIDER: 'soniox', WHISPER_MODEL: 'small', WHISPER_LANGUAGE: 'ua', WHISPER_DEVICE: 'CPU',
    WHISPER_CAPTURE_MODE: 'manual', WHISPER_MANUAL_MAX_MS: '1000', WHISPER_SEGMENT_MS: '500',
    WHISPER_VAD_ENABLED: 'false', WHISPER_SILENCE_HANGOVER_MS: '50', WHISPER_MIN_UTTERANCE_MS: '900',
    WHISPER_MAX_UTTERANCE_MS: '100000', WHISPER_PRE_ROLL_MS: '-5', WHISPER_VAD_ENERGY_FLOOR: '0.02',
    SYSTEM_AUDIO_MODE: 'system', SYSTEM_AUDIO_APP: 'zoom.exe'
  }, getters);
  out.legacy = withEnv({ WHISPER_MANUAL_CAPTURE: 'true', CAPTURE_SYSTEM_AUDIO: 'false', WHISPER_LANGUAGE: 'en' }, getters);
  out.azure = withEnv({ AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'westeurope' }, getters);
  stt.setNoteTerms(['PostgreSQL', 'Первинний ключ', ...Array.from({ length: 40 }, (_, i) => `term${i}`)]);
  out.promptWithNotes = withEnv({ WHISPER_LANGUAGE: 'uk' }, () => safe(() => speech._getWhisperInitialPrompt()));
  out.promptExplicit = withEnv({ WHISPER_INITIAL_PROMPT: 'Мій підказ' }, () => safe(() => speech._getWhisperInitialPrompt()));
  out.promptNone = withEnv({ WHISPER_INITIAL_PROMPT: 'none' }, () => safe(() => speech._getWhisperInitialPrompt()));
  out.promptNotesOff = withEnv({ SPEECH_VOCAB_FROM_NOTES: 'false' }, () => safe(() => speech._getWhisperInitialPrompt()));
  stt.setNoteTerms([]);

  out.hallucinated = {};
  for (const text of ['', '   ', 'Thank you for watching', 'thanks for watching!', 'you', 'Що таке стек?', 'Bye bye.',
    'A conversation about programming and algorithms. Array, string, hash table', 'Субтитри зроблені спільнотою', 'ок']) {
    out.hallucinated[text] = safe(() => speech._isHallucinatedTranscript(text));
  }
  out.parseCommand = {};
  for (const cmd of ['', 'whisper', 'python -m whisper', '"C:\\Users\\A B\\python.exe" -u worker.py', '  py  -3  ']) {
    out.parseCommand[cmd] = safe(() => speech._parseCommand(cmd));
  }
  const tone = pcm(Array.from({ length: 1600 }, (_, i) => 0.5 * Math.sin(i / 5)));
  out.rmsSilence = safe(() => speech._chunkRmsEnergy(Buffer.alloc(3200)));
  out.rmsTone = safe(() => Math.round(speech._chunkRmsEnergy(tone) * 1e6) / 1e6);
  out.durationMs = safe(() => speech._chunkDurationMs(tone));
  out.wav = safe(() => {
    const wav = speech._createWavBuffer(tone);
    return { length: wav.length, header: wav.subarray(0, 44).toString('hex'), sha256: crypto.createHash('sha256').update(wav).digest('hex') };
  });
  return JSON.parse(JSON.stringify(out));
}

test('speech.service behaviour matches the recorded snapshot', () => {
  const actual = collect();
  if (process.env.UPDATE_SNAPSHOTS || !fs.existsSync(SNAPSHOT)) {
    fs.writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, 2)}\n`);
  }
  const expected = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], `changed: ${key}`);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
});

test('the public API keeps its methods and events', () => {
  for (const name of ['initializeClient', 'startRecording', 'stopRecording', 'handleAudioChunkFromRenderer', 'getStatus',
    'isAvailable', 'isManualCaptureMode', 'getListenMode', 'getWhisperModelInUse', 'testConnection', 'shutdown', 'whenReady', 'on', 'once', 'emit']) {
    assert.equal(typeof speech[name], 'function', name);
  }
  assert.equal(typeof speech.isRecording, 'boolean');
  assert.equal(typeof speech.runtimeSettings, 'object');
});
