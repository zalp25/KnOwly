/**
 * Send only the parts of a knowledge base a request needs.
 *
 * KNOWLEDGE_MODE (.env, KnOwly Settings → Відповіді → Економія токенів):
 *   full  — the whole base in every request (best for prompt caching)
 *   smart — local keyword match over the base's sections: no extra request, no delay
 *   ai    — the model first sees only the table of contents and names the
 *           sections it needs (second, tiny request), then the real request
 *
 * Small bases (under SMALL_BASE_CHARS) are always sent whole: splitting them
 * saves next to nothing.
 */

const SMALL_BASE_CHARS = 6000;
const BUDGET_CHARS = 9000;     // selected sections, roughly 2–3k tokens
const PREAMBLE_CHARS = 1500;   // text before the first section (title, intro)
const MAX_SECTIONS = 8;

/**
 * Sections sent with every request whatever is picked: the base's own rules
 * ("# Системний промт", "## Інструкції", "## Як користуватися"…) or any
 * heading marked [завжди] / [always]. Without this, answering from a picked
 * section dropped the instructions on how to answer.
 */
const PINNED_TITLE = /^(систем\S*\s+пром\S*|system\s+prompt|інструкці\S*|правила(\s+відповід\S*)?|як\s+користуватися)/i;
const PINNED_MARK = /\[(завжди|always)\]/i;

function isPinned(section) {
  const title = String(section.title || '').replace(/^[\d.\s]+/, '').trim();
  return PINNED_TITLE.test(title) || PINNED_MARK.test(section.title);
}

const STOP = new Set([
  'що', 'як', 'це', 'для', 'або', 'але', 'так', 'тому', 'який', 'яка', 'яке', 'які', 'чому', 'коли', 'де',
  'мені', 'мене', 'тебе', 'його', 'її', 'вони', 'ми', 'ви', 'був', 'була', 'було', 'буде', 'бути', 'має',
  'можна', 'треба', 'потрібно', 'будь', 'ласка', 'поясни', 'розкажи', 'скажи', 'напиши', 'покажи', 'дай',
  'про', 'при', 'від', 'без', 'над', 'під', 'між', 'через', 'щоб', 'якщо', 'там', 'тут', 'ще', 'вже',
  'the', 'and', 'for', 'with', 'what', 'how', 'why', 'this', 'that', 'are', 'is', 'can', 'you',
  'что', 'как', 'это', 'для', 'или', 'почему'
]);

function mode() {
  // Default 'ai': the sections are picked in the same planning request that
  // decides about the screenshot (llm.service planRequest), so it costs no
  // extra round trip.
  const m = String(process.env.KNOWLEDGE_MODE || 'ai').toLowerCase();
  return ['full', 'smart', 'ai'].includes(m) ? m : 'ai';
}

/** Crude multilingual stem: lowercase, first 5 letters of long words (Ukrainian inflection). */
function stems(text) {
  const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}_+#]+/gu) || [];
  const out = [];
  for (const w of words) {
    if (w.length < 3 || STOP.has(w)) continue;
    out.push(w.length > 6 ? w.slice(0, 5) : w);
  }
  return out;
}

/** Split Markdown into a preamble and sections at #, ## and ### headings (not inside code fences). */
function splitSections(md) {
  const lines = String(md || '').split('\n');
  const sections = [];
  let preamble = [];
  let current = null;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,3})\s+(.+)$/.exec(line);
    // A single top "# Title" stays in the preamble
    if (m && !(m[1] === '#' && !sections.length && !current && !preamble.some((l) => l.trim()))) {
      if (current) sections.push(current);
      current = { title: m[2].trim(), lines: [line] };
    } else if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  if (current) sections.push(current);
  return {
    preamble: preamble.join('\n').trim(),
    sections: sections.map((s, i) => ({ index: i + 1, title: s.title, text: s.lines.join('\n').trim() }))
  };
}

function shouldSplit(md) {
  return String(md || '').length > SMALL_BASE_CHARS && splitSections(md).sections.length >= 3;
}

