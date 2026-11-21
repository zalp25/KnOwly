/**
 * Azure Speech as an SttStream: push stream (16 kHz mono PCM) into a
 * continuous recognizer. Several languages → continuous language
 * identification (code-switching uk/en/ru); tech terms → phrase list.
 * The SDK (~400 files) loads on first use (services/azure-sdk.js).
 */
const { SttStream } = require('./stream');
const { loadAzureSpeechSdk } = require('../azure-sdk');

const LOCALES = { uk: 'uk-UA', en: 'en-US', ru: 'ru-RU', pl: 'pl-PL', de: 'de-DE' };
const START_TIMEOUT_MS = 10000;

class AzureStream extends SttStream {
  get label() { return 'Azure'; }

  start() {
    const sdk = loadAzureSpeechSdk();
    if (!sdk) return Promise.reject(this._error('Azure Speech SDK не встановлено (npm install)', { fatal: true }));
    const { key, region } = this.settings;
    if (!key || !region) return Promise.reject(this._error('Azure: потрібні ключ і регіон (KnOwly Settings → Слухання)', { fatal: true }));
    this.sdk = sdk;

    const speechConfig = sdk.SpeechConfig.fromSubscription(key, region);
    speechConfig.outputFormat = sdk.OutputFormat.Detailed;
    speechConfig.setProperty(sdk.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs, '5000');
    speechConfig.setProperty(sdk.PropertyId.SpeechServiceConnection_EndSilenceTimeoutMs, '2000');
    speechConfig.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, String(this.settings.segmentationSilenceMs || 800));

    const locales = [...new Set((this.settings.languages || ['uk']).map((l) => LOCALES[l] || l).filter(Boolean))].slice(0, 4);
    this.pushStream = sdk.AudioInputStream.createPushStream();
    this.audioConfig = sdk.AudioConfig.fromStreamInput(this.pushStream);
    if (locales.length > 1) {
      // Continuous LID: the language may change mid-session (uk ↔ en terms ↔ ru).
      speechConfig.setProperty(sdk.PropertyId.SpeechServiceConnection_LanguageIdMode, 'Continuous');
      const auto = sdk.AutoDetectSourceLanguageConfig.fromLanguages(locales);
      this.recognizer = sdk.SpeechRecognizer.FromConfig(speechConfig, auto, this.audioConfig);
    } else {
      speechConfig.speechRecognitionLanguage = locales[0] || 'uk-UA';
      this.recognizer = new sdk.SpeechRecognizer(speechConfig, this.audioConfig);
    }
    const terms = this.settings.terms || [];
    if (terms.length) {
      const phrases = sdk.PhraseListGrammar.fromRecognizer(this.recognizer);
      terms.slice(0, 500).forEach((t) => phrases.addPhrase(t));
    }

    const languageOf = (result) => {
      try { return sdk.AutoDetectSourceLanguageResult.fromResult(result).language || null; } catch (_) { return null; }
    };
    this.recognizer.recognizing = (_s, e) => {
      if (e.result.reason === sdk.ResultReason.RecognizingSpeech && e.result.text) this.emit('partial', e.result.text);
    };
    this.recognizer.recognized = (_s, e) => {
      if (e.result.reason === sdk.ResultReason.RecognizedSpeech && e.result.text && e.result.text.trim()) {
        this.emit('final', e.result.text, { language: languageOf(e.result) });
        this.emit('turn'); // Azure finalizes per utterance (segmentation silence)
      }
    };

    return new Promise((resolve, reject) => {
      let started = false;
      const fail = (err) => {
        if (!started) { started = true; reject(err); } else this.emit('error', err);
      };
      this.recognizer.canceled = (_s, e) => {
        if (e.reason !== sdk.CancellationReason.Error) return;
        const details = e.errorDetails || '';
        let err;
        if (/\b401\b/.test(details) || details.includes('InvalidServiceCredentials')) {
          err = this._error('Azure відхилив ключ (401): ключ не підходить до регіону або належить іншому ресурсу.', { auth: true });
        } else if (/\b403\b/.test(details) || details.includes('Forbidden')) {
          err = this._error('Azure заборонив доступ (403): перевірте підписку/квоту ресурсу Speech.', { auth: true });
        } else if (details.includes('1006')) {
          err = this._error('Azure: немає з\'єднання з сервером. Перевірте інтернет.', { fatal: true });
        } else {
          err = this._error(`Azure: помилка розпізнавання: ${details}`, { fatal: true });
        }
        fail(err);
        this._close();
      };
      this.recognizer.sessionStopped = () => { if (!this.stopping) this._close(); };
      const timer = setTimeout(() => fail(this._error('Azure: розпізнавання не стартувало за 10 с', { fatal: true })), START_TIMEOUT_MS);
      this.recognizer.startContinuousRecognitionAsync(
        () => {
          clearTimeout(timer);
          if (started) return;
          started = true;
          this.ready = true;
          this._flushPending();
          resolve();
        },
        (error) => {
          clearTimeout(timer);
          fail(this._error(`Azure: не вдалося почати розпізнавання: ${error}`, { fatal: true }));
        }
      );
    });
  }

  _sendAudio(pcm) {
    try {
      this.pushStream.write(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    } catch (error) {
      this.logger.warn('Azure push stream write failed', { error: error.message });
    }
  }

  stop() {
    if (this.closed) return Promise.resolve();
    this.stopping = true;
    if (!this.recognizer) {
      this._close();
      return Promise.resolve();
    }
    // Closing the push stream lets the recognizer finish the last phrase.
    try { this.pushStream.close(); } catch (_) { /* closed */ }
    return new Promise((resolve) => {
      const done = () => { this._close(); resolve(); };
      const timer = setTimeout(done, 4000);
      try {
        this.recognizer.stopContinuousRecognitionAsync(() => { clearTimeout(timer); done(); }, () => { clearTimeout(timer); done(); });
      } catch (_) {
        clearTimeout(timer);
        done();
      }
    });
  }

  _close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    try { this.recognizer && this.recognizer.close(); } catch (_) { /* closed */ }
    try { this.audioConfig && this.audioConfig.close(); } catch (_) { /* closed */ }
    this.recognizer = null;
    this.audioConfig = null;
    this.emit('closed');
  }
}

module.exports = { AzureStream, LOCALES };
