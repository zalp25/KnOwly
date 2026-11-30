/**
 * Asking the AI and delivering the answer: typed chat, voice, screenshots.
 * Mixed into AppController (methods use `this`).
 *
 * Every answer is streamed: a "start" event creates the bubble, "chunk"
 * events carry deltas, the final "transcription-llm-response" replaces the
 * bubble with the full text. One messageId ties the three together.
 */
const captureService = require('../services/capture.service');
const llmService = require('../services/llm.service');
const providers = require('../services/providers');
const windowManager = require('../managers/window.manager');
const sessionManager = require('../managers/session.manager');
const logger = require('../core/logger').createServiceLogger('ANSWERS');
const RequestContext = require('../core/request-context');
const Errors = require('../core/errors');
const { t } = require('../i18n');

const VOICE_TARGETS = ['chat', 'overlay', 'both'];
const IMAGE_DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i;
const MAX_ATTACHMENTS = 10;

/** [{ dataUrl }] -> [{ mimeType, buffer }], images only. */
function decodeImages(list) {
  return (Array.isArray(list) ? list : [])
    .map((img) => {
      const m = IMAGE_DATA_URL.exec((img && img.dataUrl) || '');
      return m ? { mimeType: m[1], buffer: Buffer.from(m[2], 'base64') } : null;
    })
    .filter(Boolean)
    .slice(0, MAX_ATTACHMENTS);
}

