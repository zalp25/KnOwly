/**
 * Speechmatics real-time (docs.speechmatics.com, checked 2026-11-21).
 *
 *   wss://<region>.rt.speechmatics.com/v2, header Authorization: Bearer <key>
 *   → StartRecognition { audio_format, transcription_config }, wait for
 *     RecognitionStarted, binary PCM frames, EndOfStream { last_seq_no }
 *   ← AddPartialTranscript / AddTranscript { metadata.transcript, results[] },
 *     EndOfUtterance, EndOfTranscript, Error { type, reason }, Warning, Info
 *
 * Language: Enhanced/Standard take one fixed language (Ukrainian by default;
 * English terms come through additional_vocab) and support EndOfUtterance.
 * Melia 1 / Oak 1 run with language "multi" + language_hints (switches
 * languages on its own) and reject end_of_utterance_silence_trigger; there
 * a result marked is_eos ends the turn. Automatic language identification
 * is batch-only at Speechmatics.
 */
const { WebSocketSttStream } = require('./ws-stream');

// Spellings in the model's own alphabet only (no apostrophes)
function soundsFor(list, lang) {
  if (!list) return null;
  const other = lang === 'uk' ? /[эыъё']/ : /[іїєґ']/;
  const keep = list.filter((w) => !other.test(w));
  return keep.length ? keep : null;
}

const MULTI_MODELS = new Set(['melia-1', 'oak-1']);
const REGIONS = new Set(['eu', 'us', 'au']);
const AUTH_ERRORS = new Set(['not_authorised', 'not_allowed']);

class SpeechmaticsStream extends WebSocketSttStream {
  get label() { return 'Speechmatics'; }

  _url() {
    const region = REGIONS.has(this.settings.region) ? this.settings.region : 'eu';
    return `wss://${region}.rt.speechmatics.com/v2`;
  }

  _headers() { return { Authorization: `Bearer ${this.settings.key}` }; }

  _onOpen() {
    const { model = 'enhanced', languages = ['en', 'uk', 'ru'], terms = [] } = this.settings;
    const multi = MULTI_MODELS.has(model);
    const transcriptionConfig = {
      model,
      language: multi ? 'multi' : (languages[0] || 'en'),
      enable_partials: true
    };
    if (multi) {
      // Multi-language models (Melia, Oak) reject additional_vocab and max_delay
      transcriptionConfig.language_hints = languages;
    } else {
      transcriptionConfig.max_delay = 1.0; // lowest stable latency for finals (range 0.7–4)
      // Cyrillic "sounds like" spellings only help a Ukrainian / Russian model
      const sounds = /^(uk|ru)$/.test(transcriptionConfig.language) ? require('../../core/language').TERM_SOUNDS : {};
      transcriptionConfig.additional_vocab = terms.slice(0, 1000).map((content) =>
        soundsFor(sounds[content], transcriptionConfig.language) ? { content, sounds_like: soundsFor(sounds[content], transcriptionConfig.language) } : { content });
      transcriptionConfig.conversation_config = { end_of_utterance_silence_trigger: 0.7 };
    }
    this._seq = 0;
    this._send(JSON.stringify({
      message: 'StartRecognition',
      audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 },
      transcription_config: transcriptionConfig
    }));
  }

  _onMessage(data, isBinary) {
    if (isBinary) return;
    const msg = JSON.parse(String(data));
    switch (msg.message) {
      case 'RecognitionStarted':
        this._markReady();
        return;
      case 'AddPartialTranscript': {
        const text = msg.metadata && msg.metadata.transcript;
        if (text && text.trim()) this.emit('partial', text);
        return;
      }
      case 'AddTranscript': {
        const text = msg.metadata && msg.metadata.transcript;
        const results = msg.results || [];
        const first = results[0] && results[0].alternatives && results[0].alternatives[0];
        if (text && text.trim()) this.emit('final', text, { language: (first && first.language) || null });
        if (results.some((r) => r.is_eos) && MULTI_MODELS.has(this.settings.model)) this.emit('turn');
        return;
      }
      case 'EndOfUtterance':
        this.emit('turn');
        return;
      case 'EndOfTranscript':
        this._finish();
        return;
      case 'Warning':
        this.logger.warn('Speechmatics warning', { type: msg.type, reason: msg.reason });
        return;
      case 'Error': {
        const auth = AUTH_ERRORS.has(msg.type);
        const message = auth
          ? 'Speechmatics: ключ API не прийнято. Перевірте його в KnOwly Settings → Слухання.'
          : msg.type === 'quota_exceeded'
            ? 'Speechmatics: вичерпано квоту (на безкоштовному тарифі — до 2 одночасних сесій).'
            : `Speechmatics: ${msg.reason || msg.type}`;
        // "After any error, the transcription is terminated and the connection is closed."
        // quota_exceeded / job_error are worth retrying later; the others are not.
        this._providerError(this._error(message, { auth, fatal: !['quota_exceeded', 'job_error'].includes(msg.type) || auth }));
        return;
      }
      default:
        return;
    }
  }

  _sendAudio(pcm) {
    if (this._send(pcm)) this._seq += 1;
  }

  _sendEnd() {
    this._send(JSON.stringify({ message: 'EndOfStream', last_seq_no: this._seq }));
  }
  // No keepalive: the server waits up to an hour for audio.
}

module.exports = { SpeechmaticsStream };
