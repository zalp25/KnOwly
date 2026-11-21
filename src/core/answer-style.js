/**
 * How answers should look (KnOwly Settings → «Відповіді», and the style
 * switch on the overlay bar). Read from .env on every request, so changes
 * apply without a restart:
 *   ANSWER_STYLE       normal | brief | simple | exam | full   (bar switch)
 *   ANSWER_DIFFICULTY  basic | intermediate | advanced
 *   ANSWER_MODE        explain | tutor (self-check: hints first)
 *   ANSWER_LENGTH      short | normal | detailed
 *   SPECIALIZATION     free text: field of study / job role
 *
 * ANSWER_STYLE is the quick switch. Every style except "normal" already says
 * how long the answer should be, so it replaces ANSWER_LENGTH ("simple" and
 * "brief" also replace ANSWER_DIFFICULTY) instead of giving the model two
 * contradicting rules.
 */
const STYLE = {
  normal: '',
  brief: 'How to answer: as briefly as possible. Only the answer itself in 1–3 sentences or a few lines of code, ' +
    'no introduction, explanation or summary. More detail only if asked.',
  simple: 'How to answer: as simply as possible, as if to someone with no background. Everyday words instead of terms ' +
    '(explain a term right away if it is needed), a short analogy or real-life example, no formal definitions.',
  exam: 'How to answer: like at an exam. A structured answer of about half a page: the definition or gist, ' +
    'the key points (formulas, properties, the algorithm), a short example and a one-sentence conclusion. ' +
    'Precise terms, no digressions.',
  full: 'How to answer: in full detail. A step-by-step explanation, several examples, ' +
    'edge cases and common mistakes, a comparison with alternatives where relevant, and a summary.'
};
const STYLE_IDS = Object.keys(STYLE);

const DIFFICULTY = {
  basic: 'Level: basic. Explain in plain words without unnecessary jargon, with a simple example.',
  intermediate: '',
  advanced: 'Level: advanced. Be rigorous and complete: formal definitions, edge cases, common pitfalls and complexity where relevant.'
};

const MODE = {
  explain: '',
  tutor: 'Self-check mode: do not give the answer right away. First give 2–3 guiding hints or key ideas ' +
    'so the person can reach the answer on their own; give the full answer at the end under a heading meaning "Check yourself" (in the answer language).'
};

const LENGTH = {
  short: 'Length: concise — 3–6 sentences or a short list, no introductions or repetition.',
  normal: '',
  detailed: 'Length: extended — explain the steps, give an example and a short summary.'
};

function pick(table, value) {
  return table[String(value || '').trim().toLowerCase()] || '';
}

/** Current quick style id ('normal' when unset or unknown). */
function answerStyle(env = process.env) {
  const v = String(env.ANSWER_STYLE || '').trim().toLowerCase();
  return STYLE_IDS.includes(v) ? v : 'normal';
}

/** Extra system-prompt section, or '' when everything is at its default. */
function buildAnswerStyleDirective(env = process.env) {
  const style = answerStyle(env);
  const lines = [
    STYLE[style],
    style === 'simple' || style === 'brief' ? '' : pick(DIFFICULTY, env.ANSWER_DIFFICULTY),
    pick(MODE, env.ANSWER_MODE),
    style === 'normal' ? pick(LENGTH, env.ANSWER_LENGTH) : ''
  ].filter(Boolean);
  const specialization = String(env.SPECIALIZATION || '').trim().slice(0, 200);
  if (specialization) lines.push(`User context: ${specialization}. Take examples and terms from this field.`);
  if (!lines.length) return '';
  // The quick style is the user's choice right now: it must beat format rules
  // from the knowledge base ("answer briefly, like at an oral exam") and the
  // shape of earlier answers in the conversation, which the model otherwise copies.
  const priority = style === 'normal' ? '' : '\n\nThe user has just chosen this style with the switch. It overrides ' +
    'length and format instructions from the knowledge base and the format of your earlier answers in the conversation: ' +
    'do not copy their structure if it does not match the style.';
  return `## Answer style\n- ${lines.join('\n- ')}${priority}`;
}

const REMINDER_MARK = '[Answer style:';
const REMINDER = {
  brief: 'as brief as possible, 1–3 sentences',
  simple: 'as simple as possible, no jargon',
  exam: 'exam-style: gist, key points, example, conclusion',
  full: 'in full detail, step by step, with examples'
};

/**
 * One line appended to the current user message ('' for "normal"). The model
 * weighs the latest message most, so this keeps the chosen style from being
 * drowned out by a long system prompt and by earlier answers.
 */
function answerStyleReminder(env = process.env) {
  const style = answerStyle(env);
  return REMINDER[style] ? `${REMINDER_MARK} ${REMINDER[style]}.]` : '';
}

module.exports = { buildAnswerStyleDirective, answerStyle, answerStyleReminder, REMINDER_MARK, STYLE_IDS };
