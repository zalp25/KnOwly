// Shared by every overlay window: glass opacity (UI_OPACITY) and short toasts.
(function () {
  const api = window.electronAPI;
  const root = document.documentElement;

  function applyOpacity(value) {
    const v = Number(value);
    if (Number.isFinite(v)) root.style.setProperty('--glass-alpha', String(Math.min(1, Math.max(0.2, v))));
  }

  // Accent colour (KnOwly Settings → Вигляд): quick state carries appearance.accentColors
  function applyAppearance(look) {
    if (!look || !Array.isArray(look.accentColors)) return;
    root.style.setProperty('--accent', look.accentColors[0]);
    root.style.setProperty('--accent-2', look.accentColors[1]);
  }

  let toastEl = null;
  let toastTimer = null;
  function toast(text, ms = 2200) {
    if (!text) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'knowly-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  window.knowlyGlass = { applyOpacity, applyAppearance, toast };
  if (!api) return;

  if (api.getQuickState) {
    api.getQuickState().then((s) => { if (s) { applyOpacity(s.opacity); applyAppearance(s.appearance); } }).catch(() => {});
  }
  if (api.onAppearanceChanged) api.onAppearanceChanged((_e, data) => applyOpacity(data && data.opacity));
  if (api.onQuickStateChanged) api.onQuickStateChanged((_e, s) => { if (s) { applyOpacity(s.opacity); applyAppearance(s.appearance); } });
  // The overlay bar shows toasts inline (quick-settings.js); other windows float them.
  if (api.onToast && !document.getElementById('barToast')) api.onToast((_e, data) => toast(data && data.text));
})();
