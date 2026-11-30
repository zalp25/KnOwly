/**
 * One place that turns provider errors into something a person can act on.
 * Every AI error shown in the bar, the chat and the answer window goes
 * through explain(): what happened, what to do, and which KnOwly Settings
 * page fixes it (the windows show a button for it).
 *
 *   explain('Anthropic: невірний API-ключ (401)')
 *   → { kind: 'key', title: 'Ключ API не прийнято', hint: '…', page: 'connections', detail: '<original>' }
 *
 * Kinds: key, billing, rate, model, offline, server, stopped, unknown.
 * Pure: no Electron, safe to test.
 */
const RULES = [
  {
    kind: 'key',
    test: /\b40[13]\b|невірний api-ключ|не задано ключ|api[_ ]?key[_ ]?(not[_ ]valid|invalid)|invalid[_ -](x-)?api[_ -]?key|incorrect api key|unauthori[sz]ed|authentication|permission[_ ]denied|ключ (недійсний|не прийнято)/i,
    title: 'Ключ API не прийнято',
    hint: 'Перевірте ключ у KnOwly Settings → Підключення (або вставте новий у швидких налаштуваннях → ШІ).',
    page: 'connections'
  },
  {
    kind: 'billing',
    test: /\b402\b|insufficient[_ ](quota|balance|funds)|credit balance|billing|payment required|out of credits/i,
    title: 'Закінчилися кошти або квота сервісу',
    hint: 'Поповніть баланс у кабінеті провайдера або перейдіть на інший сервіс (KnOwly Settings → Моделі ШІ).',
    page: 'model'
  },
  {
    kind: 'rate',
    test: /\b429\b|\b529\b|rate[_ -]?limit|resource[_ ]exhausted|too many requests|overloaded|ліміт запитів|quota/i,
    title: 'Сервіс перевантажений або вичерпано ліміт запитів',
    hint: 'Зачекайте хвилину або оберіть іншу модель у швидких налаштуваннях → ШІ.',
    page: 'model'
  },
  {
    kind: 'model',
    test: /\b404\b|model[_ ]not[_ ]found|not[_ ]found[_ ]for[_ ]api|does not exist|модель «[^»]*» не знайдено|no such model|unknown model/i,
    title: 'Модель не знайдено',
    hint: 'Оберіть іншу модель: швидкі налаштування → ШІ або KnOwly Settings → Моделі ШІ.',
    page: 'model'
  },
  {
    kind: 'offline',
    test: /enotfound|econnrefused|econnreset|etimedout|eai_again|fetch failed|network|socket hang up|немає з'єднання|сервер не відповідає|timeout|timed out/i,
    title: 'Немає з\'єднання з сервісом ШІ',
    hint: 'Перевірте інтернет. Для локального сервера (Ollama, LM Studio) — чи він запущений.',
    page: null
  },
  {
    kind: 'server',
    test: /\b50[0234]\b|internal (server )?error|service unavailable|bad gateway|помилка api \(5/i,
    title: 'Сервіс ШІ тимчасово не працює',
    hint: 'Це на боці провайдера: спробуйте ще раз за хвилину або оберіть іншу модель.',
    page: null
  },
  {
    kind: 'stopped',
    test: /^(зупинено|stopped|aborted)$/i,
    title: 'Відповідь зупинено',
    hint: '',
    page: null
  }
];

function explain(error) {
  const detail = String((error && error.message) || error || '').trim();
  for (const rule of RULES) {
    if (rule.test.test(detail)) {
      return { kind: rule.kind, title: rule.title, hint: rule.hint, page: rule.page, detail };
    }
  }
  return { kind: 'unknown', title: detail || 'Невідома помилка', hint: '', page: null, detail };
}

/** One line for places that show plain text: «title. hint». */
function message(info) {
  return [info.title, info.hint].filter(Boolean).join('. ');
}

module.exports = { explain, message, KINDS: RULES.map((r) => r.kind).concat('unknown') };
