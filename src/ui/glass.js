// Shared by every overlay window: look (tokens on <html>), surface opacity
// (UI_OPACITY) and short toasts. Needs core/appearance.js loaded first.
(function () {
  const api = window.electronAPI;
  const root = document.documentElement;
  const Look = window.KnowlyAppearance;

  function applyOpacity(value) {
    const v = Number(value);
    if (Number.isFinite(v)) root.style.setProperty('--glass-alpha', String(Math.min(1, Math.max(0.2, v))));
  }

  // KnOwly Settings → Вигляд. `look` = normalizeAppearance() + nativeActive
  // (main applied a Windows backdrop to the windows that support it). Pages
  // that can carry a backdrop (chat, answer) are marked data-material-host.
  let lastLook = null;
  function applyAppearance(look) {
    if (!look || !Look) return;
    lastLook = look;
    const native = !!look.nativeActive && root.hasAttribute('data-material-host');
    const before = root.dataset.density;
    Look.applyToRoot(look, root, { nativeMaterial: native });
    if (typeof scheduleIdle === 'function') scheduleIdle();
    if (before && before !== root.dataset.density) window.dispatchEvent(new Event('knowly-look-changed'));
  }
  // «Як у системі»: follow Windows switching between light and dark
  try {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (lastLook && lastLook.theme === 'system') applyAppearance(lastLook);
    });
  } catch (_) { /* old engine */ }

  // Idle fade: the window fades to look.idleOpacity a moment after the cursor
  // leaves it, and comes back at once when it returns. Never while a popover
  // or menu is open or while typing in it.
  let idleTimer = null;
  let idleState = 1;
  let hovered = true;
  function setOpacity(v) {
    if (v === idleState || !api || !api.setWindowOpacity) return;
    // («Менше анімацій» is honoured in main: the fade is short either way)
    idleState = v;
    api.setWindowOpacity(v);
  }
  function busy() {
    const a = document.activeElement;
    return !!document.querySelector('.is-open, .kselect-menu.is-open') || (document.hasFocus() && a && /^(INPUT|TEXTAREA)$/.test(a.tagName));
  }
  function scheduleIdle() {
    clearTimeout(idleTimer);
    if (!lastLook || !lastLook.idleFade) { setOpacity(1); return; }
    if (hovered) { setOpacity(1); return; }
    idleTimer = setTimeout(() => {
      if (hovered || !lastLook || !lastLook.idleFade) return;
      if (busy()) { scheduleIdle(); return; }
      setOpacity(lastLook.idleOpacity || 0.35);
    }, 900);
  }
  document.documentElement.addEventListener('mouseenter', () => { hovered = true; scheduleIdle(); });
  document.documentElement.addEventListener('mouseleave', () => { hovered = false; scheduleIdle(); });
  window.addEventListener('focus', () => { hovered = true; scheduleIdle(); });

  let toastEl = null;
  let toastTimer = null;
  function toast(text, ms = 2200) {
    if (!text) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'knowly-toast';
      // A page may give toasts a place of their own (chat: under the input)
      (document.getElementById('toastHost') || document.body).appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  window.knowlyGlass = { applyOpacity, applyAppearance, toast };
  if (Look) applyAppearance(Look.normalizeAppearance({})); // defaults until main answers
  if (!api) return;

  if (api.getQuickState) {
    api.getQuickState().then((s) => { if (s) { applyOpacity(s.opacity); applyAppearance(s.appearance); } }).catch(() => {});
  }
  if (api.onAppearanceChanged) api.onAppearanceChanged((_e, data) => applyOpacity(data && data.opacity));
  if (api.onQuickStateChanged) api.onQuickStateChanged((_e, s) => { if (s) { applyOpacity(s.opacity); applyAppearance(s.appearance); } });
  // The overlay bar shows toasts inline (quick-settings.js); other windows float them.
  if (api.onToast && !document.getElementById('barToast')) api.onToast((_e, data) => toast(data && data.text));
})();
