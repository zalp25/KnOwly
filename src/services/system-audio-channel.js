/**
 * Second audio source: desktop/system sound ("the other person": a call,
 * a lecture video, etc.). The microphone keeps using SpeechService's original
 * pipeline untouched; this channel runs alongside it with its own state and
 * tags every transcript with { source: 'system' }.
 *
 * Audio arrives from the renderer (getDisplayMedia loopback, Windows only) as
 * 16 kHz mono 16-bit PCM, same format as the mic path.
 */
const logger = require('../core/logger').createServiceLogger('SPEECH-SYSTEM');

// Azure is optional and loaded on first use; Whisper-only setups never load it.
const { loadAzureSpeechSdk } = require('./azure-sdk');

const SOURCE = 'system';

class SystemAudioChannel {
  constructor(service) {
    this.service = service;
    this.azure = null;
    this.watchdog = null;
    this._resetWhisperState();
  }

  /** Feed one PCM chunk from the system-audio loopback stream. */
  write(buffer) {
    const svc = this.service;
    if (!svc.isRecording || !buffer || !buffer.length) {
      return;
    }

    if (svc.provider === 'azure') {
      if (!this.azure) {
        this._startAzure();
      }
      if (this.azure && this.azure.pushStream) {
        try {
          this.azure.pushStream.write(buffer);
        } catch (error) {
          logger.error('Error writing system audio to Azure push stream', { error: error.message });
        }
      }
      return;
    }

    if (svc.provider === 'whisper') {
      this._startWatchdog();
      this._ingestWhisper(buffer);
    }
  }

  /**
   * Called when recording stops. Flushes whatever system audio is left so
   * the last thing the other person said is not lost.
   */
  async finalize() {
    this._stopWatchdog();
    if (this.service.provider === 'whisper') {
      await this._flushWhisper();
    }
    await this._stopAzure();
  }

  /** Synchronous teardown (used from SpeechService._cleanup). */
  close() {
    this._stopWatchdog();
    if (this.azure) {
      const { recognizer, pushStream } = this.azure;
      this.azure = null;
      try { if (recognizer) recognizer.close(); } catch (_) { /* ignore */ }
      try { if (pushStream) pushStream.close(); } catch (_) { /* ignore */ }
    }
    this._resetWhisperState();
  }

  // ── Azure ────────────────────────────────────────────────────────────────

