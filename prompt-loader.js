const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { selectKnowledge } = require('./src/core/knowledge-select');

/**
 * Knowledge bases ("skills") are plain Markdown files in ./knowledge.
 *
 *   knowledge/DSA.md   -> skill "DSA"   (file content = system prompt)
 *   knowledge/None.md  -> skill "None"  (empty = plain request to the AI)
 *
 * Nothing about any particular skill lives in code: the skill id and the name
 * shown in the UI are simply the file name without ".md". Adding a knowledge
 * base = creating a new .md file in that folder; the folder is watched and
 * every window gets the updated list right away. Files are read on every
 * request, so editing a .md file takes effect on the next question.
 */
const KNOWLEDGE_DIR = path.join(__dirname, 'knowledge');
const NONE_SKILL = 'None';

// "none" in the language selector means: don't force any programming language.
const NO_LANGUAGE_VALUES = new Set(['', 'none', 'null', 'off']);

const NO_LANGUAGE_RULE = `## Мова програмування: не задана
- Користувач не обрав мову програмування. Якщо мову названо в запиті або вона видна з умови/шаблону коду — використовуй її.
- Інакше обирай мову, найдоречнішу для задачі, і не продовжуй автоматично мову з попередніх відповідей у цій розмові — налаштування мови могло змінитися.`;

const LANGUAGE_TITLES ={ cpp: 'C++', c: 'C', python: 'Python', java: 'Java', javascript: 'JavaScript', js: 'JavaScript' };
const LANGUAGE_FENCE_TAGS = { cpp: 'cpp', c: 'c', python: 'python', java: 'java', javascript: 'javascript', js: 'javascript' };

class PromptLoader extends EventEmitter {
  constructor(knowledgeDir = KNOWLEDGE_DIR) {
    super();
    this.knowledgeDir = knowledgeDir;
    this.skillPromptSent = new Set();
    this.watcher = null;
    this._watchTimer = null;
    // Kept for backwards compatibility with older callers.
    this.promptsLoaded = true;
  }

  // ── Discovery ──────────────────────────────────────────────────────────

  /** List knowledge bases as [{ id, name }], sorted, "None" first. */
  getSkills() {
    let files = [];
    try {
      files = fs.readdirSync(this.knowledgeDir);
    } catch (error) {
      console.error('Knowledge folder not readable:', this.knowledgeDir, error.message);
    }

    const ids = files
      .filter((file) => file.toLowerCase().endsWith('.md'))
      .map((file) => file.slice(0, -3))
      .filter((id) => id.trim().length > 0);

    if (!ids.some((id) => id.toLowerCase() === NONE_SKILL.toLowerCase())) {
      ids.push(NONE_SKILL); // "None" always exists, even without the file
    }

    ids.sort((a, b) => {
      const aNone = a.toLowerCase() === NONE_SKILL.toLowerCase();
      const bNone = b.toLowerCase() === NONE_SKILL.toLowerCase();
      if (aNone !== bNone) return aNone ? -1 : 1;
      return a.localeCompare(b, undefined, { sensitivity: 'base' });
    });

    return ids.map((id) => ({ id, name: id }));
  }

  /** @returns {Array<string>} skill ids */
  getAvailableSkills() {
    return this.getSkills().map((skill) => skill.id);
  }

  /**
   * Map any spelling ("dsa", "DSA", "dsa.md") to an existing skill id.
   * Returns null when there is no such knowledge base.
   */
  resolveSkillId(skillName) {
    if (!skillName) return null;
    const wanted = String(skillName).trim().replace(/\.md$/i, '').toLowerCase();
    const match = this.getAvailableSkills().find((id) => id.toLowerCase() === wanted);
    return match || null;
  }

  /** Existing skill id, or a sensible default when the name is unknown. */
  normalizeSkillName(skillName) {
    return this.resolveSkillId(skillName) || this.getDefaultSkill();
  }

  /** First real knowledge base, or "None" if the folder is empty. */
  getDefaultSkill() {
    const ids = this.getAvailableSkills();
    return ids.find((id) => id.toLowerCase() !== NONE_SKILL.toLowerCase()) || NONE_SKILL;
  }

  isNoneSkill(skillName) {
    return String(skillName || '').toLowerCase() === NONE_SKILL.toLowerCase();
  }

  /** Display name for UI/prompts; null for "None" (no topic). */
  getSkillTopic(skillName) {
    const id = this.resolveSkillId(skillName);
    if (!id || this.isNoneSkill(id)) return null;
    return id;
  }

  // ── Content ────────────────────────────────────────────────────────────

  /** Raw .md content of a knowledge base ('' for None/empty/missing). */
  readSkillFile(skillName) {
    const id = this.resolveSkillId(skillName);
    if (!id) return '';
    try {
      return fs.readFileSync(path.join(this.knowledgeDir, `${id}.md`), 'utf8').trim();
    } catch (_) {
      return ''; // e.g. virtual "None" without a file
    }
  }

  /**
   * System prompt for a skill: the .md content, plus the programming-language
   * rule when a language is chosen. Returns null when there is nothing to send
   * (None + no language), so the request goes to the AI as-is.
   */
  getSkillPrompt(skillName, programmingLanguage = null, knowledgeOpts = null) {
    let prompt = this.readSkillFile(skillName);
    // Token saving: only the sections this request needs (KNOWLEDGE_MODE)
    if (prompt && knowledgeOpts) prompt = selectKnowledge(prompt, knowledgeOpts);
    const language = PromptLoader.normalizeProgrammingLanguage(programmingLanguage);
    if (language) {
      prompt = this.injectProgrammingLanguage(prompt, language);
    } else {
      // Without this, the model keeps writing the language of its earlier
      // answers (e.g. C++ from before "None" was selected), even with the
      // empty "None" knowledge base.
      prompt = prompt ? `${prompt}\n\n${NO_LANGUAGE_RULE}` : NO_LANGUAGE_RULE;
    }
    prompt = prompt.trim();
    return prompt.length ? prompt : null;
  }

