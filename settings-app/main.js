/**
 * KnOwly Settings — a separate desktop app (it neither starts KnOwly nor is
 * started by it). It edits the same files KnOwly reads:
 *   .env                  API keys, models, speech provider
 *   knowly-settings.json  non-secret preferences
 * A running KnOwly watches both files and applies changes live.
 *
 * All network checks (keys, model list, latency) run here in the main
 * process; the page only gets the results.
 */
const path = require('path');
const fs = require('fs');
const https = require('https');
const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, nativeTheme } = require('electron');

const PROJECT_DIR = path.join(__dirname, '..');
const { MAIN_APP_DIR_NAME, resolveEnvPath, userSettingsPathFor, knowledgeDirFor, ensureKnowledgeDir } = require('../src/core/paths');
const { readEnvFile, writeEnvUpdates } = require('../src/core/env-file');
const { readUserSettings, writeUserSettings } = require('../src/core/user-settings');
const { PromptLoader } = require('../src/core/prompt-loader');
const config = require('../src/core/config');
const { normalizeAppearance } = require('../src/core/appearance');
const I18n = require('../src/i18n');
const { t } = I18n;
const { backdropFor, supportsSystemBackdrop } = require('../src/core/backdrop');

app.setName('KnOwly Settings');
// Installed build: this app runs from KnOwly's own exe (src/main/boot.js), so it
// needs its own userData folder, or its single-instance lock would be KnOwly's.
if (app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'KnOwly Settings'));

// Same files as the main KnOwly app (its userData folder is "Knowly").
const MAIN_USER_DATA = path.join(app.getPath('appData'), MAIN_APP_DIR_NAME);
const ENV_PATH = resolveEnvPath({ userDataDir: MAIN_USER_DATA, projectDir: PROJECT_DIR });
const USER_SETTINGS_PATH = userSettingsPathFor(ENV_PATH);
// Old settings → current form before the page reads them (also done by KnOwly at start)
require('../src/core/migrations').migrateSafely({ envPath: ENV_PATH, settingsPath: USER_SETTINGS_PATH });
// Dev aid: README screenshots use a demo folder instead of the user's notes
const KNOWLEDGE_DIR = (process.env.KNOWLY_SETTINGS_CAPTURE && process.env.KNOWLY_CAPTURE_KNOWLEDGE) ||
  knowledgeDirFor({ isPackaged: app.isPackaged, userDataDir: MAIN_USER_DATA, appRoot: PROJECT_DIR });
ensureKnowledgeDir(KNOWLEDGE_DIR, path.join(PROJECT_DIR, 'knowledge'));
const LOGS_DIR = path.join(require('os').homedir(), '.KnOwly', 'logs');

// Only these .env keys are read/written by this app.
// Cloud speech providers (keys, models, checks): src/services/stt/catalog.js
const sttCatalog = require('../src/services/stt/catalog');
const ENV_KEYS = [
  'LLM_PROVIDER', 'AI_EFFORT',
  'GEMINI_API_KEY', 'GEMINI_MODEL',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL',
  'OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GROQ_API_KEY',
  'SPEECH_PROVIDER', 'AZURE_SPEECH_KEY', 'AZURE_SPEECH_REGION',
  'WHISPER_MODEL', 'WHISPER_LANGUAGE', 'WHISPER_DEVICE', 'CAPTURE_SYSTEM_AUDIO', 'SYSTEM_AUDIO_MODE', 'SYSTEM_AUDIO_APP',
  'WHISPER_CAPTURE_MODE', 'WHISPER_RESPONSE_TARGET',
  'VOICE_SEND_MODE', 'VOICE_PAUSE_MS', 'VOICE_ONLY_QUESTIONS', 'SCREENSHOT_SEND_MODE', 'VOICE_WITH_SHOTS', 'UI_OPACITY',
  'ANSWER_LANGUAGE', 'ANSWER_STYLE', 'ANSWER_DIFFICULTY', 'ANSWER_MODE', 'ANSWER_LENGTH', 'SPECIALIZATION',
  'KNOWLEDGE_MODE', 'AUTO_SCREENSHOT', 'CONTEXT_HISTORY', 'HISTORY_TRIM', 'PROMPT_CACHE',
  'SPEECH_LANGUAGES', 'SPEECH_VOCAB', 'SPEECH_VOCAB_FROM_NOTES', 'USAGE_LIMIT_DAY', 'USAGE_LIMIT_MONTH',
  ...sttCatalog.envKeys()
];
const PREF_KEYS = ['activeSkill', 'codingLanguage', 'favoriteModels', 'shortcuts', 'barLayout', 'accent', 'textScale', 'ghostMode',
  'theme', 'material', 'radius', 'density', 'codeTheme', 'reducedMotion', 'launchAtLogin', 'idleFade', 'idleOpacity', 'uiLanguage',
  'settingsGhostMode', 'tourShown', 'autoUpdate', 'startupSplash', 'trayIcon'];
const providers = require('../src/services/providers');
const Shortcuts = require('../src/core/shortcuts');
const { createStore } = require('../src/core/knowledge-store');
const knowledgeTerms = require('../src/core/knowledge-terms');
const knowledgeStore = createStore(KNOWLEDGE_DIR);

