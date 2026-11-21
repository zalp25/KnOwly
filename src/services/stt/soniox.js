/**
 * Soniox real-time transcription (docs.soniox.com, checked 2026-11-21).
 *
 *   wss://stt-rt.soniox.com/transcribe-websocket, header Authorization: Bearer <key>
 *   1st message: JSON config; then binary PCM frames; "" (empty text frame) = end.
 *   Responses: { tokens: [{ text, is_final, language }], finished? } or
 *   { error_code, error_type, error_message }. "<end>" token = endpoint
 *   (end of utterance), "<fin>" = answer to {"type":"finalize"}.
 */
const { WebSocketSttStream } = require('./ws-stream');

const URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
const CONTEXT_TERMS_MAX = 300;

class SonioxStream extends WebSocketSttStream {
  get label() { return 'Soniox'; }

  /** Tokens are sub-word pieces with their own spacing. */
  get rawTokens() { return true; }

  _url() { return URL; }

  _headers() { return { Authorization: `Bearer ${this.settings.key}` }; }

  _onOpen() {
    const { model, languages = ['uk', 'en', 'ru'], terms = [] } = this.settings;
    const config = {
      model: model || 'stt-rt-v6',
      audio_format: 'pcm_s16le',
      sample_rate: 16000,
      num_channels: 1,
      // Hints bias without restricting: Ukrainian speech with English terms
      // and the odd Russian phrase all come through.
      language_hints: languages,
      enable_language_identification: true,
      enable_endpoint_detection: true,
      context: {
        general: [
          { key: 'domain', value: 'Навчання, програмування, комп\'ютерні науки' },
          { key: 'language', value: 'Українська з англійськими технічними термінами, іноді російська або суржик' }
        ],
        terms: terms.slice(0, CONTEXT_TERMS_MAX)
      },
      client_reference_id: `knowly-${this.source}`
    };
    this._send(JSON.stringify(config));
    // Soniox accepts audio right after the config (errors arrive as messages).
    this._markReady();
  }

  _onMessage(data, isBinary) {
    if (isBinary) return;
    const msg = JSON.parse(String(data));
    if (msg.error_code || msg.error_message) {
      const auth = msg.error_code === 401 || msg.error_code === 403;
      this._providerError(this._error(
        auth ? 'Soniox: ключ API не прийнято. Перевірте його в KnOwly Settings → Слухання.' : `Soniox: ${msg.error_message || msg.error_type || msg.error_code}`,
        { auth, fatal: true }
      ));
      return;
    }
    let finalText = '';
    let language = null;
    let partial = '';
    for (const token of msg.tokens || []) {
      if (token.text === '<end>' || token.text === '<fin>') {
        if (finalText) this.emit('final', finalText, { language });
        finalText = '';
        this.emit('turn');
        continue;
      }
      if (token.is_final) {
        finalText += token.text;
        if (token.language) language = token.language;
      } else {
        partial += token.text;
      }
    }
    if (finalText) this.emit('final', finalText, { language });
    if (partial) this.emit('partial', partial);
    if (msg.finished) this._finish();
  }

  _sendAudio(pcm) { this._send(pcm); }

  _sendEnd() { this._send(''); }

  finalize() { this._send(JSON.stringify({ type: 'finalize' })); }

  _keepalive() { this._send(JSON.stringify({ type: 'keepalive' })); }
}

module.exports = { SonioxStream };