/** Sections scored against the query (BM25-ish: rare words weigh more, titles count triple). */
function rankSections(sections, query) {
  const q = [...new Set(stems(query))];
  if (!q.length) return [];
  const docs = sections.map((s) => {
    const bodyStems = stems(s.text);
    const tf = new Map();
    bodyStems.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1));
    return { s, tf, title: new Set(stems(s.title)), len: bodyStems.length || 1 };
  });
  const df = (w) => docs.filter((d) => d.tf.has(w)).length;
  const avgLen = docs.reduce((a, d) => a + d.len, 0) / (docs.length || 1);
  return docs.map((d) => {
    let score = 0;
    for (const w of q) {
      const f = d.tf.get(w) || 0;
      if (!f && !d.title.has(w)) continue;
      const idf = Math.log(1 + (docs.length - df(w) + 0.5) / (df(w) + 0.5));
      const tfPart = (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (d.len / avgLen)));
      score += idf * (tfPart + (d.title.has(w) ? 3 : 0));
    }
    return { section: d.s, score };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
}

function assemble(preamble, sections, chosen) {
  const keep = new Set(chosen.map((s) => s.index));
  const parts = [];
  if (preamble) parts.push(preamble.length > PREAMBLE_CHARS ? `${preamble.slice(0, PREAMBLE_CHARS)}…` : preamble);
  sections.filter((s) => keep.has(s.index)).forEach((s) => parts.push(s.text));
  const skipped = sections.filter((s) => !keep.has(s.index)).map((s) => s.title);
  if (skipped.length) {
    const list = skipped.length > 30 ? `${skipped.slice(0, 30).join('; ')}; …` : skipped.join('; ');
    parts.push(`_(Other sections of this knowledge base were not included: ${list}.)_`);
  }
  return parts.join('\n\n');
}

/** The first `always` items (pinned sections) are kept outside the size budget. */
function withinBudget(list, always = 0) {
  const out = [];
  let used = 0;
  list.forEach((s, i) => {
    if (i < always) {
      out.push(s);
      return;
    }
    if (out.length >= MAX_SECTIONS + always) return;
    if (used && used + s.text.length > BUDGET_CHARS) return;
    out.push(s);
    used += s.text.length;
  });
  return out;
}

/**
 * The part of `md` to send.
 *   opts.query  — the question (+ the previous one, for follow-ups)
 *   opts.picked — section numbers chosen by the model (mode "ai")
 */
function selectKnowledge(md, opts = {}) {
  const m = opts.mode || mode();
  if (m === 'full' || !md || !shouldSplit(md)) return md;
  const query = String(opts.query || '').trim();
  if (!query && !Array.isArray(opts.picked)) return md; // e.g. a screenshot without text: we can't know
  const { preamble, sections } = splitSections(md);
  const pinned = sections.filter(isPinned);
  const withPinned = (list) => withinBudget([...pinned, ...list.filter((s) => !isPinned(s))], pinned.length);

  if (Array.isArray(opts.picked)) {
    return assemble(preamble, sections, withPinned(sections.filter((s) => opts.picked.includes(s.index))));
  }
  const ranked = rankSections(sections, query);
  // Keep sections scoring at least a quarter of the best one: drops weak, accidental matches
  const top = ranked.length ? ranked.filter((r) => r.score >= ranked[0].score * 0.25).map((r) => r.section) : [];
  return assemble(preamble, sections, withPinned(top));
}

/** Table of contents for the "ai" mode: "3. Title — first words…" */
function tableOfContents(md) {
  const { sections } = splitSections(md);
  // Pinned sections are always sent: no need to offer them for picking.
  return sections.filter((s) => !isPinned(s)).map((s) => {
    const body = s.text.split('\n').slice(1).join(' ').replace(/[#*_`>|-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return `${s.index}. ${s.title}${body ? ` — ${body.slice(0, 90)}${body.length > 90 ? '…' : ''}` : ''}`;
  }).join('\n');
}

/** Parse "2, 5, 7" / "[2,5]" / "0" from the model's reply. */
function parsePicked(reply, count) {
  const nums = (String(reply || '').match(/\d+/g) || []).map(Number).filter((n) => n >= 1 && n <= count);
  return [...new Set(nums)].slice(0, MAX_SECTIONS);
}

module.exports = {
  mode, selectKnowledge, splitSections, shouldSplit, tableOfContents, parsePicked, stems, isPinned,
  SMALL_BASE_CHARS, BUDGET_CHARS
};