// Page to open first: `--page=bar` (KnOwly's "Налаштувати панель…" passes it)
const pageArg = (argv) => {
  const hit = (argv || []).find((a) => String(a).startsWith('--page='));
  return hit ? String(hit).slice(7).replace(/[^a-z]/g, '') : null;
};
const START_PAGE = pageArg(process.argv);
// The guided tour (tour.js): asked for by the installer (--tour) or never shown
// yet; offered once per start (window:reopen must not show it again).
let tourPending = process.argv.includes('--tour');
let startPage = START_PAGE; // window:reopen keeps the page that was open
let pendingDraft = null; // unsaved edits carried into a reopened window

// ── HTTP helper ───────────────────────────────────────────────────────────

function request({ host, path: urlPath, method = 'GET', headers = {}, body = null, timeoutMs = 15000 }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const req = https.request({ host, path: urlPath, method, headers, timeout: timeoutMs }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, ms: Date.now() - started }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '', ms: Date.now() - started, error: 'timeout' }); });
    req.on('error', (error) => resolve({ status: 0, body: '', ms: Date.now() - started, error: error.message }));
    if (body) req.write(body);
    req.end();
  });
}

function apiErrorMessage(res) {
  if (res.error === 'timeout') return 'Немає відповіді (тайм-аут)';
  if (res.error) return `Мережева помилка: ${res.error}`;
  try {
    const parsed = JSON.parse(res.body);
    return (parsed.error && (parsed.error.message || parsed.error.code)) || `HTTP ${res.status}`;
  } catch (_) {
    return `HTTP ${res.status}`;
  }
}

// ── Gemini ────────────────────────────────────────────────────────────────

const GEMINI_HOST = 'generativelanguage.googleapis.com';
const NON_TEXT_MODEL = /embedding|imagen|image|tts|audio|live|aqa|veo|learnlm|robotics|computer-use/i;

async function listGeminiModels(apiKey) {
  if (!apiKey) return { ok: false, message: 'Ключ не вказано' };
  const res = await request({
    host: GEMINI_HOST,
    path: '/v1beta/models?pageSize=200',
    headers: { 'x-goog-api-key': apiKey }
  });
  if (res.status !== 200) {
    return { ok: false, status: res.status, message: res.status === 400 || res.status === 403 ? 'Ключ недійсний' : apiErrorMessage(res) };
  }
  const models = (JSON.parse(res.body).models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name }))
    .filter((m) => /gemini/i.test(m.id) && !NON_TEXT_MODEL.test(m.id))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { ok: true, models };
}

/**
 * Real request with the same generation settings KnOwly uses. Mirrors the
 * app's behaviour for models that reject thinkingBudget (retry without it).
 */
async function probeGeminiModel(apiKey, model) {
  const send = (withThinking) => request({
    host: GEMINI_HOST,
    path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'Відповідай одним словом: привіт' }] }],
      generationConfig: withThinking
        ? { maxOutputTokens: 32, thinkingConfig: { thinkingBudget: 0 } }
        : { maxOutputTokens: 32 }
    }),
    timeoutMs: 20000
  });

  let res = await send(true);
  let note = null;
  if (res.status === 400) {
    const retry = await send(false);
    if (retry.status === 200) {
      res = retry;
      note = 'без thinkingBudget';
    }
  }
  if (res.status === 200) return { ok: true, ms: res.ms, note };
  const message = res.status === 404 ? 'Модель вимкнена або недоступна (404)'
    : res.status === 503 ? 'Перевантажена (503), спробуйте пізніше'
      : res.status === 429 ? 'Ліміт запитів (429)'
        : apiErrorMessage(res);
  return { ok: false, status: res.status, ms: res.ms, message };
}

// ── Anthropic (Claude) — official SDK ─────────────────────────────────────

function anthropicClient(apiKey) {
  const Anthropic = require('@anthropic-ai/sdk');
  return { Anthropic, client: new Anthropic({ apiKey, maxRetries: 0, timeout: 20000 }) };
}

function anthropicError(Anthropic, error) {
  if (error instanceof Anthropic.AuthenticationError) return 'Ключ недійсний (401)';
  if (error instanceof Anthropic.PermissionDeniedError) return 'Немає доступу (403)';
  if (error instanceof Anthropic.NotFoundError) return 'Модель недоступна (404)';
  if (error instanceof Anthropic.RateLimitError) return 'Ліміт запитів (429)';
  if (error instanceof Anthropic.APIConnectionError) return 'Немає з\'єднання з API';
  if (error instanceof Anthropic.APIError) return `Помилка API (${error.status})`;
  return error.message;
}

async function listAnthropicModels(apiKey) {
  if (!apiKey) return { ok: false, message: 'Ключ не вказано' };
  const { Anthropic, client } = anthropicClient(apiKey);
  try {
    const models = [];
    for await (const m of client.models.list({ limit: 100 })) {
      models.push({ id: m.id, name: m.display_name || m.id, created: m.created_at });
    }
    models.sort((a, b) => String(b.created).localeCompare(String(a.created)));
    return { ok: true, models };
  } catch (error) {
    return { ok: false, message: anthropicError(Anthropic, error) };
  }
}

