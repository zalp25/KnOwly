// Quick settings (⚡), status chips and the shortcuts list (ℹ) on the overlay bar.
(function () {
  const api = window.electronAPI;
  if (!api || !api.getQuickState) return;
  const $ = (id) => document.getElementById(id);

  // accelerator → [label, action]; rendered in the ℹ popover with registration status
  // Shared with KnOwly Settings: src/core/shortcuts.js
  const SHORTCUTS = window.KNOWLY_SHORTCUTS || [];

  const pop = $('quickPopover');
  const keysPop = $('shortcutsPopover');
  const quickBtn = $('quickButton');
  let state = null;

  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ui = () => window.mainWindowUI;
  const resize = () => setTimeout(() => ui() && ui().resizeWindowToContent(), 30);
  const interactive = () => !ui() || ui().isInteractive;

  // ───────── popover open/close ─────────
  function openQuick(tab) {
    if (keysPop) keysPop.classList.remove('is-open');
    if (tab) selectTab(tab);
    refresh();
    pop.classList.add('is-open');
    resize();
  }
  function closeQuick() {
    pop.classList.remove('is-open');
    setTimeout(resize, 130);
  }
  function toggleQuick(tab) {
    if (pop.classList.contains('is-open') && !tab) closeQuick();
    else openQuick(tab);
  }
  function selectTab(name) {
    document.querySelectorAll('.qs-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.qs-page').forEach((p) => p.classList.toggle('active', p.dataset.page === name));
    resize();
  }

  quickBtn.addEventListener('click', (e) => { if (!interactive()) return; e.stopPropagation(); toggleQuick(); });
  $('aiChip').addEventListener('click', (e) => { if (!interactive()) return; e.stopPropagation(); openQuick('ai'); });
  $('speechChip').addEventListener('click', (e) => { if (!interactive()) return; e.stopPropagation(); openQuick('listen'); loadApps(); });
  document.querySelectorAll('.qs-tab').forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (pop.classList.contains('is-open') && !pop.contains(e.target) && !quickBtn.contains(e.target)) closeQuick();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeQuick(); });
  if (api.onOpenQuickSettings) api.onOpenQuickSettings(() => openQuick());

  // ───────── render ─────────
  function setDot(el, st) {
    el.className = 'dot' + (st && st !== 'idle' ? ' ' + st : '');
  }
  function shortModel(m) {
    const name = String(m || '').split('/').pop();
    return name.length > 20 ? name.slice(0, 19) + '…' : name;
  }
  function seg(id, value) {
    $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(value)));
  }

  function render(s) {
    if (!s) return;
    state = s;
    // Chips on the bar
    setDot($('aiChipDot'), s.aiStatus.state);
    $('aiChipText').textContent = shortModel(s.model) || 'ШІ';
    $('aiChip').title = `${s.providers[s.provider]} · ${s.model}\nСтан: ${s.aiStatus.text}${s.aiStatus.detail ? ' — ' + s.aiStatus.detail : ''}\nКлік — швидкі налаштування`;
    const sp = s.speech;
    const speechState = sp.recording ? 'rec' : sp.available ? 'ok' : 'error';
    const speechText = sp.recording ? 'Слухаю' : sp.available ? 'Готово' : 'Недоступно';
    setDot($('speechChipDot'), speechState);
    $('speechChipText').textContent = sp.provider === 'azure' ? 'Azure' : `Whisper · ${sp.whisperModel}`;
    const listenText = { mic: 'Лише мікрофон', system: 'Лише системний звук', both: 'Мікрофон + системний звук' }[sp.listenMode] || '';
    const appText = sp.audioApp && sp.listenMode !== 'mic' ? ` (програма: ${sp.audioApp})` : '';
    $('speechChip').title = `Розпізнавання: ${speechText}\nСлухаю: ${listenText}${appText}`;

    // AI tab
    const prov = $('qsProvider');
    if (prov.options.length !== Object.keys(s.providers).length) {
      prov.innerHTML = Object.entries(s.providers).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    }
    prov.value = s.provider;
    $('qsPresetRow').style.display = s.provider === 'openai' ? '' : 'none';
    const preset = $('qsPreset');
    if (preset.options.length !== s.openaiPresets.length + 1) {
      preset.innerHTML = s.openaiPresets.map((n) => `<option>${n}</option>`).join('') + '<option value="__custom">Інший сервер (OPENAI_BASE_URL)</option>';
    }
    preset.value = s.openaiPreset || '__custom';
    $('qsModel').innerHTML = s.models.map((m) => `<option value="${esc(m)}">${esc(m)}${m === s.model ? '' : ''}</option>`).join('');
    $('qsModel').value = s.model;
    $('qsFavNote').textContent = s.hasFavorites ? 'Показано обрані ★ моделі. Додати інші — KnOwly Settings → Моделі ШІ.' : 'Позначте ★ улюблені моделі в KnOwly Settings → Моделі ШІ, і тут будуть лише вони.';
    $('qsKeyRow').style.display = s.keyNeeded ? '' : 'none';
    $('qsKeyLabel').textContent = 'API-ключ';
    $('qsKey').placeholder = s.hasKey ? `збережено в ${s.keyEnv} — вставте новий, щоб замінити` : `вставте ключ (${s.keyEnv})`;
    setDot($('qsAiDot'), s.aiStatus.state);
    $('qsAiText').textContent = s.aiStatus.text;
    const detail = $('qsAiDetail');
    detail.textContent = s.aiStatus.detail || (s.aiStatus.state === 'error' && !s.hasKey ? 'Додайте ключ для цього провайдера.' : '');
    detail.className = 'qs-detail' + (s.aiStatus.state === 'ok' ? ' ok' : s.aiStatus.state === 'error' ? ' error' : '');
    $('qsTest').disabled = s.aiStatus.state === 'busy';

    // Listening tab
    setDot($('qsSpeechDot'), speechState);
    $('qsSpeechText').textContent = speechText;
    $('qsSpeechProvider').value = sp.provider;
    $('qsWhisperModel').value = sp.whisperModel;
    if ($('qsWhisperModel').value !== sp.whisperModel) {
      $('qsWhisperModel').insertAdjacentHTML('afterbegin', `<option value="${sp.whisperModel}">${sp.whisperModel}</option>`);
      $('qsWhisperModel').value = sp.whisperModel;
    }
    $('qsWhisperModel').disabled = sp.provider !== 'whisper';
    seg('qsListenMode', sp.listenMode);
    $('qsAppRow').style.display = sp.appAudioSupported && sp.listenMode !== 'mic' ? '' : 'none';
    const appSel = $('qsAudioApp');
    if (sp.audioApp && ![...appSel.options].some((o) => o.value === sp.audioApp)) {
      appSel.insertAdjacentHTML('beforeend', `<option value="${esc(sp.audioApp)}">${esc(sp.audioApp)}</option>`);
    }
    if (document.activeElement !== appSel) appSel.value = sp.audioApp || '';
    seg('qsTarget', sp.responseTarget);

    // Requests tab
    seg('qsVoiceMode', s.voice.sendMode);
    seg('qsShotMode', s.screenshot.sendMode);
    if (!pauseDragging) {
      $('qsPause').value = s.voice.pauseMs;
      $('qsPauseVal').textContent = (s.voice.pauseMs / 1000).toFixed(1) + ' с';
    }

    // Window tab
    if (!opacityDragging) {
      $('qsOpacity').value = Math.round(s.opacity * 100);
      $('qsOpacityVal').textContent = Math.round(s.opacity * 100) + '%';
    }
    resize();
  }

  function refresh() {
    api.getQuickState().then(render).catch(() => {});
  }
  const set = (patch) => api.setQuickSetting(patch).then(render).catch(() => {});

  // ───────── controls ─────────
  $('qsProvider').addEventListener('change', (e) => set({ provider: e.target.value }));
  $('qsPreset').addEventListener('change', (e) => {
    if (e.target.value !== '__custom') set({ openaiPreset: e.target.value });
  });
  const saveModel = () => {
    const v = $('qsModel').value.trim();
    if (v && state && v !== state.model) set({ model: v });
  };
  $('qsModel').addEventListener('change', saveModel);
  const saveKey = () => {
    const v = $('qsKey').value.trim();
    if (!v) return;
    $('qsKey').value = '';
    set({ apiKey: v });
  };
  $('qsKeySave').addEventListener('click', saveKey);
  $('qsKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
  $('qsTest').addEventListener('click', () => { api.testAiConnection().then(refresh).catch(refresh); });

  $('qsSpeechProvider').addEventListener('change', (e) => set({ speechProvider: e.target.value }));
  $('qsWhisperModel').addEventListener('change', (e) => set({ whisperModel: e.target.value }));
  const segClick = (id, fn) => $(id).querySelectorAll('button').forEach((b) => b.addEventListener('click', () => fn(b.dataset.v)));
  segClick('qsListenMode', (v) => { set({ listenMode: v }); if (v !== 'mic') loadApps(); });

  // Programs with a window to listen to; "" = the whole PC sound
  function loadApps() {
    if (!api.listAudioApps) return;
    const sel = $('qsAudioApp');
    const current = (state && state.speech.audioApp) || '';
    api.listAudioApps().then((apps) => {
      sel.innerHTML = '<option value="">Увесь звук ПК</option>' + apps.map((a) => {
        const title = a.title.length > 34 ? a.title.slice(0, 33) + '…' : a.title;
        return `<option value="${esc(a.name)}" title="${esc(a.title)}">${esc(a.name)} — ${esc(title)}</option>`;
      }).join('');
      if (current && !apps.some((a) => a.name === current)) {
        sel.insertAdjacentHTML('beforeend', `<option value="${esc(current)}">${esc(current)} (не запущено)</option>`);
      }
      sel.value = current;
      resize();
    }).catch(() => {});
  }
  $('qsAudioApp').addEventListener('change', (e) => set({ audioApp: e.target.value }));
  $('qsAppRefresh').addEventListener('click', loadApps);
  document.querySelector('.qs-tab[data-tab="listen"]').addEventListener('click', loadApps);
  segClick('qsTarget', (v) => set({ responseTarget: v }));
  segClick('qsVoiceMode', (v) => set({ voiceSendMode: v }));
  segClick('qsShotMode', (v) => set({ screenshotSendMode: v }));

  let pauseDragging = false;
  $('qsPause').addEventListener('input', (e) => {
    pauseDragging = true;
    $('qsPauseVal').textContent = (e.target.value / 1000).toFixed(1) + ' с';
  });
  $('qsPause').addEventListener('change', (e) => { pauseDragging = false; set({ voicePauseMs: Number(e.target.value) }); });

  let opacityDragging = false;
  $('qsOpacity').addEventListener('input', (e) => {
    opacityDragging = true;
    $('qsOpacityVal').textContent = e.target.value + '%';
    if (window.knowlyGlass) window.knowlyGlass.applyOpacity(e.target.value / 100);
  });
  $('qsOpacity').addEventListener('change', (e) => { opacityDragging = false; set({ opacity: Number(e.target.value) / 100 }); });

  // ───────── shortcuts list (ℹ) ─────────
  function renderShortcuts(status) {
    const body = $('shortcutsBody');
    if (!body) return;
    let taken = 0;
    body.innerHTML = SHORTCUTS.map(([acc, keys, title]) => {
      const ok = status[acc] !== false;
      if (!ok) taken++;
      const kbd = keys.split(' / ').map((k) => `<span class="kbd${ok ? '' : ' taken'}">${k}</span>`).join(' / ');
      return `<tr><td style="width:44%">${kbd}</td><td>${title}${ok ? '' : ' <span style="color:var(--err)">— зайнято</span>'}</td></tr>`;
    }).join('');
    $('shortcutsNote').style.visibility = taken ? 'visible' : 'hidden';
  }
  const infoBtn = $('infoButton');
  if (infoBtn) {
    infoBtn.addEventListener('mouseenter', () => api.getHotkeys().then(renderShortcuts).catch(() => {}));
    infoBtn.addEventListener('click', () => { closeQuick(); api.getHotkeys().then(renderShortcuts).catch(() => {}); });
  }
  renderShortcuts({});

  // ───────── live updates ─────────
  if (api.onQuickStateChanged) api.onQuickStateChanged((_e, s) => render(s));
  const bump = () => setTimeout(refresh, 150);
  if (api.onRecordingStarted) api.onRecordingStarted(bump);
  if (api.onRecordingStopped) api.onRecordingStopped(bump);
  if (api.onSpeechAvailability) api.onSpeechAvailability(bump);

  // Toasts on the bar: short inline text, the bar window is too small for a floating toast
  let toastTimer = null;
  if (api.onToast) {
    api.onToast((_e, data) => {
      const el = $('barToast');
      if (!el || !data || !data.text) return;
      el.textContent = data.text;
      el.classList.add('show');
      resize();
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { el.classList.remove('show'); resize(); }, 2200);
    });
  }

  refresh();
  setInterval(refresh, 15000);
})();
