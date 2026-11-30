// Quick settings (sliders button), status chips and the shortcuts list (ℹ) on the overlay bar.
(function () {
  const api = window.electronAPI;
  if (!api || !api.getQuickState) return;
  const $ = (id) => document.getElementById(id);

  // Shortcut list (ℹ) comes from the main process: the user's combinations + status.
  // Provider logos (src/core/provider-icons.js) in the chips
  function setChipLogo(id, iconId) {
    const holder = $(id);
    const icons = window.KnowlyProviderIcons;
    if (!holder || !icons) return;
    const key = icons.resolve(iconId) || '';
    if (holder.dataset.icon === key) return;
    holder.dataset.icon = key;
    holder.textContent = '';
    const node = key ? icons.element(key, '../assets/providers/') : null;
    if (node) holder.appendChild(node);
    holder.hidden = !node;
  }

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
  // A click in another program never reaches this page, but the bar window
  // loses focus: close the popovers then, so they do not hang around.
  window.addEventListener('blur', () => {
    if (window.__knowlyCapture) return; // dev screenshots run without focus
    if (pop.classList.contains('is-open')) closeQuick();
    if (keysPop && keysPop.classList.contains('is-open') && ui() && ui().hideShortcutsPopover) ui().hideShortcutsPopover();
  });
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
    setChipLogo('aiChipLogo', s.provider === 'openai' ? (s.openaiPreset || 'openai') : s.provider);
    // Spending limit (main spending.js): orange from 80%, red over the limit; warn only
    const limit = s.usageLimit || { level: 'off' };
    $('aiChip').classList.toggle('limit-warn', limit.level === 'warn');
    $('aiChip').classList.toggle('limit-over', limit.level === 'over');
    const used = (p) => (p && p.limit ? Math.round((p.spent / p.limit) * 100) : 0);
    const limitLine = limit.level === 'warn' || limit.level === 'over'
      ? `\nЛіміт витрат: використано ${Math.max(used(limit.day), used(limit.month))}%` : '';
    $('aiChip').title = `${s.providers[s.provider]} · ${s.model}\nСтан: ${s.aiStatus.text}${s.aiStatus.detail ? ' — ' + s.aiStatus.detail : ''}${limitLine}\nКлік — швидкі налаштування`;
    // The provider will not work (no key, key rejected, offline): red chip
    $('aiChip').classList.toggle('problem', !!s.aiStatus.problem);
    const sp = s.speech;
    setChipLogo('speechChipLogo', sp.provider);
    const speechState = sp.recording ? 'rec' : sp.available ? 'ok' : 'error';
    const speechText = sp.recording ? 'Слухаю' : sp.available ? 'Готово' : 'Недоступно';
    setDot($('speechChipDot'), speechState);
    const whisperShown = sp.whisperModelInUse || (sp.whisperModel === 'auto' ? 'авто' : sp.whisperModel);
    const engine = (sp.providers || []).find((p) => p.id === sp.provider);
    $('speechChipText').textContent = sp.provider === 'whisper' ? `Whisper · ${whisperShown}` : (engine ? engine.label : sp.provider);
    const listenText = { mic: 'Лише мікрофон', system: 'Лише системний звук', both: 'Мікрофон + системний звук' }[sp.listenMode] || '';
    const appText = sp.audioApp && sp.listenMode !== 'mic' ? ` (програма: ${sp.audioApp})` : '';
    $('speechChip').title = `Розпізнавання: ${speechText}${sp.problem ? '\n' + sp.problem : ''}\nСлухаю: ${listenText}${appText}`;
    $('speechChip').classList.toggle('problem', !!sp.problem);

    // AI tab
    const prov = $('qsProvider');
    if (prov.options.length !== Object.keys(s.providers).length) {
      prov.innerHTML = Object.entries(s.providers).map(([k, v]) => `<option value="${k}" data-icon="${k}">${v}</option>`).join('');
    }
    prov.value = s.provider;
    $('qsPresetRow').style.display = s.provider === 'openai' ? '' : 'none';
    const preset = $('qsPreset');
    if (preset.options.length !== s.openaiPresets.length + 1) {
      preset.innerHTML = s.openaiPresets.map((n) => `<option data-icon="${esc(n)}">${n}</option>`).join('') + '<option value="__custom">Інший сервер (OPENAI_BASE_URL)</option>';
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

    seg('qsEffort', s.aiEffort || 'auto');

    // Listening tab
    setDot($('qsSpeechDot'), speechState);
    $('qsSpeechText').textContent = speechText;
    const select = $('qsSpeechProvider');
    const signature = JSON.stringify(sp.providers || []);
    if (sp.providers && select.dataset.sig !== signature) {
      select.dataset.sig = signature;
      select.textContent = '';
      sp.providers.forEach((p) => {
        const option = document.createElement('option');
        option.value = p.id;
        option.dataset.icon = p.id;
        option.textContent = p.ready ? p.label : `${p.label} · немає ключа`;
        select.appendChild(option);
      });
    }
    select.value = sp.provider;
    $('qsWhisperModel').value = sp.whisperModel;
    if ($('qsWhisperModel').value !== sp.whisperModel) {
      $('qsWhisperModel').insertAdjacentHTML('afterbegin', `<option value="${esc(sp.whisperModel)}">${esc(sp.whisperModel)}</option>`);
      $('qsWhisperModel').value = sp.whisperModel;
    }
    $('qsWhisperRow').style.display = sp.provider === 'whisper' ? '' : 'none';
    // Cloud recognizer: its own models (from the provider's API when it has a list)
    const cloudRow = $('qsCloudModelRow');
    if (cloudRow) {
      const cloud = sp.cloud;
      cloudRow.style.display = cloud && sp.provider !== 'whisper' ? '' : 'none';
      if (cloud) {
        const sel = $('qsCloudModel');
        const sig = cloud.models.map((m) => m.id).join('|');
        if (sel.dataset.sig !== sig) {
          sel.dataset.sig = sig;
          sel.innerHTML = cloud.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
        }
        if (document.activeElement !== sel) sel.value = cloud.current;
      }
      showCloudModelNote(cloud && sp.provider !== 'whisper');
    }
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
    seg('qsShotVoice', s.screenshot.withVoice ? 'on' : 'off');
    // Window tab
    seg('qsGhost', s.ghostMode === false ? 'off' : 'on');
    if (!pauseDragging) {
      $('qsPause').value = s.voice.pauseMs;
      $('qsPauseVal').textContent = (s.voice.pauseMs / 1000).toFixed(1) + ' с';
    }

    // Window tab: hidden bar buttons come back from here (the quick settings button is never hidden)
    renderHiddenButtons(s.barLayout);
    if (s.hotkeys) lastHotkeys = s.hotkeys;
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
  // Full description of the chosen cloud model (the list cuts it off)
  function showCloudModelNote(visible) {
    const note = $('qsCloudModelNote');
    if (!note) return;
    const opt = $('qsCloudModel').selectedOptions[0];
    note.textContent = visible && opt ? opt.textContent : '';
    note.style.display = note.textContent ? '' : 'none';
  }
  if ($('qsCloudModel')) $('qsCloudModel').addEventListener('change', () => showCloudModelNote(true));
  $('qsWhisperModel').addEventListener('change', (e) => set({ whisperModel: e.target.value }));
  if ($('qsCloudModel')) $('qsCloudModel').addEventListener('change', (e) => set({ sttModel: e.target.value }));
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
  segClick('qsEffort', (v) => set({ aiEffort: v }));
  segClick('qsVoiceMode', (v) => set({ voiceSendMode: v }));
  segClick('qsShotMode', (v) => set({ screenshotSendMode: v }));
  segClick('qsShotVoice', (v) => set({ shotsWithVoice: v === 'on' }));
  segClick('qsGhost', (v) => set({ ghostMode: v === 'on' }));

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

  function renderHiddenButtons(layout) {
    const host = $('qsHiddenButtons');
    if (!host || !layout || !window.KnowlyBar) return;
    const hidden = layout.hidden || [];
    $('qsHiddenRow').style.display = hidden.length ? '' : 'none';
    host.innerHTML = hidden.map((id) => {
      const item = window.KnowlyBar.byId(id);
      return item ? `<button class="qs-chip" data-show="${esc(id)}" title="Повернути на панель"><i class="fas ${esc(item.icon)}"></i> ${esc(item.title)} <i class="fas fa-plus"></i></button>` : '';
    }).join('');
  }
  const hiddenHost = $('qsHiddenButtons');
  if (hiddenHost) {
    hiddenHost.addEventListener('click', (e) => {
      const b = e.target.closest('[data-show]');
      if (b) set({ bar: { show: b.dataset.show } });
    });
  }
  const barEdit = $('qsBarEdit');
  if (barEdit) barEdit.addEventListener('click', () => api.barAction && api.barAction('bar'));
  const barReset = $('qsBarReset');
  if (barReset) barReset.addEventListener('click', () => set({ bar: { reset: true } }));
  // The bar remembers where it was dragged; this puts it back at the top centre
  const barHome = $('qsBarHome');
  if (barHome) barHome.addEventListener('click', () => api.resetBarPosition && api.resetBarPosition());

  // ───────── shortcuts list (ℹ) ─────────
  let lastHotkeys = [];
  function renderShortcuts(list) {
    const body = $('shortcutsBody');
    if (!body) return;
    if (Array.isArray(list)) lastHotkeys = list;
    let taken = 0;
    body.innerHTML = lastHotkeys.filter((h) => h.accelerator).map((h) => {
      if (!h.ok) taken++;
      const kbd = `<span class="kbd${h.ok ? '' : ' taken'}">${esc(h.label)}</span>`;
      return `<tr><td style="width:44%">${kbd}</td><td>${esc(h.title)}${h.ok ? '' : ' <span style="color:var(--err)">— зайнято</span>'}</td></tr>`;
    }).join('');
    $('shortcutsNote').style.visibility = taken ? 'visible' : 'hidden';
  }
  const infoBtn = $('infoButton');
  if (infoBtn) {
    infoBtn.addEventListener('mouseenter', () => api.getHotkeys().then(renderShortcuts).catch(() => {}));
    infoBtn.addEventListener('click', () => { closeQuick(); api.getHotkeys().then(renderShortcuts).catch(() => {}); });
  }
  renderShortcuts([]);

  // ───────── live updates ─────────
  if (api.onQuickStateChanged) api.onQuickStateChanged((_e, s) => render(s));
  const bump = () => setTimeout(refresh, 150);
  if (api.onRecordingStarted) api.onRecordingStarted(bump);
  if (api.onRecordingStopped) api.onRecordingStopped(bump);
  if (api.onSpeechAvailability) api.onSpeechAvailability(bump);

  // Toasts on the bar: short inline text, the bar window is too small for a floating toast
  let toastTimer = null;
  function barToast(text, { ms = 2200, error = false, tip = '', page = null } = {}) {
    const el = $('barToast');
    if (!el || !text) return;
    el.textContent = text;
    el.classList.toggle('error', !!error);
    // Long errors are cut on the bar; the tooltip shows the whole text.
    if (error) el.setAttribute('data-tip', (tip || text) + (page ? '\nКлік — відкрити налаштування' : '')); else el.removeAttribute('data-tip');
    // An error that a settings page fixes: a click on the toast opens it
    if (page) el.dataset.page = page; else delete el.dataset.page;
    el.classList.toggle('has-action', !!page);
    el.classList.add('show');
    resize();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.remove('show', 'error'); resize(); }, ms);
  }
  window.knowlyBarToast = barToast;
  $('barToast').addEventListener('click', () => {
    const page = $('barToast').dataset.page;
    if (page && interactive() && api.showSettings) api.showSettings(page);
  });
  if (api.onToast) api.onToast((_e, data) => barToast(data && data.text));

  refresh();
  setInterval(refresh, 15000);
})();
