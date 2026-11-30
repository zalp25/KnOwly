/**
 * Speech → one AI request per spoken question. Mixed into AppController.
 *
 * VAD emits a transcript per natural pause, but one question can still arrive
 * as several fragments (mid-thought pauses). Fragments are shown right away
 * and buffered; the AI is asked once the speaker has paused for
 * VOICE_PAUSE_MS. That stops one spoken line from producing several slow,
 * half-answered requests.
 */
const speechService = require('../services/speech.service');
const sessionManager = require('../managers/session.manager');
const windowManager = require('../managers/window.manager');
const { SOURCE_LABELS } = require('../core/language');
const logger = require('../core/logger').createServiceLogger('VOICE');

const DEFAULT_PAUSE_MS = 800;

module.exports = {
  initVoice() {
    this._utteranceBuffer = '';
    this._utteranceLastSource = null;
    this._utteranceTimer = null;
    this._utteranceDispatchInFlight = false;
  },

  voicePauseMs() {
    const ms = parseInt(process.env.VOICE_PAUSE_MS || '', 10);
    return Number.isFinite(ms) ? Math.min(8000, Math.max(300, ms)) : DEFAULT_PAUSE_MS;
  },

  /** "auto" = straight to the AI, "input" = into the chat input box. */
  voiceSendMode() {
    return process.env.VOICE_SEND_MODE === 'input' ? 'input' : 'auto';
  },

  // ── Transcript history (windows/transcripts.html) ──────────────────────

  /** Everything recognition heard, newest last (max 300, this session only). */
  getTranscriptLog() {
    return (this._transcriptLog || []).slice();
  },

  logTranscript(source, text) {
    this._transcriptLog = this._transcriptLog || [];
    this._transcriptSeq = (this._transcriptSeq || 0) + 1;
    const entry = { id: this._transcriptSeq, at: Date.now(), source, text, status: 'pending', reason: '' };
    this._transcriptLog.push(entry);
    if (this._transcriptLog.length > 300) this._transcriptLog.splice(0, this._transcriptLog.length - 300);
    this._pendingTranscriptIds = [...(this._pendingTranscriptIds || []), entry.id];
    windowManager.broadcastToAllWindows('transcript-log', { type: 'add', entry });
  },

  /** What happened to the utterance being dispatched: answered | skipped | input. */
  noteVoiceOutcome(status, reason = '') {
    const ids = this._dispatchIds || [];
    this._dispatchIds = [];
    if (!ids.length) return;
    (this._transcriptLog || []).forEach((e) => { if (ids.includes(e.id)) { e.status = status; e.reason = reason; } });
    windowManager.broadcastToAllWindows('transcript-log', { type: 'update', ids, status, reason });
  },

  /**
   * Transcript history actions: 'insert' puts the text into the chat input,
   * 'ask' sends it to the AI (no question filter: the user chose it).
   * Without an id the text is the user's own question (logged as typed).
   */
  async transcriptAction({ action, id, text } = {}) {
    const entry = id ? (this._transcriptLog || []).find((e) => e.id === id) : null;
    const question = String((entry ? entry.text : text) || '').trim();
    if (!question) return { ok: false };
    if (action === 'insert') {
      this.sendToChatWindow('chat-insert-text', { text: question });
      this.showChatWindow();
      return { ok: true };
    }
    if (action !== 'ask') return { ok: false };
    if (!entry) this.logTranscript('typed', question);
    const ids = entry ? [entry.id] : this._pendingTranscriptIds.slice(-1);
    if (!entry) this._pendingTranscriptIds = this._pendingTranscriptIds.slice(0, -1);
    this._dispatchIds = ids;
    if (this.getResponseTarget() !== 'overlay') this.showChatWindow();
    await this.processTranscriptionWithLLM(question, sessionManager.getOptimizedHistory(), { skipFilter: true });
    return { ok: true };
  },

  clearTranscriptLog() {
    this._transcriptLog = [];
    windowManager.broadcastToAllWindows('transcript-log', { type: 'reset', entries: [] });
  },

  /** Answer only questions and requests, skip filler and small talk (on unless set to false). */
  voiceOnlyQuestions() {
    return String(process.env.VOICE_ONLY_QUESTIONS || 'true').toLowerCase() !== 'false';
  },

  clearUtteranceTimer() {
    if (this._utteranceTimer) {
      clearTimeout(this._utteranceTimer);
      this._utteranceTimer = null;
    }
  },

  /** A transcribed fragment: show it, buffer it, (re)arm the pause timer. */
  handleTranscriptionFragment(text, source = 'mic') {
    const fragment = (text || '').trim();
    if (!fragment) return;
    // The same words twice in a row (a recognizer repeat, or the microphone
    // hearing the speakers) are one utterance, not two.
    const norm = fragment.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (this._utteranceBuffer && norm && norm === this._utteranceLastNorm) return;
    this._utteranceLastNorm = norm;
    this.logTranscript(source === 'system' ? 'system' : 'mic', fragment);

    // System sound = the other person, mic = the user.
    const speaker = source === 'system' ? 'system' : 'mic';
    const label = SOURCE_LABELS[speaker];
    const labeled = `[${label}]: ${fragment}`;

    sessionManager.addUserInput(labeled, 'speech');
    // Nothing goes into the chat yet: whether this becomes a chat message
    // (with a request) or text in the input box is decided only when the
    // utterance is dispatched (dispatchCoalescedUtterance). Until then the
    // "voice pending" bar shows it.

    // Same speaker → join the line; a new speaker starts a new labelled line.
    if (!this._utteranceBuffer) {
      this._utteranceBuffer = labeled;
    } else if (this._utteranceLastSource === speaker) {
      this._utteranceBuffer = `${this._utteranceBuffer} ${fragment}`;
    } else {
      this._utteranceBuffer = `${this._utteranceBuffer}\n${labeled}`;
    }
    this._utteranceLastSource = speaker;
    this.clearUtteranceTimer();

    // Manual capture: mic and system transcripts both arrive after stop and
    // are sent together on "transcription-complete".
    if (speechService.isManualCaptureMode()) return;

    if (!this._utteranceStartedAt) this._utteranceStartedAt = Date.now();
    this._lastInterim = {};
    this.armUtteranceTimer();
  },

  /** Start (or restart) the pause countdown for the buffered utterance. */
  armUtteranceTimer() {
    this.clearUtteranceTimer();
    const pauseMs = this.voicePauseMs();
    this._utteranceTimer = setTimeout(() => {
      this._utteranceTimer = null;
      this.dispatchCoalescedUtterance();
    }, pauseMs);
    this.sendToChatWindow('voice-pending', { text: this._utteranceBuffer, pauseMs, mode: this.voiceSendMode() });
  },

  /**
   * Partial text from a streaming recognizer = the person is still talking.
   * The pause is counted from the last finished phrase, so without this a
   * long second phrase let the timer fire mid-sentence and send only the
   * first part. New partial text restarts the countdown (unchanged partials,
   * which some services repeat in silence, do not), up to MAX_HOLD_MS (3 min).
   */
  holdUtteranceForSpeech(text, source = 'mic') {
    if (!this._utteranceTimer || !this._utteranceBuffer) return;
    const t = String(text || '').trim();
    this._lastInterim = this._lastInterim || {};
    if (!t || this._lastInterim[source] === t) return;
    this._lastInterim[source] = t;
    const MAX_HOLD_MS = 180000; // long dictation or reading stays one request
    if (this._utteranceStartedAt && Date.now() - this._utteranceStartedAt > MAX_HOLD_MS) return;
    this.armUtteranceTimer();
  },

  /**
   * The one place where voice delivery is decided, for every provider (Azure,
   * Whisper; mic and system sound all arrive via handleTranscriptionFragment):
   *   "input" → the text only goes into the chat input box;
   *   "auto"  → processTranscriptionWithLLM() shows it as a chat message with
   *             the thinking panel and sends the request.
   * While a previous request is still running the buffer is left alone; that
   * request picks it up when it finishes, so requests never overlap.
   */
  async dispatchCoalescedUtterance(forceSend = false) {
    if (this._utteranceDispatchInFlight) return;
    const combined = this._utteranceBuffer.trim();
    if (!combined) return;
    // The lines of this utterance get its outcome (answered / skipped / input)
    this._dispatchIds = this._pendingTranscriptIds || [];
    this._pendingTranscriptIds = [];
    this._utteranceBuffer = '';
    this._utteranceLastSource = null;
    this._utteranceStartedAt = 0;
    this._lastInterim = {};
    this.sendToChatWindow('voice-pending', { text: '' });
    // The knowledge base changed while listening: a pause is the moment to
    // reconnect the stream with the new vocabulary (preferences.js).
    if (this._vocabularyRestartPending) {
      this._vocabularyRestartPending = false;
      this.restartListeningIfActive({ quiet: true });
    }

    // "Into the chat input": the user edits / adds to it and sends it themselves.
    if (!forceSend && this.voiceSendMode() === 'input') {
      const plain = combined.replace(/^\[[^\]]+\]:\s*/gm, '').replace(/\n+/g, ' ').trim();
      // The same filter as for answers: filler and small talk stay out of the input box
      if (this.voiceOnlyQuestions()) {
        const ids = this._dispatchIds;
        const verdict = await require('../services/llm.service').classifyUtterance(combined);
        this._dispatchIds = ids;
        if (!verdict.answer) {
          this.noteVoiceOutcome('skipped', verdict.reason);
          return;
        }
      }
      this.sendToChatWindow('chat-insert-text', { text: plain });
      this.showChatWindow();
      this.noteVoiceOutcome('input');
      return;
    }

    this._utteranceDispatchInFlight = true;
    try {
      await this.processTranscriptionWithLLM(combined, sessionManager.getOptimizedHistory());
    } catch (error) {
      logger.error('Failed to process transcription', { error: error.message });
    } finally {
      this._utteranceDispatchInFlight = false;
      // Speech that came during the answer waits for its own pause too
      // (it used to be sent at once, cutting a phrase that was still going on)
      if (this._utteranceBuffer.trim() && !this._utteranceTimer) this.armUtteranceTimer();
    }
  },

  /** Hotkey: send the pending voice request now, or the typed chat message. */
  sendVoiceNow() {
    this.clearUtteranceTimer();
    if (this._utteranceBuffer.trim()) return this.dispatchCoalescedUtterance(true);
    this.sendToChatWindow('chat-submit', {});
    return null;
  },

  toggleVoiceSendMode() {
    const next = this.voiceSendMode() === 'auto' ? 'input' : 'auto';
    this.setQuickSetting({ voiceSendMode: next });
    this.toast(next === 'auto' ? 'Голосові запити: одразу до ШІ' : 'Голосові запити: в поле вводу чату');
  },

  /** Hotkey / mic button: start or stop listening. */
  toggleSpeechRecognition() {
    if (!speechService.isAvailable()) {
      logger.warn('Speech recognition unavailable; toggle ignored');
      windowManager.broadcastToAllWindows('speech-status', { status: 'Speech recognition unavailable', available: false });
      windowManager.broadcastToAllWindows('speech-availability', { available: false });
      return;
    }
    try {
      if (speechService.getStatus().isRecording) {
        speechService.stopRecording();
      } else {
        speechService.startRecording();
        windowManager.showChatWindow();
      }
    } catch (error) {
      logger.error('Error toggling speech recognition', { error: error.message });
    }
  },

  /**
   * "Що слухати" changed: what is captured (mic / system sound / one program)
   * is decided when a recording starts, so a recording in progress is
   * restarted with the new sources instead of silently keeping the old ones.
   */
  restartListeningIfActive({ quiet = false } = {}) {
    if (!speechService.isRecording) return;
    const LABELS = { mic: 'лише мікрофон', system: 'лише системний звук', both: 'мікрофон і системний звук' };
    speechService.once('recording-stopped', () => {
      // Whisper may still be transcribing the last phrase; wait for it (max ~10 s).
      let tries = 0;
      const start = () => {
        if (speechService.isProcessingAudio && tries++ < 50) {
          setTimeout(start, 200);
          return;
        }
        speechService.startRecording();
        if (!quiet) this.toast(`Слухаю: ${LABELS[speechService.getListenMode()] || speechService.getListenMode()}`);
      };
      setTimeout(start, 150);
    });
    speechService.stopRecording();
  },

  /** Recompute availability and tell every window (mic button visibility). */
  broadcastSpeechAvailability() {
    this.noteSpeechAvailability();
    windowManager.broadcastToAllWindows('speech-availability', { available: this.speechAvailable });
  },

  /** Availability after a speech event; the bar chip turns red when it is lost. */
  noteSpeechAvailability() {
    const before = this.speechAvailable;
    const checked = this._speechChecked;
    this.speechAvailable = speechService.isAvailable();
    this._speechChecked = true;
    if (before !== this.speechAvailable || !checked) this.broadcastQuickState();
  },

  /** Speech service events → windows and the AI. */
  wireSpeechEvents(appAudio, binDir) {
    speechService.on('recording-started', (payload) => {
      windowManager.handleRecordingStarted(payload);
      // Listening to one program: captured here, fed in as the 'system' source.
      if (payload && payload.systemAudioApp) {
        appAudio.setBinDir(binDir);
        appAudio.start(payload.systemAudioApp, (chunk) => speechService.handleAudioChunkFromRenderer(chunk, 'system'))
          .then((result) => {
            if (!result.ok) this.toast(`Не вдалося слухати «${payload.systemAudioApp}»: ${result.error}`);
          });
      }
    });

    speechService.on('recording-stopped', () => {
      appAudio.stop();
      windowManager.handleRecordingStopped();
    });

    speechService.on('transcription', (text, meta) => this.handleTranscriptionFragment(text, meta && meta.source));

    // Manual mode: mic + system transcripts arrive after stop; answer once.
    speechService.on('transcription-complete', () => {
      if (speechService.isManualCaptureMode()) this.dispatchCoalescedUtterance();
    });

    speechService.on('interim-transcription', (text, meta) => {
      // Still speaking: do not send the buffered part yet
      this.holdUtteranceForSpeech(text, (meta && meta.source) || 'mic');
      const label = SOURCE_LABELS[(meta && meta.source) || 'mic'] || SOURCE_LABELS.mic;
      windowManager.broadcastToAllWindows('interim-transcription', { text: `${label}: ${text}` });
    });

    speechService.on('status', (status) => {
      this.noteSpeechAvailability();
      windowManager.broadcastToAllWindows('speech-status', { status, available: this.speechAvailable });
      windowManager.broadcastToAllWindows('speech-availability', { available: this.speechAvailable });
    });

    speechService.on('error', (error) => {
      this.noteSpeechAvailability();
      windowManager.broadcastToAllWindows('speech-error', { error, available: this.speechAvailable });
    });
  }
};
