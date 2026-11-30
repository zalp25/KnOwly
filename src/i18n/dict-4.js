// Interface translations, part 4 (0.5): AI effort, provider check on the bar,
// settings button, KnOwly Settings tour and «Відкрити KnOwly», capture warning,
// About / diagnostics, error messages, note versions, updates. [English, Russian].
(function (root) {
  const I18n = root && root.KnowlyI18n ? root.KnowlyI18n : require('../core/i18n');
  I18n.register({
    'Роздуми': ['Thinking', 'Рассуждения'],
    'Низький': ['Low', 'Низкий'],
    'Помірний': ['Medium', 'Умеренный'],
    'Високий': ['High', 'Высокий'],
    'Макс.': ['Max', 'Макс.'],
    'Максимум': ['Maximum', 'Максимум'],
    'Рівень роздумів': ['Thinking level', 'Уровень рассуждений'],
    'швидко, як раніше': ['fast, as before', 'быстро, как раньше'],
    'майже без роздумів': ['almost no thinking', 'почти без рассуждений'],
    'для більшості задач': ['for most tasks', 'для большинства задач'],
    'складні задачі, код': ['hard tasks, code', 'сложные задачи, код'],
    'найдовше й найдорожче': ['slowest and priciest', 'дольше и дороже всего'],
    'Скільки ШІ думає перед відповіддю. Вищий рівень — точніше на складних питаннях, але повільніше й дорожче (роздуми оплачуються як текст відповіді). Claude і Gemini підтримують усі рівні; для OpenAI-сумісних «Максимум» = «Високий», а моделі без роздумів просто відповідають як звичайно. Короткі службові запити (план, фільтр голосу) завжди без роздумів.': ['How long the AI thinks before answering. A higher level is more accurate on hard questions but slower and pricier (thinking is billed as answer text). Claude and Gemini support every level; for OpenAI-compatible services «Maximum» = «High», and models without reasoning simply answer as usual. Short helper requests (plan, voice filter) never think.', 'Сколько ИИ думает перед ответом. Более высокий уровень точнее на сложных вопросах, но медленнее и дороже (рассуждения оплачиваются как текст ответа). Claude и Gemini поддерживают все уровни; для OpenAI-совместимых «Максимум» = «Высокий», а модели без рассуждений просто отвечают как обычно. Короткие служебные запросы (план, фильтр голоса) всегда без рассуждений.'],
  });
})(typeof window !== 'undefined' ? window : null);
