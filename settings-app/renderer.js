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
      SPEECH_PROVIDER: pick('SPEECH_PROVIDER', env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION ? 'azure' : 'whisper', ['azure', 'whisper']),
      WHISPER_MODEL: pick('WHISPER_MODEL', state.defaults.whisperModel || 'small'),
      WHISPER_LANGUAGE: pick('WHISPER_LANGUAGE', state.defaults.whisperLanguage || 'uk'),
      SYSTEM_AUDIO_MODE: pick('SYSTEM_AUDIO_MODE', legacySystem ? 'both' : 'mic', ['mic', 'system', 'both']),
      WHISPER_CAPTURE_MODE: pick('WHISPER_CAPTURE_MODE', 'vad', ['vad', 'manual']),
      WHISPER_RESPONSE_TARGET: pick('WHISPER_RESPONSE_TARGET', 'both', ['chat', 'overlay', 'both']),
      VOICE_SEND_MODE: pick('VOICE_SEND_MODE', 'auto', ['auto', 'input']),
      VOICE_PAUSE_MS: pick('VOICE_PAUSE_MS', '800'),
      SCREENSHOT_SEND_MODE: pick('SCREENSHOT_SEND_MODE', 'auto', ['auto', 'input']),
      UI_OPACITY: pick('UI_OPACITY', '0.72'),
      ANSWER_DIFFICULTY: pick('ANSWER_DIFFICULTY', 'intermediate', ['basic', 'intermediate', 'advanced']),
      ANSWER_MODE: pick('ANSWER_MODE', 'explain', ['explain', 'tutor']),
      ANSWER_LENGTH: pick('ANSWER_LENGTH', 'normal', ['short', 'normal', 'detailed'])
    });
    values['pref:codingLanguage'] = state.prefs.codingLanguage || 'cpp';
    values['pref:activeSkill'] = state.prefs.activeSkill && state.skills.some((s) => s.id === state.prefs.activeSkill)
      ? state.prefs.activeSkill : state.defaults.defaultSkill;
    const fav = state.prefs.favoriteModels && typeof state.prefs.favoriteModels === 'object' ? state.prefs.favoriteModels : {};
    values['pref:favoriteModels'] = JSON.stringify({
      gemini: fav.gemini || [], anthropic: fav.anthropic || [], openai: fav.openai || []
    });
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

    $('#whisperFields').style.display = current.SPEECH_PROVIDER === 'whisper' ? '' : 'none';
    $('#appRow').style.display = current.SYSTEM_AUDIO_MODE === 'mic' || data.platform !== 'win32' ? 'none' : '';
    $('#pauseValue').textContent = `${(Number(current.VOICE_PAUSE_MS) / 1000).toFixed(1)} с`;
    const opacity = Number(current.UI_OPACITY);
    $('#opacityValue').textContent = `${Math.round(opacity * 100)}%`;
    $('#glassPreview').style.setProperty('--alpha', String(opacity));

    // OpenAI-compatible: the key field edits the key of the selected service
    const name = presetName(current.OPENAI_BASE_URL);
    $('#openaiPreset').value = name || '__custom';
    const keyEnv = openaiKeyEnv();
    $('#openaiKeyRow').style.display = keyEnv ? '' : 'none';
    $('#key-openai').value = keyEnv ? current[keyEnv] || '' : '';
    $('#openaiKeyHint').textContent = keyEnv
      ? `Ключ зберігається в ${keyEnv}. Для інших сервісів — свої ключі.`
      : 'Локальний сервер: ключ не потрібен. Перевірте, що він запущений.';
    const url = name && { OpenAI: 'https://platform.openai.com/api-keys', OpenRouter: 'https://openrouter.ai/keys', DeepSeek: 'https://platform.deepseek.com/api_keys', Groq: 'https://console.groq.com/keys' }[name];
    $('#openaiKeyHint').dataset.url = url || '';

    renderFavCount();
  }

  function buildPayload() {
    const env = {};
    const prefs = {};
    for (const key of changedKeys()) {
      const value = current[key];
      if (key.startsWith('pref:')) {
        const name = key.slice(5);
        prefs[name] = name === 'favoriteModels' ? JSON.parse(value) : value;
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
    knowledge = await window.knowly.listKnowledge();
    const list = $('#kbList');
    list.textContent = '';
    if (!knowledge.length) list.appendChild(el('div', { class: 'empty', text: 'Поки немає жодної бази.' }));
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
          el('button', { class: 'btn small ghost', onclick: (e) => { e.stopPropagation(); window.knowly.openKnowledge(kb.id); } }, [icon('fa-regular fa-pen-to-square'), 'Редагувати'])
        ])
      ]));
    });
  }

  // ── Shortcuts ───────────────────────────────────────────────────────

  function renderShortcuts() {
    const host = $('#shortcutGroups');
    const groups = {};
    data.shortcuts.forEach(([, keys, title, group]) => { (groups[group] = groups[group] || []).push([keys, title]); });
    Object.entries(groups).forEach(([group, items]) => {
      host.appendChild(el('div', { class: 'card' }, [
        el('h2', { class: 'card-title', text: group }),
        ...items.map(([keys, title]) => el('div', { class: 'shortcut-row' }, [
          el('span', { class: 'keys' }, keys.split(' / ').flatMap((combo, i) => [
            i ? el('span', { class: 'sep', text: '/' }) : null,
            ...combo.split('+').flatMap((k, j) => [j ? el('span', { class: 'plus', text: '+' }) : null, el('kbd', { text: k })])
          ])),
          el('span', { text: title })
        ]))
      ]));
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
      $$('.nav-item').forEach((b) => b.classList.toggle('active', b === button));
      $$('.page').forEach((page) => page.classList.toggle('active', page.id === `page-${button.dataset.page}`));
      $('.content').scrollTop = 0;
      if (button.dataset.page === 'model' && catalogs[catalogProvider] === null) loadCatalog(catalogProvider);
      if (button.dataset.page === 'speech') loadApps();
      if (button.dataset.page === 'knowledge') renderKnowledge();
    }));

    $$('[data-url]').forEach((b) => b.addEventListener('click', () => window.knowly.openUrl(b.dataset.url)));
    $$('[data-open]').forEach((b) => b.addEventListener('click', () => window.knowly.openPath(b.dataset.open)));
    $('#openKnowledge').addEventListener('click', () => window.knowly.openPath('knowledge'));
    $('#openaiKeyHint').addEventListener('click', (e) => { if (e.currentTarget.dataset.url) window.knowly.openUrl(e.currentTarget.dataset.url); });

    // OpenAI-compatible service picker + per-service key
    const presetSelect = $('#openaiPreset');
    Object.keys(presets()).forEach((name) => presetSelect.appendChild(el('option', { value: name, text: name })));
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
    });
    $('#save').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const result = await window.knowly.save(buildPayload());
      if (!result.ok) { toast(`Не вдалося зберегти: ${result.message}`, 'bad'); return; }
      original = { ...current };
      updateSavebar();
      toast('Збережено. Запущений KnOwly підхопить зміни автоматично.');
    }));
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (changedKeys().length) $('#save').click();
      }
    });
  }

  async function init() {
    data = await window.knowly.load();
    data.envKeys = Object.keys(data.env);
    original = effective(data);
    current = { ...original };
    bindForm();
    bindActions();
    fillForm();
    renderShortcuts();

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
  }

  init().catch((error) => toast(`Помилка завантаження: ${error.message}`, 'bad'));
})();
