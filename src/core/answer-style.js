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
  brief: 'Як відповідати: максимально коротко. Лише сама відповідь у 1–3 реченнях або кілька рядків коду, ' +
    'без вступу, пояснень і підсумку. Детальніше — тільки якщо попросять.',
  simple: 'Як відповідати: максимально просто, ніби людині без підготовки. Повсякденні слова замість термінів ' +
    '(а якщо термін потрібен — одразу поясни його), коротка аналогія або життєвий приклад, без формальних визначень.',
  exam: 'Як відповідати: як на іспиті. Структурована відповідь на пів сторінки: визначення або суть, ' +
    'ключові положення (формули, властивості, алгоритм), короткий приклад і висновок в одне речення. ' +
    'Точні терміни, без зайвих відступів.',
  full: 'Як відповідати: максимально детально. Повне пояснення крок за кроком, кілька прикладів, ' +
    'граничні випадки й типові помилки, порівняння з альтернативами, де доречно, і підсумок.'
};
const STYLE_IDS = Object.keys(STYLE);

const DIFFICULTY = {
  basic: 'Рівень: базовий. Пояснюй простими словами, без зайвого жаргону, з простим прикладом.',
  intermediate: '',
  advanced: 'Рівень: поглиблений. Будь строгим і повним: формальні визначення, граничні випадки, типові пастки та складність, де доречно.'
};

const MODE = {
  explain: '',
  tutor: 'Режим самоперевірки: не давай готову відповідь одразу. Спершу 2–3 навідні підказки або ключові ідеї, ' +
    'щоб людина дійшла до відповіді сама; повну відповідь дай у кінці під заголовком «Перевір себе».'
};

const LENGTH = {
  short: 'Довжина: стисло — 3–6 речень або короткий список, без вступів і повторень.',
  normal: '',
  detailed: 'Довжина: розгорнуто — з поясненням кроків, прикладом і коротким підсумком.'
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
  if (specialization) lines.push(`Контекст користувача: ${specialization}. Добирай приклади й терміни з цієї галузі.`);
  if (!lines.length) return '';
  // The quick style is the user's choice right now: it must beat format rules
  // from the knowledge base ("answer briefly, like at an oral exam") and the
  // shape of earlier answers in the conversation, which the model otherwise copies.
  const priority = style === 'normal' ? '' : '\n\nЦей стиль користувач обрав щойно перемикачем. Він має пріоритет над ' +
    'вказівками щодо довжини й формату відповіді з бази знань і над форматом твоїх попередніх відповідей у розмові: ' +
    'не копіюй їхню структуру, якщо вона не відповідає стилю.';
  return `## Стиль відповіді\n- ${lines.join('\n- ')}${priority}`;
}

const REMINDER_MARK = '[Стиль відповіді:';
const REMINDER = {
  brief: 'максимально коротко, 1–3 речення',
  simple: 'максимально просто, без термінів',
  exam: 'як на іспиті: суть, ключові положення, приклад, висновок',
  full: 'максимально детально, крок за кроком, з прикладами'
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