async function probeAnthropicModel(apiKey, model) {
  const { Anthropic, client } = anthropicClient(apiKey);
  const started = Date.now();
  try {
    await client.messages.create({
      model,
      max_tokens: 64,
      messages: [{ role: 'user', content: 'Відповідай одним словом: привіт' }]
    });
    return { ok: true, ms: Date.now() - started };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, message: anthropicError(Anthropic, error) };
  }
}

// ── OpenAI-compatible (OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio) ──

async function listOpenAIModels(apiKey, baseUrl) {
  const url = `${String(baseUrl || providers.OPENAI_PRESETS.OpenAI.url).replace(/\/+$/, '')}/models`;
  try {
    const res = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) return { ok: false, message: res.status === 401 ? 'Ключ недійсний (401)' : `HTTP ${res.status}` };
    const body = await res.json();
    const models = (body.data || body.models || [])
      .map((m) => ({ id: m.id || m.name, name: m.name && m.name !== m.id ? m.name : '' }))
      .filter((m) => m.id && !/embed|whisper|tts|dall-e|moderation|audio|realtime|transcribe|image/i.test(m.id))
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    return { ok: true, models };
  } catch (error) {
    return { ok: false, message: /ECONNREFUSED|fetch failed/.test(error.message) ? 'Сервер не відповідає (запущено?)' : error.message };
  }
}

