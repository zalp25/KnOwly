/**
 * SpeechService mixin: cloud streaming recognizers (Soniox, ElevenLabs, Speechmatics,
 * Azure; src/services/stt/): one stream per audio source, partial / final text,
 * reconnects, seconds of audio for «Витрати».
 */
const logger = require('../../core/logger').createServiceLogger('SPEECH');
const stt = require('../stt');

module.exports = {
  /**
   * Cloud streaming providers (src/services/stt): nothing to probe at startup,
   * the key is checked when listening starts (and with "Перевірити" in
   * KnOwly Settings). Available = credentials present.
   */
  _initializeStreamingClient() {
    const name = stt.label(this.provider);
    if (!stt.hasCredentials(this.provider, this._streamEnv())) {
      logger.warn('Speech provider has no credentials', { provider: this.provider });
      this.emit('status', `${name}: немає ключа API. Додайте його в KnOwly Settings → Слухання.`);
      return;
    }
    this.available = true;
    logger.info('Streaming speech provider ready', { provider: this.provider });
    this.emit('status', `${name} ready`);
  },

  /** process.env plus values typed in the old built-in settings window. */
  _streamEnv() {
    return {
      ...process.env,
      AZURE_SPEECH_KEY: this._getSetting('azureKey') || process.env.AZURE_SPEECH_KEY,
      AZURE_SPEECH_REGION: this._getSetting('azureRegion') || process.env.AZURE_SPEECH_REGION
    };
  },

  // ── Streaming providers (Azure, Soniox, ElevenLabs, Speechmatics) ───────

  /**
   * One stream per audio source (mic, system sound). Each stream's final
   * text is collected until the provider signals the end of an utterance,
   * then emitted as one 'transcription' (voice.js coalesces further).
   * 'recording-started' goes out at once: audio is buffered by the stream
   * until the provider accepts it, so the first words are not lost.
   */
  _startStreamingRecording() {
    this._cleanup();
    this.isRecording = true;
    this.useRendererCapture = process.platform === 'win32' || process.platform === 'darwin';
    const mode = this.getListenMode();
    const sources = [];
    if (mode !== 'system') sources.push('mic');
    if (mode !== 'mic' && this.isSystemAudioCaptureEnabled()) sources.push('system');

    const name = stt.label(this.provider);
    const env = this._streamEnv();
    this.streams = {};
    this._streamText = {};
    for (const source of sources) {
      let stream;
      try {
        stream = stt.createStream(this.provider, { source, logger, env });
      } catch (error) {
        this.emit('error', `${name}: ${error.message}`);
        continue;
      }
      this.streams[source] = stream;
      this._streamText[source] = '';
      this._wireStream(stream, source);
      stream.start().then(
        () => {
          stream._usageStart = Date.now(); // billed audio time (usage.json)
          logger.info('Speech stream started', { provider: this.provider, source });
        },
        (error) => {
          logger.error('Speech stream failed to start', { provider: this.provider, source, error: error.message });
          this.emit('error', error.message);
          this._onStreamGone(source);
        }
      );
    }
    if (!Object.keys(this.streams).length) {
      this.isRecording = false;
      return;
    }
    if (!this.useRendererCapture && this.streams.mic) this._startMicrophoneCapture();
    this.emit('recording-started', this._recordingStartedPayload());
    this.emit('status', `${name} recording started`);
  },

  _wireStream(stream, source) {
    const join = (a, b) => {
      if (!a) return String(b || '').replace(/^\s+/, '');
      if (!b) return a;
      return /^[\s,.!?;:)»]/.test(b) || /\s$/.test(a) ? a + b : `${a} ${b}`;
    };
    // Token streams (Soniox) split words across messages: concatenate as is.
    const add = stream.rawTokens ? (a, b) => (a || '') + (b || '') : join;
    stream.on('partial', (text) => {
      const shown = add(this._streamText[source] || '', text).trim();
      if (shown) this.emit('interim-transcription', shown, { source });
    });
    stream.on('final', (text) => {
      this._streamText[source] = add(this._streamText[source] || '', text);
    });
    stream.on('turn', () => this._flushStreamText(source));
    stream.on('reconnecting', (attempt) => {
      this.emit('status', `${stream.label}: з'єднання втрачено, перепідключення (${attempt})…`);
    });
    stream.on('error', (error) => {
      logger.warn('Speech stream error', { provider: this.provider, source, error: error.message, fatal: !!error.fatal });
      this.emit('error', error.message);
      if (error.fatal) this._onStreamGone(source);
    });
  },

  _flushStreamText(source) {
    const text = require('../../core/language').cleanTranscript((this._streamText && this._streamText[source]) || '');
    if (this._streamText) this._streamText[source] = '';
    if (text) this.emit('transcription', text, { source });
  },

  /** A stream died (bad key, lost connection): stop when none is left. */
  _onStreamGone(source) {
    if (!this.streams || !this.streams[source]) return;
    this._flushStreamText(source);
    const stream = this.streams[source];
    delete this.streams[source];
    this._recordStreamUsage(stream);
    stream.stop().catch(() => {});
    if (this.isRecording && !Object.keys(this.streams).length) this.stopRecording();
  },

  /** Seconds a cloud stream was open: what the provider bills. */
  _recordStreamUsage(stream) {
    if (!stream || !stream._usageStart) return;
    const seconds = (Date.now() - stream._usageStart) / 1000;
    stream._usageStart = 0;
    const c = require('../stt/catalog').CATALOG[this.provider];
    const model = c ? (process.env[c.modelEnv] || c.defaultModel) : 'realtime';
    require('../../core/usage').recordSpeech(this.provider, model, seconds);
  },

  async _stopStreaming() {
    const streams = this.streams || {};
    this.streams = {};
    if (this.recording) {
      try { this.recording.stop(); } catch (_) { /* stopped */ }
      this.recording = null;
    }
    await Promise.all(Object.entries(streams).map(async ([source, stream]) => {
      this._recordStreamUsage(stream);
      try { await stream.stop(); } catch (error) {
        logger.warn('Speech stream stop failed', { source, error: error.message });
      }
      this._flushStreamText(source);
    }));
  }
};
