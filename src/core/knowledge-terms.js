/**
 * Speech vocabulary from the active knowledge base: the terms a lecture or
 * interview on that topic is likely to contain, so cloud recognizers spell
 * them right (SQL, «дерево відрізків», Dijkstra) instead of guessing.
 *
 *   extractTerms(markdown, { limit })  pure: ranked, deduplicated terms
 *   termsFor(skillId, { limit })       the same for a base, cached by mtime
 *
 * Sources, strongest first: section headings, **bold** and `code` spans,
 * Latin-script words inside the (mostly Cyrillic) text: acronyms, CamelCase,
 * repeated English words. Fenced code blocks and pinned sections (system
 * prompt, rules) are skipped: identifiers and instructions are not speech.
 */
const fs = require('fs');
const path = require('path');
const { splitSections, isPinned } = require('./knowledge-select');

const DEFAULT_LIMIT = 300;
const MAX_WORDS = 4;
const MAX_CHARS = 40;

const STOP = new Set([
  'the', 'and', 'for', 'with', 'what', 'how', 'why', 'this', 'that', 'are', 'is', 'can', 'you', 'not',
  'from', 'into', 'when', 'then', 'else', 'true', 'false', 'null', 'none', 'yes', 'use', 'used', 'see',
  'note', 'example', 'todo', 'etc', 'via', 'per', 'all', 'any', 'one', 'two', 'its', 'has', 'have', 'was',
  'приклад', 'примітка', 'важливо', 'увага', 'питання', 'відповідь', 'завдання', 'зміст', 'вступ', 'висновок',
  'висновки', 'теорія', 'практика', 'загальне', 'інше', 'різне', 'нотатки', 'конспект'
]);

/** Heading text without numbering, emoji, "[завжди]" marks and trailing punctuation. */
function cleanTitle(title) {
  return String(title || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[*_`]/g, '')
    .replace(/^[\s\d.)\-–—:]+/, '')
    .replace(/[\p{Extended_Pictographic}️]/gu, '')
    .replace(/[\s:.,;!?–—-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A phrase a person could say: short, mostly letters, no code punctuation. */
function speakable(term) {
  const t = String(term || '').trim();
  if (t.length < 2 || t.length > MAX_CHARS) return false;
  if (t.split(/\s+/).length > MAX_WORDS) return false;
  if (/[{};=<>\\|"$@~^[\]]/.test(t) || /\/\//.test(t)) return false;
  if (!/\p{L}/u.test(t)) return false;
  if (/^\d/.test(t)) return false;
  return !STOP.has(t.toLowerCase());
}

/** Markdown without fenced code blocks (``` or ~~~). */
function withoutFences(md) {
  return String(md || '').replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?^\s*\1[^\n]*$/gm, ' ');
}

const LATIN_WORD = /(?<![\p{L}\p{N}])[A-Za-z][A-Za-z0-9]*(?:[.+#-][A-Za-z0-9]+)*[+#]*(?![\p{L}\p{N}])/gu;

function isAcronym(word) {
  return /^[A-Z][A-Z0-9+#]+$/.test(word) || /^[A-Z]{2,}[a-z]?$/.test(word);
}

function isCamel(word) {
  return /^[A-Za-z]+[a-z][A-Z][A-Za-z0-9]*$/.test(word) || /^[A-Z][a-z]+[A-Z]/.test(word);
}

/**
 * Ranked speech terms from one knowledge base.
 * @returns {string[]} best first, case-insensitively unique
 */
function extractTerms(markdown, { limit = DEFAULT_LIMIT } = {}) {
  const { preamble, sections } = splitSections(markdown || '');
  const scored = new Map(); // lower → { term, score, forms: Map(form → count) }
  const add = (raw, score) => {
    const term = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!speakable(term)) return;
    const key = term.toLowerCase();
    const entry = scored.get(key) || { score: 0, forms: new Map(), first: scored.size };
    entry.score += score;
    entry.forms.set(term, (entry.forms.get(term) || 0) + 1);
    scored.set(key, entry);
  };

  const bodies = [preamble];
  for (const section of sections) {
    if (isPinned(section)) continue;
    add(cleanTitle(section.title), 3);
    bodies.push(section.text.split('\n').slice(1).join('\n'));
  }

  const latin = new Map();
  for (const body of bodies) {
    const text = withoutFences(body);
    for (const m of text.matchAll(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g)) add(m[1] || m[2], 2);
    for (const m of text.matchAll(/`([^`\n]+)`/g)) add(m[1], 1);
    const plain = text.replace(/`[^`\n]*`/g, ' ');
    // Title Case Latin phrases: "Read Committed", "Big O", "Dynamic Programming"
    for (const m of plain.matchAll(/(?<![\p{L}\p{N}-])[A-Z][a-z]*(?:-[A-Z][a-z]*)?(?: [A-Z][A-Za-z]*(?:-[A-Z][a-z]*)?){1,2}(?![\p{L}\p{N}])/gu)) add(m[0], 2);
    // Latin words outside inline code (that was counted above)
    for (const m of plain.matchAll(LATIN_WORD)) {
      const word = m[0];
      latin.set(word, (latin.get(word) || 0) + 1);
    }
  }
  for (const [word, count] of latin) {
    if (isAcronym(word) || isCamel(word) || /[+#]/.test(word)) add(word, 1 + count);
    else if (/^[A-Z]/.test(word) && word.length >= 3) add(word, count); // proper names: Redis, Dijkstra
    else if (count >= 2 && word.length >= 3) add(word, count);
  }

  const ranked = [...scored.values()]
    .sort((a, b) => b.score - a.score || a.first - b.first)
    .map((entry) => [...entry.forms.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  // A plain word that only repeats part of a phrase ("Read" of "Read
  // Committed") adds nothing; acronyms and names (SQL, CamelCase) stay.
  const phraseWords = new Set(ranked.filter((t) => /[\s-]/.test(t)).flatMap((t) => t.toLowerCase().split(/[\s-]+/)));
  const phrases = ranked.filter((t) => /\s/.test(t)).map((t) => t.toLowerCase());
  return ranked
    .filter((t) => {
      if (isAcronym(t) || isCamel(t)) return true;
      const lower = t.toLowerCase();
      if (/\s/.test(t)) return true;
      if (/-/.test(t)) return !phrases.some((p) => p.includes(lower));
      return !phraseWords.has(lower);
    })
    .slice(0, limit);
}

const cache = new Map(); // file → { mtimeMs, size, terms }

/** Terms of a knowledge base file (absolute path), re-read only when it changes. */
function termsForFile(file, { limit = DEFAULT_LIMIT } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (_) {
    return [];
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size && hit.limit === limit) return hit.terms;
  let terms = [];
  try {
    terms = extractTerms(fs.readFileSync(file, 'utf8'), { limit });
  } catch (_) {
    terms = [];
  }
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, limit, terms });
  return terms;
}

/** Terms of a knowledge base by id ([] for "None" or a missing base). */
function termsFor(skillId, { limit = DEFAULT_LIMIT, loader = null } = {}) {
  const promptLoader = loader || require('./prompt-loader').promptLoader;
  const id = promptLoader.resolveSkillId(skillId);
  if (!id || promptLoader.isNoneSkill(id)) return [];
  return termsForFile(path.join(promptLoader.knowledgeDir, `${id}.md`), { limit });
}

/** SPEECH_VOCAB_FROM_NOTES: on unless explicitly switched off. */
function enabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(String(env.SPEECH_VOCAB_FROM_NOTES || '').trim());
}

module.exports = { extractTerms, termsFor, termsForFile, enabled, DEFAULT_LIMIT };
