/* KnOwly Settings — page logic. All I/O goes through window.knowly (preload). */
(() => {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  let data = null;        // what load() returned
  let original = {};      // effective values as loaded
  let current = {};       // effective values being edited
  let models = [];        // [{ id, name }]
  const probes = {};      // modelId -> { state: 'busy'|'ok'|'bad', ms, message, note }

  // ── Helpers ─────────────────────────────────────────────────────────

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([key, value]) => {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    });
    children.forEach((child) => child && node.appendChild(child));
    return node;
  }

  function icon(name) { return el('i', { class: name }); }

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
    node.appendChild(document.createTextNode(text));
    node.title = title || text;
  }

  async function withBusy(button, fn) {
    button.disabled = true;
    try { return await fn(); } finally { button.disabled = false; }
  }

  // ── State <-> form ──────────────────────────────────────────────────

  /** Turn raw file values into effective values (defaults filled in). */
  function effective(state) {
    const env = state.env;
    const inferredProvider = env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION ? 'azure' : 'whisper';
    return {
      geminiKey: env.GEMINI_API_KEY || '',
      geminiModel: env.GEMINI_MODEL || state.defaults.geminiModel,
      azureKey: env.AZURE_SPEECH_KEY || '',
      azureRegion: env.AZURE_SPEECH_REGION || '',
      speechProvider: ['azure', 'whisper'].includes(env.SPEECH_PROVIDER) ? env.SPEECH_PROVIDER : inferredProvider,
      whisperModel: env.WHISPER_MODEL || state.defaults.whisperModel || 'small',
      whisperLanguage: env.WHISPER_LANGUAGE || state.defaults.whisperLanguage || 'uk',
      captureSystemAudio: !['false', '0', 'no', 'off'].includes(String(env.CAPTURE_SYSTEM_AUDIO || '').toLowerCase()),
      activeSkill: state.prefs.activeSkill && state.skills.some((s) => s.id === state.prefs.activeSkill)
        ? state.prefs.activeSkill : state.defaults.defaultSkill,
      codingLanguage: state.prefs.codingLanguage || 'cpp'
    };
  }

  function fillForm() {
    $('#geminiKey').value = current.geminiKey;
    $('#azureKey').value = current.azureKey;
    $('#azureRegion').value = current.azureRegion;
    $('#whisperModel').value = current.whisperModel;
    $('#whisperLanguage').value = current.whisperLanguage;
    $('#captureSystemAudio').checked = current.captureSystemAudio;
    $('#codingLanguage').value = current.codingLanguage;

    const skillSelect = $('#activeSkill');
    skillSelect.textContent = '';
    data.skills.forEach(({ id, name }) => skillSelect.appendChild(el('option', { value: id, text: name })));
    skillSelect.value = current.activeSkill;

    renderProvider();
    renderModels();
  }

  function changedEntries() {
    return Object.keys(current).filter((key) => current[key] !== original[key]);
  }

  function updateSavebar() {
    $('#savebar').classList.toggle('show', changedEntries().length > 0);
  }

  function setValue(key, value) {
    current[key] = value;
    updateSavebar();
  }

  /** Map edited effective values back to file updates. */
  function buildPayload() {
    const env = {};
    const prefs = {};
    for (const key of changedEntries()) {
      const value = current[key];
      switch (key) {
        case 'geminiKey': env.GEMINI_API_KEY = value.trim(); break;
        case 'geminiModel': env.GEMINI_MODEL = value === data.defaults.geminiModel ? '' : value; break;
        case 'azureKey': env.AZURE_SPEECH_KEY = value.trim(); break;
        case 'azureRegion': env.AZURE_SPEECH_REGION = value.trim().toLowerCase(); break;
        case 'speechProvider': env.SPEECH_PROVIDER = value; break;
        case 'whisperModel': env.WHISPER_MODEL = value; break;
        case 'whisperLanguage': env.WHISPER_LANGUAGE = value.trim() || 'uk'; break;
        case 'captureSystemAudio': env.CAPTURE_SYSTEM_AUDIO = value ? 'true' : 'false'; break;
        case 'activeSkill': prefs.activeSkill = value; break;
        case 'codingLanguage': prefs.codingLanguage = value; break;
        default: break;
      }
    }
    return { env, prefs };
  }

  // ── Speech provider ─────────────────────────────────────────────────

  function renderProvider() {
    $$('#speechProvider button').forEach((button) => {
      button.classList.toggle('active', button.dataset.value === current.speechProvider);
    });
    $('#whisperCard').style.display = current.speechProvider === 'whisper' ? '' : 'none';
  }

  // ── Models ──────────────────────────────────────────────────────────

  function renderModels() {
    const list = $('#modelList');
    list.textContent = '';
    $('#modelCurrent').textContent = current.geminiModel
      + (current.geminiModel === data.defaults.geminiModel ? ' · за замовчуванням' : '');
    $('#fallbackModels').textContent = data.defaults.fallbackModels.join(', ') || '—';

    const ids = models.map((m) => m.id);
    const rows = [...models];
    if (current.geminiModel && !ids.includes(current.geminiModel)) {
      rows.unshift({ id: current.geminiModel, name: models.length ? 'немає у списку доступних' : '' });
    }
    if (rows.length === 0) {
      list.appendChild(el('div', { class: 'empty', text: 'Перевірте ключ Gemini або натисніть «Оновити список».' }));
      return;
    }

    rows.forEach((model) => {
      const probe = probes[model.id];
      const meta = el('div', { class: 'model-meta' });
      if (model.id === data.defaults.geminiModel) meta.appendChild(el('span', { class: 'tag', text: 'за замовчуванням' }));
      if (data.defaults.fallbackModels.includes(model.id)) meta.appendChild(el('span', { class: 'tag', text: 'запасна' }));
      if (probe) {
        const kind = probe.state === 'busy' ? 'busy' : probe.state;
        const text = probe.state === 'busy' ? 'тест…' : probe.state === 'ok' ? `${probe.ms} мс` : 'помилка';
        const pill = el('span', { class: `pill ${kind}`, title: probe.message || probe.note || '' }, [
          icon(probe.state === 'busy' ? 'fa-solid fa-spinner fa-spin' : probe.state === 'ok' ? 'fa-solid fa-bolt' : 'fa-solid fa-circle-xmark')
        ]);
        pill.appendChild(document.createTextNode(text));
        meta.appendChild(pill);
      }
      meta.appendChild(el('button', {
        class: 'btn small ghost',
        text: 'Тест',
        onclick: (event) => { event.stopPropagation(); probeModel(model.id); }
      }));

      const row = el('div', {
        class: `model-row${model.id === current.geminiModel ? ' selected' : ''}`,
        onclick: () => { setValue('geminiModel', model.id); renderModels(); }
      }, [
        el('span', { class: 'radio' }),
        el('div', {}, [
          el('div', { class: 'model-id', text: model.id }),
          model.name ? el('div', { class: 'model-name', text: model.name }) : null
        ]),
        meta
      ]);
      if (probe && probe.state === 'bad') row.title = probe.message;
      list.appendChild(row);
    });
    const selected = list.querySelector('.model-row.selected');
    if (selected && !renderModels.scrolled) {
      selected.scrollIntoView({ block: 'nearest' });
      renderModels.scrolled = models.length > 0;
    }
  }

  async function refreshModels({ quiet = false } = {}) {
    const key = current.geminiKey.trim();
    if (!key) {
      if (!quiet) toast('Спершу вкажіть ключ Gemini', 'bad');
      return null;
    }
    const result = await window.knowly.geminiModels(key);
    if (result.ok) {
      models = result.models;
      renderModels();
    } else if (!quiet) {
      toast(`Не вдалося отримати список моделей: ${result.message}`, 'bad');
    }
    return result;
  }

  async function probeModel(id) {
    const key = current.geminiKey.trim();
    if (!key) { toast('Спершу вкажіть ключ Gemini', 'bad'); return; }
    probes[id] = { state: 'busy' };
    renderModels();
    const result = await window.knowly.geminiProbe(key, id);
    probes[id] = result.ok
      ? { state: 'ok', ms: result.ms, note: result.note }
      : { state: 'bad', message: result.message };
    renderModels();
  }

  // ── Wiring ──────────────────────────────────────────────────────────

  function bindInputs() {
    const bind = (selector, key, read = (node) => node.value) => {
      $(selector).addEventListener('input', (event) => setValue(key, read(event.target)));
      $(selector).addEventListener('change', (event) => setValue(key, read(event.target)));
    };
    bind('#geminiKey', 'geminiKey');
    bind('#azureKey', 'azureKey');
    bind('#azureRegion', 'azureRegion');
    bind('#whisperModel', 'whisperModel');
    bind('#whisperLanguage', 'whisperLanguage');
    bind('#captureSystemAudio', 'captureSystemAudio', (node) => node.checked);
    bind('#activeSkill', 'activeSkill');
    bind('#codingLanguage', 'codingLanguage');

    $$('#speechProvider button').forEach((button) => {
      button.addEventListener('click', () => { setValue('speechProvider', button.dataset.value); renderProvider(); });
    });

    $$('.reveal').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        const input = document.getElementById(button.dataset.target);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.firstElementChild.className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
      });
    });

    $$('.nav-item[data-page]').forEach((button) => {
      button.addEventListener('click', () => {
        $$('.nav-item').forEach((b) => b.classList.toggle('active', b === button));
        $$('.page').forEach((page) => page.classList.toggle('active', page.id === `page-${button.dataset.page}`));
        $('.content').scrollTop = 0;
      });
    });

    $$('[data-url]').forEach((button) => button.addEventListener('click', () => window.knowly.openUrl(button.dataset.url)));
    $$('[data-open]').forEach((button) => button.addEventListener('click', () => window.knowly.openPath(button.dataset.open)));
    $('#openKnowledge').addEventListener('click', () => window.knowly.openPath('knowledge'));

    $('#geminiTest').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const status = $('#geminiStatus');
      setStatus(status, 'busy', 'Перевірка…');
      const result = await refreshModels({ quiet: true });
      if (!result) setStatus(status, 'bad', 'Ключ не вказано');
      else if (result.ok) setStatus(status, 'ok', `Ключ дійсний · ${result.models.length} моделей`);
      else setStatus(status, 'bad', result.message);
    }));

    $('#azureTest').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const status = $('#azureStatus');
      setStatus(status, 'busy', 'Перевірка…');
      const result = await window.knowly.azureTest(current.azureKey, current.azureRegion.toLowerCase());
      if (result.ok) setStatus(status, 'ok', `Працює · ${result.ms} мс`);
      else setStatus(status, 'bad', result.message.length > 48 ? `${result.message.slice(0, 46)}…` : result.message, result.message);
    }));

    $('#modelsRefresh').addEventListener('click', (event) => withBusy(event.currentTarget, () => refreshModels()));
    $('#modelsProbeAll').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      if (!models.length) {
        const result = await refreshModels();
        if (!result || !result.ok) return;
      }
      for (const model of models) {
        // Sequential on purpose: parallel probes would skew the timings.
        // eslint-disable-next-line no-await-in-loop
        await probeModel(model.id);
      }
      toast('Заміри готові. Клацніть модель, щоб зробити її основною.');
    }));

    $('#discard').addEventListener('click', () => {
      current = { ...original };
      fillForm();
      updateSavebar();
    });

    $('#save').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
      const result = await window.knowly.save(buildPayload());
      if (!result.ok) {
        toast(`Не вдалося зберегти: ${result.message}`, 'bad');
        return;
      }
      original = { ...current };
      updateSavebar();
      renderModels();
      toast('Збережено. Запущений KnOwly підхопить зміни автоматично.');
    }));

    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (changedEntries().length) $('#save').click();
      }
    });
  }

  async function init() {
    bindInputs();
    data = await window.knowly.load();
    original = effective(data);
    current = { ...original };
    fillForm();

    $('#appVersion').textContent = data.version;
    $('#pathConfig').textContent = data.paths.env.replace(/[\\/][^\\/]+$/, '');
    $('#pathKnowledge').textContent = data.paths.knowledge;
    $('#pathLogs').textContent = data.paths.logs;
    $('#pathConfig').title = data.paths.env;

    if (data.platform !== 'win32') {
      $('#captureSystemAudio').disabled = true;
    }
    if (current.geminiKey) {
      refreshModels({ quiet: true });
    }
  }

  init().catch((error) => toast(`Помилка завантаження: ${error.message}`, 'bad'));
})();