  _startAzure() {
    const svc = this.service;
    if (!svc.speechConfig) {
      return;
    }
    const sdk = loadAzureSpeechSdk();
    if (!sdk) {
      return;
    }
    try {
      const pushStream = sdk.AudioInputStream.createPushStream();
      const audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);
      const recognizer = new sdk.SpeechRecognizer(svc.speechConfig, audioConfig);
      this.azure = { pushStream, audioConfig, recognizer };

      recognizer.recognizing = (_s, e) => {
        if (e.result.reason === sdk.ResultReason.RecognizingSpeech && e.result.text) {
          svc.emit('interim-transcription', e.result.text, { source: SOURCE });
        }
      };
      recognizer.recognized = (_s, e) => {
        const text = e.result && e.result.text ? e.result.text.trim() : '';
        if (e.result.reason === sdk.ResultReason.RecognizedSpeech && text) {
          svc.emit('transcription', text, { source: SOURCE });
        }
      };
      // A failure on the system channel must not kill the mic session.
      recognizer.canceled = (_s, e) => {
        logger.warn('System-audio Azure recognition canceled', {
          reason: e.reason,
          errorDetails: e.errorDetails
        });
        this.close();
      };

      recognizer.startContinuousRecognitionAsync(
        () => logger.info('System-audio Azure recognition started'),
        (error) => {
          logger.error('System-audio Azure recognition failed to start', { error: String(error) });
          this.close();
        }
      );
    } catch (error) {
      logger.error('Failed to start system-audio Azure recognizer', { error: error.message });
      this.azure = null;
    }
  }

  _stopAzure() {
    if (!this.azure) {
      return Promise.resolve();
    }
    const { recognizer } = this.azure;
    return new Promise((resolve) => {
      const done = () => {
        this.close();
        resolve();
      };
      try {
        recognizer.stopContinuousRecognitionAsync(done, done);
      } catch (_) {
        done();
      }
    });
  }

  // ── Whisper (same VAD algorithm as the mic path in SpeechService) ────────

  _resetWhisperState() {
    this.buffers = [];
    this.bytes = 0;
    this.speaking = false;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.noiseFloor = 0;
    this.noiseInit = false;
    this.preRoll = [];
    this.preRollMs = 0;
    this.lastChunkAt = 0;
    this.inFlight = false;
    this.pendingFlush = false;
  }

  _push(buffer) {
    this.buffers.push(buffer);
    this.bytes += buffer.length;
  }

  _ingestWhisper(buffer) {
    const svc = this.service;
    const chunkMs = svc._chunkDurationMs(buffer);
    this.lastChunkAt = Date.now();

    // Manual (push-to-talk) mode: keep everything, transcribe on stop.
    if (svc._isManualCaptureMode()) {
      if (this.bytes / 32 < svc._getManualCaptureMaxMs()) {
        this._push(buffer);
      }
      return;
    }

    if (!svc._isVadEnabled()) {
      this._push(buffer);
      this.speechMs += chunkMs;
      if (this.speechMs >= svc._getWhisperSegmentMs()) {
        this._endUtterance();
      }
      return;
    }

    const energy = svc._chunkRmsEnergy(buffer);
    const floor = svc._getVadEnergyFloor();
    if (!this.noiseInit) {
      this.noiseFloor = Math.min(energy, floor);
      this.noiseInit = true;
    }
    const enterThreshold = Math.max(floor, this.noiseFloor * 2.5);
    const exitThreshold = Math.max(floor * 0.7, this.noiseFloor * 1.6);
    const isVoiced = this.speaking ? energy >= exitThreshold : energy >= enterThreshold;

    if (!this.speaking) {
      if (isVoiced) {
        this.speaking = true;
        this.speechMs = chunkMs;
        this.silenceMs = 0;
        for (const pre of this.preRoll) this._push(pre);
        this.preRoll = [];
        this.preRollMs = 0;
        this._push(buffer);
      } else {
        this.noiseFloor = this.noiseFloor * 0.95 + energy * 0.05;
        this.preRoll.push(buffer);
        this.preRollMs += chunkMs;
        const limit = svc._getPreRollMs();
        while (this.preRollMs > limit && this.preRoll.length > 1) {
          this.preRollMs -= svc._chunkDurationMs(this.preRoll.shift());
        }
      }
      return;
    }

    this._push(buffer);
    if (isVoiced) {
      this.speechMs += chunkMs;
      this.silenceMs = 0;
    } else {
      this.silenceMs += chunkMs;
    }

    const paused = this.silenceMs >= svc._getSilenceHangoverMs();
    const realSpeech = this.speechMs >= svc._getMinUtteranceMs();
    const tooLong = this.speechMs >= svc._getMaxUtteranceMs();

    if ((paused && realSpeech) || tooLong) {
      this._endUtterance();
    } else if (paused) {
      this.buffers = [];
      this.bytes = 0;
      this.speaking = false;
      this.speechMs = 0;
      this.silenceMs = 0;
    }
  }

  _endUtterance() {
    this.speaking = false;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.preRoll = [];
    this.preRollMs = 0;
    this._flushWhisper().catch((error) => {
      logger.error('System-audio Whisper transcription failed', { error: error.message });
    });
  }

  async _flushWhisper() {
    if (this.inFlight) {
      this.pendingFlush = true;
      return;
    }
    if (!this.bytes) {
      return;
    }

    const svc = this.service;
    const audio = Buffer.concat(this.buffers, this.bytes);
    this.buffers = [];
    this.bytes = 0;
    this.inFlight = true;

    try {
      const transcript = await svc._transcribeWhisperBuffer(audio);
      const clean = transcript ? transcript.trim() : '';
      if (clean && !svc._isHallucinatedTranscript(clean)) {
        svc.emit('transcription', clean, { source: SOURCE });
      }
    } finally {
      this.inFlight = false;
      if (this.pendingFlush) {
        this.pendingFlush = false;
        await this._flushWhisper();
      }
    }
  }

  // Loopback delivers no frames while nothing is playing, so a pause in the
  // other person's speech can mean "no chunks at all" rather than "quiet
  // chunks". The watchdog flushes an utterance that stopped receiving audio.
  _startWatchdog() {
    if (this.watchdog) {
      return;
    }
    this.watchdog = setInterval(() => {
      const svc = this.service;
      if (!svc.isRecording || svc._isManualCaptureMode() || !this.speaking) {
        return;
      }
      const idle = this.lastChunkAt ? Date.now() - this.lastChunkAt : 0;
      if (idle > 1500) {
        if (this.speechMs >= svc._getMinUtteranceMs()) {
          this._endUtterance();
        } else {
          this.buffers = [];
          this.bytes = 0;
          this.speaking = false;
          this.speechMs = 0;
          this.silenceMs = 0;
        }
      }
    }, 500);
  }

  _stopWatchdog() {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }
}

module.exports = SystemAudioChannel;
