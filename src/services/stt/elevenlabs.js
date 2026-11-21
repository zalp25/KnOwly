/**
 * ElevenLabs Scribe realtime (elevenlabs.io/docs, checked 2026-11-21).
 *
 *   wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=…&audio_format=pcm_16000
 *     &commit_strategy=…  header xi-api-key: <key>
 *   → {"message_type":"input_audio_chunk","audio_base_64":…,"commit":false,"sample_rate":16000}
 *   ← session_started, partial_transcript {text}, committed_transcript {text},
 *     errors: auth_error, quota_exceeded, input_error, … ({message_type, error})
 *
 * scribe_v3_live: commit_strategy=turn_prediction (end of turn from content,
 * not just silence) and multilang_mode (several languages in one phrase).
 * scribe_v2_realtime: commit_strategy=vad. No language_code = auto-detect.
 * Keyterms (≤ 50, ≤ 20 chars each) cost extra; ELEVENLABS_KEYTERMS=off skips them.
 */
const { WebSocketSttStream } = require('./ws-stream');

const BASE = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime';
const AUTH_ERRORS = new Set(['auth_error', 'unaccepted_terms']);
const FATAL_ERRORS = new Set(['quota_exceeded', 'invalid_request', 'resource_exhausted']);

function buildUrl(settings) {
  const model = settings.model || 'scribe_v3_live';
  const q = new URLSearchParams({ model_id: model, audio_format: 'pcm_16000' });
  if (model === 'scribe_v3_live') {
    q.set('commit_strategy', 'turn_prediction');
    q.set('multilang_mode', 'true');
  } else {
    q.set('commit_strategy', 'vad');
    q.set('vad_silence_threshold_secs', '0.8');
  }
  if (settings.keyterms !== 'off') {
    (settings.terms || []).filter((t) => t.length <= 20).slice(0, 50).forEach((t) => q.append('keyterms', t));
  }
  return `${BASE}?${q.toString()}`;
}

class ElevenLabsStream extends WebSocketSttStream {
  get label() { return 'ElevenLabs'; }

  _url() { return buildUrl(this.settings); }

  _headers() { return { 'xi-api-key': this.settings.key }; }

  _onOpen() {
    this._uncommitted = false;
    // Audio is accepted after session_started.
  }

  _onMessage(data) {
    const msg = JSON.parse(String(data));
    switch (msg.message_type) {
      case 'session_started':
        this._markReady();
        return;
      case 'partial_transcript':
        if (msg.text) {
          this._uncommitted = true;
          this.emit('partial', msg.text);
        }
        return;
      case 'committed_transcript':
        this._uncommitted = false;
        if (msg.text && msg.text.trim()) this.emit('final', msg.text, { language: msg.language_code || null });
        this.emit('turn');
        if (this.stopping) this._finish();
        return;
      case 'warning':
        this.logger.warn('ElevenLabs warning', { warning: msg.warning });
        return;
      default:
        break;
    }
    if (msg.error || /error|exceeded|limited|overflow|exhausted|throttled/.test(msg.message_type || '')) {
      const type = msg.message_type;
      const auth = AUTH_ERRORS.has(type);
      const message = auth
        ? 'ElevenLabs: ключ API не прийнято (потрібен дозвіл Speech to Text). Перевірте його в KnOwly Settings → Слухання.'
        : type === 'quota_exceeded'
          ? 'ElevenLabs: вичерпано ліміт розпізнавання на тарифі.'
          : `ElevenLabs: ${msg.error || type}`;
      this._providerError(this._error(message, { auth, fatal: auth || FATAL_ERRORS.has(type) }));
    }
  }

  _chunk(pcm, commit) {
    return JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: pcm.length ? pcm.toString('base64') : '',
      commit,
      sample_rate: 16000
    });
  }

  _sendAudio(pcm) { this._send(this._chunk(pcm, false)); }

  /** Commit what is pending; if nothing is, there is nothing to wait for. */
  _sendEnd() {
    if (!this._uncommitted) {
      setImmediate(() => this._finish());
      return;
    }
    this._send(this._chunk(Buffer.alloc(0), true));
  }

  finalize() { this._send(this._chunk(Buffer.alloc(0), true)); }

  /** The server closes after 15 s without messages: send 100 ms of silence. */
  _keepalive() { this._send(this._chunk(Buffer.alloc(3200), false)); }
}

/**
 * "Перевірити": open a realtime session and close it at once. Proves the key
 * has the Speech to Text permission (a REST call on another endpoint would
 * not). No audio is sent.
 */
function probe(key, model = 'scribe_v3_live') {
  const WebSocket = require('ws');
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.terminate(); } catch (_) { /* closed */ }
      resolve({ ms: Date.now() - started, ...result });
    };
    const ws = new WebSocket(buildUrl({ model, keyterms: 'off' }), { headers: { 'xi-api-key': key } });
    const timer = setTimeout(() => finish({ ok: false, message: 'ElevenLabs: сервер не відповів за 10 с' }), 10000);
    ws.on('unexpected-response', (_req, res) => finish(res.statusCode === 401 || res.statusCode === 403
      ? { ok: false, status: res.statusCode, message: `ElevenLabs: ключ не прийнято (${res.statusCode})` }
      : { ok: false, status: res.statusCode, message: `ElevenLabs: помилка ${res.statusCode}` }));
    ws.on('message', (data) => {
      let msg = {};
      try { msg = JSON.parse(String(data)); } catch (_) { /* ignore */ }
      if (msg.message_type === 'session_started') finish({ ok: true, message: `Працює · ${Date.now() - started} мс · ${model}` });
      else if (AUTH_ERRORS.has(msg.message_type)) finish({ ok: false, status: 401, message: 'ElevenLabs: ключ не прийнято або немає дозволу Speech to Text' });
      else if (msg.error) finish({ ok: false, message: `ElevenLabs: ${msg.error}` });
    });
    ws.on('error', (error) => finish({ ok: false, message: `ElevenLabs: немає з'єднання (${error.message})` }));
    ws.on('close', (code, reason) => finish({ ok: false, message: `ElevenLabs: з'єднання закрито (${code}) ${String(reason || '')}`.trim() }));
  });
}

module.exports = { ElevenLabsStream, probe, buildUrl };
