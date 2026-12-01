/* KnOwly Settings — page logic. All I/O goes through window.knowly (preload).
 *
 * Every form control is bound declaratively:
 *   data-env="KEY"   → a .env value      (inputs, selects, ranges, .segmented groups)
 *   data-pref="key"  → knowly-settings.json
 * `original` holds the effective values as loaded, `current` the edited ones;
 * Save writes only what changed.
 */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  let data = null;
  let original = {};
  let current = {};
  const catalogs = { gemini: null, anthropic: null, openai: null }; // provider -> [{ id, name }]
  const probes = {};               // `${provider}:${id}` -> { state, ms, message }
  let catalogProvider = 'gemini';
  let knowledge = [];

  const PROVIDER_KEY = { gemini: 'GEMINI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };
  const MODEL_ENV = { gemini: 'GEMINI_MODEL', anthropic: 'ANTHROPIC_MODEL', openai: 'OPENAI_MODEL' };

  // ── Helpers ─────────────────────────────────────────────────────────

  /** Provider logo (src/core/provider-icons.js); falls back to nothing for unknown ids. */
  const providerIcon = (id, className) => (window.KnowlyProviderIcons && window.KnowlyProviderIcons.element(id, '../assets/providers/', className)) || null;

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    });
    children.forEach((child) => child && node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  }
  const icon = (name) => el('i', { class: name });

  let toastTimer = null;
  function toast(message, kind = 'ok') {
    const node = $('#toast');
    node.textContent = message;
    node.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.className = 'toast'; }, 3600);
  }

  function setStatus(node, kind, text, title = '') {
    node.className = `status ${kind}`;
    node.textContent = '';
    const iconName = { ok: 'fa-solid fa-circle-check', bad: 'fa-solid fa-circle-xmark', warn: 'fa-solid fa-triangle-exclamation', busy: 'fa-solid fa-spinner fa-spin' }[kind];
    if (iconName) node.appendChild(icon(iconName));
    node.appendChild(document.createTextNode(text.length > 50 ? `${text.slice(0, 48)}…` : text));
    node.title = title || text;
  }

  async function withBusy(button, fn) {
    button.disabled = true;
    try { return await fn(); } finally { button.disabled = false; }
  }

  const presets = () => data.providers.openaiPresets;
  const presetName = (url) => Object.keys(presets()).find((n) => presets()[n].url === String(url || '').replace(/\/+$/, '')) || null;
  /** .env key that holds the key for the OpenAI-compatible service at `url` (null = no key needed). */
  function openaiKeyEnv(url = current.OPENAI_BASE_URL) {
    const name = presetName(url);
    return name ? presets()[name].keyEnv : 'OPENAI_API_KEY';
  }
  function providerKey(provider) {
    if (provider === 'openai') {
      const env = openaiKeyEnv();
      return env ? current[env] || '' : '';
    }
    return current[PROVIDER_KEY[provider]] || '';
  }

  // ── Effective values ────────────────────────────────────────────────

  function effective(state) {
    const env = state.env;
    const pick = (key, fallback, allowed) => {
      const v = String(env[key] ?? '').trim();
      if (!v) return fallback;
      return allowed && !allowed.includes(v.toLowerCase()) ? fallback : (allowed ? v.toLowerCase() : v);
    };
    const legacySystem = !['false', '0', 'no', 'off'].includes(String(env.CAPTURE_SYSTEM_AUDIO || '').toLowerCase());
    const values = {};
    data.envKeys.forEach((key) => { values[key] = String(env[key] ?? ''); });
    Object.assign(values, {
      LLM_PROVIDER: pick('LLM_PROVIDER', 'gemini', ['gemini', 'anthropic', 'openai']),
      GEMINI_MODEL: pick('GEMINI_MODEL', state.defaults.geminiModel),
      ANTHROPIC_MODEL: pick('ANTHROPIC_MODEL', 'claude-haiku-5-5'),
      OPENAI_BASE_URL: pick('OPENAI_BASE_URL', presets().OpenAI.url),
      OPENAI_MODEL: pick('OPENAI_MODEL', 'gpt-4o-mini'),
      SPEECH_PROVIDER: pick('SPEECH_PROVIDER', env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION ? 'azure' : 'whisper',
        ['azure', 'whisper', ...Object.keys(state.sttCatalog || {})]),
      SPEECH_LANGUAGES: pick('SPEECH_LANGUAGES', 'en,uk,ru'),
      WHISPER_MODEL: pick('WHISPER_MODEL', state.defaults.whisperModel || 'auto').toLowerCase(),
      // "ua" is a country code; Whisper's code for Ukrainian is "uk"
      WHISPER_LANGUAGE: ({ ua: 'uk', 'uk-ua': 'uk', detect: 'auto' })[pick('WHISPER_LANGUAGE', 'en').toLowerCase()] || pick('WHISPER_LANGUAGE', 'uk').toLowerCase(),
      SYSTEM_AUDIO_MODE: pick('SYSTEM_AUDIO_MODE', legacySystem ? 'both' : 'mic', ['mic', 'system', 'both']),
      WHISPER_CAPTURE_MODE: pick('WHISPER_CAPTURE_MODE', 'vad', ['vad', 'manual']),
      WHISPER_DEVICE: pick('WHISPER_DEVICE', 'auto', ['auto', 'cuda', 'cpu']),
      WHISPER_RESPONSE_TARGET: pick('WHISPER_RESPONSE_TARGET', 'chat', ['chat', 'overlay', 'both']),
      VOICE_SEND_MODE: pick('VOICE_SEND_MODE', 'auto', ['auto', 'input']),
      VOICE_PAUSE_MS: pick('VOICE_PAUSE_MS', '800'),
      SCREENSHOT_SEND_MODE: pick('SCREENSHOT_SEND_MODE', 'auto', ['auto', 'input']),
      UI_OPACITY: pick('UI_OPACITY', '0.72'),
      ANSWER_LANGUAGE: pick('ANSWER_LANGUAGE', 'en', ['uk', 'en', 'auto']),
      ANSWER_STYLE: pick('ANSWER_STYLE', 'normal', ['normal', 'brief', 'simple', 'exam', 'full']),
      ANSWER_DIFFICULTY: pick('ANSWER_DIFFICULTY', 'intermediate', ['basic', 'intermediate', 'advanced']),
      ANSWER_MODE: pick('ANSWER_MODE', 'explain', ['explain', 'tutor']),
      ANSWER_LENGTH: pick('ANSWER_LENGTH', 'normal', ['short', 'normal', 'detailed']),
      KNOWLEDGE_MODE: pick('KNOWLEDGE_MODE', 'ai', ['full', 'smart', 'ai']),
      AI_EFFORT: pick('AI_EFFORT', 'auto', ['auto', 'low', 'medium', 'high', 'max']),
      AUTO_SCREENSHOT: pick('AUTO_SCREENSHOT', 'auto', ['auto', 'off']),
      CONTEXT_HISTORY: pick('CONTEXT_HISTORY', '10'),
      HISTORY_TRIM: String(env.HISTORY_TRIM || 'true').toLowerCase() === 'false' ? 'false' : 'true',
      VOICE_WITH_SHOTS: String(env.VOICE_WITH_SHOTS || 'true').toLowerCase() === 'false' ? 'false' : 'true',
      VOICE_ONLY_QUESTIONS: String(env.VOICE_ONLY_QUESTIONS || 'true').toLowerCase() === 'false' ? 'false' : 'true',
      PROMPT_CACHE: String(env.PROMPT_CACHE || 'true').toLowerCase() === 'false' ? 'false' : 'true',
      SPEECH_VOCAB_FROM_NOTES: /^(0|false|off|no)$/i.test(String(env.SPEECH_VOCAB_FROM_NOTES || '').trim()) ? 'false' : 'true'
    });
    Object.values(state.sttCatalog || {}).forEach((p) => {
      values[p.modelEnv] = pick(p.modelEnv, p.defaultModel);
      (p.extraEnv || []).forEach((e) => { values[e.env] = pick(e.env, e.default); });
    });
    values['pref:codingLanguage'] = state.prefs.codingLanguage || 'cpp';
    values['pref:activeSkill'] = state.prefs.activeSkill && state.skills.some((s) => s.id === state.prefs.activeSkill)
      ? state.prefs.activeSkill : state.defaults.defaultSkill;
    const fav = state.prefs.favoriteModels && typeof state.prefs.favoriteModels === 'object' ? state.prefs.favoriteModels : {};
    values['pref:favoriteModels'] = JSON.stringify({
      gemini: fav.gemini || [], anthropic: fav.anthropic || [], openai: fav.openai || []
    });
    // Only overrides that point at real actions; sorted so "no change" compares equal
    const sc = state.prefs.shortcuts && typeof state.prefs.shortcuts === 'object' ? state.prefs.shortcuts : {};
    const ids = window.KnowlyShortcuts.ACTIONS.map((a) => a.id);
    values['pref:shortcuts'] = JSON.stringify(Object.fromEntries(Object.keys(sc).filter((k) => ids.includes(k) && typeof sc[k] === 'string').sort().map((k) => [k, sc[k]])));
    values['pref:barLayout'] = JSON.stringify(window.KnowlyBar.normalize(state.prefs.barLayout));
    const look = window.KnowlyAppearance.normalizeAppearance(state.prefs);
    values['pref:accent'] = look.accent;
    values['pref:textScale'] = String(look.textScale);
    values['pref:ghostMode'] = state.prefs.ghostMode === false ? 'false' : 'true'; // on by default
    values['pref:settingsGhostMode'] = state.prefs.settingsGhostMode === false ? 'false' : 'true'; // on by default
    values['pref:autoUpdate'] = state.prefs.autoUpdate === false ? 'false' : 'true'; // on by default
    values['pref:startupSplash'] = state.prefs.startupSplash === false ? 'false' : 'true'; // on by default
    values['pref:trayIcon'] = state.prefs.trayIcon === false ? 'false' : 'true'; // on by default
    values['pref:theme'] = look.theme;
    values['pref:material'] = look.material;
    values['pref:radius'] = look.radius;
    values['pref:density'] = look.density;
    values['pref:codeTheme'] = look.codeTheme;
    values['pref:reducedMotion'] = String(look.reducedMotion);
    values['pref:idleFade'] = String(look.idleFade);
    values['pref:uiLanguage'] = window.KnowlyI18n.normalizeLang(state.prefs.uiLanguage);
    values['pref:idleOpacity'] = String(look.idleOpacity);
    values['pref:launchAtLogin'] = state.prefs.launchAtLogin === true ? 'true' : 'false';
    return values;
  }

  const favorites = () => JSON.parse(current['pref:favoriteModels']);
  function setFavorites(obj) { setValue('pref:favoriteModels', JSON.stringify(obj)); }

  // ── Binding ─────────────────────────────────────────────────────────

  const keyOf = (node) => (node.dataset.env ? node.dataset.env : `pref:${node.dataset.pref}`);

  function fillForm() {
    $$('[data-env], [data-pref]').forEach((node) => {
      const key = keyOf(node);
      if (node.classList.contains('segmented')) {
        $$('button', node).forEach((b) => b.classList.toggle('active', b.dataset.value === current[key]));
      } else if (node.type === 'checkbox') {
        node.checked = current[key] === 'true';
      } else if (node.tagName === 'SELECT' && current[key] && ![...node.options].some((o) => o.value === current[key])) {
        node.appendChild(el('option', { value: current[key], text: current[key] }));
        node.value = current[key];
      } else {
        node.value = current[key] ?? '';
      }
    });
    renderDerived();
  }

  function changedKeys() {
    return Object.keys(current).filter((key) => current[key] !== original[key]);
  }

  function updateSavebar() {
    const n = changedKeys().length;
    $('#savebar').classList.toggle('show', n > 0);
    $('#savebarText').textContent = n === 1 ? 'Є незбережена зміна' : `Незбережених змін: ${n}`;
  }

  function setValue(key, value) {
    current[key] = value;
    updateSavebar();
    renderDerived();
  }

  function bindForm() {
    $$('[data-env], [data-pref]').forEach((node) => {
      const key = keyOf(node);
      if (node.classList.contains('segmented')) {
        $$('button', node).forEach((b) => b.addEventListener('click', () => {
          setValue(key, b.dataset.value);
          $$('button', node).forEach((x) => x.classList.toggle('active', x === b));
        }));
        return;
      }
      const read = () => (node.type === 'checkbox' ? String(node.checked) : node.value);
      node.addEventListener('input', () => setValue(key, read()));
      node.addEventListener('change', () => setValue(key, read()));
    });
  }

  /** Bits of UI that depend on several values. */
  function renderDerived() {
    const sub = { gemini: current.GEMINI_MODEL, anthropic: current.ANTHROPIC_MODEL, openai: `${presetName(current.OPENAI_BASE_URL) || 'свій сервер'} · ${current.OPENAI_MODEL}` };
    Object.entries(sub).forEach(([p, text]) => { const n = $(`#sub-${p}`); if (n) n.textContent = text; });

    const speech = current.SPEECH_PROVIDER;
    $('#whisperFields').style.display = speech === 'whisper' ? '' : 'none';
    $$('#cloudSttFields .stt-provider').forEach((node) => { node.hidden = node.dataset.stt !== speech; });
    $('#streamFields').style.display = speech === 'whisper' ? 'none' : '';
    $('#captureModeCard').style.display = speech === 'whisper' ? '' : 'none';
    renderWhisper();
    renderNoteTerms();
    renderLimitNotes();
    $('#appRow').style.display = current.SYSTEM_AUDIO_MODE === 'mic' || data.platform !== 'win32' ? 'none' : '';
    $('#pauseValue').textContent = `${(Number(current.VOICE_PAUSE_MS) / 1000).toFixed(1)} с`;
    const opacity = Number(current.UI_OPACITY);
    $('#opacityValue').textContent = `${Math.round(opacity * 100)}%`;
    $('#glassPreview').style.setProperty('--alpha', String(opacity));

    // OpenAI-compatible: the key field edits the key of the selected service
    const name = presetName(current.OPENAI_BASE_URL);
    $('#openaiPreset').value = name || '__custom';
    const cardIcon = document.querySelector('#page-connections .card-icon [data-provider-icon="openai"], #page-connections .card-icon [data-provider-icon="openrouter"], #page-connections .card-icon [data-provider-icon="deepseek"], #page-connections .card-icon [data-provider-icon="groq"], #page-connections .card-icon [data-provider-icon="ollama"], #page-connections .card-icon [data-provider-icon="lmstudio"]');
    const nextIcon = providerIcon(name || 'openai');
    if (cardIcon && nextIcon && cardIcon.dataset.providerIcon !== nextIcon.dataset.providerIcon) cardIcon.replaceWith(nextIcon);
    const keyEnv = openaiKeyEnv();
    $('#openaiKeyRow').style.display = keyEnv ? '' : 'none';
    $('#key-openai').value = keyEnv ? current[keyEnv] || '' : '';
    $('#openaiKeyHint').textContent = keyEnv
      ? `Ключ зберігається в ${keyEnv}. Для інших сервісів — свої ключі.`
      : 'Локальний сервер: ключ не потрібен. Перевірте, що він запущений.';
    const url = name && { OpenAI: 'https://platform.openai.com/api-keys', OpenRouter: 'https://openrouter.ai/keys', DeepSeek: 'https://platform.deepseek.com/api_keys', Groq: 'https://console.groq.com/keys' }[name];
    $('#openaiKeyHint').dataset.url = url || '';

    const history = Number(current.CONTEXT_HISTORY);
    $('#historyValue').textContent = history ? `${history} повід.` : 'вимк.';
    const idle = Number(current['pref:idleOpacity']) || 0.35;
    if ($('#idleOpacityValue')) $('#idleOpacityValue').textContent = `${Math.round(idle * 100)}%`;
    if ($('#idleOpacityRow')) $('#idleOpacityRow').style.display = current['pref:idleFade'] === 'true' ? '' : 'none';
    const scale = Number(current['pref:textScale']) || 1;
    $('#textScaleValue').textContent = `${Math.round(scale * 100)}%`;
    $('#textPreview').style.fontSize = `${(13.5 * scale).toFixed(1)}px`;
    applyLook();

    renderFavCount();
  }

  // ── Cloud speech providers (src/services/stt/catalog.js) ───────────

  /** Provider buttons and one settings block per provider, from the catalog. */
  function buildCloudStt() {
    const host = $('#cloudSttFields');
    Object.values(data.sttCatalog || {}).forEach((p) => {
      $('#speechProviders').appendChild(el('button', { 'data-value': p.id }, [
        providerIcon(p.id, 'seg-logo'), p.label, el('small', { text: 'хмара, потоково' })
      ]));
      const keyId = `stt-key-${p.id}`;
      const extra = (p.extraEnv || []).map((e) => el('label', { class: 'field' }, [
        el('span', { text: e.label }),
        e.options
          ? el('select', { 'data-env': e.env }, e.options.map((o) => el('option', { value: o.id, text: o.name })))
          : el('input', { type: 'text', 'data-env': e.env, spellcheck: 'false', placeholder: e.default || '' })
      ]));
      // Its API key lives on «Підключення», next to the other services
      const connections = $('#page-connections');
      connections.appendChild(el('div', { class: 'card', id: `conn-stt-${p.id}` }, [
        el('div', { class: 'card-head' }, [
          el('div', { class: 'card-icon' }, [providerIcon(p.id)]),
          el('div', {}, [el('h2', { text: p.label }), el('p', { text: 'Потокове розпізнавання мовлення в хмарі.' })]),
          el('span', { class: 'status', 'data-stt-status': p.id })
        ]),
        el('div', { class: 'input-row' }, [
          el('div', { class: 'secret' }, [
            el('input', { type: 'password', 'data-env': p.keyEnv, id: keyId, spellcheck: 'false', autocomplete: 'off', placeholder: `ключ ${p.label}` }),
            el('button', { class: 'icon-btn reveal', 'data-target': keyId, title: 'Показати / сховати' }, [icon('fa-regular fa-eye')])
          ]),
          el('button', { class: 'btn', 'data-stt-test': p.id }, [icon('fa-solid fa-bolt'), 'Перевірити'])
        ]),
        el('p', { class: 'hint' }, [icon('fa-solid fa-tag'), p.pricing]),
        el('button', { class: 'link', 'data-url': p.keyUrl }, [icon('fa-solid fa-arrow-up-right-from-square'), 'Отримати ключ'])
      ]));
      host.appendChild(el('div', { class: 'stt-provider', 'data-stt': p.id, hidden: '' }, [
        el('div', { class: 'grid-2' }, [
          el('label', { class: 'field' }, [
            el('span', { text: 'Модель' }),
            el('div', { class: 'input-row' }, [
              el('select', { 'data-env': p.modelEnv, id: `stt-model-${p.id}` }, p.models.map((m) => el('option', { value: m.id, text: m.name }))),
              p.dynamicModels ? el('button', { class: 'btn ghost', 'data-stt-models': p.id, title: 'Оновити список моделей з API' }, [icon('fa-solid fa-rotate')]) : null
            ])
          ]),
          ...extra
        ]),
        el('p', { class: 'hint' }, [icon('fa-solid fa-circle-info'), p.hint]),
        el('div', { class: 'row-end' }, [
          el('span', { class: 'status', 'data-stt-status': p.id }),
          el('button', { class: 'link', 'data-go': 'connections', 'data-anchor': `conn-stt-${p.id}` }, [icon('fa-solid fa-key'), `Ключ ${p.label}: «Підключення»`]),
          el('button', { class: 'btn', 'data-stt-test': p.id }, [icon('fa-solid fa-bolt'), 'Перевірити'])
        ])
      ]));
    });
  }

  function bindCloudStt() {
    $$('[data-stt-test]').forEach((button) => button.addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const p = data.sttCatalog[button.dataset.sttTest];
      const statuses = $$(`[data-stt-status="${p.id}"]`);
      statuses.forEach((s) => setStatus(s, 'busy', 'Перевірка…'));
      const result = await window.knowly.sttTest(p.id, current[p.keyEnv], current[p.modelEnv]);
      statuses.forEach((s) => setStatus(s, result.ok ? 'ok' : 'bad', result.message, result.message));
    })));
    $$('[data-stt-models]').forEach((button) => button.addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const p = data.sttCatalog[button.dataset.sttModels];
      const status = $(`.stt-provider[data-stt="${p.id}"] [data-stt-status]`);
      setStatus(status, 'busy', 'Завантаження моделей…');
      const result = await window.knowly.sttModels(p.id, current[p.keyEnv]);
      if (!result.ok) { setStatus(status, 'bad', result.message, result.message); return; }
      const select = $(`#stt-model-${p.id}`);
      select.textContent = '';
      result.models.forEach((m) => select.appendChild(el('option', { value: m.id, text: m.name })));
      if (!result.models.some((m) => m.id === current[p.modelEnv])) {
        select.appendChild(el('option', { value: current[p.modelEnv], text: current[p.modelEnv] }));
      }
      select.value = current[p.modelEnv];
      setStatus(status, 'ok', `Моделей реального часу: ${result.models.length}`);
    })));
  }

  // ── Whisper: GPU and model status ──────────────────────────────────

  let whisper = null;            // whisper:status result
  let whisperDownloading = null; // { model, pct }

  const WM = window.KnowlyWhisperModels;

  /** Device Whisper will use with the current settings: 'cuda' or 'cpu'. */
  function whisperDevice() {
    if (!whisper || !whisper.cuda) return 'cpu';
    return current.WHISPER_DEVICE === 'cpu' ? 'cpu' : 'cuda';
  }

  function selectedWhisperModel() {
    const setting = current.WHISPER_MODEL || 'auto';
    if (setting !== 'auto') return { setting, model: setting };
    if (!whisper) return { setting, model: null };
    const onGpu = whisperDevice() === 'cuda';
    return { setting, model: WM.resolveModel('auto', onGpu, onGpu ? whisper.vramGb : null) };
  }

  // Speech vocabulary from the selected notes (preview on «Слухання»).
  const noteTerms = { id: null, terms: [], loading: false };
  const NOTE_TERMS_SHOWN = 60;

  function renderNoteTerms() {
    const box = $('#noteTermsPreview');
    if (!box) return;
    const on = current.SPEECH_VOCAB_FROM_NOTES !== 'false';
    box.hidden = !on;
    if (!on) return;
    const id = current['pref:activeSkill'] || '';
    const info = $('#noteTermsInfo');
    const list = $('#noteTermsList');
    if (!id || id.toLowerCase() === 'none') {
      info.textContent = 'Обрано «Без конспекту»: словник з конспекту порожній.';
      list.replaceChildren();
      return;
    }
    if (noteTerms.id !== id) {
      if (noteTerms.loading === id) return;
      noteTerms.loading = id;
      window.knowly.knowledgeTerms(id).then((res) => {
        Object.assign(noteTerms, { id, terms: (res && res.terms) || [], loading: false });
        renderNoteTerms();
      }).catch(() => { noteTerms.loading = false; });
      return;
    }
    const count = noteTerms.terms.length;
    info.textContent = count
      ? `Терміни з «${id}»: ${count}. Розпізнавач отримує їх перед вбудованим словником.`
      : `У «${id}» не знайдено термінів (заголовки, жирний текст, код, абревіатури).`;
    const chips = noteTerms.terms.slice(0, NOTE_TERMS_SHOWN).map((term) => el('span', { class: 'tag', text: term }));
    if (count > NOTE_TERMS_SHOWN) chips.push(el('span', { class: 'tag more', text: `+${count - NOTE_TERMS_SHOWN}` }));
    list.replaceChildren(...chips);
  }

  function renderWhisper() {
    const gpuNode = $('#whisperGpu');
    const stateNode = $('#whisperModelState');
    const fitNode = $('#whisperFit');
    const button = $('#whisperDownload');
    if (!gpuNode) return;
    button.hidden = true;
    [stateNode, fitNode].forEach((n) => { n.className = 'status'; n.textContent = ''; });
    // The GPU / CPU choice only matters with a usable NVIDIA GPU
    $('#whisperDeviceRow').hidden = !(whisper && whisper.cuda);
    if (!whisper) { setStatus(gpuNode, 'busy', 'Перевірка відеокарти…'); return; }
    if (!whisper.python) { setStatus(gpuNode, 'warn', 'Whisper не встановлено'); return; }

    const gpu = (whisper.gpu || '').replace(/^NVIDIA\s+(GeForce\s+)?/i, '');
    if (whisper.cuda && whisperDevice() === 'cuda') setStatus(gpuNode, 'ok', `${gpu} · ${whisper.vramGb} ГБ · на відеокарті`);
    else if (whisper.cuda) setStatus(gpuNode, 'ok', 'Працює на процесорі (обрано)');
    else if (whisper.gpu) setStatus(gpuNode, 'warn', `${gpu}: без CUDA, працює на процесорі`, 'Встановіть PyTorch з CUDA у .venv-whisper, щоб Whisper працював на відеокарті');
    else setStatus(gpuNode, 'warn', 'Немає відеокарти NVIDIA: працює на процесорі');

    const { setting, model } = selectedWhisperModel();
    const fit = WM.assessModel(model, { device: whisperDevice(), vramGb: whisper.vramGb, ramGb: whisper.ramGb });
    if (fit.level !== 'ok') setStatus(fitNode, fit.level, fit.text, fit.detail);
    const info = whisper.models.find((m) => m.id === model);
    if (!info) return;
    const label = setting === 'auto' ? `Авто → ${model}` : model;
    const size = info.sizeMb >= 1000 ? `${(info.sizeMb / 1024).toFixed(1).replace('.', ',')} ГБ` : `${info.sizeMb} МБ`;
    if (whisperDownloading && whisperDownloading.model === model) {
      setStatus(stateNode, 'busy', `${label}: завантаження ${whisperDownloading.pct || 0}%`);
    } else if (whisper.downloaded.includes(model)) {
      setStatus(stateNode, 'ok', `${label}: завантажено`);
    } else {
      setStatus(stateNode, 'warn', `${label}: ще не завантажено (${size})`);
      button.hidden = Boolean(whisperDownloading);
    }
  }

  async function loadWhisperStatus() {
    try { whisper = await window.knowly.whisperStatus(); } catch (_) { whisper = null; }
    renderWhisper();
  }

  function bindWhisper() {
    window.knowly.onWhisperProgress((info) => {
      whisperDownloading = info;
      renderWhisper();
    });
    $('#whisperDownload').addEventListener('click', async () => {
      const { model } = selectedWhisperModel();
      if (!model) return;
      whisperDownloading = { model, pct: 0 };
      renderWhisper();
      const result = await window.knowly.whisperDownload(model);
      whisperDownloading = null;
      if (result.ok) toast(`Модель ${result.model} завантажено`);
      else toast(`Не вдалося завантажити: ${result.message}`, 'bad');
      await loadWhisperStatus();
    });
  }

  function buildPayload() {
    const env = {};
    const prefs = {};
    for (const key of changedKeys()) {
      const value = current[key];
      if (key.startsWith('pref:')) {
        const name = key.slice(5);
        prefs[name] = ['favoriteModels', 'shortcuts', 'barLayout'].includes(name) ? JSON.parse(value)
          : ['textScale', 'idleOpacity'].includes(name) ? Number(value)
          : ['ghostMode', 'settingsGhostMode', 'autoUpdate', 'startupSplash', 'trayIcon', 'reducedMotion', 'launchAtLogin', 'idleFade'].includes(name) ? value === 'true' : value;
      } else {
        env[key] = typeof value === 'string' ? value.trim() : value;
        if (key === 'SYSTEM_AUDIO_MODE') env.CAPTURE_SYSTEM_AUDIO = value === 'mic' ? 'false' : 'true';
        if (key === 'AZURE_SPEECH_REGION') env[key] = env[key].toLowerCase();
      }
    }
    return { env, prefs };
  }

  // ── Model catalog ───────────────────────────────────────────────────

  function catalogRows(provider) {
    const list = catalogs[provider] ? [...catalogs[provider]] : [];
    const ids = new Set(list.map((m) => m.id));
    const fav = favorites()[provider] || [];
    const extra = [current[MODEL_ENV[provider]], ...fav].filter((id) => id && !ids.has(id));
    [...new Set(extra)].forEach((id) => list.unshift({ id, name: catalogs[provider] ? 'немає у списку доступних' : '' }));
    return list;
  }

  function renderFavCount() {
    const fav = favorites()[catalogProvider] || [];
    $('#favCount').textContent = fav.length ? `★ ${fav.length} обрано` : 'нічого не обрано';
    $('#favCount').title = fav.length ? 'Ці моделі показуються у швидких налаштуваннях KnOwly' : 'Без зірочок у швидких налаштуваннях буде стандартний короткий список';
  }

  function renderCatalog() {
    const provider = catalogProvider;
    const list = $('#modelList');
    list.textContent = '';
    const fav = new Set(favorites()[provider] || []);
    const query = $('#modelSearch').value.trim().toLowerCase();
    const onlyStarred = $('#onlyStarred').checked;
    const def = current[MODEL_ENV[provider]];

    let rows = catalogRows(provider)
      .filter((m) => !query || m.id.toLowerCase().includes(query) || String(m.name).toLowerCase().includes(query))
      .filter((m) => !onlyStarred || fav.has(m.id));
    rows.sort((a, b) => Number(fav.has(b.id)) - Number(fav.has(a.id)));

    if (!rows.length) {
      const msg = catalogs[provider] === null
        ? (providerKey(provider) || openaiKeyEnv() === null ? 'Завантажую список…' : 'Додайте ключ у «Підключеннях», щоб побачити всі моделі.')
        : 'Нічого не знайдено.';
      list.appendChild(el('div', { class: 'empty', text: msg }));
    }

    rows.forEach((model) => {
      const probe = probes[`${provider}:${model.id}`];
      const meta = el('div', { class: 'model-meta' });
      if (model.id === def) meta.appendChild(el('span', { class: 'tag', text: 'за замовчуванням' }));
      if (probe) {
        const text = probe.state === 'busy' ? 'тест…' : probe.state === 'ok' ? `${probe.ms} мс` : 'помилка';
        meta.appendChild(el('span', { class: `pill ${probe.state}`, title: probe.message || '' }, [
          icon(probe.state === 'busy' ? 'fa-solid fa-spinner fa-spin' : probe.state === 'ok' ? 'fa-solid fa-bolt' : 'fa-solid fa-circle-xmark'), text
        ]));
      }
      meta.appendChild(el('button', { class: 'btn small ghost', text: 'Тест', onclick: (e) => { e.stopPropagation(); probe1(provider, model.id); } }));

      const starred = fav.has(model.id);
      const star = el('button', {
        class: `star${starred ? ' on' : ''}`,
        title: starred ? 'Прибрати зі швидких налаштувань' : 'Показувати у швидких налаштуваннях',
        onclick: (e) => {
          e.stopPropagation();
          const all = favorites();
          const set = new Set(all[provider] || []);
          if (set.has(model.id)) set.delete(model.id); else set.add(model.id);
          all[provider] = [...set];
          setFavorites(all);
          renderCatalog();
        }
      }, [icon(starred ? 'fa-solid fa-star' : 'fa-regular fa-star')]);

      list.appendChild(el('div', {
        class: `model-row${model.id === def ? ' selected' : ''}`,
        title: 'Клік — зробити моделлю за замовчуванням',
        onclick: () => { setValue(MODEL_ENV[provider], model.id); renderCatalog(); }
      }, [
        star,
        el('span', { class: 'radio' }),
        el('div', { class: 'model-text' }, [
          el('div', { class: 'model-id', text: model.id }),
          model.name && model.name !== model.id ? el('div', { class: 'model-name', text: model.name }) : null
        ]),
        meta
      ]));
    });

    const hints = {
      gemini: 'Список моделей Gemini, доступних вашому ключу.',
      anthropic: 'Моделі Claude з вашого акаунта Anthropic (найновіші зверху).',
      openai: `Моделі сервісу ${presetName(current.OPENAI_BASE_URL) || current.OPENAI_BASE_URL}. Інший сервіс — у «Підключеннях».`
    };
    $('#catalogHint').textContent = hints[provider];
    renderFavCount();
  }

  async function loadCatalog(provider, { quiet = true } = {}) {
    const key = providerKey(provider);
    if (!key && !(provider === 'openai' && openaiKeyEnv() === null)) {
      catalogs[provider] = null;
      if (!quiet) toast('Спершу додайте ключ у «Підключеннях»', 'bad');
      if (provider === catalogProvider) renderCatalog();
      return null;
    }
    const result = await window.knowly.listModels(provider, key, current.OPENAI_BASE_URL);
    if (result.ok) catalogs[provider] = result.models;
    else if (!quiet) toast(`Не вдалося отримати моделі: ${result.message}`, 'bad');
    if (provider === catalogProvider) renderCatalog();
    return result;
  }

  async function probe1(provider, id) {
    probes[`${provider}:${id}`] = { state: 'busy' };
    renderCatalog();
    const result = await window.knowly.probeModel(provider, providerKey(provider), id, current.OPENAI_BASE_URL);
    probes[`${provider}:${id}`] = result.ok ? { state: 'ok', ms: result.ms } : { state: 'bad', message: result.message };
    if (provider === catalogProvider) renderCatalog();
  }

  // ── Knowledge bases ─────────────────────────────────────────────────

  async function renderKnowledge() {
    renderTrashCount();
    knowledge = await window.knowly.listKnowledge();
    const list = $('#kbList');
    list.textContent = '';
    // Built-in «no notes» option (the old knowledge/None.md file is not needed)
    const noneSelected = String(current['pref:activeSkill'] || '').toLowerCase() === 'none';
    list.appendChild(el('div', {
      class: `model-row${noneSelected ? ' selected' : ''}`,
      title: 'Клік — база під час запуску',
      onclick: () => { setValue('pref:activeSkill', 'None'); renderKnowledge(); }
    }, [
      el('span', { class: 'radio' }),
      el('div', { class: 'model-text' }, [
        el('div', { class: 'model-id', text: 'Без конспекту' }),
        el('div', { class: 'model-name', text: 'до запитів нічого не додається' })
      ])
    ]));
    knowledge = knowledge.filter((kb) => kb.id.toLowerCase() !== 'none');
    if (!knowledge.length) list.appendChild(el('div', { class: 'empty', text: 'Поки немає жодної бази. Створіть нову або перетягніть сюди .md / .txt.' }));
    knowledge.forEach((kb) => {
      const size = kb.size < 1024 ? `${kb.size} Б` : `${(kb.size / 1024).toFixed(1)} КБ`;
      const selected = current['pref:activeSkill'] === kb.id;
      list.appendChild(el('div', {
        class: `model-row${selected ? ' selected' : ''}`,
        title: 'Клік — база під час запуску',
        onclick: () => { setValue('pref:activeSkill', kb.id); renderKnowledge(); }
      }, [
        el('span', { class: 'radio' }),
        el('div', { class: 'model-text' }, [
          el('div', { class: 'model-id', text: kb.id }),
          el('div', { class: 'model-name', text: kb.size < 40 ? 'порожня: звичайний запит без контексту' : `${size} · змінено ${new Date(kb.modified).toLocaleDateString('uk-UA')}` })
        ]),
        el('div', { class: 'model-meta' }, [
          el('button', { class: 'btn small ghost', onclick: (e) => { e.stopPropagation(); openEditor(kb.id); } }, [icon('fa-regular fa-pen-to-square'), 'Редагувати'])
        ])
      ]));
    });
    renderNoteTargets();
  }

  function renderNoteTargets() {
    const select = $('#noteTarget');
    const prev = select.value;
    select.textContent = '';
    knowledge.filter((kb) => kb.id.toLowerCase() !== 'none').forEach((kb) => select.appendChild(el('option', { value: kb.id, text: kb.id })));
    select.appendChild(el('option', { value: '__new', text: '＋ Нова база…' }));
    const active = current['pref:activeSkill'];
    select.value = [...select.options].some((o) => o.value === prev) ? prev
      : [...select.options].some((o) => o.value === active) ? active : select.options[0].value;
    $('#noteNewRow').style.display = select.value === '__new' ? '' : 'none';
  }

  async function importFiles(fileList) {
    const files = [];
    for (const f of fileList) {
      if (!/\.(md|markdown|txt|text)$/i.test(f.name)) { toast(`«${f.name}»: лише .md і .txt`, 'bad'); continue; }
      if (f.size > 2 * 1024 * 1024) { toast(`«${f.name}»: завеликий файл`, 'bad'); continue; }
      // eslint-disable-next-line no-await-in-loop
      files.push({ name: f.name, content: await f.text() });
    }
    if (!files.length) return;
    showImportResult(await window.knowly.importKnowledge(files));
  }

  function showImportResult(result) {
    if (!result || !result.ok) { toast(`Не вдалося імпортувати: ${(result && result.message) || ''}`, 'bad'); return; }
    const done = result.results.filter((r) => r.ok);
    const failed = result.results.filter((r) => !r.ok);
    renderKnowledge();
    if (done.length) toast(`Імпортовано: ${done.map((r) => `«${r.id}»`).join(', ')}${failed.length ? ` · пропущено ${failed.length}` : ''}`);
    else if (failed.length) toast(`Не імпортовано: ${failed.map((r) => `${r.name} (${r.message})`).join(', ')}`, 'bad');
  }

  // In-app editor
  let editing = null; // { id, content }
  // ── Versions and the trash (knowledge-store.js: .history, .trash) ──
  const when = (t) => (Number.isFinite(t) ? new Date(t).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const kb = (n) => `${Math.max(1, Math.round((n || 0) / 1024))} КБ`;
  function closeList() { $('#listModal').hidden = true; }
  function showList({ icon, title, note, rows, empty }) {
    $('#listModalIcon').className = `fa-solid ${icon}`;
    $('#listModalTitle').textContent = title;
    $('#listModalNote').textContent = note;
    const box = $('#listModalRows');
    box.textContent = '';
    if (!rows.length) box.appendChild(el('p', { class: 'list-empty', text: empty }));
    rows.forEach((row) => {
      const line = el('div', { class: 'list-row' });
      const text = el('div', { class: 'list-text' });
      text.append(el('b', { text: row.label }), el('span', { text: row.meta }));
      const button = el('button', { class: 'btn small', text: row.action });
      button.addEventListener('click', () => withBusy(button, row.run));
      line.append(text, button);
      box.appendChild(line);
    });
    $('#listModal').hidden = false;
  }
  async function showVersions() {
    if (!editing) return;
    const id = editing.id;
    const result = await window.knowly.knowledgeHistory(id);
    const versions = (result && result.versions) || [];
    showList({
      icon: 'fa-clock-rotate-left',
      title: `Версії «${id}»`,
      note: 'KnOwly зберігає попередній текст перед кожною зміною (останні 10). Відкрита версія з\'явиться в редакторі; «Зберегти» відновить її, а поточний текст теж стане версією.',
      empty: 'Версій ще немає: вони з\'являються після першої зміни бази.',
      rows: versions.map((v) => ({
        label: when(v.time),
        meta: kb(v.size),
        action: 'Відкрити',
        run: async () => {
          const version = await window.knowly.knowledgeVersion(id, v.version);
          if (!version.ok) { toast(version.message, 'bad'); return; }
          if (!editing || editing.id !== id) return;
          $('#kbEditText').value = version.content;
          updateEditorMeta();
          closeList();
          toast(`Показано версію від ${when(v.time)}. «Зберегти» відновить її.`);
        }
      }))
    });
  }
  async function showTrash() {
    const result = await window.knowly.knowledgeTrash();
    const items = (result && result.items) || [];
    showList({
      icon: 'fa-trash-can',
      title: 'Кошик',
      note: 'Видалені бази (останні 30). Відновлена база повертається в список під своєю назвою.',
      empty: 'Кошик порожній.',
      rows: items.map((item) => ({
        label: item.id,
        meta: `видалено ${when(item.time)} · ${kb(item.size)}`,
        action: 'Відновити',
        run: async () => {
          const back = await window.knowly.restoreKnowledge(item.key);
          if (!back.ok) { toast(back.message, 'bad'); return; }
          await renderKnowledge();
          toast(`Базу «${back.id}» відновлено.`);
          showTrash();
        }
      }))
    });
  }
  async function renderTrashCount() {
    const result = await window.knowly.knowledgeTrash().catch(() => null);
    const n = result && result.items ? result.items.length : 0;
    $('#kbTrashCount').hidden = !n;
    $('#kbTrashCount').textContent = String(n);
  }

  async function openEditor(id) {
    const result = await window.knowly.readKnowledge(id);
    if (!result.ok) { toast(result.message, 'bad'); return; }
    editing = { id: result.id, content: result.content };
    $('#kbEditName').value = result.id;
    $('#kbEditText').value = result.content;
    updateEditorMeta();
    $('#kbEditor').hidden = false;
    $('#kbEditText').focus();
  }
  const editorDirty = () => editing && ($('#kbEditText').value !== editing.content || $('#kbEditName').value.trim() !== editing.id);
  function updateEditorMeta() {
    const text = $('#kbEditText').value;
    const sections = (text.match(/^#{2,3}\s/gm) || []).length;
    $('#kbEditMeta').textContent = `${text.length.toLocaleString('uk-UA')} симв. · ≈${Math.ceil(text.length / 3.5).toLocaleString('uk-UA')} токенів · розділів: ${sections}${editorDirty() ? ' · змінено' : ''}`;
  }
  function closeEditor(force = false) {
    if (!force && editorDirty() && !window.confirm('Закрити без збереження змін?')) return;
    editing = null;
    $('#kbEditor').hidden = true;
  }
  async function saveEditor() {
    if (!editing) return;
    const newName = $('#kbEditName').value.trim();
    let id = editing.id;
    if (newName && newName !== id) {
      const renamed = await window.knowly.renameKnowledge(id, newName);
      if (!renamed.ok) { toast(renamed.message, 'bad'); return; }
      // Keep the startup base pointing at the renamed file
      if (original['pref:activeSkill'] === id) {
        await window.knowly.save({ env: {}, prefs: { activeSkill: renamed.id } });
        original['pref:activeSkill'] = renamed.id;
      }
      if (current['pref:activeSkill'] === id) current['pref:activeSkill'] = renamed.id;
      id = renamed.id;
    }
    const result = await window.knowly.writeKnowledge(id, $('#kbEditText').value);
    if (!result.ok) { toast(result.message, 'bad'); return; }
    closeEditor(true);
    renderKnowledge();
    updateSavebar();
    toast(`Базу «${id}» збережено.`);
  }

  // ── Shortcuts ───────────────────────────────────────────────────────

  const SC = window.KnowlyShortcuts;
  let recordingId = null;
  const keyProbes = {}; // normalized accelerator -> { state: 'busy'|'free'|'taken' }

  const shortcutOverrides = () => JSON.parse(current['pref:shortcuts'] || '{}');
  const savedCombos = () => SC.effective(JSON.parse(original['pref:shortcuts'] || '{}'));

  function setShortcut(id, accelerator) {
    const overrides = shortcutOverrides();
    const action = SC.ACTIONS.find((a) => a.id === id);
    if (SC.normalize(accelerator) === SC.normalize(action.def)) delete overrides[id];
    else overrides[id] = accelerator;
    setValue('pref:shortcuts', JSON.stringify(overrides));
    renderShortcuts();
  }

  /** Ask the OS whether a new combination is free (only for ones KnOwly doesn't hold). */
  function probeIfNeeded(accelerator) {
    const n = SC.normalize(accelerator);
    if (!n || keyProbes[n] || !SC.isUsable(accelerator)) return;
    if (Object.values(savedCombos()).some((a) => SC.normalize(a) === n)) return; // KnOwly holds it now
    keyProbes[n] = { state: 'busy' };
    window.knowly.probeShortcut(accelerator).then((r) => {
      keyProbes[n] = { state: r && r.free ? 'free' : 'taken' };
      renderShortcuts();
    }).catch(() => { delete keyProbes[n]; });
  }

  function shortcutIssues(id, accelerator, all) {
    const issues = SC.conflicts(id, accelerator, all);
    const probe = keyProbes[SC.normalize(accelerator)];
    if (probe && probe.state === 'taken') issues.push({ level: 'warn', text: 'Зараз зайнята іншою програмою — у KnOwly може не спрацювати' });
    return issues;
  }

  function shortcutErrors() {
    const all = SC.effective(shortcutOverrides());
    return SC.ACTIONS.filter((a) => all[a.id] && SC.conflicts(a.id, all[a.id], all).some((i) => i.level === 'error'));
  }

  function comboKeys(accelerator) {
    const label = SC.label(accelerator);
    return label.split('+').flatMap((k, j) => [j ? el('span', { class: 'plus', text: '+' }) : null, el('kbd', { text: k })]);
  }

  function renderShortcuts() {
    const host = $('#shortcutGroups');
    host.textContent = '';
    const all = SC.effective(shortcutOverrides());
    const overrides = shortcutOverrides();
    let changed = 0;
    let problems = 0;
    const groups = {};
    SC.ACTIONS.forEach((a) => { (groups[a.group] = groups[a.group] || []).push(a); });
    Object.entries(groups).forEach(([group, actions]) => {
      host.appendChild(el('div', { class: 'card' }, [
        el('h2', { class: 'card-title', text: group }),
        ...actions.map((action) => {
          const acc = all[action.id];
          const isCustom = Object.prototype.hasOwnProperty.call(overrides, action.id);
          if (isCustom) changed++;
          if (acc) probeIfNeeded(acc);
          const issues = acc ? shortcutIssues(action.id, acc, all) : [];
          if (issues.length) problems++;
          const recording = recordingId === action.id;
          const comboBtn = el('button', {
            class: `combo${recording ? ' recording' : ''}${acc ? '' : ' empty'}${issues.some((i) => i.level === 'error') ? ' error' : issues.length ? ' warn' : ''}`,
            title: 'Клацніть і натисніть нову комбінацію',
            onclick: () => { recordingId = recording ? null : action.id; renderShortcuts(); }
          }, recording ? [el('span', { class: 'rec-dot' }), 'Натисніть комбінацію…'] : acc ? comboKeys(acc) : ['не призначено']);
          const probe = acc && keyProbes[SC.normalize(acc)];
          return el('div', { class: 'shortcut-row editable' }, [
            comboBtn,
            el('div', { class: 'shortcut-text' }, [
              el('span', { text: action.title }),
              ...issues.map((i) => el('div', { class: `issue ${i.level}` }, [icon(i.level === 'error' ? 'fa-solid fa-circle-xmark' : 'fa-solid fa-triangle-exclamation'), i.text])),
              probe && probe.state === 'free' && !issues.length && isCustom ? el('div', { class: 'issue ok' }, [icon('fa-solid fa-circle-check'), 'Вільна']) : null,
              isCustom && action.def ? el('div', { class: 'issue muted', text: `За замовчуванням: ${SC.label(action.def)}` }) : null
            ]),
            el('div', { class: 'shortcut-actions' }, [
              isCustom ? el('button', { class: 'icon-btn', title: `Повернути ${action.def ? SC.label(action.def) : '«не призначено»'}`, onclick: () => setShortcut(action.id, action.def) }, [icon('fa-solid fa-rotate-left')]) : null,
              acc ? el('button', { class: 'icon-btn', title: 'Вимкнути', onclick: () => setShortcut(action.id, '') }, [icon('fa-solid fa-xmark')]) : null
            ])
          ]);
        })
      ]));
    });
    $('#shortcutSummary').textContent = `${changed ? `Змінено: ${changed}` : 'Усі за замовчуванням'}${problems ? ` · з попередженнями: ${problems}` : ''}`;
    $('#shortcutsResetAll').disabled = !changed;
  }

  // KeyboardEvent.code → Electron accelerator key
  function codeToKey(code) {
    let m;
    if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
    if ((m = /^Digit(\d)$/.exec(code))) return m[1];
    if ((m = /^(F\d{1,2})$/.exec(code))) return m[1];
    if ((m = /^Numpad(\d)$/.exec(code))) return `num${m[1]}`;
    if ((m = /^Arrow(Up|Down|Left|Right)$/.exec(code))) return m[1];
    const map = {
      Enter: 'Enter', NumpadEnter: 'Enter', Space: 'Space', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
      Insert: 'Insert', Delete: 'Delete', Backspace: 'Backspace', Escape: 'Escape', PrintScreen: 'PrintScreen',
      Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
      Comma: ',', Period: '.', Slash: '/', Backquote: '`',
      NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec'
    };
    return map[code] || null;
  }

  function onRecordKey(event) {
    if (!recordingId) return;
    event.preventDefault();
    event.stopPropagation();
    const mods = [];
    if (event.ctrlKey) mods.push('CommandOrControl');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    if (event.metaKey) mods.push('Super');
    if (!mods.length && event.code === 'Escape') { recordingId = null; renderShortcuts(); return; }
    if (!mods.length && (event.code === 'Backspace' || event.code === 'Delete')) {
      const id = recordingId;
      recordingId = null;
      setShortcut(id, '');
      return;
    }
    const key = codeToKey(event.code);
    if (!key) return; // only modifiers so far
    const id = recordingId;
    recordingId = null;
    setShortcut(id, [...mods, key].join('+'));
  }

  // ── Overlay bar layout ──────────────────────────────────────────────

  const Bar = window.KnowlyBar;
  const barLayout = () => Bar.normalize(JSON.parse(current['pref:barLayout'] || 'null'));
  function setBar(layout) {
    setValue('pref:barLayout', JSON.stringify(Bar.normalize(layout)));
    renderBar();
  }

  /** Put `id` before/after `targetId` (null = at the end); a hidden button dragged in becomes visible. */
  function moveVisible(id, targetId, after) {
    const layout = barLayout();
    const hidden = new Set(layout.hidden);
    hidden.delete(id);
    const order = layout.order.filter((x) => x !== id);
    let idx = targetId ? order.indexOf(targetId) : order.length;
    if (idx < 0) idx = order.length;
    order.splice(after ? idx + 1 : idx, 0, id);
    setBar({ order, hidden: [...hidden] });
  }

  function toggleHidden(id, hide) {
    const layout = barLayout();
    const hidden = new Set(layout.hidden);
    if (hide) hidden.add(id); else hidden.delete(id);
    setBar({ order: layout.order, hidden: [...hidden] });
  }

  let dragId = null;
  function barRow(item, hidden, index, total) {
    const row = el('div', {
      class: `bar-row${hidden ? ' is-hidden' : ''}${item.locked ? ' locked' : ''}`,
      draggable: 'true',
      'data-id': item.id
    }, [
      el('span', { class: 'grip', title: 'Перетягніть' }, [icon('fa-solid fa-grip-vertical')]),
      el('span', { class: 'bar-icon' }, [icon(`fa-solid ${item.icon}`)]),
      el('div', { class: 'model-text' }, [
        el('div', { class: 'model-id', text: item.title }),
        el('div', { class: 'model-name', text: item.hint })
      ]),
      el('div', { class: 'shortcut-actions' }, hidden ? [
        el('button', { class: 'btn small', onclick: () => toggleHidden(item.id, false) }, [icon('fa-regular fa-eye'), 'Повернути'])
      ] : [
        el('button', { class: 'icon-btn', title: 'Вище', disabled: index === 0 ? '' : null, onclick: () => { const v = visibleIds(); moveVisible(item.id, v[index - 1], false); } }, [icon('fa-solid fa-arrow-up')]),
        el('button', { class: 'icon-btn', title: 'Нижче', disabled: index === total - 1 ? '' : null, onclick: () => { const v = visibleIds(); moveVisible(item.id, v[index + 1], true); } }, [icon('fa-solid fa-arrow-down')]),
        item.locked
          ? el('span', { class: 'icon-btn ghost-lock', title: 'Завжди видима: через неї повертаються приховані кнопки' }, [icon('fa-solid fa-lock')])
          : el('button', { class: 'icon-btn', title: 'Сховати', onclick: () => toggleHidden(item.id, true) }, [icon('fa-regular fa-eye-slash')])
      ])
    ]);
    row.addEventListener('dragstart', (e) => { dragId = item.id; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); });
    row.addEventListener('dragend', () => { dragId = null; row.classList.remove('dragging'); $$('.bar-row').forEach((r) => r.classList.remove('drop-before', 'drop-after')); });
    if (!hidden) {
      row.addEventListener('dragover', (e) => {
        if (!dragId || dragId === item.id) return;
        e.preventDefault();
        const after = e.offsetY > row.clientHeight / 2;
        row.classList.toggle('drop-after', after);
        row.classList.toggle('drop-before', !after);
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const after = row.classList.contains('drop-after');
        row.classList.remove('drop-before', 'drop-after');
        if (dragId && dragId !== item.id) moveVisible(dragId, item.id, after);
      });
    }
    return row;
  }
  const visibleIds = () => { const l = barLayout(); return l.order.filter((id) => !l.hidden.includes(id)); };

  function renderBar() {
    const layout = barLayout();
    const visible = layout.order.filter((id) => !layout.hidden.includes(id));
    const preview = $('#barPreview');
    preview.textContent = '';
    visible.forEach((id) => {
      const item = Bar.byId(id);
      const chip = id === 'aiChip' || id === 'speechChip';
      preview.appendChild(el('span', { class: `pv-item${chip ? ' chip' : ''}`, title: item.title }, chip
        ? [el('span', { class: 'pv-dot' }), id === 'aiChip' ? 'ШІ' : 'Whisper']
        : [icon(`fa-solid ${item.icon}`), id === 'skill' ? el('span', { text: 'DSA' }) : id === 'language' ? el('span', { text: 'C++' }) : null]));
    });
    preview.appendChild(el('span', { class: 'pv-status' }));

    const vHost = $('#barVisible');
    vHost.textContent = '';
    visible.forEach((id, i) => vHost.appendChild(barRow(Bar.byId(id), false, i, visible.length)));
    // Drop at the end of the list
    vHost.ondragover = (e) => { if (dragId && e.target === vHost) e.preventDefault(); };
    vHost.ondrop = (e) => { if (dragId && e.target === vHost) { e.preventDefault(); moveVisible(dragId, null, false); } };

    const hHost = $('#barHidden');
    hHost.textContent = '';
    if (!layout.hidden.length) hHost.appendChild(el('div', { class: 'empty', text: 'Усі кнопки на панелі. Сховані з’являться тут.' }));
    layout.hidden.forEach((id, i) => hHost.appendChild(barRow(Bar.byId(id), true, i, layout.hidden.length)));
    hHost.ondragover = (e) => { if (dragId && !layout.hidden.includes(dragId) && !Bar.byId(dragId).locked) { e.preventDefault(); hHost.classList.add('drop-target'); } };
    hHost.ondragleave = () => hHost.classList.remove('drop-target');
    hHost.ondrop = (e) => { hHost.classList.remove('drop-target'); if (dragId) { e.preventDefault(); toggleHidden(dragId, true); } };

    const isDefault = JSON.stringify(layout) === JSON.stringify(Bar.DEFAULT);
    $('#barReset').disabled = isDefault;
  }

  // ── Appearance ──────────────────────────────────────────────────────

  const Look = window.KnowlyAppearance;
  const LOOK_PREFS = ['accent', 'theme', 'material', 'radius', 'density', 'codeTheme', 'reducedMotion', 'textScale'];

  /** The look being edited (unsaved values included). */
  function currentLookPrefs() {
    const prefs = {};
    LOOK_PREFS.forEach((key) => {
      const value = current[`pref:${key}`];
      if (value !== undefined) prefs[key] = key === 'reducedMotion' ? value === 'true' : value;
    });
    return prefs;
  }

  // This window previews «Вигляд» live: tokens on <html>, window chrome in main.
  // nativeOn: main put a Windows backdrop under this window (Acrylic / Mica).
  let chromeKey = '';
  let nativeOn = false;
  let needsReopen = false; // the saved material needs a new window (main: window:reopen)
  function applyLook() {
    const prefs = currentLookPrefs();
    const look = Look.normalizeAppearance(prefs);
    Look.applyToRoot(look, document.documentElement, { nativeMaterial: nativeOn });
    // Interface language previews live, like the look
    const lang = current['pref:uiLanguage'];
    if (lang && window.KnowlyI18nDom && window.KnowlyI18n.getLanguage() !== lang) window.KnowlyI18nDom.setLanguage(lang);
    // Dark logo on light surfaces (assets/icons/logo-mark-dark.png)
    const logo = document.documentElement.dataset.theme === 'light' ? 'logo-mark-dark.png' : 'logo-mark.png';
    $$('img[data-logo]').forEach((img) => { if (!img.src.endsWith(logo)) img.src = '../assets/icons/' + logo; });
    const key = `${look.theme}|${look.material}`;
    if (key !== chromeKey && window.knowly.setLook) {
      chromeKey = key;
      window.knowly.setLook(prefs).then((res) => {
        nativeOn = !!(res && res.native);
        needsReopen = !!(res && res.reopen);
        Look.applyToRoot(Look.normalizeAppearance(currentLookPrefs()), document.documentElement, { nativeMaterial: nativeOn });
      }).catch(() => {});
    }
    const note = $('#materialNote');
    if (note && data && !data.backdropSupported) {
      note.classList.add('bad-hint');
      note.lastElementChild.textContent = 'Acrylic і Mica потребують Windows 11 22H2 або новішої. У цій системі їх немає, тож вікна будуть суцільними.';
    }
  }
  try {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyLook());
  } catch (_) { /* old engine */ }
  if (window.knowly.onMaterial) window.knowly.onMaterial((info) => { nativeOn = !!(info && info.native); chromeKey = ''; applyLook(); });
  // Restored from maximized: a fresh window gets the backdrop back; unsaved edits come along
  if (window.knowly.onReopenRequest) window.knowly.onReopenRequest(() => {
    const active = $('.nav-item.active');
    const draft = Object.fromEntries(changedKeys().map((key) => [key, current[key]]));
    window.knowly.reopen(active ? active.dataset.page : 'connections', draft);
  });

  // ── Page heads and sidebar search ───────────────────────────────────

  /** Each page opens with its sidebar tile, title and lead (no duplicated markup). */
  function buildPageHeads() {
    $$('.nav-item[data-page]').forEach((button) => {
      const page = document.getElementById(`page-${button.dataset.page}`);
      const title = page && page.querySelector(':scope > h1');
      if (!title) return;
      const lead = page.querySelector(':scope > .lead');
      const text = el('div', { class: 'page-head-text' }, [title, lead]);
      page.prepend(el('div', { class: 'page-head' }, [button.querySelector('.tile').cloneNode(true), text]));
    });
  }

  /** Filters the sidebar by page names and by everything written on the pages. */
  function bindNavSearch() {
    const input = $('#navSearch');
    const items = $$('.nav-item[data-page]').map((button) => {
      const page = document.getElementById(`page-${button.dataset.page}`);
      return { button, text: `${button.textContent} ${page ? page.textContent : ''}`.toLowerCase().replace(/s+/g, ' ') };
    });
    const filter = () => {
      const q = input.value.trim().toLowerCase();
      let shown = 0;
      items.forEach(({ button, text }) => {
        const hit = !q || text.includes(q);
        button.hidden = !hit;
        if (hit) shown += 1;
      });
      $$('.nav-group').forEach((g) => { g.hidden = !!q; });
      $('#navEmpty').hidden = shown > 0;
    };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        const first = items.find(({ button }) => !button.hidden);
        if (first) first.button.click();
      }
      if (event.key === 'Escape') { input.value = ''; filter(); }
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.code === 'KeyF' && !editing) { event.preventDefault(); input.focus(); input.select(); }
    });
  }
  function renderAccent() {
    const host = $('#accentSwatches');
    host.textContent = '';
    Object.entries(Look.ACCENTS).forEach(([key, a]) => {
      host.appendChild(el('button', {
        class: `swatch${current['pref:accent'] === key ? ' active' : ''}`,
        title: a.name,
        style: `--a:${document.documentElement.dataset.theme === 'light' ? a.light : a.dark}`,
        onclick: () => { setValue('pref:accent', key); renderAccent(); }
      }, [el('span', { class: 'swatch-dot' }), a.name]));
    });
  }

  // ── Programs to listen to ───────────────────────────────────────────

  async function loadApps() {
    const select = $('#audioApp');
    const apps = await window.knowly.listApps();
    const cur = current.SYSTEM_AUDIO_APP;
    select.textContent = '';
    select.appendChild(el('option', { value: '', text: 'Увесь звук ПК' }));
    apps.forEach((a) => select.appendChild(el('option', { value: a.name, text: `${a.name} — ${a.title.length > 50 ? `${a.title.slice(0, 49)}…` : a.title}` })));
    if (cur && !apps.some((a) => a.name === cur)) select.appendChild(el('option', { value: cur, text: `${cur} (не запущено)` }));
    select.value = cur;
  }

  // ── Wiring ──────────────────────────────────────────────────────────

  function bindActions() {
    $$('.reveal').forEach((button) => button.addEventListener('click', (event) => {
      event.preventDefault();
      const input = document.getElementById(button.dataset.target);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.firstElementChild.className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
    }));

    $$('.nav-item[data-page]').forEach((button) => button.addEventListener('click', () => {
      recordingId = null;
      $$('.nav-item').forEach((b) => b.classList.toggle('active', b === button));
      $$('.page').forEach((page) => page.classList.toggle('active', page.id === `page-${button.dataset.page}`));
      $('#toolbarTitle').textContent = button.lastElementChild.textContent;
      $('.content').scrollTop = 0;
      if (button.dataset.page === 'model' && catalogs[catalogProvider] === null) loadCatalog(catalogProvider);
      if (button.dataset.page === 'speech') loadApps();
      if (button.dataset.page === 'knowledge') renderKnowledge();
      if (button.dataset.page === 'usage') renderUsage();
      if (button.dataset.page === 'shortcuts') renderShortcuts();
      if (button.dataset.page === 'bar') renderBar();
    }));
    if (window.knowly.onGoPage) window.knowly.onGoPage(goPage);

    $$('[data-url]').forEach((b) => b.addEventListener('click', () => window.knowly.openUrl(b.dataset.url)));
    $$('[data-go]').forEach((b) => b.addEventListener('click', () => {
      goPage(b.dataset.go);
      const target = b.dataset.anchor && document.getElementById(b.dataset.anchor);
      if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
    }));
    $$('[data-open]').forEach((b) => b.addEventListener('click', () => window.knowly.openPath(b.dataset.open)));
    $('#openKnowledge').addEventListener('click', () => window.knowly.openPath('knowledge'));
    $('#openaiKeyHint').addEventListener('click', (e) => { if (e.currentTarget.dataset.url) window.knowly.openUrl(e.currentTarget.dataset.url); });

    // OpenAI-compatible service picker + per-service key
    const presetSelect = $('#openaiPreset');
    Object.keys(presets()).forEach((name) => presetSelect.appendChild(el('option', { value: name, text: name, 'data-icon': name })));
    presetSelect.appendChild(el('option', { value: '__custom', text: 'Інший сервер (вкажіть адресу)' }));
    presetSelect.addEventListener('change', () => {
      const name = presetSelect.value;
      if (name !== '__custom') {
        setValue('OPENAI_BASE_URL', presets()[name].url);
        setValue('OPENAI_MODEL', presets()[name].model);
        $('#openaiUrl').value = presets()[name].url;
      }
      catalogs.openai = null;
      $('#status-openai').textContent = '';
    });
    $('#key-openai').addEventListener('input', (e) => {
      const keyEnv = openaiKeyEnv();
      if (keyEnv) setValue(keyEnv, e.target.value);
    });

    // Key checks = list the provider's models (a real authenticated request)
    $$('[data-test]').forEach((button) => button.addEventListener('click', () => withBusy(button, async () => {
      const provider = button.dataset.test;
      const status = $(`#status-${provider}`);
      setStatus(status, 'busy', 'Перевірка…');
      const result = await loadCatalog(provider);
      if (!result) setStatus(status, 'bad', 'Ключ не вказано');
      else if (result.ok) setStatus(status, 'ok', `Працює · ${result.models.length} моделей`);
      else setStatus(status, 'bad', result.message);
    })));

    $('#azureTest').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const status = $('#status-azure');
      setStatus(status, 'busy', 'Перевірка…');
      const result = await window.knowly.azureTest(current.AZURE_SPEECH_KEY, current.AZURE_SPEECH_REGION.toLowerCase());
      if (result.ok) setStatus(status, 'ok', `Працює · ${result.ms} мс`);
      else setStatus(status, 'bad', result.message, result.message);
    }));

    // Catalog
    $$('#catalogTabs button').forEach((tab) => tab.addEventListener('click', () => {
      catalogProvider = tab.dataset.provider;
      $$('#catalogTabs button').forEach((t) => t.classList.toggle('active', t === tab));
      renderCatalog();
      if (catalogs[catalogProvider] === null) loadCatalog(catalogProvider);
    }));
    $('#modelSearch').addEventListener('input', renderCatalog);
    $('#onlyStarred').addEventListener('change', renderCatalog);
    $('#modelsRefresh').addEventListener('click', (e) => withBusy(e.currentTarget, () => loadCatalog(catalogProvider, { quiet: false })));
    $('#modelsProbeAll').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
      const fav = favorites()[catalogProvider] || [];
      const ids = fav.length ? fav : [current[MODEL_ENV[catalogProvider]]];
      for (const id of ids) {
        // Sequential on purpose: parallel probes would skew the timings.
        // eslint-disable-next-line no-await-in-loop
        await probe1(catalogProvider, id);
      }
      toast(fav.length ? 'Заміри обраних моделей готові.' : 'Заміряно модель за замовчуванням. Позначте ★, щоб міряти обрані.');
    }));

    // Shortcuts
    window.addEventListener('keydown', onRecordKey, true);
    document.addEventListener('mousedown', (e) => {
      if (recordingId && !e.target.closest('.combo')) { recordingId = null; renderShortcuts(); }
    });
    $('#shortcutsResetAll').addEventListener('click', () => {
      if (!window.confirm('Повернути всі гарячі клавіші за замовчуванням?')) return;
      setValue('pref:shortcuts', '{}');
      renderShortcuts();
    });

    // Bar
    $('#barReset').addEventListener('click', () => setBar(window.KnowlyBar.DEFAULT));

    // Knowledge: import, drag & drop, quick note, editor
    $('#kbImport').addEventListener('click', (e) => withBusy(e.currentTarget, async () => showImportResult(await window.knowly.pickKnowledgeFiles())));
    const drop = $('#kbDrop');
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => {
      if (![...(e.dataTransfer.types || [])].includes('Files')) return;
      e.preventDefault();
      drop.classList.add('over');
    }));
    drop.addEventListener('dragleave', (e) => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      if (e.dataTransfer.files && e.dataTransfer.files.length) importFiles([...e.dataTransfer.files]);
    });
    // Files dropped anywhere else must not open in the window
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => e.preventDefault());

    const noteNew = el('label', { class: 'field', id: 'noteNewRow', style: 'margin-top:14px' }, [
      el('span', { text: 'Назва нової бази' }),
      el('input', { type: 'text', id: 'noteNewName', spellcheck: 'false', placeholder: 'напр.: Фізика' })
    ]);
    $('#noteTarget').closest('.grid-2').after(noteNew);
    $('#noteTarget').addEventListener('change', () => { $('#noteNewRow').style.display = $('#noteTarget').value === '__new' ? '' : 'none'; });
    $('#notePaste').addEventListener('click', async () => {
      const box = $('#noteText');
      box.focus();
      try {
        const text = await navigator.clipboard.readText();
        if (text) box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
      } catch (_) {
        document.execCommand('paste');
      }
    });
    $('#noteAdd').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
      const text = $('#noteText').value.trim();
      if (!text) { toast('Напишіть або вставте текст нотатки', 'bad'); return; }
      let target = $('#noteTarget').value;
      if (target === '__new') {
        target = $('#noteNewName').value.trim();
        if (!target) { toast('Вкажіть назву нової бази', 'bad'); return; }
      }
      const result = await window.knowly.appendKnowledge(target, { title: $('#noteTitle').value, text });
      if (!result.ok) { toast(result.message, 'bad'); return; }
      $('#noteText').value = '';
      $('#noteTitle').value = '';
      $('#noteNewName').value = '';
      await renderKnowledge();
      $('#noteTarget').value = result.id;
      $('#noteNewRow').style.display = 'none';
      toast(result.created ? `Створено базу «${result.id}» з нотаткою.` : `Нотатку додано в «${result.id}».`);
    }));
    $('#noteText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#noteAdd').click(); });

    $('#kbEditText').addEventListener('input', updateEditorMeta);
    $('#kbEditName').addEventListener('input', updateEditorMeta);
    $('#kbEditSave').addEventListener('click', saveEditor);
    $('#kbEditCancel').addEventListener('click', () => closeEditor());
    $('#kbEditClose').addEventListener('click', () => closeEditor());
    $('#kbEditor').addEventListener('mousedown', (e) => { if (e.target.id === 'kbEditor') closeEditor(); });
    $('#kbEditExternal').addEventListener('click', () => { if (editing) window.knowly.openKnowledge(editing.id); });
    $('#kbEditHistory').addEventListener('click', showVersions);
    $('#kbTrash').addEventListener('click', showTrash);
    $('#listModalClose').addEventListener('click', closeList);
    $('#listModal').addEventListener('mousedown', (e) => { if (e.target.id === 'listModal') closeList(); });
    $('#kbEditDelete').addEventListener('click', async () => {
      if (!editing || !window.confirm(`Видалити базу «${editing.id}»? Її можна буде відновити: «Бази знань» → «Кошик».`)) return;
      const result = await window.knowly.deleteKnowledge(editing.id);
      if (!result.ok) { toast(result.message, 'bad'); return; }
      const id = editing.id;
      closeEditor(true);
      renderKnowledge();
      toast(`Базу «${id}» переміщено в кошик.`);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#listModal').hidden) { e.stopPropagation(); closeList(); } }, true);
    $('#kbEditText').addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); $('#kbEditText').setRangeText('  ', $('#kbEditText').selectionStart, $('#kbEditText').selectionEnd, 'end'); updateEditorMeta(); }
    });

    // Programs, knowledge
    $('#appsRefresh').addEventListener('click', (e) => withBusy(e.currentTarget, loadApps));
    $('#kbCreate').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
      const result = await window.knowly.createKnowledge($('#kbName').value);
      if (!result.ok) { toast(result.message, 'bad'); return; }
      $('#kbName').value = '';
      await renderKnowledge();
      window.knowly.openKnowledge(result.id);
      toast(`Базу «${result.id}» створено — відкрито для редагування.`);
    }));
    $('#kbName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#kbCreate').click(); });

    // Save / discard
    $('#discard').addEventListener('click', () => {
      current = { ...original };
      fillForm();
      updateSavebar();
      renderCatalog();
      renderKnowledge();
      renderShortcuts();
      renderBar();
      renderAccent();
    });
    $('#save').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const broken = shortcutErrors();
      if (broken.length) {
        goPage('shortcuts');
        toast(`Виправте гарячі клавіші: ${broken.map((a) => `«${a.title}»`).join(', ')}`, 'bad');
        return;
      }
      const result = await window.knowly.save(buildPayload());
      if (!result.ok) { toast(`Не вдалося зберегти: ${result.message}`, 'bad'); return; }
      original = { ...current };
      updateSavebar();
      renderShortcuts();
      renderCaptureBadge();
      if (needsReopen && window.knowly.reopen) {
        // A new material: this window is recreated with it (same page and place)
        const active = $('.nav-item.active');
        window.knowly.reopen(active ? active.dataset.page : 'appearance');
        return;
      }
      toast('Збережено. Запущений KnOwly підхопить зміни автоматично.');
    }));
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.code === 'KeyS') {
        event.preventDefault();
        if (editing) saveEditor();
        else if (changedKeys().length) $('#save').click();
      }
      if (event.key === 'Escape' && editing) closeEditor();
    });
  }

  // ── «Витрати» ──────────────────────────────────────────────
  const PROVIDER_NAMES = {
    gemini: 'Gemini', anthropic: 'Claude', openai: 'OpenAI', openrouter: 'OpenRouter', deepseek: 'DeepSeek', groq: 'Groq',
    soniox: 'Soniox', elevenlabs: 'ElevenLabs', speechmatics: 'Speechmatics', azure: 'Azure'
  };
  let usageData = null;
  let usageDays = 1;
  const fmtUsd = (v) => (v == null ? '—' : v === 0 ? '$0' : v < 0.01 ? '<$0.01' : '$' + v.toFixed(v < 10 ? 2 : 0));
  const fmtNum = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + ' млн' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + ' тис.' : String(n || 0));
  const usageEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  /** Notes under the limit fields: spent today / this month against the typed limit. */
  function renderLimitNotes() {
    const dayNote = $('#limitDayNote');
    if (!dayNote || !usageData) return;
    let day = 0;
    let month = 0;
    const monthKey = usageData.today.slice(0, 7);
    for (const [d, rows] of Object.entries(usageData.days)) {
      if (!d.startsWith(monthKey)) continue;
      for (const r of Object.values(rows)) {
        if (r.cost == null) continue;
        month += r.cost;
        if (d === usageData.today) day += r.cost;
      }
    }
    const note = (spent, raw, label) => {
      const limit = Number(String(raw || '').replace(',', '.'));
      return limit > 0
        ? `${label}: ${fmtUsd(spent)} з $${limit} (${Math.round((spent / limit) * 100)}%)`
        : `${label}: ${fmtUsd(spent)}`;
    };
    dayNote.textContent = note(day, current.USAGE_LIMIT_DAY, 'Сьогодні');
    $('#limitMonthNote').textContent = note(month, current.USAGE_LIMIT_MONTH, 'Цього місяця');
  }

  function usageDayList(n) {
    const out = [];
    const d = new Date(usageData.today + 'T12:00:00');
    for (let i = 0; i < n; i++) {
      const p = (x) => String(x).padStart(2, '0');
      out.unshift(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
      d.setDate(d.getDate() - 1);
    }
    return out;
  }
  async function renderUsage(fresh = true) {
    if (fresh || !usageData) {
      try { usageData = await window.knowly.usageGet(); } catch (_) { return; }
    }
    const all = Object.keys(usageData.days).sort();
    const days = usageDays ? usageDayList(usageDays) : all;
    const rows = {};
    const perDay = days.map((day) => {
      let cost = 0;
      for (const [key, r] of Object.entries(usageData.days[day] || {})) {
        const t = rows[key] || (rows[key] = { n: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, sec: 0, cost: 0, unknown: false });
        for (const f of ['n', 'in', 'out', 'cacheRead', 'cacheWrite', 'sec']) t[f] += r[f] || 0;
        if (r.cost == null) t.unknown = true; else { t.cost += r.cost; cost += r.cost; }
      }
      return cost;
    });
    const list = Object.entries(rows).sort((a, b) => b[1].cost - a[1].cost || b[1].n - a[1].n);
    const llm = list.filter(([k]) => k.startsWith('llm|'));
    const stt = list.filter(([k]) => k.startsWith('stt|'));
    const sum = (arr, f) => arr.reduce((s, [, r]) => s + (r[f] || 0), 0);
    const total = sum(list, 'cost');
    $('#usageCost').textContent = fmtUsd(total);
    $('#usageCostNote').textContent = list.some(([, r]) => r.unknown) ? 'без моделей з невідомою ціною' : '';
    $('#usageRequests').textContent = fmtNum(sum(llm, 'n'));
    $('#usageTokens').textContent = llm.length ? `токенів: ${fmtNum(sum(llm, 'in') + sum(llm, 'cacheRead') + sum(llm, 'cacheWrite'))} вхід · ${fmtNum(sum(llm, 'out'))} вихід` : '';
    $('#usageAudio').textContent = `${Math.round(sum(stt, 'sec') / 60)} хв`;
    $('#usageAudioCost').textContent = stt.length ? fmtUsd(sum(stt, 'cost')) : '';

    // Daily bars (period ≥ 7 days)
    const chart = $('#usageChart');
    chart.textContent = '';
    const bars = perDay.slice(-60);
    const max = Math.max(...bars, 0);
    if (days.length >= 7 && max > 0) {
      bars.forEach((v, i) => {
        const bar = usageEl('div', v > 0 ? 'bar' : 'bar zero');
        bar.style.height = v > 0 ? Math.max(4, (v / max) * 100) + '%' : '2px';
        bar.title = `${days.slice(-60)[i]}: ${fmtUsd(v)}`;
        chart.append(bar);
      });
    }

    const name = (key) => { const [, p, m] = key.split('|'); return { model: m, provider: PROVIDER_NAMES[p] || p }; };
    const listEl = $('#usageList');
    listEl.textContent = '';
    if (!list.length) listEl.append(usageEl('div', 'empty', 'За цей період нічого не використано.'));
    for (const [key, r] of list) {
      const { model, provider } = name(key);
      const row = usageEl('div', 'model-row');
      const logo = providerIcon(key.split('|')[1], 'usage-logo');
      if (logo) row.append(logo);
      const text = usageEl('div', 'model-text');
      text.append(usageEl('div', 'model-id', model), usageEl('div', 'model-name', provider));
      const meta = usageEl('div', 'model-meta');
      meta.append(usageEl('span', 'num', key.startsWith('stt|')
        ? `${Math.round(r.sec / 60)} хв · сесій: ${r.n}`
        : `${r.n} запит. · ${fmtNum(r.in + r.cacheRead + r.cacheWrite)} → ${fmtNum(r.out)}`));
      meta.append(usageEl('span', 'cost', r.unknown && !r.cost ? '?' : fmtUsd(r.cost)));
      row.append(text, meta);
      listEl.append(row);
    }

    // Prices of every model ever used
    const pricesEl = $('#usagePrices');
    pricesEl.textContent = '';
    const keys = Object.keys(usageData.prices).sort();
    if (!keys.length) pricesEl.append(usageEl('div', 'empty', 'Ціни з\'являться після перших запитів.'));
    for (const key of keys) {
      const price = usageData.prices[key] || {};
      const { model, provider } = name(key);
      const row = usageEl('div', 'model-row');
      const text = usageEl('div', 'model-text');
      text.append(usageEl('div', 'model-id', model), usageEl('div', 'model-name', provider));
      const meta = usageEl('div', 'model-meta usage-price');
      if (price.custom) meta.append(usageEl('span', 'pill', 'своя'));
      else if (price.estimate) meta.append(usageEl('span', 'pill', 'орієнтовно'));
      else if (!usageData.prices[key] || (price.in == null && price.hour == null)) meta.append(usageEl('span', 'pill', 'невідома'));
      const fields = key.startsWith('stt|') ? [['hour', '$/год']] : [['in', 'вхід'], ['out', 'вихід']];
      const inputs = fields.map(([f, unit]) => {
        const input = usageEl('input');
        input.type = 'number'; input.min = '0'; input.step = 'any';
        input.value = price[f] != null ? String(price[f]) : '';
        input.placeholder = '—';
        input.title = unit;
        meta.append(input, usageEl('span', 'unit', unit));
        return [f, input];
      });
      const save = async () => {
        const next = {};
        for (const [f, input] of inputs) if (input.value !== '') next[f] = Number(input.value);
        if (price.cacheRead != null && next.in === price.in) next.cacheRead = price.cacheRead;
        usageData = await window.knowly.usageSetPrice(key, next);
        renderUsage(false);
      };
      inputs.forEach(([, input]) => input.addEventListener('change', save));
      if (price.custom) {
        const reset = usageEl('button', 'icon-btn');
        reset.title = 'Повернути стандартну ціну';
        reset.innerHTML = '<i class="fa-solid fa-rotate-left"></i>';
        reset.addEventListener('click', async () => { usageData = await window.knowly.usageSetPrice(key, null); renderUsage(false); });
        meta.append(reset);
      }
      row.append(text, meta);
      pricesEl.append(row);
    }
    renderLimitNotes();
  }
  $$('#usagePeriod button').forEach((b) => b.addEventListener('click', () => {
    $$('#usagePeriod button').forEach((x) => x.classList.toggle('active', x === b));
    usageDays = Number(b.dataset.days);
    renderUsage(false);
  }));
  $('#usageRefresh').addEventListener('click', () => renderUsage());
  $('#usageClear').addEventListener('click', async () => {
    if (!confirm('Очистити всю статистику витрат? Ваші ціни залишаться.')) return;
    usageData = await window.knowly.usageClear();
    renderUsage(false);
  });
  // KnOwly writes usage every few seconds: refresh while the page is open
  setInterval(() => { if ($('#page-usage').classList.contains('active') && !document.hidden) renderUsage(); }, 15000);

  function goPage(page) {
    const button = document.querySelector(`.nav-item[data-page="${page}"]`);
    if (button) button.click();
  }

  // «Видно на записі екрана»: the saved settingsGhostMode is off (main.js applies it)
  function renderCaptureBadge() {
    const badge = $('#captureBadge');
    if (badge) badge.hidden = original['pref:settingsGhostMode'] !== 'false';
  }

  function startTour() {
    if (!window.KnowlyTour) return;
    window.KnowlyTour.start({ onDone: () => window.knowly.tourDone().catch(() => {}) });
  }

  function bindAppActions() {
    $('#startTour').addEventListener('click', startTour);
    $('#copyDiagnostics').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const result = await window.knowly.copyDiagnostics();
      toast(result && result.ok ? 'Діагностику скопійовано: вставте її в повідомлення про помилку.' : 'Не вдалося зібрати діагностику', result && result.ok ? undefined : 'bad');
    }));
    window.knowly.aboutInfo().then((info) => {
      $('#aboutVersion').textContent = info.packaged ? info.version : `${info.version} · dev`;
      $('#aboutElectron').textContent = `${info.versions.electron} · Chromium ${info.versions.chrome} · Node ${info.versions.node}`;
      $('#aboutOs').textContent = `${info.os.release} ${info.os.arch}`;
    }).catch(() => {});
    $('#openKnowly').addEventListener('click', async () => {
      const result = await window.knowly.openMainApp();
      toast(result && result.ok ? 'Запускаю KnOwly…' : `Не вдалося запустити KnOwly: ${(result && result.message) || ''}`, result && result.ok ? undefined : 'bad');
    });
    $('#captureBadge').addEventListener('click', async () => {
      const result = await window.knowly.save({ env: {}, prefs: { settingsGhostMode: true } });
      if (!result.ok) return;
      original['pref:settingsGhostMode'] = 'true';
      current['pref:settingsGhostMode'] = 'true';
      fillForm();
      updateSavebar();
      renderCaptureBadge();
      toast('KnOwly Settings знову сховано з демонстрації екрана.');
    });
  }

  async function init() {
    if (window.KnowlyProviderIcons) window.KnowlyProviderIcons.hydrate(document, '../assets/providers/');
    data = await window.knowly.load();
    data.envKeys = Object.keys(data.env);
    original = effective(data);
    current = { ...original, ...(data.draft || {}) };
    buildCloudStt();
    window.KnowlySelect.autoEnhance(document); // styled dropdowns (src/ui/select.js)
    buildPageHeads();
    bindNavSearch();
    bindForm();
    bindActions();
    bindCloudStt();
    bindWhisper();
    bindAppActions();
    fillForm();
    renderCaptureBadge();
    if (data.draft) updateSavebar(); // a reopened window keeps the unsaved edits
    renderShortcuts();
    renderBar();
    renderAccent();
    renderKnowledge();

    $('#appVersion').textContent = data.version;
    $('#pathConfig').textContent = data.paths.env.replace(/[\\/][^\\/]+$/, '');
    $('#pathConfig').title = data.paths.env;
    $('#pathKnowledge').textContent = data.paths.knowledge;
    $('#pathLogs').textContent = data.paths.logs;

    // Open the catalog on the active provider and preload it in the background
    catalogProvider = current.LLM_PROVIDER;
    $$('#catalogTabs button').forEach((t) => t.classList.toggle('active', t.dataset.provider === catalogProvider));
    renderCatalog();
    ['gemini', 'anthropic', 'openai'].forEach((p) => loadCatalog(p));
    if (data.startPage) goPage(data.startPage);
    if (data.tour) startTour();
    loadWhisperStatus(); // torch check takes a few seconds; the page does not wait
  }

  init().catch((error) => toast(`Помилка завантаження: ${error.message}`, 'bad'));
})();
