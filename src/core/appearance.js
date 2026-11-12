/**
 * Look of the glass windows (knowly-settings.json → accent, textScale).
 * Opacity stays in .env (UI_OPACITY) for backward compatibility.
 * Works both as a CommonJS module and as a plain <script> (window.KnowlyAppearance).
 */
(function (root) {
  const ACCENTS = {
    violet: { name: 'Фіолетовий', colors: ['#7c8cff', '#b07cff'] },
    blue: { name: 'Синій', colors: ['#4f8cff', '#38bdf8'] },
    teal: { name: 'Бірюзовий', colors: ['#2dd4bf', '#38bdf8'] },
    green: { name: 'Зелений', colors: ['#34d399', '#a3e635'] },
    amber: { name: 'Бурштиновий', colors: ['#f59e0b', '#fb7185'] },
    pink: { name: 'Рожевий', colors: ['#f472b6', '#c084fc'] },
    mono: { name: 'Графіт', colors: ['#cbd5e1', '#94a3b8'] },
  };
  const TEXT_SCALE = { min: 0.8, max: 1.5, def: 1 };

  function normalizeAppearance(prefs) {
    const p = prefs && typeof prefs === 'object' ? prefs : {};
    const accent = ACCENTS[p.accent] ? p.accent : 'violet';
    const n = p.textScale === null || p.textScale === undefined || p.textScale === '' ? NaN : Number(p.textScale);
    const textScale = Number.isFinite(n) ? Math.min(TEXT_SCALE.max, Math.max(TEXT_SCALE.min, n)) : TEXT_SCALE.def;
    return { accent, accentColors: ACCENTS[accent].colors, textScale };
  }

  const api = { ACCENTS, TEXT_SCALE, normalizeAppearance };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KnowlyAppearance = api;
})(typeof window !== 'undefined' ? window : null);
