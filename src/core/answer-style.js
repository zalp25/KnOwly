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
  return lines.length ? `## Стиль відповіді\n- ${lines.join('\n- ')}` : '';
}

module.exports = { buildAnswerStyleDirective, answerStyle, STYLE_IDS };
