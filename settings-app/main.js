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
const { app, BrowserWindow, ipcMain, shell } = require('electron');

const PROJECT_DIR = path.join(__dirname, '..');
const { MAIN_APP_DIR_NAME, resolveEnvPath, userSettingsPathFor } = require('../src/core/paths');
const { readEnvFile, writeEnvUpdates } = require('../src/core/env-file');
const { readUserSettings, writeUserSettings } = require('../src/core/user-settings');
const { PromptLoader } = require('../prompt-loader');
const config = require('../src/core/config');

app.setName('KnOwly Settings');

// Same files as the main KnOwly app (its userData folder is "Knowly").
const MAIN_USER_DATA = path.join(app.getPath('appData'), MAIN_APP_DIR_NAME);
const ENV_PATH = resolveEnvPath({ userDataDir: MAIN_USER_DATA, projectDir: PROJECT_DIR });
const USER_SETTINGS_PATH = userSettingsPathFor(ENV_PATH);
const KNOWLEDGE_DIR = path.join(PROJECT_DIR, 'knowledge');
const LOGS_DIR = path.join(require('os').homedir(), '.KnOwly', 'logs');

// Only these .env keys are read/written by this app.
const ENV_KEYS = [
  'GEMINI_API_KEY', 'GEMINI_MODEL',
  'SPEECH_PROVIDER', 'AZURE_SPEECH_KEY', 'AZURE_SPEECH_REGION',
  'WHISPER_MODEL', 'WHISPER_LANGUAGE', 'CAPTURE_SYSTEM_AUDIO'
];
const PREF_KEYS = ['activeSkill', 'codingLanguage'];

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
  const prefs = readUserSettings(USER_SETTINGS_PATH);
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
    paths: { env: ENV_PATH, settings: USER_SETTINGS_PATH, knowledge: KNOWLEDGE_DIR, logs: LOGS_DIR },
    platform: process.platform,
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
ipcMain.handle('gemini:models', (_e, key) => listGeminiModels(String(key || '').trim()));
ipcMain.handle('gemini:probe', (_e, key, model) => probeGeminiModel(String(key || '').trim(), String(model || '')));
ipcMain.handle('azure:test', (_e, key, region) => testAzure(String(key || '').trim(), String(region || '').trim()));
ipcMain.handle('open:path', (_e, kind) => {
  const target = { knowledge: KNOWLEDGE_DIR, logs: LOGS_DIR, config: path.dirname(ENV_PATH) }[kind];
  if (!target) return { ok: false };
  fs.mkdirSync(target, { recursive: true });
  return shell.openPath(target).then((err) => ({ ok: !err, message: err }));
});
ipcMain.handle('open:url', (_e, url) => {
  const allowed = ['https://aistudio.google.com/apikey', 'https://portal.azure.com/'];
  if (!allowed.includes(url)) return { ok: false };
  return shell.openExternal(url).then(() => ({ ok: true }));
});

// ── Window ────────────────────────────────────────────────────────────────

function createWindow() {
  const win = new BrowserWindow({
    width: 1060,
    height: 720,
    minWidth: 880,
    minHeight: 600,
    show: false,
    title: 'KnOwly Settings',
    backgroundColor: '#0d0f14',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0d0f14', symbolColor: '#c9cfdb', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.removeMenu();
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
  win.loadFile(path.join(__dirname, 'index.html'));

  // Dev aid: KNOWLY_SETTINGS_CAPTURE=<dir> saves a screenshot of every page
  // and quits (used to review the design without clicking through).
  const captureDir = process.env.KNOWLY_SETTINGS_CAPTURE;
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
        for (const page of ['connections', 'model', 'speech', 'general', 'about']) {
          await win.webContents.executeJavaScript(`document.querySelector('[data-page="${page}"]').click()`);
          await wait(400);
          const image = await win.webContents.capturePage();
          fs.writeFileSync(path.join(captureDir, `${page}.png`), image.toPNG());
          log(`saved ${page}`);
        }
      } catch (error) {
        log(`failed: ${error.message}`);
      }
      clearTimeout(watchdog);
      app.quit();
    });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