module.exports = {
  nextMessageId(prefix) {
    this._responseSeq = (this._responseSeq || 0) + 1;
    return `${prefix}-${Date.now()}-${this._responseSeq}`;
  },

  // ── Typed chat ──────────────────────────────────────────────────────────

  /** Text question from the chat; sessionHistory = sessionManager.getOptimizedHistory(). */
  /** Every answer runs cancellable (Stop / Esc / hotkey → stopAnswer). */
  processWithLLM(...args) {
    return RequestContext.runCancellable(() => this.processWithLLMInner(...args)).finally(() => this.checkUsageLimit());
  },

  async processWithLLMInner(text, sessionHistory) {
    let messageId = null; // the chat ends this streamed bubble on error
    let partial = '';
    let overlay = false;
    try {
      sessionManager.addUserInput(text, 'llm_input');
      const programmingLanguage = this.getProgrammingLanguage();
      messageId = this.nextMessageId('chat');
      // Asked in the chat: the answer is always there; the answer window
      // only when "Де показувати відповіді" includes it.
      overlay = this.shouldShowOverlay();
      this.sendStream('transcription-llm-response-start', { messageId, skill: this.activeSkill }, { overlay });
      if (overlay) windowManager.showLLMLoading();

      const planned = await this.planQuestion(text);
      const llmResult = await this.answerPlanned('text', text, planned, sessionHistory.recent, programmingLanguage,
        (delta) => { partial += delta || ''; this.sendStream('transcription-llm-response-chunk', { messageId, delta }, { overlay }); });
      llmResult.metadata = { ...llmResult.metadata, messageId };

      logger.info('Chat answer ready', {
        responseLength: llmResult.response.length,
        skill: this.activeSkill,
        programmingLanguage: programmingLanguage || 'none',
        processingTime: llmResult.metadata.processingTime
      });

      const meta = {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        timing: llmResult.metadata.timing
      };
      sessionManager.addModelResponse(llmResult.response, meta);
      this.broadcastAnswer(llmResult);
      if (overlay) windowManager.showLLMResponse(llmResult.response, meta);
    } catch (error) {
      if (RequestContext.isAbort(error)) {
        this.deliverStopped(partial, messageId, { overlay });
        return;
      }
      logger.error('LLM processing failed', { error: error.message, skill: this.activeSkill });
      windowManager.hideLLMResponse();
      sessionManager.addConversationEvent({
        role: 'system',
        content: `LLM processing failed: ${error.message}`,
        action: 'llm_error',
        metadata: { error: error.message, skill: this.activeSkill }
      });
      this.broadcastLLMError(error.message, messageId);
    }
  },

  /**
   * Screenshots attached in the chat input (mirrored by the chat window).
   * A voice request sent straight to the AI takes them along.
   */
  setChatAttachments(list) {
    this._chatAttachments = (Array.isArray(list) ? list : [])
      .filter((a) => a && typeof a.dataUrl === 'string' && IMAGE_DATA_URL.test(a.dataUrl))
      .slice(0, MAX_ATTACHMENTS);
  },

  /** Take the attached screenshots (decoded) and clear them, here and in the chat. */
  takeChatAttachments() {
    const images = decodeImages(this._chatAttachments || []);
    if (images.length) {
      this._chatAttachments = [];
      this.sendToChatWindow('chat-attachments-sent', { count: images.length });
    }
    return images;
  },

  /** Chat message with screenshots attached: [{ dataUrl }] + typed text. */
  sendChatWithImages(...args) {
    return RequestContext.runCancellable(() => this.sendChatWithImagesInner(...args)).finally(() => this.checkUsageLimit());
  },

  async sendChatWithImagesInner({ text = '', images = [] }) {
    const decoded = decodeImages(images);
    const typed = String(text || '').trim();

    if (!decoded.length) {
      if (typed) {
        sessionManager.addUserInput(typed, 'chat');
        await this.processWithLLMInner(typed, sessionManager.getOptimizedHistory());
      }
      return { success: true };
    }

    sessionManager.addUserInput(typed ? `[скріншот] ${typed}` : '[скріншот]', 'chat');
    const messageId = this.nextMessageId('img');
    // Screenshots sent from the chat are answered in the chat only.
    this.sendStream('transcription-llm-response-start', { messageId, skill: this.activeSkill }, { overlay: false });
    let partial = '';
    try {
      const [first, ...rest] = decoded;
      const llmResult = await llmService.processImageWithSkillStream(
        first.buffer, first.mimeType, this.activeSkill,
        sessionManager.getOptimizedHistory().recent, this.getProgrammingLanguage(),
        (delta) => { partial += delta || ''; this.sendStream('transcription-llm-response-chunk', { messageId, delta }, { overlay: false }); },
        { userText: typed, extraImages: rest }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };
      this.attachAnswerCost(llmResult);
      sessionManager.addModelResponse(llmResult.response, { skill: this.activeSkill, isImageAnalysis: true });
      this.broadcastAnswer(llmResult);
    } catch (error) {
      if (RequestContext.isAbort(error)) {
        this.deliverStopped(partial, messageId);
        return { success: true };
      }
      logger.error('Chat with screenshot failed', { error: error.message });
      this.broadcastLLMError(error.message, messageId);
    }
    return { success: true };
  },

  // ── Screenshots ─────────────────────────────────────────────────────────

  /** Hotkey / bar button. mode "input" attaches the shot to the chat input instead. */
  triggerScreenshot(...args) {
    return RequestContext.runCancellable(() => this.triggerScreenshotInner(...args)).finally(() => this.checkUsageLimit());
  },

  async triggerScreenshotInner(mode = null) {
    if (!this.isReady) {
      logger.warn('Screenshot requested before application ready');
      return;
    }

    if ((mode || this.screenshotSendMode()) === 'input') {
      try {
        const capture = await captureService.captureAndProcess();
        if (!capture.imageBuffer || !capture.imageBuffer.length) throw new Error('Failed to capture screenshot image');
        const mimeType = capture.mimeType || 'image/png';
        this.sendToChatWindow('chat-attach-image', {
          dataUrl: `data:${mimeType};base64,${capture.imageBuffer.toString('base64')}`,
          mimeType
        });
        this.showChatWindow();
      } catch (error) {
        logger.error('Screenshot to chat failed', { error: error.message });
        this.broadcastScreenshotError(error.message);
      }
      return;
    }

    // Where the answer goes: "Де показувати відповіді" (chat / answer window / both).
    const overlay = this.shouldShowOverlay();
    const startTime = Date.now();
    let messageId = null;
    let partial = '';
    try {
      if (overlay) windowManager.showLLMLoading();
      const capture = await captureService.captureAndProcess();
      if (!capture.imageBuffer || !capture.imageBuffer.length) {
        windowManager.hideLLMResponse();
        this.broadcastScreenshotError('Failed to capture screenshot image');
        return;
      }

      messageId = this.nextMessageId('img');
      if (!overlay) this.showChatWindow(); // chat only: bring it up, the answer appears there
      this.sendToResponseTargets('transcription-llm-response-start', { messageId, skill: this.activeSkill });
      const llmResult = await llmService.processImageWithSkillStream(
        capture.imageBuffer,
        capture.mimeType || 'image/png',
        this.activeSkill,
        sessionManager.getOptimizedHistory().recent,
        this.getProgrammingLanguage(),
        (delta) => { partial += delta || ''; this.sendToResponseTargets('transcription-llm-response-chunk', { messageId, delta }); }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };
      this.attachAnswerCost(llmResult);

      const meta = {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        isImageAnalysis: true,
        timing: llmResult.metadata.timing
      };
      sessionManager.addModelResponse(llmResult.response, meta);
      this._lastAnswer = llmResult.response || this._lastAnswer;
      this.sendToResponseTargets('transcription-llm-response', this.answerPayload(llmResult));
      if (overlay) windowManager.showLLMResponse(llmResult.response, meta);
    } catch (error) {
      if (RequestContext.isAbort(error)) {
        this.deliverStopped(partial, messageId, { voice: true });
        return;
      }
      logger.error('Screenshot answer failed', { error: error.message, duration: Date.now() - startTime });
      windowManager.hideLLMResponse();
      if (error.isAuthError) this.broadcastLLMError(error.message);
      else this.broadcastScreenshotError(error.message);
      sessionManager.addConversationEvent({
        role: 'system',
        content: `Screenshot failed: ${error.message}`,
        action: 'ocr_error',
        metadata: { error: error.message }
      });
    }
  },

  // ── Two-step answer: plan, then answer ──────────────────────────────────

  /**
   * Request 1 of 2 (llmService.planRequest): which knowledge sections the
   * question needs and whether it needs the screen. When the AI asks for the
   * screen, a screenshot is taken (KnOwly's own windows are excluded from
   * captures). Returns { plan, image?, mimeType? }.
   */
  async planQuestion(text, { allowScreen = true } = {}) {
    const t0 = Date.now();
    const result = await this.planQuestionInner(text, { allowScreen });
    result.planMs = Date.now() - t0;
    return result;
  },

  async planQuestionInner(text, { allowScreen = true } = {}) {
    const plan = await llmService.planRequest(text, this.activeSkill, { allowScreen });
    if (!plan.screen) return { plan };
    try {
      const capture = await captureService.captureAndProcess();
      if (capture.imageBuffer && capture.imageBuffer.length) {
        this.toast('ШІ дивиться на екран: зроблено знімок');
        return { plan, image: capture.imageBuffer, mimeType: capture.mimeType || 'image/png' };
      }
    } catch (error) {
      logger.warn('Screenshot requested by the AI failed; answering without it', { error: error.message });
    }
    return { plan };
  },

  /** Request 2 of 2: the answer, with the screenshot when the plan asked for one. */
  /**
   * Answer metrics shown under the answer: planning, time to the first
   * token, total time, and thinking time when the provider shows it.
   */
  async answerPlanned(kind, text, planned, history, programmingLanguage, onDelta) {
    const started = Date.now();
    let firstAt = 0;
    const timed = (delta) => {
      if (!firstAt && delta) firstAt = Date.now();
      if (onDelta) onDelta(delta);
    };
    providers.resetStreamStats();
    const result = await this.runPlanned(kind, text, planned, history, programmingLanguage, timed);
    const stats = providers.takeStreamStats();
    const timing = {
      planMs: Number.isFinite(planned.planMs) ? planned.planMs : null,
      firstTokenMs: firstAt ? firstAt - started : null,
      totalMs: Date.now() - started,
      thinkingMs: stats.thinkingMs || null
    };
    result.metadata = { ...(result.metadata || {}), timing };
    this.attachAnswerCost(result); // plan + answer, from the request context
    logger.info('Answer timing', timing);
    return result;
  },

  async runPlanned(kind, text, planned, history, programmingLanguage, onDelta) {
    if (planned.image) {
      return llmService.processImageWithSkillStream(
        planned.image, planned.mimeType, this.activeSkill, history, programmingLanguage, onDelta,
        {
          userText: text,
          knowledgeOpts: planned.plan.knowledgeOpts,
          withHistory: true,
          fromSpeech: kind === 'voice',
          extraImages: planned.extraImages || []
        }
      );
    }
    const run = kind === 'voice'
      ? llmService.processTranscriptionWithIntelligentResponseStream.bind(llmService)
      : llmService.processTextWithSkillStream.bind(llmService);
    return run(text, this.activeSkill, history, programmingLanguage, onDelta, planned.plan.knowledgeOpts);
  },

  // ── Voice ───────────────────────────────────────────────────────────────

  processTranscriptionWithLLM(...args) {
    return RequestContext.runCancellable(() => this.processTranscriptionWithLLMInner(...args)).finally(() => this.checkUsageLimit());
  },

  async processTranscriptionWithLLMInner(text, sessionHistory, { skipFilter = false } = {}) {
    // Hoisted so a fallback answer replaces the same streamed bubble instead
    // of leaving it empty next to a duplicate.
    let messageId = null;
    let partial = '';
    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (cleanText.length < 2) {
      logger.debug('Skipping LLM for empty / very short transcription', { textLength: cleanText.length });
      return;
    }

    // Only questions and requests (KnOwly Settings → Голос і скріншоти → VOICE_ONLY_QUESTIONS)
    if (this.voiceOnlyQuestions() && !skipFilter) {
      const verdict = await llmService.classifyUtterance(cleanText);
      if (!verdict.answer) {
        logger.info('Voice utterance skipped', { reason: verdict.reason, textLength: cleanText.length });
        if (this.noteVoiceOutcome) this.noteVoiceOutcome('skipped', verdict.reason);
        return;
      }
    }
    if (this.noteVoiceOutcome) this.noteVoiceOutcome('answered');

    try {
      logger.info('Answering voice request', { skill: this.activeSkill, textLength: cleanText.length });
      // The chat shows the question (and its thinking panel) only here, when
      // a request is really made: never for text that went into the input box.
      this.sendToResponseTargets('transcription-received', {
        text: cleanText.replace(/^\[([^\]]+)\]:\s*/gm, '$1: '),
        source: 'voice'
      });
      const programmingLanguage = this.getProgrammingLanguage();
      messageId = this.nextMessageId('tr');
      this.sendToResponseTargets('transcription-llm-response-start', { messageId, skill: this.activeSkill });
      if (this.shouldShowOverlay()) windowManager.showLLMLoading();

      // Screenshots attached in the chat go with this voice request. The AI
      // then gets no extra screenshot of its own: the user already chose.
      const attached = this.shotsWithVoice() ? this.takeChatAttachments() : [];
      const planned = await this.planQuestion(cleanText, { allowScreen: !attached.length });
      if (attached.length) {
        planned.image = attached[0].buffer;
        planned.mimeType = attached[0].mimeType;
        planned.extraImages = attached.slice(1);
        sessionManager.addUserInput(`[скріншот ×${attached.length}] надіслано з голосовим запитом`, 'speech');
      }
      const llmResult = await this.answerPlanned('voice', cleanText, planned, sessionHistory.recent, programmingLanguage,
        (delta) => { partial += delta || ''; this.sendToResponseTargets('transcription-llm-response-chunk', { messageId, delta }); });
      llmResult.metadata = { ...llmResult.metadata, messageId };
      this.deliverVoiceAnswer(llmResult, { usedFallback: llmResult.metadata.usedFallback });

      logger.info('Voice answer ready', {
        responseLength: llmResult.response.length,
        programmingLanguage: programmingLanguage || 'none',
        processingTime: llmResult.metadata.processingTime
      });
    } catch (error) {
      if (RequestContext.isAbort(error)) {
        this.deliverStopped(partial, messageId, { voice: true });
        return;
      }
      logger.error('Voice answer failed', { error: error.message, skill: this.activeSkill });
      // A rejected key: say so instead of a canned "AI unavailable" answer.
      if (error.isAuthError) {
        this.broadcastLLMError(error.message, messageId);
        return;
      }
      try {
        const fallback = llmService.generateIntelligentFallbackResponse(cleanText, this.activeSkill);
        if (messageId) fallback.metadata = { ...fallback.metadata, messageId };
        this.deliverVoiceAnswer(fallback, { usedFallback: true, fallbackReason: error.message });
      } catch (fallbackError) {
        logger.error('Fallback response also failed', { error: fallbackError.message });
        sessionManager.addConversationEvent({
          role: 'system',
          content: `Transcription LLM processing failed: ${error.message}`,
          action: 'transcription_llm_error',
          metadata: { error: error.message, skill: this.activeSkill }
        });
        this.broadcastLLMError(error.message, messageId);
      }
    }
  },

  /** Stop / Esc / hotkey: abort every running answer. Returns how many stopped. */
  stopAnswer() {
    const count = RequestContext.cancelAll();
    if (count) logger.info('Answer stopped by the user', { count });
    return count;
  },

  /** A stopped answer keeps what was streamed, marked as stopped (in the interface language). */
  deliverStopped(partial, messageId, { overlay = false, voice = false } = {}) {
    const note = `_${t('Зупинено')}_`;
    const text = String(partial || '').trimEnd();
    const llmResult = { response: text ? `${text}\n\n${note}` : note, metadata: { messageId, stopped: true } };
    if (voice) {
      this.deliverVoiceAnswer(llmResult, { stopped: true });
      return;
    }
    sessionManager.addModelResponse(llmResult.response, { skill: this.activeSkill, stopped: true });
    this.broadcastAnswer(llmResult);
    if (overlay) windowManager.showLLMResponse(llmResult.response, { skill: this.activeSkill, stopped: true });
  },

  deliverVoiceAnswer(llmResult, extraMeta) {
    const meta = {
      skill: this.activeSkill,
      processingTime: llmResult.metadata.processingTime,
      isTranscriptionResponse: true,
      ...extraMeta
    };
    sessionManager.addModelResponse(llmResult.response, meta);
    this._lastAnswer = llmResult.response || this._lastAnswer;
    this.sendToResponseTargets('transcription-llm-response', this.answerPayload(llmResult));
    if (this.shouldShowOverlay()) {
      windowManager.showLLMResponse(llmResult.response, {
        skill: meta.skill,
        processingTime: meta.processingTime,
        usedFallback: meta.usedFallback,
        timing: llmResult.metadata.timing,
        isTranscriptionResponse: true
      });
    }
  },

  /**
   * Where answers go (voice, screenshots; typed chat questions are always
   * answered in the chat too): WHISPER_RESPONSE_TARGET = chat | overlay | both.
   * "overlay" is the answer window under the bar. The env name is historical.
   */
  getResponseTarget() {
    const configured = String(process.env.WHISPER_RESPONSE_TARGET || 'chat').trim().toLowerCase();
    return VOICE_TARGETS.includes(configured) ? configured : 'both';
  },

  shouldShowOverlay() {
    return ['overlay', 'both'].includes(this.getResponseTarget());
  },

  sendToResponseTargets(channel, data) {
    const target = this.getResponseTarget();
    this.sendStream(channel, data, { chat: target !== 'overlay', overlay: target !== 'chat' });
  },

  /**
   * Streaming events (start / chunk) go only to the windows that show this
   * answer, so a chat-only answer never overwrites the answer window.
   */
  sendStream(channel, data, { chat = true, overlay = false } = {}) {
    if (chat) this.sendToChatWindow(channel, data);
    if (overlay) {
      const responseWindow = windowManager.getWindow('llmResponse');
      if (responseWindow && !responseWindow.isDestroyed()) responseWindow.webContents.send(channel, data);
    }
  },

  // ── Delivery ────────────────────────────────────────────────────────────

  answerPayload(llmResult) {
    return {
      response: llmResult.response,
      metadata: llmResult.metadata,
      messageId: llmResult.metadata && llmResult.metadata.messageId,
      skill: this.activeSkill,
      isTranscriptionResponse: true
    };
  },

  /** Final answer to every window (the chat replaces its streamed bubble). */
  broadcastAnswer(llmResult) {
    this._lastAnswer = llmResult.response || this._lastAnswer;
    windowManager.broadcastToAllWindows('transcription-llm-response', this.answerPayload(llmResult));
  },

  /**
   * Errors are shown by the windows themselves: the bar (main-window.js
   * handleLLMError), the chat (error message, ends the streamed bubble) and
   * the answer window (replaces its loading state).
   */
  broadcastLLMError(message, messageId = null) {
    // core/errors.js: what happened, what to do, which settings page fixes it
    const info = Errors.explain(message);
    windowManager.broadcastToAllWindows('llm-error', {
      error: Errors.message(info),
      title: info.title,
      hint: info.hint,
      kind: info.kind,
      page: info.page,
      detail: info.detail,
      messageId,
      timestamp: new Date().toISOString()
    });
    // The provider will not work until this is fixed: the AI chip turns red too
    if (['key', 'billing', 'offline'].includes(info.kind) && typeof this.broadcastQuickState === 'function') {
      this._aiCheck = null;
      this._aiHealth = { state: 'error', reason: info.kind, text: info.title, detail: info.hint };
      this.broadcastQuickState();
      if (info.kind === 'offline') this.checkAiHealth({ delay: 60000 });
    }
  },

  broadcastScreenshotError(message) {
    windowManager.broadcastToAllWindows('ocr-error', { error: message, timestamp: new Date().toISOString() });
  },

  toast(text) {
    windowManager.broadcastToAllWindows('toast', { text });
  },

  sendToChatWindow(channel, data) {
    const chatWindow = windowManager.getWindow('chat');
    if (!chatWindow || chatWindow.isDestroyed()) {
      logger.warn('Chat window unavailable', { channel });
      return;
    }
    chatWindow.webContents.send(channel, data);
  },

  showChatWindow() {
    // Waits for the chat window if it is still being created at startup.
    windowManager.withWindow('chat', (chat) => {
      if (!chat.isVisible()) windowManager.switchToWindow('chat');
      chat.focus();
    });
  }
};