  /** null when no language should be enforced ("none"/empty). */
  static normalizeProgrammingLanguage(language) {
    if (language === undefined || language === null) return null;
    const value = String(language).trim().toLowerCase();
    return NO_LANGUAGE_VALUES.has(value) ? null : value;
  }

  static getLanguageTitle(language) {
    const value = PromptLoader.normalizeProgrammingLanguage(language);
    if (!value) return null;
    return LANGUAGE_TITLES[value] || (value.charAt(0).toUpperCase() + value.slice(1));
  }

  static getLanguageFenceTag(language) {
    const value = PromptLoader.normalizeProgrammingLanguage(language);
    if (!value) return null;
    return LANGUAGE_FENCE_TAGS[value] || value;
  }

  /** Generic (skill-independent) programming-language rule. */
  injectProgrammingLanguage(promptContent, programmingLanguage) {
    const title = PromptLoader.getLanguageTitle(programmingLanguage);
    const fenceTag = PromptLoader.getLanguageFenceTag(programmingLanguage);
    if (!title) return promptContent || '';

    const rule = `## Мова програмування: ${title}
- Якщо у відповіді є код — пиши його ТІЛЬКИ мовою ${title}, без альтернатив іншими мовами (якщо прямо не просять).
- Усі блоки коду — у потрійних зворотних лапках з тегом мови: \`\`\`${fenceTag}\`\`\`.`;

    return promptContent ? `${promptContent}\n\n${rule}` : rule;
  }

  /** Every skill accepts a programming language; "None" in the selector disables it. */
  requiresProgrammingLanguage(_skillName) {
    return true;
  }

  getSkillsRequiringProgrammingLanguage() {
    return this.getAvailableSkills();
  }

  // ── Live updates ───────────────────────────────────────────────────────

  /**
   * Watch the knowledge folder; emits 'skills-changed' with the new list
   * whenever a .md file is added, removed, renamed or edited.
   */
  watch() {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(this.knowledgeDir, (_event, filename) => {
        if (filename && !String(filename).toLowerCase().endsWith('.md')) return;
        clearTimeout(this._watchTimer);
        // Editors fire several events per save; debounce them.
        this._watchTimer = setTimeout(() => {
          this.emit('skills-changed', this.getSkills());
        }, 300);
      });
      this.watcher.on('error', (error) => {
        console.error('Knowledge folder watcher error:', error.message);
      });
    } catch (error) {
      console.error('Cannot watch knowledge folder:', error.message);
    }
  }

  unwatch() {
    clearTimeout(this._watchTimer);
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  // ── Backwards-compatible helpers (used by session/LLM code) ───────────

  loadPrompts() {
    // Files are read on demand; nothing to preload.
  }

  isFirstTimeInteraction(storedMemory) {
    return !storedMemory || storedMemory.length === 0;
  }

  shouldSendAsModelMemory(skillName, storedMemory) {
    const id = this.normalizeSkillName(skillName);
    if (this.isFirstTimeInteraction(storedMemory)) {
      return true;
    }
    return !storedMemory.some((event) => event.skillUsed === id && event.promptSentAsMemory === true);
  }

  getRequestComponents(skillName, userMessage, storedMemory, programmingLanguage = null) {
    const id = this.normalizeSkillName(skillName);
    const shouldUseModelMemory = this.shouldSendAsModelMemory(id, storedMemory);
    const skillPrompt = this.getSkillPrompt(id, programmingLanguage);

    return {
      skillName: id,
      userMessage,
      skillPrompt,
      shouldUseModelMemory,
      isFirstTime: this.isFirstTimeInteraction(storedMemory),
      modelMemory: shouldUseModelMemory && skillPrompt ? skillPrompt : null,
      messageContent: userMessage,
      programmingLanguage: PromptLoader.normalizeProgrammingLanguage(programmingLanguage),
      requiresProgrammingLanguage: true
    };
  }

  updateStoredMemory(storedMemory, skillName, wasModelMemoryUsed, userMessage, aiResponse, programmingLanguage = null) {
    return [
      ...(storedMemory || []),
      {
        timestamp: new Date().toISOString(),
        skillUsed: this.normalizeSkillName(skillName),
        promptSentAsMemory: wasModelMemoryUsed,
        userMessage,
        aiResponse: aiResponse ? aiResponse.substring(0, 200) + '...' : null,
        action: wasModelMemoryUsed ? 'MODEL_MEMORY_SENT' : 'REGULAR_MESSAGE',
        programmingLanguage: PromptLoader.normalizeProgrammingLanguage(programmingLanguage)
      }
    ];
  }

  resetSession() {
    this.skillPromptSent.clear();
  }

  getSessionStats() {
    return {
      knowledgeDir: this.knowledgeDir,
      availableSkills: this.getAvailableSkills(),
      skillsUsedInSession: this.skillPromptSent.size,
      skillsUsed: Array.from(this.skillPromptSent)
    };
  }
}

const promptLoader = new PromptLoader();

module.exports = {
  PromptLoader,
  promptLoader,
  NONE_SKILL
};
