/**
 * Common interface of the streaming speech-to-text providers (Azure, Soniox,
 * ElevenLabs, Speechmatics). One stream = one audio source (mic or system
 * sound) for one recording session. speech.service.js drives them; local
 * Whisper is not a stream (segments go to a batch worker) and keeps its own
 * pipeline, but produces the same 'transcription' events upstream.
 *
 *   await stream.start()   connect; resolves once audio is accepted, rejects
 *                          on auth/config errors (err.auth / err.fatal)
 *   stream.write(pcm)      16 kHz mono 16-bit LE PCM; buffered while connecting
 *   stream.finalize()      ask the provider to finalize pending audio now
 *   await stream.stop()    flush the last results, then close
 *
 * Events
 *   'partial' (text)            provisional text of the current utterance
 *   'final'   (text, meta)      text that will not change; meta.language when known
 *   'turn'    ()                end of utterance / turn (provider endpointing)
 *   'error'   (err)             err.fatal: the stream is gone; err.auth: bad key
 *   'reconnecting' (attempt)    connection lost, retrying
 *   'closed'  ()
 */
const { EventEmitter } = require('events');

const SAMPLE_RATE = 16000;
const MAX_PENDING_BYTES = SAMPLE_RATE * 2 * 15; // 15 s of audio kept while (re)connecting

class SttStream extends EventEmitter {
  /**
   * @param {object} opts
   * @param {'mic'|'system'} opts.source
   * @param {object} opts.settings  provider settings (key, model, languages, terms…)
   * @param {object} opts.logger
   */
  constructor({ source = 'mic', settings = {}, logger }) {
    super();
    this.source = source;
    this.settings = settings;
    this.logger = logger;
    this.ready = false;
    this.stopping = false;
    this.closed = false;
    this._pending = [];
    this._pendingBytes = 0;
  }

  /** Display name used in messages («Soniox», «ElevenLabs»…). */
  get label() { return 'STT'; }

  async start() { throw new Error('start() not implemented'); }

  write(pcm) {
    if (this.closed || this.stopping || !pcm || !pcm.length) return;
    if (!this.ready) {
      this._pending.push(pcm);
      this._pendingBytes += pcm.length;
      while (this._pendingBytes > MAX_PENDING_BYTES && this._pending.length) {
        this._pendingBytes -= this._pending.shift().length;
      }
      return;
    }
    this._sendAudio(pcm);
  }

  finalize() {}

  async stop() {}

  /** Send the audio buffered while connecting. */
  _flushPending() {
    const chunks = this._pending;
    this._pending = [];
    this._pendingBytes = 0;
    chunks.forEach((c) => this._sendAudio(c));
  }

  _sendAudio() { throw new Error('_sendAudio() not implemented'); }

  /** Error helper: user-facing Ukrainian message + flags. */
  _error(message, { fatal = false, auth = false, cause = null } = {}) {
    const err = new Error(message);
    err.fatal = fatal || auth;
    err.auth = auth;
    if (cause) err.cause = cause;
    return err;
  }
}

module.exports = { SttStream, SAMPLE_RATE };
