/**
 * How answers should look (KnOwly Settings → «Відповіді»). Read from .env on
 * every request, so changes apply without a restart:
 *   ANSWER_DIFFICULTY  basic | intermediate | advanced
 *   ANSWER_MODE        explain | tutor (self-check: hints first)
 *   ANSWER_LENGTH      short | normal | detailed
 *   SPECIALIZATION     free text: field of study / job role
 */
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

/** Extra system-prompt section, or '' when everything is at its default. */
function buildAnswerStyleDirective(env = process.env) {
  const lines = [
    pick(DIFFICULTY, env.ANSWER_DIFFICULTY),
    pick(MODE, env.ANSWER_MODE),
    pick(LENGTH, env.ANSWER_LENGTH)
  ].filter(Boolean);
  const specialization = String(env.SPECIALIZATION || '').trim().slice(0, 200);
  if (specialization) lines.push(`Контекст користувача: ${specialization}. Добирай приклади й терміни з цієї галузі.`);
  return lines.length ? `## Стиль відповіді\n- ${lines.join('\n- ')}` : '';
}

module.exports = { buildAnswerStyleDirective };
