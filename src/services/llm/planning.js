/**
 * LLMService mixin: the short requests before an answer: the plan (which knowledge
 * sections, whether to look at the screen), the voice filter (answer or skip) and
 * quickAsk, the one-shot small request both use.
 */
const logger = require('../../core/logger').createServiceLogger('LLM');
const config = require('../../core/config');
const { promptLoader } = require('../../core/prompt-loader');
const providers = require('../providers');
const Usage = require('../../core/usage');
const knowledgeSelect = require('../../core/knowledge-select');
const { autoScreenshotEnabled, QUESTION_HINT, isFiller } = require('./shared');

module.exports = {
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
  },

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
  },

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
};