async function probeOpenAIModel(apiKey, baseUrl, model) {
  const url = `${String(baseUrl || providers.OPENAI_PRESETS.OpenAI.url).replace(/\/+$/, '')}/chat/completions`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Відповідай одним словом: привіт' }] }),
      signal: AbortSignal.timeout(30000)
    });
    if (res.ok) return { ok: true, ms: Date.now() - started };
    return { ok: false, ms: Date.now() - started, message: `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, message: error.message };
  }
}

// ── Knowledge bases (knowledge/*.md) ──────────────────────────────────────

function listKnowledge() {
  return knowledgeStore.list();
}

function createKnowledge(name) {
  return knowledgeStore.create(name);
}

// ── Azure Speech ──────────────────────────────────────────────────────────

async function testAzure(key, region) {
  if (!key || !region) return { ok: false, message: 'Вкажіть ключ і регіон' };
  if (!/^[a-z0-9]+$/.test(region)) {
    return { ok: false, message: 'Регіон — це код на кшталт westeurope (малими літерами, без пробілів)' };
  }
  const res = await request({
    host: `${region}.api.cognitive.microsoft.com`,
    path: '/sts/v1.0/issueToken',
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Length': 0 }
  });
  if (res.status === 200) return { ok: true, ms: res.ms };
  if (res.status === 401) {
    return { ok: false, status: 401, message: 'Ключ не підходить до цього регіону. Перевірте Location ресурсу в Azure Portal.' };
  }
  if (res.error && /ENOTFOUND/.test(res.error)) return { ok: false, message: `Регіону «${region}» не існує` };
  return { ok: false, status: res.status, message: apiErrorMessage(res) };
}

// ── State ─────────────────────────────────────────────────────────────────

function loadState() {
  const env = readEnvFile(ENV_PATH);
  let prefs = readUserSettings(USER_SETTINGS_PATH);
  if (process.env.KNOWLY_SETTINGS_CAPTURE && process.env.KNOWLY_SETTINGS_CAPTURE_LOOK) {
    // Dev aid: the captured look (and language) also reaches the page state
    try { prefs = { ...prefs, ...JSON.parse(process.env.KNOWLY_SETTINGS_CAPTURE_LOOK) }; } catch (_) { /* ignore */ }
  }
  const loader = new PromptLoader(KNOWLEDGE_DIR);
  return {
    env: Object.fromEntries(ENV_KEYS.map((key) => [key, env[key] ?? ''])),
    prefs: Object.fromEntries(PREF_KEYS.map((key) => [key, prefs[key] ?? null])),
    skills: loader.getSkills(),
    defaults: {
      geminiModel: config.get('llm.gemini.model'),
      fallbackModels: config.get('llm.gemini.fallbackModels') || [],
      whisperModel: config.get('speech.whisper.model'),
      whisperLanguage: config.get('speech.whisper.language'),
      defaultSkill: loader.getDefaultSkill()
    },
    providers: {
      names: providers.PROVIDERS,
      openaiPresets: providers.OPENAI_PRESETS,
      anthropicDefaults: providers.ANTHROPIC_MODELS,
      geminiDefaults: providers.GEMINI_MODELS
    },
    shortcuts: Shortcuts.ACTIONS,
    sttCatalog: sttCatalog.publicCatalog(),
    startPage,
    tour: takeTour(prefs),
    draft: takeDraft(),
    paths: { env: ENV_PATH, settings: USER_SETTINGS_PATH, knowledge: KNOWLEDGE_DIR, logs: LOGS_DIR },
    platform: process.platform,
    backdropSupported: supportsSystemBackdrop(), // Acrylic / Mica need Windows 11 22H2+
    version: require('../package.json').version
  };
}

function saveState({ env = {}, prefs = {} }) {
  const envUpdates = Object.fromEntries(
    Object.entries(env).filter(([key]) => ENV_KEYS.includes(key)).map(([key, value]) => [key, value ?? ''])
  );
  const prefUpdates = Object.fromEntries(
    Object.entries(prefs).filter(([key]) => PREF_KEYS.includes(key))
  );
  if (Object.keys(envUpdates).length) {
    fs.mkdirSync(path.dirname(ENV_PATH), { recursive: true });
    writeEnvUpdates(ENV_PATH, envUpdates);
  }
  if (Object.keys(prefUpdates).length) {
    fs.mkdirSync(path.dirname(USER_SETTINGS_PATH), { recursive: true });
    writeUserSettings(USER_SETTINGS_PATH, prefUpdates);
  }
  if (typeof prefUpdates.settingsGhostMode === 'boolean') applyCaptureProtection(prefUpdates.settingsGhostMode);
  return { ok: true, saved: [...Object.keys(envUpdates), ...Object.keys(prefUpdates)] };
}

// ── IPC ───────────────────────────────────────────────────────────────────

ipcMain.handle('state:load', () => loadState());
ipcMain.handle('state:save', (_e, payload) => {
  try {
    return saveState(payload || {});
  } catch (error) {
    return { ok: false, message: error.message };
  }
});
ipcMain.handle('azure:test', (_e, key, region) => testAzure(String(key || '').trim(), String(region || '').trim()));
ipcMain.handle('stt:test', async (_e, provider, key, model) => {
  const p = sttCatalog.CATALOG[provider];
  const k = String(key || '').trim();
  if (!p) return { ok: false, message: 'Невідомий провайдер' };
  if (!k) return { ok: false, message: 'Вкажіть ключ' };
  try { return await p.test(k, String(model || '') || p.defaultModel); } catch (error) { return { ok: false, message: error.message }; }
});
ipcMain.handle('stt:models', async (_e, provider, key) => {
  const p = sttCatalog.CATALOG[provider];
  if (!p) return { ok: false, message: 'Невідомий провайдер' };
  if (!p.listModels) return { ok: true, models: p.models };
  const k = String(key || '').trim();
  if (!k) return { ok: false, message: 'Вкажіть ключ' };
  try { return await p.listModels(k); } catch (error) { return { ok: false, message: error.message }; }
});
ipcMain.handle('models:list', (_e, provider, key, baseUrl) => {
  const k = String(key || '').trim();
  if (provider === 'anthropic') return listAnthropicModels(k);
  if (provider === 'openai') return listOpenAIModels(k, baseUrl);
  return listGeminiModels(k);
});
ipcMain.handle('models:probe', (_e, provider, key, model, baseUrl) => {
  const k = String(key || '').trim();
  if (provider === 'anthropic') return probeAnthropicModel(k, String(model));
  if (provider === 'openai') return probeOpenAIModel(k, baseUrl, String(model));
  return probeGeminiModel(k, String(model));
});
ipcMain.handle('apps:list', () => require('../src/services/app-audio.service').listApps());
ipcMain.handle('kb:list', () => listKnowledge());
// Speech vocabulary KnOwly takes from a base (core/knowledge-terms.js), for the preview on «Слухання».
ipcMain.handle('kb:terms', (_e, id) => {
  const name = String(id || '').replace(/[\\/]/g, '');
  if (!name || name.toLowerCase() === 'none') return { id: name, terms: [] };
  return { id: name, terms: knowledgeTerms.termsForFile(path.join(KNOWLEDGE_DIR, `${name}.md`)) };
});

// «Витрати»: usage.json is written by KnOwly; each row gets its price and cost here
const Usage = require('../src/core/usage');
const Pricing = require('../src/core/pricing');
// Dev screenshots: KNOWLY_CAPTURE_USAGE=<file> shows demo statistics instead of the real ones
const USAGE_PATH = (process.env.KNOWLY_SETTINGS_CAPTURE && process.env.KNOWLY_CAPTURE_USAGE) || path.join(path.dirname(ENV_PATH), 'usage.json');
function usageView(data = Usage.read(USAGE_PATH)) {
  const prices = {};
  for (const rows of Object.values(data.days)) {
    for (const [key, row] of Object.entries(rows)) {
      if (!prices[key]) prices[key] = Pricing.priceFor(key, data.prices);
      row.cost = Pricing.costOf(key, row, data.prices);
    }
  }
  return { days: data.days, prices, today: Usage.dayKey() };
}
ipcMain.handle('usage:get', () => usageView());
ipcMain.handle('usage:set-price', (_e, key, price) => {
  if (typeof key !== 'string' || !/^(llm|stt)\|/.test(key)) return usageView();
  const clean = price && typeof price === 'object'
    ? Object.fromEntries(Object.entries(price).filter(([k, v]) => ['in', 'out', 'cacheRead', 'hour'].includes(k) && Number.isFinite(v) && v >= 0))
    : null;
  return usageView(Usage.setPrice(USAGE_PATH, key, clean && Object.keys(clean).length ? clean : null));
});
ipcMain.handle('usage:clear', () => { Usage.clear(USAGE_PATH); return usageView(); });

// ── «Про програму»: versions and the diagnostics report (src/core/diagnostics.js) ──
function aboutInfo() {
  const os = require('os');
  return {
    version: require('../package.json').version,
    packaged: app.isPackaged,
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    os: { release: os.release(), arch: process.arch, locale: app.getLocale() }
  };
}
function recentLogLines(limit = 60) {
  const day = Usage.dayKey();
  const lines = [];
  for (const name of [`error-${day}.log`, `application-${day}.log`]) {
    try {
      const text = fs.readFileSync(path.join(LOGS_DIR, name), 'utf8');
      // one line per entry (the winston JSON details are left out)
      lines.push(...text.split(/\r?\n/).filter((l) => /^\d{4}-\d\d-\d\d /.test(l)).slice(-limit / 2));
    } catch (_) { /* no log today */ }
  }
  return lines;
}
function diagnosticsReport() {
  const env = readEnvFile(ENV_PATH);
  const prefs = readUserSettings(USER_SETTINGS_PATH);
  const provider = providers.PROVIDERS[env.LLM_PROVIDER] ? env.LLM_PROVIDER : 'gemini';
  const modelEnv = providers.modelEnvFor(provider);
  const speechProvider = env.SPEECH_PROVIDER || 'whisper';
  const stt = sttCatalog.CATALOG[speechProvider];
  const usage = Usage.read(USAGE_PATH);
  const month = Usage.dayKey().slice(0, 7);
  let day = 0;
  let monthTotal = 0;
  for (const [d, rows] of Object.entries(usage.days || {})) {
    for (const [key, row] of Object.entries(rows)) {
      const cost = Pricing.costOf(key, row, usage.prices) || 0;
      if (d === Usage.dayKey()) day += cost;
      if (d.startsWith(month)) monthTotal += cost;
    }
  }
  const kb = new PromptLoader(KNOWLEDGE_DIR).getSkills().map((s) => {
    let size = 0;
    try { size = fs.statSync(path.join(KNOWLEDGE_DIR, `${s.id}.md`)).size; } catch (_) { /* no file */ }
    return { id: s.id, size };
  });
  return require('../src/core/diagnostics').buildReport({
    ...aboutInfo(),
    env,
    prefs,
    ai: { provider, model: env[modelEnv] || '(за замовчуванням)' },
    speech: { provider: speechProvider, model: stt ? env[stt.modelEnv] || stt.defaultModel : env.WHISPER_MODEL || 'auto' },
    knowledge: kb,
    usage: { day, month: monthTotal },
    paths: { config: path.dirname(ENV_PATH), knowledge: KNOWLEDGE_DIR, logs: LOGS_DIR },
    logs: recentLogLines(),
    home: require('os').homedir()
  });
}
ipcMain.handle('diag:info', () => aboutInfo());
ipcMain.handle('diag:copy', () => {
  const text = diagnosticsReport();
  require('electron').clipboard.writeText(text);
  return { ok: true, lines: text.split('\n').length };
});
ipcMain.handle('kb:create', (_e, name) => {
  try { return createKnowledge(name); } catch (error) { return { ok: false, message: error.message }; }
});
const safe = (fn) => (...args) => {
  try { return fn(...args); } catch (error) { return { ok: false, message: error.message }; }
};
ipcMain.handle('kb:read', safe((_e, id) => knowledgeStore.read(id)));
ipcMain.handle('kb:write', safe((_e, id, content) => knowledgeStore.write(id, content)));
ipcMain.handle('kb:append', safe((_e, id, note) => knowledgeStore.append(id, note || {})));
ipcMain.handle('kb:rename', safe((_e, id, name) => knowledgeStore.rename(id, name)));
ipcMain.handle('kb:import', safe((_e, files) => ({ ok: true, results: knowledgeStore.importFiles(files) })));
// Delete = KnOwly's own trash (knowledge/.trash), restorable on «Бази знань» → «Кошик»
ipcMain.handle('kb:delete', safe((_e, id) => knowledgeStore.remove(id)));
ipcMain.handle('kb:trash', safe(() => ({ ok: true, items: knowledgeStore.trash() })));
ipcMain.handle('kb:restore', safe((_e, key) => knowledgeStore.restoreTrash(key)));
// Versions: the text before every change (knowledge/.history/<id>)
ipcMain.handle('kb:history', safe((_e, id) => ({ ok: true, versions: knowledgeStore.history(id) })));
ipcMain.handle('kb:version', safe((_e, id, version) => knowledgeStore.readVersion(id, version)));
ipcMain.handle('kb:pick', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: t('Імпорт конспектів'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('Текст і Markdown'), extensions: ['md', 'markdown', 'txt'] }]
  });
  if (res.canceled) return { ok: true, results: [] };
  const files = res.filePaths.map((f) => ({ name: path.basename(f), content: fs.readFileSync(f, 'utf8') }));
  return { ok: true, results: knowledgeStore.importFiles(files) };
});

/**
 * Is a combination free system-wide? Try to register it for a moment.
 * Combinations KnOwly itself holds right now fail too, so the page only asks
 * about combinations that differ from the saved ones.
 */
ipcMain.handle('shortcut:probe', (_e, accelerator) => {
  if (!accelerator || !Shortcuts.isUsable(accelerator)) return { ok: false, free: false, invalid: true };
  try {
    const free = globalShortcut.register(accelerator, () => {});
    if (free) globalShortcut.unregister(accelerator);
    return { ok: true, free };
  } catch (error) {
    return { ok: false, free: false, invalid: true, message: error.message };
  }
});

ipcMain.handle('kb:open', (_e, id) => {
  const file = path.join(KNOWLEDGE_DIR, `${String(id).replace(/[\\/]/g, '')}.md`);
  if (!fs.existsSync(file)) return { ok: false };
  return shell.openPath(file).then((err) => ({ ok: !err, message: err }));
});
ipcMain.handle('open:path', (_e, kind) => {
  const target = { knowledge: KNOWLEDGE_DIR, logs: LOGS_DIR, config: path.dirname(ENV_PATH) }[kind];
  if (!target) return { ok: false };
  fs.mkdirSync(target, { recursive: true });
  return shell.openPath(target).then((err) => ({ ok: !err, message: err }));
});
ipcMain.handle('open:url', (_e, url) => {
  const allowed = [
    'https://aistudio.google.com/apikey', 'https://portal.azure.com/',
    'https://console.anthropic.com/settings/keys', 'https://platform.openai.com/api-keys',
    'https://openrouter.ai/keys', 'https://platform.deepseek.com/api_keys', 'https://console.groq.com/keys',
    ...Object.values(sttCatalog.CATALOG).map((p) => p.keyUrl)
  ];
  if (!allowed.includes(url)) return { ok: false };
  return shell.openExternal(url).then(() => ({ ok: true }));
});

// ── Whisper: GPU, downloaded models, download on demand ──────────────────

const whisperModels = require('../src/core/whisper-models');
const { execFile, spawn } = require('child_process');

/** Python of the Whisper venv KnOwly uses (same order as the speech service). */
function findWhisperPython() {
  const env = readEnvFile(ENV_PATH);
  const exe = process.platform === 'win32' ? path.join('Scripts', 'python.exe') : path.join('bin', 'python');
  const local = (value) => (path.isAbsolute(value) ? value : path.resolve(PROJECT_DIR, value));
  const candidates = [];
  if (env.WHISPER_PYTHON) candidates.push(local(env.WHISPER_PYTHON));
  candidates.push(path.join(MAIN_USER_DATA, '.venv-whisper', exe), path.join(PROJECT_DIR, '.venv-whisper', exe));
  const command = String(env.WHISPER_COMMAND || '').replace(/"/g, '').trim().split(/\s+-m\s+/)[0];
  if (command && /[\/]/.test(command)) {
    const resolved = local(command);
    candidates.push(/python(\.exe)?$/i.test(resolved) ? resolved : path.join(path.dirname(resolved), path.basename(exe)));
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function whisperModelDir() {
  const configured = readEnvFile(ENV_PATH).WHISPER_MODEL_DIR || '';
  return configured && path.isAbsolute(configured) ? configured : path.join(MAIN_USER_DATA, '.whisper-models');
}

const run = (cmd, args, timeout) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve(error ? null : String(stdout || '').trim()));
});

let cudaCache = null; // torch import takes seconds; the answer does not change while open
ipcMain.handle('whisper:status', async () => {
  const python = findWhisperPython();
  const modelDir = whisperModelDir();
  const gpuOut = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], 8000);
  const [gpuName, vram] = gpuOut ? gpuOut.split(/\r?\n/)[0].split(',').map((x) => x.trim()) : [];
  if (python && cudaCache === null) {
    const out = await run(python, ['-c', 'import torch; print(torch.cuda.is_available())'], 60000);
    cudaCache = out === null ? null : /True$/.test(out);
  }
  const downloaded = whisperModels.MODELS
    .filter((m) => fs.existsSync(path.join(modelDir, m.file)))
    .map((m) => m.id);
  return {
    python: Boolean(python),
    gpu: gpuName || null,
    vramGb: vram ? Math.round(Number(vram) / 1024) : null,
    ramGb: Math.round(require('os').totalmem() / 2 ** 30),
    cuda: cudaCache === true,
    downloaded,
    modelDir,
    models: whisperModels.MODELS
  };
});

let downloadChild = null;
ipcMain.handle('whisper:download', (event, name) => new Promise((resolve) => {
  const python = findWhisperPython();
  if (!python) return resolve({ ok: false, message: 'Whisper не встановлено' });
  // The page sends the resolved model; "auto" here falls back to the CPU pick.
  const model = whisperModels.resolveModel(name, false);
  if (!whisperModels.modelInfo(model)) return resolve({ ok: false, message: `Невідома модель ${model}` });
  if (downloadChild) return resolve({ ok: false, message: 'Вже завантажується' });
  const modelDir = whisperModelDir();
  fs.mkdirSync(modelDir, { recursive: true });
  const script = `import whisper; whisper._download(whisper._MODELS[${JSON.stringify(model)}], ${JSON.stringify(modelDir)}, False)`;
  downloadChild = spawn(python, ['-c', script], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  let tail = '';
  let last = -1;
  downloadChild.stderr.on('data', (chunk) => {
    tail = (tail + chunk.toString()).slice(-2000);
    const hits = tail.match(/(\d{1,3})%\|/g);
    const pct = hits ? parseInt(hits[hits.length - 1], 10) : null;
    if (pct !== null && pct !== last && !event.sender.isDestroyed()) {
      last = pct;
      event.sender.send('whisper:progress', { model, pct });
    }
  });
  downloadChild.on('close', (code) => {
    downloadChild = null;
    resolve(code === 0 ? { ok: true, model } : { ok: false, message: (tail.split(/\r?\n/).filter(Boolean).pop() || `код ${code}`).slice(0, 200) });
  });
  downloadChild.on('error', (error) => { downloadChild = null; resolve({ ok: false, message: error.message }); });
}));
app.on('before-quit', () => { if (downloadChild) downloadChild.kill(); });

// ── Window ────────────────────────────────────────────────────────────────

const TOOLBAR_HEIGHT = 52; // settings-app/styles.css .toolbar

/**
 * Window chrome for a look: theme source, background, caption buttons.
 * `backdrop` is the material the window was created with: it cannot change
 * at runtime (a window switched to a backdrop later never clears old frames,
 * so pages ghost over each other), see window:reopen.
 */
function chromeFor(look, backdrop) {
  nativeTheme.themeSource = look.theme; // 'dark' | 'light' | 'system'
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    backgroundColor: backdrop ? '#00000000' : dark ? '#1e1e20' : '#f6f6f8',
    // Transparent: the page's toolbar shows through behind the caption buttons
    titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#e5e5ea' : '#3a3a3c', height: TOOLBAR_HEIGHT }
  };
}

// The page previews «Вигляд» changes live (before saving): theme now,
// material after saving (reopen: true = the window needs another backdrop).
ipcMain.handle('window:look', (event, prefs) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return null;
  const look = normalizeAppearance(prefs);
  const chrome = chromeFor(look, win.knowlyBackdrop);
  try { win.setTitleBarOverlay(chrome.titleBarOverlay); } catch (_) { /* not Windows */ }
  if (!win.knowlyBackdrop) win.setBackgroundColor(chrome.backgroundColor);
  return { native: !!win.knowlyBackdrop, reopen: backdropFor(look) !== win.knowlyBackdrop, supported: supportsSystemBackdrop() };
});

function takeDraft() {
  const draft = pendingDraft;
  pendingDraft = null;
  return draft;
}

// A new window replaces this one: after a saved material change, or after
// a maximized window is restored (see createWindow). Unsaved edits come along.
ipcMain.handle('window:reopen', (event, page, draft) => {
  const old = BrowserWindow.fromWebContents(event.sender);
  if (typeof page === 'string' && /^[a-z-]+$/.test(page)) startPage = page;
  pendingDraft = draft && typeof draft === 'object' ? draft : null;
  const win = createWindow({ bounds: old && !old.isDestroyed() ? old.getBounds() : null });
  win.once('show', () => { if (old && !old.isDestroyed()) old.destroy(); });
  return true;
});

/**
 * «Ховати й KnOwly Settings з демонстрації екрана» (settingsGhostMode, on by
 * default): the window holds API keys. Dev captures keep it visible.
 */
function captureProtected(prefs) {
  return prefs.settingsGhostMode !== false && !process.env.KNOWLY_SETTINGS_CAPTURE;
}
function applyCaptureProtection(on) {
  const value = on && !process.env.KNOWLY_SETTINGS_CAPTURE;
  BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.setContentProtection(value); });
}

/** «Відкрити KnOwly»: the main app (a running one just shows its windows: single instance). */
function openMainApp() {
  const args = app.isPackaged ? [] : [PROJECT_DIR];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    spawn(process.execPath, args, { env, detached: true, stdio: 'ignore', cwd: app.isPackaged ? path.dirname(process.execPath) : PROJECT_DIR }).unref();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}
ipcMain.handle('app:open-main', () => openMainApp());

function takeTour(prefs) {
  const show = !process.env.KNOWLY_SETTINGS_CAPTURE && (tourPending || prefs.tourShown !== true);
  tourPending = false;

  return show && !tourDoneThisRun;
}
let tourDoneThisRun = false;
ipcMain.handle('tour:done', () => {
  tourDoneThisRun = true;
  writeUserSettings(USER_SETTINGS_PATH, { tourShown: true });
  return { ok: true };
});

function createWindow({ bounds } = {}) {
  let saved = readUserSettings(USER_SETTINGS_PATH);
  if (process.env.KNOWLY_SETTINGS_CAPTURE && process.env.KNOWLY_SETTINGS_CAPTURE_LOOK) {
    // Dev aid: capture another look without touching the user's settings
    try { saved = { ...saved, ...JSON.parse(process.env.KNOWLY_SETTINGS_CAPTURE_LOOK) }; } catch (_) { /* ignore */ }
  }
  const look = normalizeAppearance(saved);
  const backdrop = backdropFor(look);
  const chrome = chromeFor(look, backdrop);
  const win = new BrowserWindow({
    ...(bounds || { width: 1060, height: 720 }),
    minWidth: 880,
    minHeight: 600,
    show: false,
    title: 'KnOwly Settings',
    icon: path.join(__dirname, '..', 'assets', 'icons', 'settings-app.png'),
    backgroundColor: chrome.backgroundColor,
    ...(backdrop && { backgroundMaterial: backdrop }),
    titleBarStyle: 'hidden',
    titleBarOverlay: chrome.titleBarOverlay,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.removeMenu();
  win.setContentProtection(captureProtected(saved));
  win.knowlyBackdrop = backdrop; // fixed for this window's life
  if (backdrop) {
    // Electron 29 / Windows: a maximized window loses its backdrop for good
    // (black, then square corners after restore). Maximized: plain solid
    // background; restored: the page asks for a fresh window (window:reopen).
    win.on('maximize', () => {
      win.knowlyBackdropLost = true;
      try { win.setBackgroundMaterial('none'); } catch (_) { /* older Windows */ }
      win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#f6f6f8');
      win.webContents.send('window:material', { native: false });
    });
    win.on('unmaximize', () => {
      if (win.knowlyBackdropLost) win.webContents.send('window:reopen-request');
    });
  }
  // On some Windows setups 'ready-to-show' never fires for a hidden window
  // (the window stayed invisible while only the console was open). Show on
  // whichever comes first, with a timer as a last resort.
  let shown = false;
  const reveal = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
    win.focus();
  };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-finish-load', reveal);
  win.webContents.once('did-fail-load', reveal);
  setTimeout(reveal, 3000);
  // Never navigate away or open new windows from the settings page.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // ?lang=: the page starts in the saved interface language
  I18n.setLanguage(saved.uiLanguage);
  win.loadFile(path.join(__dirname, 'index.html'), { query: { lang: I18n.getLanguage() } });

  // Dev aid: KNOWLY_SETTINGS_CAPTURE=<dir> saves a screenshot of every page
  // and quits (used to review the design without clicking through).
  const captureDir = process.env.KNOWLY_SETTINGS_CAPTURE;
  const screenImage = async (target) => {
    const { desktopCapturer, screen } = require('electron');
    const b = target.getBounds();
    const display = screen.getDisplayMatching(b);
    const k = display.scaleFactor;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: display.size.width * k, height: display.size.height * k } });
    const source = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    return source.thumbnail.crop({ x: Math.round((b.x - display.bounds.x) * k), y: Math.round((b.y - display.bounds.y) * k), width: Math.round(b.width * k), height: Math.round(b.height * k) });
  };
  if (captureDir) {
    win.webContents.once('did-finish-load', async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const log = (msg) => process.stderr.write(`[capture] ${msg}\n`);
      const watchdog = setTimeout(() => { log('timeout, quitting'); app.exit(1); }, 30000);
      try {
        win.show();
        win.focus();
        await wait(2500); // let the model list load
        fs.mkdirSync(captureDir, { recursive: true });
        // Optional page script before capturing (e.g. switch to Whisper to show its block)
        if (process.env.KNOWLY_SETTINGS_CAPTURE_EVAL) {
          await win.webContents.executeJavaScript(process.env.KNOWLY_SETTINGS_CAPTURE_EVAL);
          await wait(Number(process.env.KNOWLY_SETTINGS_CAPTURE_WAIT || 0));
        }
        const pages = (process.env.KNOWLY_SETTINGS_CAPTURE_PAGES || 'connections,model,answers,speech,requests,appearance,bar,shortcuts,startup,knowledge,about').split(',');
        for (const page of pages) {
          // "current": capture as it is (e.g. a tour step opened by KNOWLY_SETTINGS_CAPTURE_EVAL)
          if (page !== 'current') await win.webContents.executeJavaScript(`document.querySelector('[data-page="${page}"]').click()`);
          await wait(400);
          // KNOWLY_SETTINGS_CAPTURE_SCREEN=1: grab the screen instead of the page,
          // so a Windows backdrop (Acrylic / Mica) shows in the picture
          const image = process.env.KNOWLY_SETTINGS_CAPTURE_SCREEN ? await screenImage(win) : await win.webContents.capturePage();
          fs.writeFileSync(path.join(captureDir, `${page}.png`), image.toPNG());
          log(`saved ${page}`);
          // KNOWLY_CAPTURE_DUMP=1: list interface text left untranslated (src/ui/i18n-audit.js)
          if (process.env.KNOWLY_CAPTURE_DUMP) {
            const left = await win.webContents.executeJavaScript(require('../src/ui/i18n-audit').AUDIT_JS);
            fs.appendFileSync(path.join(captureDir, 'untranslated.txt'), left.map((s) => `${page}\t${s}`).join('\n') + '\n');
          }
          // KNOWLY_SETTINGS_CAPTURE_SCROLL=<css selector>: one more shot with that element in view
          if (process.env.KNOWLY_SETTINGS_CAPTURE_SCROLL) {
            await win.webContents.executeJavaScript(`(() => { const n = document.querySelector(${JSON.stringify(process.env.KNOWLY_SETTINGS_CAPTURE_SCROLL)}); if (n) n.scrollIntoView({ block: 'center' }); })()`);
            await wait(250);
            const shot = await win.webContents.capturePage();
            fs.writeFileSync(path.join(captureDir, `${page}-scroll.png`), shot.toPNG());
          }
          if (process.env.KNOWLY_SETTINGS_CAPTURE_BOTTOM) {
            await win.webContents.executeJavaScript("document.querySelector('.content').scrollTop = 1e6");
            await wait(250);
            const bottom = await win.webContents.capturePage();
            fs.writeFileSync(path.join(captureDir, `${page}-bottom.png`), bottom.toPNG());
          }
        }
      } catch (error) {
        log(`failed: ${error.message}`);
      }
      clearTimeout(watchdog);
      app.exit(0); // quit() could hang on helper processes; this is a dev-only path
    });
  }
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      const page = pageArg(argv);
      if (page) win.webContents.send('go-page', page);
    }
  });
  app.whenReady().then(() => createWindow());
  app.on('window-all-closed', () => app.quit());
}
