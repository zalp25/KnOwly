// Browser globals the Azure Speech SDK expects; must load before anything else.
require('./speech/azure-polyfills');

const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const logger = require('../core/logger').createServiceLogger('SPEECH');
const config = require('../core/config');
const WhisperWorkerService = require('./whisper-worker.service');

const SystemAudioChannel = require('./system-audio-channel');

const stt = require('./stt');

const { WORKER_START_DELAY_MS } = require('./speech/shared');

class SpeechService extends EventEmitter {
  constructor() {
    super();
    this.isRecording = false;
    this.streams = {};
    this._streamText = {};
    this.sessionStartTime = null;
    this.retryCount = 0;
    this.maxRetries = 3;
    this.recording = null;
    this.available = false;
    this.provider = 'disabled';
    this.runtimeSettings = {};
    this.segmentBuffers = [];
    this.segmentBytes = 0;
    this.segmentTimer = null;
    this.transcriptionInFlight = false;
    this.pendingFlush = false;
    this.pendingFinal = false;
    this.audioProgram = null;
    this.whisperCommand = null;
    this.whisperWorker = new WhisperWorkerService();
    this.isProcessingAudio = false;
    this.manualStopRequested = false;
    this._resetVadState();
    // Desktop/system sound ("the other person"). Must exist before
    // initializeClient(), which calls _cleanup().
    this.systemChannel = new SystemAudioChannel(this);
    // Bumped by every initializeClient(): a slower, older Whisper probe must
    // not overwrite the result of a newer one.
    this._initGeneration = 0;
    this._workerStartTimer = null;
    this._whisperInit = null;
    // initializeClient() is not called here: the app controller calls it
    // once the bar is on screen (it probes Python for Whisper).
  }

  initializeClient() {
    this._initGeneration += 1;
    this._whisperInit = null;
    if (this._workerStartTimer) {
      clearTimeout(this._workerStartTimer);
      this._workerStartTimer = null;
    }
    this._cleanup();
    this.provider = 'disabled';
    this.available = false;
    this.whisperCommand = null;

    const provider = this._getConfiguredProvider();
    this.provider = provider;

    if (stt.isStreamingProvider(provider)) {
      // Free the Whisper process (Python + torch, ~0.5 GB RAM) when a cloud provider takes over.
      this.whisperWorker.close();
      this._initializeStreamingClient();
      return;
    }

    if (provider === 'whisper') {
      this._initializeWhisperClient();
      return;
    }

    const reason = 'Speech recognition disabled. Configure a speech provider or local Whisper.';
    logger.warn(reason);
    this.emit('status', reason);
  }

  /**
   * Whisper setup runs asynchronously: the mic becomes available (status
   * event → 'speech-availability' broadcast) once the probe succeeds.
   */
  _initializeWhisperClient() {
    const generation = this._initGeneration;
    const stale = () => generation !== this._initGeneration;
    this._whisperInit = (async () => {
      try {
        const command = await this._resolveWhisperCommand();
        if (stale()) return;
        this.whisperCommand = command;
        if (!command) {
          const reason = 'Local Whisper unavailable. Install the Whisper CLI or set WHISPER_COMMAND.';
          logger.warn(reason);
          this.emit('status', reason);
          return;
        }

        await this._configureWhisperWorker();
        if (stale()) return;
        this.available = true;
        // Start Python + torch shortly (~4 s) so the first recording only has
        // to load the model; the model itself still loads on demand.
        this._workerStartTimer = setTimeout(() => {
          this._workerStartTimer = null;
          if (!stale() && this.provider === 'whisper') this.whisperWorker.start();
        }, WORKER_START_DELAY_MS);
        if (this._workerStartTimer.unref) this._workerStartTimer.unref();
        logger.info('Local Whisper service initialized successfully', {
          command: [command.command, ...command.baseArgs].join(' '),
          model: this._getWhisperModel(),
          language: this._getWhisperLanguage()
        });
        this.emit('status', 'Local Whisper ready');
      } catch (error) {
        if (stale()) return;
        logger.error('Failed to initialize local Whisper client', {
          error: error.message,
          stack: error.stack
        });
        this.available = false;
        this.emit('status', 'Local Whisper unavailable');
      }
    })();
  }

  /** Resolves once a pending Whisper setup has finished (immediately otherwise). */
  whenReady() {
    return this._whisperInit || Promise.resolve();
  }

