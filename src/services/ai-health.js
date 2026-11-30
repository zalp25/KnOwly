/**
 * Is the chosen AI provider usable right now? A free check (the provider's
 * model list, no tokens spent) run in the background at start and when the
 * provider, model or key changes. The bar's AI chip turns red when it fails,
 * so a missing / wrong key or no connection shows before the first question.
 *
 * Result: { state: 'ok' | 'error' | 'warn', reason, text, detail }
 *   reason  key      no key / key rejected
 *           offline  no connection to the service
 *           model    the model is not in the provider's list (warn only)
 *           error    anything else the service answered
 */
const providers = require('./providers');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200';
const TIMEOUT_MS = 8000;

const OFFLINE = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|timeout|aborted/i;

function result(state, reason, text, detail = '') {
  return { state, reason, text, detail };
}

function fromStatus(status, service) {
  if (status === 401 || status === 403) return result('error', 'key', 'Ключ не прийнято', `${service} відхилив ключ (${status}). Перевірте його в KnOwly Settings → Підключення.`);
  if (status === 429) return result('warn', 'error', 'Ліміт запитів', `${service}: забагато запитів (429), спробуйте пізніше.`);
  return result('error', 'error', 'Сервіс не відповідає', `${service}: помилка ${status}.`);
}

function fromError(error, service) {
  const msg = String((error && (error.cause && error.cause.code)) || (error && error.message) || error);
  if (OFFLINE.test(msg) || (error && error.name === 'TimeoutError')) {
    return result('error', 'offline', 'Немає з\'єднання', `${service} недоступний: перевірте інтернет${service.includes('локально') ? ' або чи запущено сервер' : ''}.`);
  }
  return result('error', 'error', 'Помилка перевірки', `${service}: ${msg.slice(0, 160)}`);
}

const sameModel = (a, b) => String(a || '').replace(/^models\//, '') === String(b || '').replace(/^models\//, '');

function modelCheck(ids, model, service) {
  if (!ids.length || !model || ids.some((id) => sameModel(id, model))) return result('ok', 'ok', 'Працює');
  return result('warn', 'model', 'Модель не знайдено', `${service} не має моделі «${model}». Оберіть іншу у швидких налаштуваннях.`);
}

/**
 * @param {object} [deps] fetch / Anthropic SDK / env for tests
 */
async function checkAi(deps = {}) {
  const fetchFn = deps.fetch || fetch;
  const env = deps.env || process.env;
  const provider = providers.activeProvider();
  const model = providers.activeModel(provider);
  const keyEnv = providers.keyEnvFor(provider);
  const key = keyEnv ? String(env[keyEnv] || '').trim() : '';
  const service = provider === 'openai' ? (providers.openaiPresetName() || 'OpenAI-сумісний сервер') : providers.PROVIDERS[provider];
  if (keyEnv && !key) return result('error', 'key', 'Немає ключа', `Додайте ключ ${service} (${keyEnv}) у KnOwly Settings → Підключення.`);

  try {
    if (provider === 'gemini') {
      const res = await fetchFn(GEMINI_URL, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      // Gemini answers 400 API_KEY_INVALID to a wrong key
      if (res.status === 400) return fromStatus(401, service);
      if (!res.ok) return fromStatus(res.status, service);
      const body = await res.json();
      return modelCheck((body.models || []).map((m) => m.name), model, service);
    }
    if (provider === 'anthropic') {
      const Anthropic = deps.Anthropic || require('@anthropic-ai/sdk');
      // main process only; see providers.js anthropicClient()
      const client = new Anthropic({ apiKey: key, timeout: TIMEOUT_MS, maxRetries: 0, dangerouslyAllowBrowser: true });
      const ids = [];
      try {
        for await (const m of client.models.list({ limit: 100 })) ids.push(m.id);
      } catch (error) {
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return fromStatus(error.status || 401, service);
        if (error instanceof Anthropic.APIConnectionError) return fromError(new Error('network'), service);
        if (error instanceof Anthropic.APIError && error.status) return fromStatus(error.status, service);
        throw error;
      }
      return modelCheck(ids, model, service);
    }
    const url = `${providers.openaiBaseUrl()}/models`;
    const res = await fetchFn(url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      // some compatible servers have no /models: reachable is enough
      if (res.status === 404 || res.status === 405) return result('ok', 'ok', 'Працює');
      return fromStatus(res.status, service);
    }
    const body = await res.json().catch(() => ({}));
    const list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
    return modelCheck(list.map((m) => m.id || m.name).filter(Boolean), model, service);
  } catch (error) {
    return fromError(error, service);
  }
}

module.exports = { checkAi };
