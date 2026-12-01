// Start-up window (windows/splash.html): theme from ?theme=, progress set by
// src/main/splash.js through window.setProgress(0..1). No preload, no IPC.
(function () {
  const params = new URLSearchParams(location.search);
  document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
  // the user's accent (KnOwly Settings → Вигляд), a #rrggbb from main
  const accent = params.get('accent') || '';
  if (/^#[0-9a-f]{6}$/i.test(accent)) document.documentElement.style.setProperty('--accent', accent);
  // «запускається…» in the interface language (translated by main)
  const label = params.get('label');
  const small = document.querySelector('.title small');
  if (label && small) small.textContent = label;
  window.setProgress = (value) => {
    const p = Math.max(0.08, Math.min(1, Number(value) || 0));
    document.documentElement.style.setProperty('--p', String(p));
  };
})();