  startRecording() {
    try {
      if (!this.available) {
        const errorMsg = `Speech provider "${this.provider}" is not available`;
        logger.error(errorMsg);
        this.emit('error', errorMsg);
        return;
      }

      if (this.isRecording) {
        logger.warn('Recording already in progress');
        return;
      }

      if (this.isProcessingAudio) {
        this.emit('status', 'Please wait for the current transcription to finish');
        return;
      }

      this.sessionStartTime = Date.now();
      this.retryCount = 0;

      if (stt.isStreamingProvider(this.provider)) {
        this._startStreamingRecording();
        return;
      }

      if (this.provider === 'whisper') {
        this._startWhisperRecording();
        return;
      }

      throw new Error(`Unsupported speech provider: ${this.provider}`);
    } catch (error) {
      logger.error('Critical error in startRecording', { error: error.message, stack: error.stack });
      this.emit('error', `Speech recognition failed to start: ${error.message}`);
      this.isRecording = false;
    }
  }

  /**
   * Receive raw 16kHz mono 16-bit PCM audio from the renderer and add it to
   * the current Whisper segment buffer.
   */
  handleAudioChunkFromRenderer(chunk, source = 'mic') {
    if (!this.isRecording || !this.useRendererCapture) {
      return;
    }
    if (!chunk || !chunk.length) {
      return;
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (stt.isStreamingProvider(this.provider)) {
      const stream = this.streams && this.streams[source === 'system' ? 'system' : 'mic'];
      if (stream) stream.write(buffer);
      return;
    }
    if (source === 'system') {
      if (this.isSystemAudioCaptureEnabled()) {
        this.systemChannel.write(buffer);
      }
      return;
    }
    if (this.provider === 'whisper') {
      this._ingestWhisperAudio(buffer);
    }
  }

  stopRecording() {
    if (!this.isRecording) {
      return;
    }

    this.isRecording = false;
    const sessionDuration = this.sessionStartTime ? Date.now() - this.sessionStartTime : 0;
    logger.info('Stopping speech recognition session', {
      provider: this.provider,
      sessionDuration: `${sessionDuration}ms`
    });

    if (stt.isStreamingProvider(this.provider)) {
      // The last words are still on their way: wait for them (≤ 4 s).
      this.isProcessingAudio = true;
      this.emit('recording-stopped');
      this._stopStreaming().finally(() => {
        this.isProcessingAudio = false;
        this.emit('transcription-complete');
        this.emit('status', 'Recording stopped');
      });
      return;
    }

    if (this.provider === 'whisper') {
      this.isProcessingAudio = true;
      this.emit('recording-stopped');
      this.emit('status', 'Processing local speech…');
      this._finalizeWhisperStop({ captureAlreadyStopped: true });
      return;
    }

    this._finalizeStop('Recording stopped');
  }

  _finalizeStop(statusMessage) {
    this._cleanup();
    this.emit('recording-stopped');
    this.emit('status', statusMessage);
  }

  _cleanup() {
    if (this.segmentTimer) {
      clearInterval(this.segmentTimer);
      this.segmentTimer = null;
    }

    if (this.recording) {
      try {
        this.recording.stop();
      } catch (error) {
        logger.error('Error stopping audio recording', { error: error.message });
      }
      this.recording = null;
    }

    this.segmentBuffers = [];
    this.segmentBytes = 0;
    this.transcriptionInFlight = false;
    this.pendingFlush = false;
    this.pendingFinal = false;
    this._resetVadState();
    this._audioDataLogged = false;
    this.useRendererCapture = false;
    if (this.systemChannel) {
      this.systemChannel.close();
    }
    if (this.streams) {
      Object.values(this.streams).forEach((stream) => stream.stop().catch(() => {}));
      this.streams = {};
    }
  }

  /**
   * Whether desktop/system sound should be captured as a second source.
   * Windows only: Electron's getDisplayMedia 'loopback' audio is unsupported
   * elsewhere in this Electron version. Disable with CAPTURE_SYSTEM_AUDIO=false.
   */
  isSystemAudioCaptureEnabled() {
    return this.getListenMode() !== 'mic';
  }

  /**
   * What to listen to: 'mic' | 'system' | 'both' (SYSTEM_AUDIO_MODE, set in
   * quick settings). Falls back to the older CAPTURE_SYSTEM_AUDIO switch.
   * System sound is Windows-only.
   */
  getListenMode() {
    if (process.platform !== 'win32') {
      return 'mic';
    }
    const mode = String(process.env.SYSTEM_AUDIO_MODE || '').trim().toLowerCase();
    if (['mic', 'system', 'both'].includes(mode)) {
      return mode;
    }
    const raw = this._getSetting('captureSystemAudio') ?? process.env.CAPTURE_SYSTEM_AUDIO ?? config.get('speech.captureSystemAudio');
    if (raw === undefined || raw === null || raw === '') {
      return 'both';
    }
    return ['false', '0', 'no', 'off'].includes(String(raw).trim().toLowerCase()) ? 'mic' : 'both';
  }

  /** Program to listen to instead of the whole PC sound ('' = everything). */
  getSystemAudioApp() {
    return String(process.env.SYSTEM_AUDIO_APP || '').trim();
  }

  _recordingStartedPayload() {
    const mode = this.getListenMode();
    return {
      listenMode: mode,
      captureMic: mode !== 'system',
      // Whole-PC loopback is captured by the renderer; a single program is
      // captured by the main process (app-audio.service.js) instead.
      captureSystemAudio: mode !== 'mic' && !this.getSystemAudioApp(),
      systemAudioApp: mode !== 'mic' ? this.getSystemAudioApp() : ''
    };
  }

  async testConnection() {
    if (stt.isStreamingProvider(this.provider)) {
      return this.available
        ? { success: true, message: `${stt.label(this.provider)}: ключ задано` }
        : { success: false, message: `${stt.label(this.provider)}: немає ключа API` };
    }

    if (this.provider === 'whisper') {
      if (!this.whisperCommand) {
        return { success: false, message: 'Local Whisper CLI not found' };
      }
      // Actually probe the executable to confirm it works
      const probe = spawnSync(
        this.whisperCommand.command,
        [...this.whisperCommand.baseArgs, '--help'],
        { encoding: 'utf8', timeout: 10000 }
      );
      if (probe.error || probe.status !== 0) {
        const err = probe.error ? probe.error.message : `exit code ${probe.status}`;
        return {
          success: false,
          message: `Local Whisper CLI detected but probe failed: ${err}`
        };
      }
      return {
        success: true,
        message: `Local Whisper CLI works: ${this.whisperCommand.command}`
      };
    }

    return { success: false, message: 'Speech service not initialized' };
  }

  getStatus() {
    return {
      provider: this.provider,
      isRecording: this.isRecording,
      isProcessingAudio: this.isProcessingAudio,
      isInitialized: stt.isStreamingProvider(this.provider) ? !!this.available : !!this.whisperCommand,
      sessionDuration: this.sessionStartTime ? Date.now() - this.sessionStartTime : 0,
      retryCount: this.retryCount,
      effectiveSettings: {
        speechProvider: this.provider,
        azureKey: this._getSetting('azureKey') || '',
        azureRegion: this._getSetting('azureRegion') || process.env.AZURE_SPEECH_REGION || '',
        whisperCommand: this._getSetting('whisperCommand') || process.env.WHISPER_COMMAND || '',
        whisperModelDir: this._getWhisperModelDir(),
        whisperModel: this._getWhisperModel(),
        whisperLanguage: this._getWhisperLanguage(),
        whisperCaptureMode: this._getWhisperCaptureMode(),
        whisperDevice: this._getWhisperDevice(),
        whisperSegmentMs: String(this._getWhisperSegmentMs())
      },
      config: {
        azure: config.get('speech.azure') || {},
        whisper: config.get('speech.whisper') || {},
        selectedProvider: this.provider
      }
    };
  }

  isAvailable() {
    if (stt.isStreamingProvider(this.provider)) {
      return !!this.available;
    }

    if (this.provider === 'whisper') {
      return !!this.whisperCommand && !!this.available;
    }

    return false;
  }

  isManualCaptureMode() {
    return this.provider === 'whisper' && this._getWhisperCaptureMode() === 'manual';
  }

  shutdown() {
    this.isRecording = false;
    this.isProcessingAudio = false;
    this._cleanup();
    this.whisperWorker.close();
  }

  _getConfiguredProvider() {
    const provider = String(this._getSetting('speechProvider') || process.env.SPEECH_PROVIDER || '').trim().toLowerCase();

    if (provider === 'whisper' || stt.isStreamingProvider(provider)) {
      return provider;
    }

    const hasAzure = !!((this._getSetting('azureKey') || process.env.AZURE_SPEECH_KEY) &&
      (this._getSetting('azureRegion') || process.env.AZURE_SPEECH_REGION));

    if (hasAzure) {
      return 'azure';
    }

    return 'whisper';
  }

  _getSetting(key) {
    const value = this.runtimeSettings[key];
    return value === '' ? null : value;
  }
}

// Feature areas live in speech/ and are mixed in (same pattern as src/main/app-controller.js).
Object.assign(
  SpeechService.prototype,
  require('./speech/streaming'),
  require('./speech/whisper-config'),
  require('./speech/whisper-capture')
);

module.exports = new SpeechService();
