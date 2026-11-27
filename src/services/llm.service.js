const https = require('https');
const net = require('net');
const logger = require('../core/logger').createServiceLogger('LLM');
const config = require('../core/config');
const { promptLoader, PromptLoader } = require('../core/prompt-loader');
const { responseLanguageDirective, SPEAKER_SOURCES_DIRECTIVE, TRANSCRIPTION_ERRORS_DIRECTIVE } = require('../core/language');
const providers = require('./providers');
const Usage = require('../core/usage');
const RequestContext = require('../core/request-context');
const { buildAnswerStyleDirective, answerStyleReminder, REMINDER_MARK } = require('../core/answer-style');
const knowledgeSelect = require('../core/knowledge-select');
const sessionManager = require('../managers/session.manager');

/** AUTO_SCREENSHOT=auto (default): the AI may ask for a screenshot of the screen. */
function autoScreenshotEnabled() {
  return String(process.env.AUTO_SCREENSHOT || 'auto').toLowerCase() !== 'off';
}

/** A streamed answer already reached the screen: retrying would duplicate text and cost. */
class PartialStreamError extends Error {
  constructor(cause) {
    super(cause && cause.message ? cause.message : String(cause));
    this.name = 'PartialStreamError';
    this.cause = cause;
  }
}

// Voice filter (classifyUtterance): a question mark or a question / request
// word near the start means "answer" without asking the model.
const QUESTION_HINT = /\?|^(?:\S+\s+){0,4}(що|як|чому|навіщо|нащо|коли|де|куди|звідки|хто|який|яка|яке|які|котр\S*|скільки|чи|поясни\S*|розкаж\S*|напиш\S*|покаж\S*|порівня\S*|наведи|допомож\S*|переклад\S*|розв'?яж\S*|дай|назви|визнач\S*|опиши|можеш|можете|что|как|почему|зачем|какой|какая|какие|сколько|объясн\S*|расскаж\S*|напиши|помоги|what|how|why|when|where|who|which|explain|tell|write|show|compare|solve|help|define|describe|translate|can you|could you|give me|list)(?=[\s,.:;!…]|$)/iu;
// (\b is ASCII-only in JS, so word ends are spelled out above.) Utterances made
// only of these words are filler: no call, no answer.
const FILLER_WORDS = new Set(('ага угу ок окей ok okay так ні ну ясно зрозуміло зрозумів зрозуміла дякую спасибі добре ' +
  'ладно хм ем еее да понял поняла спасибо yeah yes no right sure thanks ясненько супер класно ну так').split(' '));
const isFiller = (text) => {
  const words = text.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.every((w) => FILLER_WORDS.has(w));
};

class LLMService {
  constructor() {
    this._client = null;
    this._apiKey = null;
    this.model = null;
    this.isInitialized = false;
    this.requestCount = 0;
    this.errorCount = 0;
    
    require('../main/startup-trace').span('llm initializeClient', () => this.initializeClient());
  }

  initializeClient() {
    const apiKey = config.getApiKey('GEMINI');
    
    if (!apiKey || apiKey === 'your-api-key-here') {
      logger.warn('Gemini API key not configured', { 
        keyExists: !!apiKey,
        isPlaceholder: apiKey === 'your-api-key-here'
      });
      return;
    }

    try {
      // The Gemini SDK itself loads on first use (see the client getter).
      this._client = null;
      this._apiKey = apiKey;
      
      // GEMINI_MODEL in .env overrides the default from config.js
      this.model = this.getPrimaryModel();
      this.isInitialized = true;
      
      logger.info('Gemini AI client initialized successfully', {
        model: this.model
      });
    } catch (error) {
      logger.error('Failed to initialize Gemini client', { 
        error: error.message 
      });
    }
  }

  /**
   * The Gemini client, created on first use. @google/genai is a large bundle
   * (0.15-0.25 s warm, ~3.4 s with a cold disk cache) and most sessions with
   * another provider never need it.
   */
  get client() {
    if (!this._client && this._apiKey) {
      const { GoogleGenAI } = require('@google/genai');
      this._client = new GoogleGenAI({ apiKey: this._apiKey });
    }
    return this._client;
  }

  getGenerationConfig(overrides = {}) {
    const defaults = config.get('llm.gemini.generation') || {};
    const fallback = {
      temperature: 0.7,
      topK: 40,
      topP: 0.95,
      maxOutputTokens: 4096,
      thinkingConfig: { thinkingBudget: 0 }
    };

    const merged = { ...fallback, ...defaults, ...overrides };
    return Object.fromEntries(
      Object.entries(merged).filter(([, value]) => value !== undefined && value !== null)
    );
  }

  applyGenerationDefaults(request, overrides = {}) {
    request.generationConfig = this.getGenerationConfig({ ...(request.generationConfig || {}), ...overrides });
    return request;
  }

  extractTextFromCandidates(response) {
    // New @google/genai SDK exposes response.text as a convenience getter.
    if (response && typeof response.text === 'string' && response.text.trim().length > 0) {
      return {
        text: response.text.trim(),
        candidate: response.candidates?.[0] || null,
        finishReason: response.candidates?.[0]?.finishReason || null
      };
    }

    const candidates = Array.isArray(response?.candidates)
      ? response.candidates
      : Array.isArray(response)
        ? response
        : [];

    if (!candidates.length) {
      throw new Error('No candidates in Gemini response');
    }

    const candidateWithText = candidates.find(candidate => {
      const parts = candidate?.content?.parts;
      return Array.isArray(parts) && parts.some(part => typeof part.text === 'string' && part.text.trim().length > 0);
    });

    if (!candidateWithText) {
      const finishReasons = candidates.map(c => c.finishReason || 'unknown').join(', ');
      throw new Error(`No text parts in candidates. Finish reasons: ${finishReasons}`);
    }

    const textParts = candidateWithText.content.parts
      .filter(part => typeof part.text === 'string' && part.text.trim().length > 0)
      .map(part => part.text.trim());

    if (!textParts.length) {
      throw new Error(`Candidate parts missing text after filtering: ${JSON.stringify(candidateWithText)}`);
    }

    const text = textParts.join('\n');

    return {
      text,
      candidate: candidateWithText,
      finishReason: candidateWithText.finishReason || null
    };
  }

  /**
   * Process an image directly with Gemini using the active skill prompt.
   * The image buffer is sent as inlineData alongside a concise instruction.
   * For image-based queries, we include the skill prompt (e.g., DSA) as systemInstruction.
   * @param {Buffer} imageBuffer - PNG/JPEG image bytes
   * @param {string} mimeType - e.g., 'image/png' or 'image/jpeg'
   * @param {string} activeSkill - current knowledge base (file name in knowledge/)
   * @param {Array} sessionMemory - optional (not required for image)
   * @param {string|null} programmingLanguage - optional language context for skills that need it
   * @returns {Promise<{response: string, metadata: object}>}
   */
  async processImageWithSkill(imageBuffer, mimeType, activeSkill, sessionMemory = [], programmingLanguage = null, options = {}) {
    if (!this.isReady()) {
      throw new Error(this.notReadyMessage());
    }

    if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
      throw new Error('Invalid image buffer provided to processImageWithSkill');
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      // Build system instruction using the skill prompt (with optional language injection)
      let skillPrompt = promptLoader.getSkillPrompt(activeSkill, programmingLanguage, this.imageKnowledgeOpts(options)) || '';
      // A spoken question with a screenshot: the question may be misheard.
      if (options.fromSpeech) skillPrompt = [skillPrompt, TRANSCRIPTION_ERRORS_DIRECTIVE].filter(Boolean).join('\n\n');

      // Build request with text + image parts
      const base64 = imageBuffer.toString('base64');

      const request = {
        contents: [
          ...this.imageHistory(options),
          {
            role: 'user',
            parts: this.buildImageParts(base64, mimeType, activeSkill, programmingLanguage, options)
          }
        ]
      };

      this.applyGenerationDefaults(request);

      if (skillPrompt && skillPrompt.trim().length > 0) {
        request.systemInstruction = { parts: [{ text: skillPrompt }] };
      }

      // Execute with retries/timeout - try alternative method first for network reliability
      let responseText;
      const preferAlternative = !!config.get('llm.gemini.enableFallbackMethod');
      try {
        if (preferAlternative) {
          logger.debug('Attempting alternative HTTPS method first for reliability');
          responseText = await this.executeAlternativeRequest(request);
        } else {
          responseText = await this.executeRequest(request);
        }
      } catch (error) {
        const secondaryLabel = preferAlternative ? 'primary SDK method' : 'alternative HTTPS method';
        logger.warn(`${preferAlternative ? 'Alternative' : 'Primary'} method failed, trying ${secondaryLabel}`, { error: error.message });
        const secondaryFn = preferAlternative ? this.executeRequest.bind(this) : this.executeAlternativeRequest.bind(this);

        try {
          responseText = await secondaryFn(request);
        } catch (secondaryError) {
          logger.error('Both Gemini request methods failed', {
            firstError: error.message,
            secondError: secondaryError.message
          });
          throw secondaryError;
        }
      }

      // Enforce language in code fences if provided
      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(responseText, programmingLanguage)
        : responseText;

      logger.logPerformance('LLM image processing', startTime, {
        activeSkill,
        imageSize: imageBuffer.length,
        responseLength: finalResponse.length,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          isImageAnalysis: true,
          mimeType
        }
      };
    } catch (error) {
      this.errorCount++;
      logger.error('LLM image processing failed', {
        error: error.message,
        activeSkill,
        requestId: this.requestCount
      });

      if (config.get('llm.gemini.fallbackEnabled')) {
        this.throwIfAuthError(error);
        return this.generateFallbackResponse('[image]', activeSkill);
      }
      throw error;
    }
  }

  async processImageWithSkillStream(imageBuffer, mimeType, activeSkill, sessionMemory = [], programmingLanguage = null, onDelta = null, options = {}) {
    if (!this.isReady()) {
      throw new Error(this.notReadyMessage());
    }

    if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
      throw new Error('Invalid image buffer provided to processImageWithSkillStream');
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      let skillPrompt = promptLoader.getSkillPrompt(activeSkill, programmingLanguage, this.imageKnowledgeOpts(options)) || '';
      // A spoken question with a screenshot: the question may be misheard.
      if (options.fromSpeech) skillPrompt = [skillPrompt, TRANSCRIPTION_ERRORS_DIRECTIVE].filter(Boolean).join('\n\n');
      const base64 = imageBuffer.toString('base64');

      const geminiRequest = {
        contents: [
          ...this.imageHistory(options),
          {
            role: 'user',
            parts: this.buildImageParts(base64, mimeType, activeSkill, programmingLanguage, options)
          }
        ]
      };
      this.applyGenerationDefaults(geminiRequest);
      if (skillPrompt && skillPrompt.trim().length > 0) {
        geminiRequest.systemInstruction = { parts: [{ text: skillPrompt }] };
      }

      const fullText = await this.executeStreamingRequest(geminiRequest, (delta) => {
        if (typeof onDelta === 'function' && delta) {
          onDelta(delta);
        }
      });

      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(fullText, programmingLanguage)
        : fullText;

      logger.logPerformance('LLM image streaming', startTime, {
        activeSkill,
        imageSize: imageBuffer.length,
        responseLength: finalResponse.length,
        requestId: this.requestCount
      });

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          streamed: true,
          isImageAnalysis: true,
          mimeType
        }
      };
    } catch (error) {
      if (RequestContext.isAbort(error)) throw error; // Stop: no non-streaming retry
      if (error instanceof PartialStreamError) throw error.cause || error;
      this.throwIfAuthError(error);
      logger.warn('Streaming image analysis failed, falling back to non-streaming', {
        error: error.message,
        requestId: this.requestCount
      });
      return this.processImageWithSkill(imageBuffer, mimeType, activeSkill, sessionMemory, programmingLanguage, options);
    }
  }

  /**
   * Text + image parts for a screenshot request. options.userText — the
   * question typed in chat next to the screenshot; options.extraImages —
   * more screenshots [{ buffer, mimeType }] attached to the same message.
   */
  buildImageParts(base64, mimeType, activeSkill, programmingLanguage, options = {}) {
    let text = this.formatImageInstruction(activeSkill, programmingLanguage);
    if (options.userText && options.userText.trim()) {
      text += `

The user's question about the image: ${options.userText.trim()}`;
    }
    const parts = [{ text }, { inlineData: { data: base64, mimeType } }];
    for (const img of options.extraImages || []) {
      if (img && Buffer.isBuffer(img.buffer)) {
        parts.push({ inlineData: { data: img.buffer.toString('base64'), mimeType: img.mimeType || 'image/png' } });
      }
    }
    return parts;
  }

  formatImageInstruction(activeSkill, programmingLanguage) {
    const languageTitle = PromptLoader.getLanguageTitle(programmingLanguage);
    const langNote = languageTitle ? ` Use only ${languageTitle} for code.` : '';
    const topic = promptLoader.getSkillTopic(activeSkill);
    const task = topic ? ` as a task on the topic «${topic}»` : '';
    return `Analyze this image${task}. Briefly state the problem or question it shows and give the best answer with an explanation (and the final code if it is a programming task).${langNote}`;
  }

  async processTextWithSkill(text, activeSkill, sessionMemory = [], programmingLanguage = null, knowledgeOpts = undefined) {
    if (!this.isReady()) {
      throw new Error(this.notReadyMessage());
    }

    const startTime = Date.now();
    this.requestCount++;
    
    try {
      logger.info('Processing text with LLM', {
        activeSkill,
        textLength: text.length,
        hasSessionMemory: sessionMemory.length > 0,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      const kopts = knowledgeOpts === undefined ? await this.prepareKnowledge(text, activeSkill) : knowledgeOpts;
      const geminiRequest = this.buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage, kopts);

      const preferAlternative = !!config.get('llm.gemini.enableFallbackMethod');
      let response;
      try {
        if (preferAlternative) {
          logger.debug('Attempting alternative HTTPS method first for text processing');
          response = await this.executeAlternativeRequest(geminiRequest);
        } else {
          response = await this.executeRequest(geminiRequest);
        }
      } catch (error) {
        const secondaryLabel = preferAlternative ? 'primary SDK method' : 'alternative HTTPS method';
        logger.warn(`${preferAlternative ? 'Alternative' : 'Primary'} method failed, trying ${secondaryLabel}`, {
          error: error.message,
          requestId: this.requestCount
        });
        const secondaryFn = preferAlternative ? this.executeRequest.bind(this) : this.executeAlternativeRequest.bind(this);
        try {
          response = await secondaryFn(geminiRequest);
        } catch (secondaryError) {
          logger.error('Both Gemini request methods failed for text processing', {
            firstError: error.message,
            secondError: secondaryError.message,
            requestId: this.requestCount
          });
          throw secondaryError;
        }
      }
      
      // Enforce language in code fences if programmingLanguage specified
      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(response, programmingLanguage)
        : response;

      logger.logPerformance('LLM text processing', startTime, {
        activeSkill,
        textLength: text.length,
        responseLength: finalResponse.length,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false
        }
      };
    } catch (error) {
      this.errorCount++;
      logger.error('LLM processing failed', {
        error: error.message,
        activeSkill,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      if (config.get('llm.gemini.fallbackEnabled')) {
        this.throwIfAuthError(error);
        return this.generateFallbackResponse(text, activeSkill);
      }

      throw error;
    }
  }

  async processTextWithSkillStream(text, activeSkill, sessionMemory = [], programmingLanguage = null, onDelta = null, knowledgeOpts = undefined) {
    if (!this.isReady()) {
      throw new Error(this.notReadyMessage());
    }

    const startTime = Date.now();
    this.requestCount++;

    let kopts = null;
    try {
      kopts = knowledgeOpts === undefined ? await this.prepareKnowledge(text, activeSkill) : knowledgeOpts;
      const geminiRequest = this.buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage, kopts);

      const fullText = await this.executeStreamingRequest(geminiRequest, (delta) => {
        if (typeof onDelta === 'function' && delta) {
          onDelta(delta);
        }
      });

      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(fullText, programmingLanguage)
        : fullText;

      logger.logPerformance('LLM text streaming', startTime, {
        activeSkill,
        textLength: text.length,
        responseLength: finalResponse.length,
        requestId: this.requestCount
      });

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          streamed: true
        }
      };
    } catch (error) {
      if (RequestContext.isAbort(error)) throw error; // Stop: no non-streaming retry
      if (error instanceof PartialStreamError) throw error.cause || error;
      this.throwIfAuthError(error);
      logger.warn('Streaming text failed, falling back to non-streaming', {
        error: error.message,
        requestId: this.requestCount
      });
      return this.processTextWithSkill(text, activeSkill, sessionMemory, programmingLanguage, kopts);
    }
  }

  async processTranscriptionWithIntelligentResponse(text, activeSkill, sessionMemory = [], programmingLanguage = null, knowledgeOpts = undefined) {
    if (!this.isReady()) {
      throw new Error(this.notReadyMessage());
    }

    const startTime = Date.now();
    this.requestCount++;
    
    try {
      logger.info('Processing transcription with intelligent response', {
        activeSkill,
        textLength: text.length,
        hasSessionMemory: sessionMemory.length > 0,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      const kopts = knowledgeOpts === undefined ? await this.prepareKnowledge(text, activeSkill) : knowledgeOpts;
      const geminiRequest = this.buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage, kopts);

      const preferAlternative= !!config.get('llm.gemini.enableFallbackMethod');
      let response;
      try {
        if (preferAlternative) {
          logger.debug('Attempting alternative HTTPS method first for transcription processing');
          response = await this.executeAlternativeRequest(geminiRequest);
        } else {
          response = await this.executeRequest(geminiRequest);
        }
      } catch (error) {
        const secondaryLabel = preferAlternative ? 'primary SDK method' : 'alternative HTTPS method';
        logger.warn(`${preferAlternative ? 'Alternative' : 'Primary'} method failed, trying ${secondaryLabel}`, {
          error: error.message,
          requestId: this.requestCount
        });
        const secondaryFn = preferAlternative ? this.executeRequest.bind(this) : this.executeAlternativeRequest.bind(this);
        try {
          response = await secondaryFn(geminiRequest);
        } catch (secondaryError) {
          logger.error('Both Gemini request methods failed for transcription processing', {
            firstError: error.message,
            secondError: secondaryError.message,
            requestId: this.requestCount
          });
          throw secondaryError;
        }
      }
      
      // Enforce language in code fences if programmingLanguage specified
      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(response, programmingLanguage)
        : response;

      logger.logPerformance('LLM transcription processing', startTime, {
        activeSkill,
        textLength: text.length,
        responseLength: finalResponse.length,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          isTranscriptionResponse: true
        }
      };
    } catch (error) {
      this.errorCount++;
      logger.error('LLM transcription processing failed', {
        error: error.message,
        activeSkill,
        programmingLanguage: programmingLanguage || 'not specified',
        requestId: this.requestCount
      });

      if (config.get('llm.gemini.fallbackEnabled')) {
        this.throwIfAuthError(error);
        return this.generateIntelligentFallbackResponse(text, activeSkill);
      }
      
      throw error;
    }
  }

  /**
   * Normalize all triple-backtick code fences to the selected programming language tag.
   * Does not alter the inner code; only ensures fence language tags are correct.
   */
  enforceProgrammingLanguage(text, programmingLanguage) {
    try {
      const fenceTag = PromptLoader.getLanguageFenceTag(programmingLanguage);
      if (!text || !fenceTag) return text; // "None" = leave code fences alone

      // Replace all triple-backtick fences' language token with the selected tag
      const replacedBackticks = text.replace(/```([^\n]*)\n/g, (match, info) => {
        const current = (info || '').trim();
        // If already the desired fenceTag as the first token, keep as is
        if (current.split(/\s+/)[0].toLowerCase() === fenceTag) return match;
        return '```' + fenceTag + '\n';
      });

      // Optionally normalize tildes fences to backticks with correct tag
      const normalizedTildes = replacedBackticks.replace(/~~~([^\n]*)\n/g, () => '```' + fenceTag + '\n');

      return normalizedTildes;
    } catch (_) {
      return text;
    }
  }

  buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage, knowledgeOpts = null) {
    // Check if we have the new conversation history format

    if (sessionManager && typeof sessionManager.getConversationHistory === 'function') {
      const conversationHistory = this.recentHistory(sessionManager);
      const skillContext = sessionManager.getSkillContext(activeSkill, programmingLanguage, knowledgeOpts);
      return this.buildGeminiRequestWithHistory(text, activeSkill, conversationHistory, skillContext, programmingLanguage);
    }

    // Fallback to old method for compatibility - now with programming language support
    const requestComponents = promptLoader.getRequestComponents(
      activeSkill, 
      text, 
      sessionMemory,
      programmingLanguage
    );

    const request = {
      contents: []
    };

    this.applyGenerationDefaults(request);

    // Use the skill prompt that already has programming language injected
    if (requestComponents.shouldUseModelMemory && requestComponents.skillPrompt) {
      request.systemInstruction = {
        parts: [{ text: requestComponents.skillPrompt }]
      };
      
      logger.debug('Using language-enhanced system instruction for skill', {
        skill: activeSkill,
        programmingLanguage: programmingLanguage || 'not specified',
        promptLength: requestComponents.skillPrompt.length,
        requiresProgrammingLanguage: requestComponents.requiresProgrammingLanguage
      });
    }

    request.contents.push({
      role: 'user',
      parts: [{ text: this.formatUserMessage(text, activeSkill) }]
    });

    return request;
  }

  buildGeminiRequestWithHistory(text, activeSkill, conversationHistory, skillContext, programmingLanguage) {
    const request = {
      contents: []
    };

    this.applyGenerationDefaults(request);

    // Use the skill prompt from context (which may already include programming language)
    if (skillContext.skillPrompt) {
      request.systemInstruction = {
        parts: [{ text: skillContext.skillPrompt }]
      };
      
      logger.debug('Using skill context prompt as system instruction', {
        skill: activeSkill,
        programmingLanguage: programmingLanguage || 'not specified',
        promptLength: skillContext.skillPrompt.length,
        requiresProgrammingLanguage: skillContext.requiresProgrammingLanguage || false,
        hasLanguageInjection: programmingLanguage && skillContext.requiresProgrammingLanguage
      });
    }

    // Add conversation history (excluding system messages and the pending question)
    const conversationContents = this.historyContents(conversationHistory);

    // Add the conversation history
    request.contents.push(...conversationContents);

    // Format and validate the current user input
    const formattedMessage = this.formatUserMessage(text, activeSkill);
    if (!formattedMessage || formattedMessage.trim().length === 0) {
      throw new Error('Failed to format user message or message is empty');
    }

    // Add the current user input
    request.contents.push({
      role: 'user',
      parts: [{ text: formattedMessage }]
    });

    logger.debug('Built Gemini request with conversation history', {
      skill: activeSkill,
      programmingLanguage: programmingLanguage || 'not specified',
      historyLength: conversationHistory.length,
      totalContents: request.contents.length,
      hasSystemInstruction: !!request.systemInstruction,
      requiresProgrammingLanguage: skillContext.requiresProgrammingLanguage || false
    });

    return request;
  }

  buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage, knowledgeOpts = null) {
    // Validate input text first
    const cleanText = text && typeof text === 'string' ? text.trim() : '';
    if (!cleanText) {
      throw new Error('Empty or invalid transcription text provided to buildIntelligentTranscriptionRequest');
    }

    // Check if we have the new conversation history format
    
    if (sessionManager && typeof sessionManager.getConversationHistory === 'function') {
      const conversationHistory = this.recentHistory(sessionManager);
      // The voice prompt embeds the knowledge itself (getIntelligentTranscriptionPrompt);
      // only the language flag is needed here.
      const skillContext = { requiresProgrammingLanguage: true, skillPrompt: null };
      return this.buildIntelligentTranscriptionRequestWithHistory(cleanText, activeSkill, conversationHistory, skillContext, programmingLanguage, knowledgeOpts);
    }

    // Fallback to basic intelligent request
    const request = {
      contents: []
    };

    this.applyGenerationDefaults(request);

    // Add intelligent filtering system instruction
    const intelligentPrompt = this.getIntelligentTranscriptionPrompt(activeSkill, programmingLanguage, knowledgeOpts);
    if (!intelligentPrompt) {
      throw new Error('Failed to generate intelligent transcription prompt');
    }

    request.systemInstruction = {
      parts: [{ text: intelligentPrompt }]
    };

    request.contents.push({
      role: 'user',
      parts: [{ text: cleanText }]
    });

    logger.debug('Built basic intelligent transcription request', {
      skill: activeSkill,
      programmingLanguage: programmingLanguage || 'not specified',
      textLength: cleanText.length,
      hasSystemInstruction: !!request.systemInstruction
    });

    return request;
  }

  buildIntelligentTranscriptionRequestWithHistory(text, activeSkill, conversationHistory, skillContext, programmingLanguage, knowledgeOpts = null) {
    const request = {
      contents: []
    };

    this.applyGenerationDefaults(request);

  // Voice prompt already embeds the knowledge base (knowledge/<skill>.md).
  const intelligentPrompt = this.getIntelligentTranscriptionPrompt(activeSkill, programmingLanguage, knowledgeOpts);
  request.systemInstruction = { parts: [{ text: intelligentPrompt }] };

    // Recent conversation (excluding system messages and the pending utterance fragments)
    const conversationContents = this.historyContents(conversationHistory);

    // Add the conversation history
    request.contents.push(...conversationContents);

    // Validate and add the current transcription
    const cleanText = text && typeof text === 'string' ? text.trim() : '';
    if (!cleanText) {
      throw new Error('Empty or invalid transcription text provided');
    }

    request.contents.push({
      role: 'user',
      parts: [{ text: cleanText }]
    });

    // Ensure we have at least one content item
    if (request.contents.length === 0) {
      throw new Error('No valid content to send to Gemini API');
    }

    logger.debug('Built intelligent transcription request with conversation history', {
      skill: activeSkill,
      programmingLanguage: programmingLanguage || 'not specified',
      historyLength: conversationHistory.length,
      totalContents: request.contents.length,
      hasSkillPrompt: !!skillContext.skillPrompt,
      cleanTextLength: cleanText.length,
      requiresProgrammingLanguage: skillContext.requiresProgrammingLanguage || false
    });

    return request;
  }

  /**
   * Voice prompt = generic voice rules + the active knowledge base
   * (knowledge/<skill>.md, same as typed chat and screenshots) + the
   * programming-language rule + speaker labels. Nothing skill-specific is
   * hardcoded here; with "None" there is no topic filter at all.
   */
  getIntelligentTranscriptionPrompt(activeSkill, programmingLanguage, knowledgeOpts = null) {
    const topic = promptLoader.getSkillTopic(activeSkill);

    const sections = [`# Answering voice questions (transcript)

The input is a transcript of speech. Answer to the point, with sensible brevity, and do not repeat the question.
If a programming task is dictated without code, give a complete working solution right away without asking back; put the final implementation in a code block with a language tag.
The transcript contains speech recognition errors: see «Speech recognition errors» below.`];

    if (topic) {
      sections.push(`## Topic: ${topic}
- If the text is small talk, a greeting or a microphone check and is not about «${topic}», reply with one short line inviting a question on this topic.
- If it is about «${topic}» or follows up an earlier answer, give a full answer: lists, examples, explanations; do not cut it short.`);
    } else {
      sections.push(`- If the text is only a greeting or a microphone check, reply with one short line.
- Otherwise give a full, useful answer to the question.`);
    }

    // Knowledge base content (+ language rule), exactly as for typed chat.
    const knowledge = promptLoader.getSkillPrompt(activeSkill, programmingLanguage, knowledgeOpts);
    if (knowledge) {
      sections.push(topic ? `## Knowledge base «${topic}»\n\n${knowledge}` : knowledge);
    }

    // After the knowledge base: it is the main reference for fixing misheard terms.
    sections.push(TRANSCRIPTION_ERRORS_DIRECTIVE);
    sections.push(SPEAKER_SOURCES_DIRECTIVE);
    return sections.join('\n\n');
  }

  formatUserMessage(text, activeSkill) {
    const topic = promptLoader.getSkillTopic(activeSkill);
    return topic ? `Topic: ${topic}\n\nRequest:\n${text}` : text;
  }

  /**
   * Append the response-language directive to the request's system
   * instruction. Idempotent: the fallback chain may pass the same request
   * object through several execute* methods.
   */
  applyResponseLanguage(request) {
    // Answer language (ANSWER_LANGUAGE, read on every request)
    const directive = responseLanguageDirective();
    if (!request || !directive) return request;
    const parts = (request.systemInstruction && request.systemInstruction.parts) || [];
    const alreadyApplied = parts.some(p => typeof p.text === 'string' && p.text.startsWith('## Response language'));
    if (!alreadyApplied) {
      request.systemInstruction = { parts: [...parts, { text: directive }] };
    }
    // Difficulty / self-check mode / length / specialization (KnOwly Settings → «Відповіді»)
    const style = buildAnswerStyleDirective();
    const current = request.systemInstruction.parts;
    if (style && !current.some((p) => typeof p.text === 'string' && p.text.startsWith('## Answer style'))) {
      request.systemInstruction = { parts: [...current, { text: style }] };
    }
    // The quick style also goes at the end of the current user message, where
    // the model gives it the most weight (see answerStyleReminder).
    const reminder = answerStyleReminder();
    const lastUser = [...(request.contents || [])].reverse().find((c) => c && c.role === 'user' && Array.isArray(c.parts));
    if (reminder && lastUser && !lastUser.parts.some((p) => typeof p.text === 'string' && p.text.includes(REMINDER_MARK))) {
      lastUser.parts.push({ text: reminder });
    }
    return request;
  }

  // ── Token economy (KnOwly Settings → Відповіді → Економія токенів) ──────

  /** How many previous messages go with a request (CONTEXT_HISTORY, 0–40). */
  historyLimit() {
    const v = parseInt(process.env.CONTEXT_HISTORY, 10);
    return Number.isFinite(v) && v >= 0 ? Math.min(v, 40) : 10;
  }

  recentHistory(sessionManager) {
    const limit = this.historyLimit();
    // +6: the pending question (and its voice fragments) is dropped later
    return limit === 0 ? [] : sessionManager.getConversationHistory(limit + 6);
  }

  /**
   * History → request contents. Drops system events and the trailing user
   * entries (the question being asked now is appended separately — without
   * this it went to the AI two or three times), keeps `limit` messages and
   * shortens long old answers unless HISTORY_TRIM=false.
   */
  historyContents(conversationHistory) {
    const limit = this.historyLimit();
    if (!limit) return [];
    const events = (conversationHistory || []).filter((e) => e.role !== 'system'
      && typeof e.content === 'string' && e.content.trim().length > 0);
    while (events.length && events[events.length - 1].role !== 'model') events.pop();
    const recent = events.slice(-limit);
    const trim = String(process.env.HISTORY_TRIM || 'true').toLowerCase() !== 'false';
    const MAX_OLD = 1500;
    return recent.map((event, i) => {
      let text = event.content.trim();
      const isOld = i < recent.length - 2; // the last question + answer stay whole
      if (trim && isOld && event.role === 'model' && text.length > MAX_OLD) {
        text = `${text.slice(0, MAX_OLD)}\n…[answer shortened]`;
      }
      return { role: event.role === 'model' ? 'model' : 'user', parts: [{ text }] };
    });
  }

  imageKnowledgeOpts(options = {}) {
    // Planned by planRequest() (auto screenshot of a chat / voice question)
    if (options && options.knowledgeOpts !== undefined) return options.knowledgeOpts;
    const q = options && typeof options.userText === 'string' ? options.userText.trim() : '';
    const mode = knowledgeSelect.mode();
    // No question typed: the screenshot's topic is unknown, send the base whole
    return q && mode !== 'full' ? { mode: 'smart', query: q } : null;
  }

  /** options.withHistory: the conversation goes with the screenshot (asked from chat / voice). */
  imageHistory(options = {}) {
    if (!options || !options.withHistory) return [];
    try {
      return this.historyContents(this.recentHistory(sessionManager));
    } catch (_) {
      return [];
    }
  }

  /** The previous question (for "and what about..." follow-ups), '' when none. */
  previousQuestion() {
    try {
      const history = sessionManager.getConversationHistory(8).filter((e) => e.role !== 'system');
      while (history.length && history[history.length - 1].role !== 'model') history.pop();
      const lastUser = [...history].reverse().find((e) => e.role === 'user');
      return lastUser ? String(lastUser.content || '').slice(0, 500) : '';
    } catch (_) {
      return '';
    }
  }

  /** Which parts of the knowledge base this request gets (see planRequest). */
  async prepareKnowledge(text, activeSkill) {
    return (await this.planRequest(text, activeSkill, { allowScreen: false })).knowledgeOpts;
  }

  /**
   * Request 1 of 2: a short planning call before the answer.
   *   AUTO_SCREENSHOT=auto -> does the question need the user's screen?
   *   KNOWLEDGE_MODE=ai    -> which sections of the knowledge base are needed
   *                           (the model sees only the table of contents)
   * Knowledge without the planner: full -> whole base, smart -> local keyword
   * match. Any problem (timeout, odd reply) -> no screenshot, local match.
   * Returns { screen: boolean, knowledgeOpts }.
   */
  async planRequest(text, activeSkill, { allowScreen = true } = {}) {
    const mode = knowledgeSelect.mode();
    const previous = this.previousQuestion();
    const query = [text, previous].filter(Boolean).join('\n');
    const local = mode === 'full' ? null : { mode: 'smart', query };

    const wantScreen = allowScreen && autoScreenshotEnabled();
    const md = mode === 'ai' ? promptLoader.readSkillFile(activeSkill) : '';
    const wantSections = !!md && knowledgeSelect.shouldSplit(md);
    // 'ai' with a small base (or none) sends it whole, as before
    const fallback = mode === 'ai' && !wantSections ? null : local;
    if (!wantScreen && !wantSections) return { screen: false, knowledgeOpts: fallback };

    const rules = ['Reply with exactly these lines and nothing else:'];
    if (wantScreen) {
      rules.push("screen: yes or no. Say yes only when the answer depends on what is on the user's screen right now " +
        'and the message does not contain it: it points at something visible ("what is wrong here", "solve this task", ' +
        '"explain this code" with no code given). General questions, follow-ups to earlier answers and small talk: no.');
    }
    if (wantSections) {
      rules.push('sections: numbers of the notes sections needed to answer, comma-separated, or 0 if none are needed. ' +
        'The message may come from speech recognition and contain misheard words: match sections by meaning and by similar-sounding terms.');
    }
    const user = [
      previous ? `Previous question: ${previous}` : '',
      `Message: ${String(text || '').slice(0, 1500)}`,
      wantSections ? `Notes sections:\n${knowledgeSelect.tableOfContents(md)}` : ''
    ].filter(Boolean).join('\n\n');

    const started = Date.now();
    try {
      const reply = await this.quickAsk(rules.join('\n'), user, 48);
      const screen = wantScreen && /screen\s*[:=]\s*(yes|так|true)\b/i.test(reply);
      let knowledgeOpts = fallback;
      if (wantSections) {
        const m = /sections?\s*[:=]\s*([^\n]*)/i.exec(reply) || (!wantScreen ? [null, reply] : null);
        if (m) {
          const count = knowledgeSelect.splitSections(md).sections.length;
          knowledgeOpts = { mode: 'ai', picked: knowledgeSelect.parsePicked(m[1], count) }; // [] = outline only
        }
      }
      // Section titles, not just numbers, so the log shows what the model got.
      const picked = knowledgeOpts && knowledgeOpts.picked;
      const sent = Array.isArray(picked) && md
        ? knowledgeSelect.splitSections(md).sections
          .filter((s) => picked.includes(s.index) || knowledgeSelect.isPinned(s))
          .map((s) => s.title)
        : undefined;
      logger.info('Request planned', { screen, picked, sections: sent, ms: Date.now() - started });
      return { screen, knowledgeOpts };
    } catch (error) {
      logger.warn('Planning request failed; no screenshot, local section match', { error: error.message });
      return { screen: false, knowledgeOpts: fallback };
    }
  }

  /**
   * Voice: is this utterance a question or a request worth answering, or
   * filler / small talk / thinking aloud? Obvious questions pass without a
   * call; the rest get one tiny classification request. Any failure =
   * answer (a missed question is worse than an extra answer).
   * @returns {Promise<{ answer: boolean, reason: string }>}
   */
  async classifyUtterance(text) {
    const plain = String(text || '').replace(/^\[[^\]]+\]:\s*/gm, '').replace(/\s+/g, ' ').trim();
    if (!plain) return { answer: false, reason: 'empty' };
    if (QUESTION_HINT.test(plain)) return { answer: true, reason: 'question words' };
    if (isFiller(plain)) return { answer: false, reason: 'filler' };
    const system = 'You filter speech-to-text from a live conversation (a lecture, an interview, a meeting or a call). ' +
      'Reply with exactly one word: answer or skip.\n' +
      'answer: the text asks a question or makes a request that an assistant should respond to, explicitly or implicitly ' +
      '(a task, "tell me about X", a quiz or interview question, a term the speaker wants explained), even if asked by another person.\n' +
      'skip: filler and acknowledgements ("ага", "зрозумів", "ok"), greetings, small talk, statements or narration that ask for nothing, ' +
      'thinking aloud, unfinished fragments, noise or recognition garbage.';
    try {
      const reply = await this.quickAsk(system, `Text: ${plain.slice(0, 800)}`, 4);
      const skip = /\bskip\b|пропуст/i.test(reply) && !/\banswer\b/i.test(reply);
      return { answer: !skip, reason: skip ? 'model: skip' : 'model: answer' };
    } catch (error) {
      logger.warn('Utterance check failed; answering', { error: error.message });
      return { answer: true, reason: 'check failed' };
    }
  }

  /** One short, non-streamed call with the active provider (6 s limit). */
  async quickAsk(systemText, userText, maxTokens = 48) {
    const request = {
      systemInstruction: { parts: [{ text: systemText }] },
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0, thinkingConfig: { thinkingBudget: 0 } }
    };
    const run = (async () => {
      if (providers.activeProvider() !== 'gemini') {
        return providers.streamGeminiRequest(request, null, { maxTokens: maxTokens + 16 });
      }
      const config = { ...request.generationConfig, systemInstruction: request.systemInstruction };
      if (!this._supportsThinkingBudget(this.model)) delete config.thinkingConfig;
      const response = await this.client.models.generateContent({ model: this.model, contents: request.contents, config });
      Usage.recordGemini(this.model, response.usageMetadata);
      return this.extractTextFromCandidates(response) || response.text || '';
    })();
    let timer = null;
    return Promise.race([
      run,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 6000); })
    ]).finally(() => clearTimeout(timer));
  }

  /** True when the active provider (Gemini, Claude, OpenAI-compatible) can take requests. */
  isReady() {
    return providers.activeProvider() === 'gemini' ? this.isInitialized : providers.hasKey();
  }

  notReadyMessage() {
    const provider = providers.activeProvider();
    return provider === 'gemini'
      ? 'LLM service not initialized. Check Gemini API key configuration.'
      : `Не задано API-ключ для ${providers.PROVIDERS[provider]} (швидкі налаштування → ШІ)`;
  }

  async executeRequest(geminiRequest) {
    this.applyResponseLanguage(geminiRequest);
    if (providers.activeProvider() !== 'gemini') {
      return providers.streamGeminiRequest(geminiRequest, null);
    }
    const maxRetries = config.get('llm.gemini.maxRetries');
    const timeout = config.get('llm.gemini.timeout');
    const primaryModel = this.model;
    const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
    const modelsToTry = [primaryModel, ...fallbackModels];

    logger.debug('Executing Gemini request', {
      hasModel: !!this.model,
      hasClient: !!(this._client || this._apiKey),
      requestKeys: Object.keys(geminiRequest),
      timeout,
      maxRetries,
      modelsToTry,
      nodeVersion: process.version,
      platform: process.platform
    });

    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Request timeout')), timeout)
          );

          logger.debug(`Gemini API attempt ${attempt} starting with model ${modelName}`, {
            timestamp: new Date().toISOString(),
            timeout,
            model: modelName
          });

          const requestPromise = this.client.models.generateContent({
            model: modelName,
            contents: geminiRequest.contents,
            config: this._requestForModel(geminiRequest, modelName).generationConfig,
            systemInstruction: geminiRequest.systemInstruction
          });
          const result = await Promise.race([requestPromise, timeoutPromise]);

          if (!result) {
            throw new Error('Empty response from Gemini API');
          }

          Usage.recordGemini(modelName, result.usageMetadata);
          const { text, finishReason } = this.extractTextFromCandidates(result);

          if (finishReason === 'MAX_TOKENS') {
            logger.warn('Gemini response reached max tokens limit', {
              attempt,
              finishReason,
              model: modelName
            });
          }

          logger.debug('Gemini API request successful', {
            attempt,
            model: modelName,
            responseLength: text.length,
            finishReason
          });

          return text;
        } catch (error) {
          const errorInfo = this.analyzeError(error);
          lastError = error;

          // Enhanced error logging for fetch failures
          if (errorInfo.type === 'NETWORK_ERROR') {
            logger.error('Network error details', {
              attempt,
              model: modelName,
              errorMessage: error.message,
              errorStack: error.stack,
              errorName: error.name,
              nodeEnv: process.env.NODE_ENV,
              electronVersion: process.versions.electron,
              chromeVersion: process.versions.chrome,
              nodeVersion: process.versions.node,
              userAgent: this.getUserAgent()
            });
          }

          logger.warn(`Gemini API attempt ${attempt} failed for model ${modelName}`, {
            error: error.message,
            errorType: errorInfo.type,
            isNetworkError: errorInfo.isNetworkError,
            suggestedAction: errorInfo.suggestedAction,
            remainingAttempts: maxRetries - attempt,
            model: modelName
          });

          // For model-unavailable / overloaded / retired / stalled errors, move
          // to the next fallback model immediately instead of burning retries.
          // Model rejected thinkingBudget (e.g. gemini-3.5-flash-lite): retry
          // the same model right away without it.
          if (this._learnUnsupportedThinking(error, modelName, geminiRequest)) {
            attempt--;
            continue;
          }

          const isModelUnavailable = this.shouldSwitchModel(error, errorInfo);

          if (isModelUnavailable && modelName !== modelsToTry[modelsToTry.length - 1]) {
            logger.info(`Switching to fallback model after ${modelName} unavailable`, {
              model: modelName,
              error: error.message
            });
            break; // exit retry loop for this model and try next model
          }

          if (attempt === maxRetries) {
            break; // exit retry loop for this model and try next model
          }

          // Use exponential backoff with jitter for network errors
          const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
          const delay = baseDelay * attempt + Math.random() * 1000;

          logger.debug(`Waiting ${delay}ms before retry ${attempt + 1}`, {
            baseDelay,
            isNetworkError: errorInfo.isNetworkError,
            model: modelName
          });

          await this.delay(delay);
        }
      }
    }

    const finalErrorInfo = this.analyzeError(lastError);
    const finalError = new Error(`Gemini API failed after trying ${modelsToTry.join(', ')}: ${lastError?.message}`);
    finalError.errorAnalysis = finalErrorInfo;
    finalError.originalError = lastError;
    throw finalError;
  }

  /**
   * Streaming sibling of processTranscriptionWithIntelligentResponse. Emits
   * incremental text via onDelta so the UI can render the answer as it is
   * generated (much faster perceived latency). Returns the same
   * {response, metadata} shape. Falls back to the non-streaming path on any
   * streaming failure so reliability is never worse than before.
   */
  async processTranscriptionWithIntelligentResponseStream(text, activeSkill, sessionMemory = [], programmingLanguage = null, onDelta = null, knowledgeOpts = undefined) {
    if (!this.isReady()) {
      throw new Error(this.notReadyMessage());
    }

    const startTime = Date.now();
    this.requestCount++;

    let kopts = null;
    try {
      kopts = knowledgeOpts === undefined ? await this.prepareKnowledge(text, activeSkill) : knowledgeOpts;
      const geminiRequest = this.buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage, kopts);

      const fullText = await this.executeStreamingRequest(geminiRequest, (delta) => {
        if (typeof onDelta === 'function' && delta) {
          onDelta(delta);
        }
      });

      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(fullText, programmingLanguage)
        : fullText;

      logger.logPerformance('LLM transcription streaming', startTime, {
        activeSkill,
        textLength: text.length,
        responseLength: finalResponse.length,
        requestId: this.requestCount
      });

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          streamed: true,
          isTranscriptionResponse: true
        }
      };
    } catch (error) {
      if (RequestContext.isAbort(error)) throw error; // Stop: no non-streaming retry
      if (error instanceof PartialStreamError) throw error.cause || error;
      this.throwIfAuthError(error);
      logger.warn('Streaming transcription failed, falling back to non-streaming', {
        error: error.message,
        requestId: this.requestCount
      });
      // Non-streaming path returns the same shape; the caller renders it as a
      // single final response.
      return this.processTranscriptionWithIntelligentResponse(text, activeSkill, sessionMemory, programmingLanguage, kopts);
    }
  }

  /** Safely pull the text delta out of a streamed Gemini chunk. */
  _extractChunkText(chunk) {
    try {
      const t = chunk && chunk.text;
      if (typeof t === 'string') {
        return t;
      }
    } catch (_) {
      // `.text` getter can throw on non-text parts; fall through to manual read.
    }
    try {
      const parts = (chunk && chunk.candidates && chunk.candidates[0] &&
        chunk.candidates[0].content && chunk.candidates[0].content.parts) || [];
      return parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
    } catch (_) {
      return '';
    }
  }

  /**
   * Run a streaming Gemini request with the same model-fallback + retry policy
   * as executeRequest. Accumulates and returns the full text; invokes onDelta
   * for each chunk.
   */
  async executeStreamingRequest(geminiRequest, onDeltaRaw) {
    RequestContext.throwIfAborted(); // stopped while planning
    this.applyResponseLanguage(geminiRequest);
    // Once part of the answer is on screen, a retry would print it twice and
    // pay for it twice: surface the error instead (PartialStreamError).
    let streamed = false;
    const onDelta = (delta) => {
      if (delta) streamed = true;
      if (typeof onDeltaRaw === 'function') onDeltaRaw(delta);
    };
    if (providers.activeProvider() !== 'gemini') {
      try {
        return await providers.streamGeminiRequest(geminiRequest, onDelta);
      } catch (error) {
        if (RequestContext.isAbort(error)) throw error;
        throw streamed ? new PartialStreamError(error) : error;
      }
    }
    const maxRetries = config.get('llm.gemini.maxRetries');
    const apiKey = config.getApiKey('GEMINI');
    const primaryModel = this.model;
    const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
    const modelsToTry = [primaryModel, ...fallbackModels];

    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const fullText = await this._streamRequestForModel(geminiRequest, modelName, apiKey, onDelta);

          if (!fullText) {
            throw new Error('Empty streamed response from Gemini API');
          }

          logger.debug('Gemini streaming request successful', {
            attempt,
            model: modelName,
            responseLength: fullText.length
          });

          return fullText;
        } catch (error) {
          if (RequestContext.isAbort(error)) throw error; // Stop: no retry, no fallback model
          if (streamed) throw new PartialStreamError(error);
          const errorInfo = this.analyzeError(error);
          lastError = error;

          logger.warn(`Gemini streaming attempt ${attempt} failed for model ${modelName}`, {
            error: error.message,
            errorType: errorInfo.type,
            remainingAttempts: maxRetries - attempt,
            model: modelName
          });

          // Model rejected thinkingBudget (e.g. gemini-3.5-flash-lite): retry
          // the same model right away without it.
          if (this._learnUnsupportedThinking(error, modelName, geminiRequest)) {
            attempt--;
            continue;
          }

          const isModelUnavailable = this.shouldSwitchModel(error, errorInfo);

          if (isModelUnavailable && modelName !== modelsToTry[modelsToTry.length - 1]) {
            break; // try next fallback model
          }

          if (attempt === maxRetries) {
            break;
          }

          const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
          const delay = baseDelay * attempt + Math.random() * 1000;
          await this.delay(delay);
        }
      }
    }

    throw lastError || new Error('Gemini streaming request failed');
  }

  /**
   * Some models (e.g. gemini-3.5-flash-lite) answer 400 INVALID_ARGUMENT to
   * thinkingConfig.thinkingBudget. Remember them and send requests without it.
   * Returns true when the model was just learned (caller retries once).
   */
  _learnUnsupportedThinking(error, modelName, request) {
    if (!this.modelsWithoutThinkingBudget) {
      this.modelsWithoutThinkingBudget = new Set();
    }
    const message = (error && error.message) || '';
    const hasThinking = !!(request && request.generationConfig && request.generationConfig.thinkingConfig);
    if (hasThinking && /\b400\b/.test(message) && /INVALID_ARGUMENT|invalid argument/i.test(message) &&
        !this.modelsWithoutThinkingBudget.has(modelName)) {
      this.modelsWithoutThinkingBudget.add(modelName);
      logger.info('Model rejects thinkingConfig; retrying without it', { model: modelName });
      return true;
    }
    return false;
  }

  /**
   * thinkingBudget is a Gemini 2.5 setting; Gemini 3.x models (e.g.
   * gemini-3.5-flash-lite) answer 400 INVALID_ARGUMENT to it, on every path
   * including the connection test. Send it only to 2.5 models that have not
   * rejected it.
   */
  _supportsThinkingBudget(modelName) {
    if (this.modelsWithoutThinkingBudget && this.modelsWithoutThinkingBudget.has(modelName)) return false;
    return /^gemini-2\.5/i.test(String(modelName || '').replace(/^models\//, ''));
  }

  /** Request adjusted for a specific model (drops unsupported thinkingConfig). */
  _requestForModel(request, modelName) {
    if (!request.generationConfig || !request.generationConfig.thinkingConfig ||
        this._supportsThinkingBudget(modelName)) {
      return request;
    }
    const { thinkingConfig, ...generationConfig } = request.generationConfig;
    return { ...request, generationConfig };
  }

  getPrimaryModel() {
    const fromEnv = (process.env.GEMINI_MODEL || '').trim();
    return fromEnv || config.get('llm.gemini.model');
  }

  /**
   * Errors where retrying the SAME model is pointless and the next fallback
   * should be tried right away: overloaded (503/429), retired or unknown
   * model (404 "no longer available"), or a stalled request (timeout).
   */
  shouldSwitchModel(error, errorInfo = null) {
    const message = (error && error.message) || '';
    return (errorInfo && errorInfo.type === 'RATE_LIMIT_ERROR') ||
      /\b(503|429|404)\b/.test(message) ||
      message.includes('UNAVAILABLE') ||
      message.includes('high demand') ||
      message.includes('NOT_FOUND') ||
      message.includes('no longer available') ||
      /\b400\b/.test(message) ||
      /timeout/i.test(message);
  }

  _streamRequestForModel(geminiRequest, modelName, apiKey, onDelta) {
    // Idle timeout between streamed chunks: a healthy stream starts in ~1-3s,
    // so a shorter limit lets a stalled model fail over quickly.
    const timeout = config.get('llm.gemini.streamTimeout') || config.get('llm.gemini.timeout');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse`;
    const postData = JSON.stringify(this._requestForModel(geminiRequest, modelName));
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
    // Stop closes the connection before the last chunk with the totals:
    // then the usage is estimated (core/usage.js expect / settle).
    Usage.expect('gemini', modelName, geminiRequest);
    let streamed = '';
    let detachAbort = () => {};

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': this.getUserAgent()
      },
      timeout,
      agent
    };

    return new Promise((resolve, reject) => {
      const req = https.request(url, options, (res) => {
        if (res.statusCode !== 200) {
          let errBody = '';
          res.on('data', (c) => { errBody += c; });
          res.on('end', () => reject(new Error(`HTTP ${res.statusCode}: ${errBody}`)));
          return;
        }

        let fullText = '';
        let buffer = '';
        let usageMeta = null; // the last chunk carries the totals

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line.startsWith('data:')) {
              continue;
            }
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') {
              continue;
            }
            try {
              const json = JSON.parse(payload);
              if (json.usageMetadata) usageMeta = json.usageMetadata;
              const piece = this._extractChunkText(json);
              if (piece) {
                fullText += piece;
                streamed = fullText;
                if (typeof onDelta === 'function') {
                  onDelta(piece);
                }
              }
            } catch (_) {
              // Partial JSON across chunk boundaries is rare with line framing;
              // skip anything that doesn't parse cleanly.
            }
          }
        });

        res.on('end', () => {
          Usage.recordGemini(modelName, usageMeta);
          detachAbort(); // a later Stop belongs to the next request
          Usage.settle(fullText); // no totals in the stream: estimate
          resolve(fullText.trim());
        });
        res.on('error', (error) => reject(new Error(`Streaming response error: ${error.message}`)));
      });

      req.on('error', (error) => reject(new Error(`Streaming request failed: ${error.message}`)));
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Streaming request timeout'));
      });

      // Stop / Esc: close the connection, nothing more is billed after this
      const signal = RequestContext.signal();
      if (signal) {
        if (signal.aborted) { req.destroy(); Usage.settle(''); reject(new RequestContext.AbortedError()); return; }
        const onAbort = () => { req.destroy(); Usage.settle(streamed); reject(new RequestContext.AbortedError()); };
        signal.addEventListener('abort', onAbort, { once: true });
        detachAbort = () => signal.removeEventListener('abort', onAbort);
      }

      req.write(postData);
      req.end();
    });
  }

  getUserAgent() {
    try {
      // Try to get user agent from Electron if available
      if (typeof navigator !== 'undefined' && navigator.userAgent) {
        return navigator.userAgent;
      }
      return `Node.js/${process.version} (${process.platform}; ${process.arch})`;
    } catch {
      return 'Unknown';
    }
  }

  analyzeError(error) {
    const errorMessage = error.message.toLowerCase();
    
    // Network connectivity errors
    if (errorMessage.includes('fetch failed') || 
        errorMessage.includes('network error') ||
        errorMessage.includes('enotfound') ||
        errorMessage.includes('econnrefused') ||
        errorMessage.includes('timeout')) {
      return {
        type: 'NETWORK_ERROR',
        isNetworkError: true,
        suggestedAction: 'Check internet connection and firewall settings'
      };
    }
    
    // API key errors
    if (errorMessage.includes('unauthorized') ||
        errorMessage.includes('invalid api key') ||
        errorMessage.includes('invalid x-api-key') ||
        errorMessage.includes('authentication_error') ||
        errorMessage.includes('api key not valid') ||
        errorMessage.includes('incorrect api key') ||
        /\b40[13]\b/.test(errorMessage) ||
        errorMessage.includes('невірний api-ключ') ||
        errorMessage.includes('forbidden')) {
      return {
        type: 'AUTH_ERROR',
        isNetworkError: false,
        suggestedAction: 'Verify Gemini API key configuration'
      };
    }
    
    // Rate limiting
    if (errorMessage.includes('quota') || 
        errorMessage.includes('rate limit') ||
        errorMessage.includes('too many requests')) {
      return {
        type: 'RATE_LIMIT_ERROR',
        isNetworkError: false,
        suggestedAction: 'Wait before retrying or check API quota'
      };
    }
    
    // Timeout errors
    if (errorMessage.includes('request timeout') || errorMessage.includes('etimedout')) {
      return {
        type: 'TIMEOUT_ERROR',
        isNetworkError: true,
        suggestedAction: 'Check network latency or increase timeout'
      };
    }
    
    return {
      type: 'UNKNOWN_ERROR',
      isNetworkError: false,
      suggestedAction: 'Check logs for more details'
    };
  }

  async checkNetworkConnectivity() {
    const connectivityTests = [
      { host: 'google.com', port: 443, name: 'Google (HTTPS)' },
      { host: 'generativelanguage.googleapis.com', port: 443, name: 'Gemini API Endpoint' }
    ];

    const results = await Promise.allSettled(
      connectivityTests.map(test => this.testNetworkConnection(test))
    );

    const connectivity = {
      timestamp: new Date().toISOString(),
      tests: results.map((result, index) => ({
        ...connectivityTests[index],
        success: result.status === 'fulfilled' && result.value,
        error: result.status === 'rejected' ? result.reason.message : null
      }))
    };

    logger.info('Network connectivity check completed', connectivity);
    return connectivity;
  }

  async testNetworkConnection({ host, port, name }) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      
      const timeout = setTimeout(() => {
        socket.destroy();
        reject(new Error(`Connection timeout to ${host}:${port}`));
      }, 5000);

      socket.on('connect', () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve(true);
      });

      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(new Error(`Connection failed to ${host}:${port}: ${error.message}`));
      });

      socket.connect(port, host);
    });
  }

  /**
   * A rejected API key is not worth a retry or a canned "AI unavailable"
   * answer: the user has to fix the key. Throws an error with a clear
   * message (err.isAuthError = true) so the windows show it as an error.
   */
  throwIfAuthError(error) {
    if (!error || error.isAuthError) {
      if (error) throw error;
      return;
    }
    if (this.analyzeError(error).type !== 'AUTH_ERROR') return;
    const provider = providers.PROVIDERS[providers.activeProvider()];
    const authError = new Error(`API-ключ не прийнято (${provider}). Перевірте ключ у KnOwly Settings → Підключення.`);
    authError.isAuthError = true;
    authError.cause = error;
    throw authError;
  }

  generateFallbackResponse(text, activeSkill) {
    logger.info('Generating fallback response', { activeSkill });

    // Skill-agnostic: knowledge bases live in knowledge/*.md, not in code.
    const response = `AI зараз недоступний. Перевір підключення до інтернету та API-ключ (${providers.PROVIDERS[providers.activeProvider()]}) і спробуй ще раз.`;
    
    return {
      response,
      metadata: {
        skill: activeSkill,
        processingTime: 0,
        requestId: this.requestCount,
        usedFallback: true
      }
    };
  }

  generateIntelligentFallbackResponse(text, activeSkill) {
    logger.info('Generating intelligent fallback response for transcription', { activeSkill });

    // Skill-agnostic heuristic: does this look like a question at all?
    const textLower = text.toLowerCase();
    const questionIndicators = ['how', 'what', 'why', 'when', 'where', 'can you', 'could you', 'should i', '?',
      'як ', 'що ', 'чому', 'коли', 'де ', 'чи ', 'можеш', 'поясни', 'розв\'яж', 'напиши'];
    const seemsLikeQuestion = questionIndicators.some(indicator => textLower.includes(indicator));

    const response = seemsLikeQuestion
      ? `Зараз не вдається обробити запит (AI недоступний). Перевір підключення та API-ключ (${providers.PROVIDERS[providers.activeProvider()]}) і спробуй ще раз.`
      : 'Слухаю. Постав своє запитання.';
    
    return {
      response,
      metadata: {
        skill: activeSkill,
        processingTime: 0,
        requestId: this.requestCount,
        usedFallback: true,
        isTranscriptionResponse: true
      }
    };
  }

  async testConnection() {
    if (providers.activeProvider() !== 'gemini') {
      try {
        return await providers.testActive();
      } catch (error) {
        return { success: false, error: error.message };
      }
    }
    if (!this.isInitialized) {
      return { success: false, error: 'Service not initialized' };
    }

    try {
      // First check network connectivity
      const networkCheck = await this.checkNetworkConnectivity();
      const hasNetworkIssues = networkCheck.tests.some(test => !test.success);
      
      if (hasNetworkIssues) {
        logger.warn('Network connectivity issues detected', networkCheck);
      }

      const generationConfig = this.getGenerationConfig({ temperature: 0, maxOutputTokens: 64 });
      const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
      const modelsToTry = [this.model, ...fallbackModels];

      let lastError = null;
      let result = null;
      let usedModel = null;

      for (const modelName of modelsToTry) {
        try {
          const startTime = Date.now();
          result = await this.client.models.generateContent({
            model: modelName,
            contents: 'Test connection. Please respond with "OK".',
            config: this._requestForModel({ generationConfig }, modelName).generationConfig
          });
          usedModel = modelName;
          const latency = Date.now() - startTime;
          const { text } = this.extractTextFromCandidates(result);

          logger.info('Connection test successful', {
            response: text,
            latency,
            model: usedModel,
            networkCheck: hasNetworkIssues ? 'issues_detected' : 'healthy'
          });

          return {
            success: true,
            response: text,
            latency,
            model: usedModel,
            networkConnectivity: networkCheck
          };
        } catch (error) {
          lastError = error;
          logger.warn(`Connection test failed for model ${modelName}`, {
            error: error.message,
            model: modelName
          });

          const isModelUnavailable = error.message.includes('503') ||
            error.message.includes('UNAVAILABLE') ||
            error.message.includes('high demand') ||
            error.message.includes('quota') ||
            error.message.includes('rate limit');

          if (!isModelUnavailable && modelName === this.model) {
            // Primary model failed for a non-availability reason; don't hide it
            break;
          }
        }
      }

      throw lastError || new Error('Connection test failed on all models');
    } catch (error) {
      const errorAnalysis = this.analyzeError(error);
      logger.error('Connection test failed', {
        error: error.message,
        errorAnalysis
      });

      // Map raw SDK errors to user-friendly messages. The wizard only
      // surfaces `error`, so any raw SDK error string would land in the
      // UI verbatim.
      const friendlyError = this._friendlyTestError(error, errorAnalysis);

      return {
        success: false,
        error: friendlyError,
        errorType: errorAnalysis?.type || 'UNKNOWN',
        errorAnalysis,
        networkConnectivity: await this.checkNetworkConnectivity().catch(() => null)
      };
    }
  }

  /**
   * Translate raw SDK / network errors into something a user can act on.
   */
  _friendlyTestError(error, analysis) {
    const type = analysis?.type;
    const raw = (error?.message || '').toLowerCase();

    if (type === 'NETWORK_ERROR' || raw.includes('fetch failed') || raw.includes('enotfound')) {
      return 'Cannot reach Google servers. Check your internet connection, firewall, or VPN settings.';
    }
    if (type === 'AUTH_ERROR' || raw.includes('api key') || raw.includes('401') || raw.includes('403')) {
      return 'Invalid API key or insufficient permissions. Double-check the key at aistudio.google.com/apikey.';
    }
    if (type === 'RATE_LIMIT_ERROR' || raw.includes('429') || raw.includes('quota')) {
      return 'Rate limit or quota exceeded. Wait a moment or check your Google Cloud billing.';
    }
    if (type === 'TIMEOUT_ERROR') {
      return 'Request timed out. The Google API may be slow or unreachable right now.';
    }
    if (type === 'MODEL_ERROR' || raw.includes('model') || raw.includes('404')) {
      return 'The configured Gemini model is unavailable. Try a different model in Settings.';
    }
    if (raw.includes('503') || raw.includes('unavailable') || raw.includes('high demand')) {
      return 'Gemini is experiencing high demand. Please wait a moment and try again.';
    }
    // Fall back to a stripped-down raw message (no SDK prefix noise)
    return (error?.message || 'Connection failed').replace(/^\[(GoogleGenerativeAI|GoogleGenAI) Error\]:\s*/i, '');
  }

  updateApiKey(newApiKey) {
    process.env.GEMINI_API_KEY = newApiKey;
    this.isInitialized = false;
    this.initializeClient();
    
    logger.info('API key updated and client reinitialized');
  }

  getStats() {
    return {
      isInitialized: this.isReady(),
      provider: providers.activeProvider(),
      model: providers.activeModel(),
      requestCount: this.requestCount,
      errorCount: this.errorCount,
      successRate: this.requestCount > 0 ? ((this.requestCount - this.errorCount) / this.requestCount) * 100 : 0,
      config: config.get('llm.gemini')
    };
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async executeAlternativeRequest(geminiRequest) {
    this.applyResponseLanguage(geminiRequest);
    if (providers.activeProvider() !== 'gemini') {
      return providers.streamGeminiRequest(geminiRequest, null);
    }
    const apiKey = config.getApiKey('GEMINI');
    const primaryModel = this.getPrimaryModel();
    const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
    const modelsToTry = [primaryModel, ...fallbackModels.filter((m) => m !== primaryModel)];

    logger.info('Using alternative HTTPS request method', { modelsToTry });

    let lastError = null;

    for (const modelName of modelsToTry) {
      try {
        const result = await this._executeAlternativeRequestForModel(geminiRequest, modelName, apiKey);
        return result;
      } catch (error) {
        lastError = error;
        logger.warn(`Alternative HTTPS request failed for model ${modelName}`, {
          error: error.message,
          model: modelName
        });

        if (this._learnUnsupportedThinking(error, modelName, geminiRequest)) {
          try {
            return await this._executeAlternativeRequestForModel(geminiRequest, modelName, apiKey);
          } catch (retryError) {
            lastError = retryError;
          }
        }

        const isModelUnavailable = this.shouldSwitchModel(lastError);

        if (!isModelUnavailable && modelName === primaryModel) {
          break;
        }
      }
    }

    throw lastError || new Error('Alternative HTTPS request failed for all models');
  }

  async _executeAlternativeRequestForModel(geminiRequest, modelName, apiKey) {

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

    const postData = JSON.stringify(this._requestForModel(geminiRequest, modelName));

    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': this.getUserAgent()
      },
      timeout: config.get('llm.gemini.timeout'),
      agent
    };

    return new Promise((resolve, reject) => {
      const req = https.request(url, options, (res) => {
        let data = '';
        
        res.on('data', (chunk) => {
          data += chunk;
        });
        
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) {
              reject(new Error(`HTTP ${res.statusCode}: ${data}`));
              return;
            }
            
            const response = JSON.parse(data);
            
            logger.debug('Alternative request response structure', {
              hasResponse: !!response,
              hasCandidates: !!response.candidates,
              candidatesLength: response.candidates?.length,
              responseKeys: Object.keys(response || {}),
              firstCandidateKeys: response.candidates?.[0] ? Object.keys(response.candidates[0]) : []
            });

            Usage.recordGemini(modelName, response.usageMetadata);
            const { text, finishReason } = this.extractTextFromCandidates(response);

            if (finishReason === 'MAX_TOKENS') {
              logger.warn('Gemini alternative response reached max tokens limit', {
                finishReason
              });
            }
            
            logger.info('Alternative request successful', {
              responseLength: text.length,
              statusCode: res.statusCode,
              finishReason
            });
            
            resolve(text.trim());
          } catch (parseError) {
            logger.error('Failed to parse alternative response', {
              error: parseError.message,
              rawResponse: data.substring(0, 500),
              statusCode: res.statusCode
            });
            reject(new Error(`Failed to parse response: ${parseError.message}`));
          }
        });
      });
      
      req.on('error', (error) => {
        reject(new Error(`Alternative request failed: ${error.message}`));
      });
      
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Alternative request timeout'));
      });
      
      req.write(postData);
      req.end();
    });
  }
}

module.exports = new LLMService();