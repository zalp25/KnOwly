// Overlay bar layout: order and visibility of the buttons (knowly-settings.json →
// barLayout, edited in KnOwly Settings → Панель or with a right click on the bar),
// plus the buttons that exist only on the bar (chat, notes, settings).
(function () {
  const api = window.electronAPI;
  const Bar = window.KnowlyBar;
  const bar = document.querySelector('.command-tab');
  if (!api || !Bar || !bar) return;

  // Buttons that sit next to each other without a separator
  const CLUSTERS = [['aiChip', 'speechChip'], ['chat', 'notes', 'quick', 'info', 'settings']];
  const sameCluster = (a, b) => CLUSTERS.some((c) => c.includes(a) && c.includes(b));
  const end = bar.querySelector('[data-bar-end]');
  const toast = document.getElementById('barToast');
  let lastKey = '';

  function apply(layout) {
    const norm = Bar.normalize(layout);
    const key = JSON.stringify(norm);
    if (key === lastKey) return;
    lastKey = key;

    bar.querySelectorAll('.command-separator[data-auto]').forEach((s) => s.remove());
    const hidden = new Set(norm.hidden);
    let prevVisible = null;
    norm.order.forEach((id) => {
      const node = bar.querySelector(`[data-bar="${id}"]`);
      if (!node) return;
      node.classList.toggle('bar-hidden', hidden.has(id));
      if (!hidden.has(id) && prevVisible && !sameCluster(prevVisible, id)) {
        const sep = document.createElement('div');
        sep.className = 'command-separator';
        sep.dataset.auto = '1';
        bar.insertBefore(sep, toast || end);
      }
      bar.insertBefore(node, toast || end);
      if (!hidden.has(id)) prevVisible = id;
    });
    if (window.mainWindowUI && window.mainWindowUI.resizeWindowToContent) {
      setTimeout(() => window.mainWindowUI.resizeWindowToContent(), 30);
    }
  }

  // Tooltips follow the user's shortcuts
  function applyHotkeys(list) {
    if (!Array.isArray(list)) return;
    const keys = Object.fromEntries(list.map((h) => [h.id, h.label]));
    const withKey = (text, id) => (keys[id] ? `${text} (${keys[id]})` : text);
    const set = (id, text) => { const n = document.getElementById(id); if (n) n.title = text; };
    set('screenshotButton', `${withKey('Скріншот', 'screenshot')}${keys.screenshotToChat ? ` · у поле чату: ${keys.screenshotToChat}` : ''}`);
    set('quickButton', withKey('Швидкі налаштування', 'quickSettings'));
    set('chatButton', withKey('Чат', 'chat'));
    set('transcriptsButton', withKey('Історія транскрипцій', 'transcripts'));
    set('notesButton', withKey('Зберегти останню відповідь у конспект', 'saveAnswer'));
    set('settingsButton', withKey('Усі налаштування', 'settings'));
  }

  // Answer style switch (same setting as KnOwly Settings → Відповіді → «Як відповідати»)
  const styleSelect = document.getElementById('answerStyleSelect');
  if (styleSelect) {
    styleSelect.addEventListener('change', () => {
      api.setQuickSetting({ answerStyle: styleSelect.value }).catch(() => {});
    });
  }

  // "!" next to the status dot while ghost mode is off (KnOwly shows in screen shares)
  const ghostBadge = document.getElementById('ghostOffBadge');
  if (ghostBadge) ghostBadge.addEventListener('click', () => { if (interactive()) api.barAction('ghostOn'); });
  function renderGhost(on) {
    if (!ghostBadge || typeof on !== 'boolean' || ghostBadge.hidden === on) return;
    ghostBadge.hidden = on;
    if (window.mainWindowUI && window.mainWindowUI.resizeWindowToContent) {
      setTimeout(() => window.mainWindowUI.resizeWindowToContent(), 30);
    }
  }

  // ↓ next to the status dot: a KnOwly update (main updates.js)
  const updateBadge = document.getElementById('updateBadge');
  if (updateBadge) updateBadge.addEventListener('click', () => { if (interactive()) api.barAction('update'); });
  function renderUpdate(u) {
    if (!updateBadge) return;
    const show = !!(u && u.state && u.state !== 'none');
    const text = !show ? '' : u.state === 'downloading' ? `${u.percent || 0}%` : u.state === 'ready' ? 'Оновити' : '';
    const tip = !show ? ''
      : u.state === 'available' ? `Доступна нова версія KnOwly ${u.version} (у вас ${u.current}).\nКлік — завантажити`
      : u.state === 'downloading' ? `Завантажую KnOwly ${u.version || ''}…`
      : `KnOwly ${u.version} завантажено.\nКлік — перезапустити й оновити (або оновиться під час наступного виходу)`;
    const changed = updateBadge.hidden === show || document.getElementById('updateBadgeText').textContent !== text;
    updateBadge.hidden = !show;
    updateBadge.classList.toggle('ready', !!(u && u.state === 'ready'));
    document.getElementById('updateBadgeText').textContent = text;
    if (tip) updateBadge.setAttribute('data-tip', tip); else updateBadge.removeAttribute('data-tip');
    if (changed && window.mainWindowUI && window.mainWindowUI.resizeWindowToContent) {
      setTimeout(() => window.mainWindowUI.resizeWindowToContent(), 30);
    }
  }

  function render(state) {
    if (!state) return;
    apply(state.barLayout);
    renderGhost(state.ghostMode);
    renderUpdate(state.update);
    applyHotkeys(state.hotkeys);
    if (styleSelect && state.answerStyle && document.activeElement !== styleSelect) {
      styleSelect.value = state.answerStyle;
    }
  }

  const interactive = () => !window.mainWindowUI || window.mainWindowUI.isInteractive;
  [['chatButton', 'chat'], ['transcriptsButton', 'transcripts'], ['notesButton', 'notes'], ['settingsButton', 'settings']].forEach(([id, action]) => {
    const node = document.getElementById(id);
    if (node) node.addEventListener('click', () => { if (interactive()) api.barAction(action); });
  });

  // Right click on any bar button: hide it / bring hidden ones back / open the editor
  bar.addEventListener('contextmenu', (event) => {
    if (!interactive() || !api.barContextMenu) return;
    const item = event.target.closest('[data-bar]');
    if (!item || event.target.closest('select')) return;
    event.preventDefault();
    api.barContextMenu(item.dataset.bar);
  });

  api.getQuickState().then(render).catch(() => {});
  if (api.onQuickStateChanged) api.onQuickStateChanged((_e, s) => render(s));
})();
