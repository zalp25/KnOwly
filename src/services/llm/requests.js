/**
 * LLMService mixin: building Gemini-shaped requests (all providers get this shape;
 * providers.js converts it): system prompt from the knowledge base, answer style,
 * response language, conversation history, image parts, knowledge slices.
 */
const logger = require('../../core/logger').createServiceLogger('LLM');
const { promptLoader, PromptLoader } = require('../../core/prompt-loader');
const { responseLanguageDirective, SPEAKER_SOURCES_DIRECTIVE, TRANSCRIPTION_ERRORS_DIRECTIVE } = require('../../core/language');
const { buildAnswerStyleDirective, answerStyleReminder, REMINDER_MARK } = require('../../core/answer-style');
const knowledgeSelect = require('../../core/knowledge-select');
const sessionManager = require('../../managers/session.manager');

module.exports = {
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
  },

  formatImageInstruction(activeSkill, programmingLanguage) {
    const languageTitle = PromptLoader.getLanguageTitle(programmingLanguage);
    const langNote = languageTitle ? ` Use only ${languageTitle} for code.` : '';
    const topic = promptLoader.getSkillTopic(activeSkill);
    const task = topic ? ` as a task on the topic «${topic}»` : '';
    return `Analyze this image${task}. Briefly state the problem or question it shows and give the best answer with an explanation (and the final code if it is a programming task).${langNote}`;
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

  formatUserMessage(text, activeSkill) {
    const topic = promptLoader.getSkillTopic(activeSkill);
    return topic ? `Topic: ${topic}\n\nRequest:\n${text}` : text;
  },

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
  },

  // ── Token economy (KnOwly Settings → Відповіді → Економія токенів) ──────

  /** How many previous messages go with a request (CONTEXT_HISTORY, 0–40). */
  historyLimit() {
    const v = parseInt(process.env.CONTEXT_HISTORY, 10);
    return Number.isFinite(v) && v >= 0 ? Math.min(v, 40) : 10;
  },

  recentHistory(sessionManager) {
    const limit = this.historyLimit();
    // +6: the pending question (and its voice fragments) is dropped later
    return limit === 0 ? [] : sessionManager.getConversationHistory(limit + 6);
  },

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
  },

  imageKnowledgeOpts(options = {}) {
    // Planned by planRequest() (auto screenshot of a chat / voice question)
    if (options && options.knowledgeOpts !== undefined) return options.knowledgeOpts;
    const q = options && typeof options.userText === 'string' ? options.userText.trim() : '';
    const mode = knowledgeSelect.mode();
    // No question typed: the screenshot's topic is unknown, send the base whole
    return q && mode !== 'full' ? { mode: 'smart', query: q } : null;
  },

  /** options.withHistory: the conversation goes with the screenshot (asked from chat / voice). */
  imageHistory(options = {}) {
    if (!options || !options.withHistory) return [];
    try {
      return this.historyContents(this.recentHistory(sessionManager));
    } catch (_) {
      return [];
    }
  },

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
  },

  /** Which parts of the knowledge base this request gets (see planRequest). */
  async prepareKnowledge(text, activeSkill) {
    return (await this.planRequest(text, activeSkill, { allowScreen: false })).knowledgeOpts;
  }
};
