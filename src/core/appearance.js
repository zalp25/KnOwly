/**
 * Look of KnOwly's windows (knowly-settings.json, KnOwly Settings → Вигляд).
 * Opacity stays in .env (UI_OPACITY) for backward compatibility.
 *
 * Every option ends up as a data-* attribute or a CSS variable on <html>
 * (see applyToRoot), and src/styles/tokens.css turns those into design
 * tokens. Works both as a CommonJS module and as a plain <script>
 * (window.KnowlyAppearance).
 */
(function (root) {
  // One colour per theme: the light variant is darker so it keeps contrast on white.
  // Default: blue. It reads as "native" next to macOS / Windows controls,
  // stays legible over any content behind the overlay, and never collides
  // with the green / amber / red status colours.
  const ACCENTS = {
    blue: { name: 'Синій', dark: '#0a84ff', light: '#007aff' },
    teal: { name: 'Бірюзовий', dark: '#40c8e0', light: '#0e8fa6' },
    green: { name: 'Зелений', dark: '#30d158', light: '#248a3d' },
    orange: { name: 'Помаранчевий', dark: '#ff9f0a', light: '#c25e00' },
    pink: { name: 'Рожевий', dark: '#ff375f', light: '#d30f45' },
    violet: { name: 'Фіолетовий', dark: '#9a7cff', light: '#6e4fd6' },
    graphite: { name: 'Графіт', dark: '#98989d', light: '#6e6e73' },
  };
  // Accent ids used before 0.2.0-alpha.15
  const LEGACY_ACCENTS = { amber: 'orange', mono: 'graphite' };

  const OPTIONS = {
    theme: { values: ['dark', 'light', 'system'], def: 'dark' },
    // solid: KnOwly's own tinted surface (UI_OPACITY), works everywhere.
    // acrylic / mica: Windows 11 22H2+ system backdrop (BrowserWindow backgroundMaterial).
    material: { values: ['solid', 'acrylic', 'mica'], def: 'solid' },
    radius: { values: ['small', 'normal', 'large'], def: 'normal' },
    density: { values: ['compact', 'normal', 'comfortable'], def: 'normal' },
    codeTheme: { values: ['auto', 'dark', 'light'], def: 'auto' },
  };
  const TEXT_SCALE = { min: 0.8, max: 1.5, def: 1 };
  // Fade when the cursor is elsewhere: opacity of an idle window
  const IDLE_OPACITY = { min: 0.1, max: 0.9, def: 0.35 };

  const pick = (name, value) => (OPTIONS[name].values.includes(value) ? value : OPTIONS[name].def);

  function normalizeAppearance(prefs) {
    const p = prefs && typeof prefs === 'object' ? prefs : {};
    const id = LEGACY_ACCENTS[p.accent] || p.accent;
    const accent = ACCENTS[id] ? id : 'blue';
    const n = p.textScale === null || p.textScale === undefined || p.textScale === '' ? NaN : Number(p.textScale);
    const textScale = Number.isFinite(n) ? Math.min(TEXT_SCALE.max, Math.max(TEXT_SCALE.min, n)) : TEXT_SCALE.def;
    return {
      accent,
      accentColors: { dark: ACCENTS[accent].dark, light: ACCENTS[accent].light },
      theme: pick('theme', p.theme),
      material: pick('material', p.material),
      radius: pick('radius', p.radius),
      density: pick('density', p.density),
      codeTheme: pick('codeTheme', p.codeTheme),
      reducedMotion: p.reducedMotion === true,
      idleFade: p.idleFade === true,
      idleOpacity: (() => {
        const v = Number(p.idleOpacity);
        return Number.isFinite(v) && p.idleOpacity !== null && p.idleOpacity !== '' ? Math.min(IDLE_OPACITY.max, Math.max(IDLE_OPACITY.min, v)) : IDLE_OPACITY.def;
      })(),
      textScale,
    };
  }

  /** 'dark' | 'light' for a theme preference; 'system' asks the OS (renderer only). */
  function resolveTheme(theme, win) {
    if (theme === 'light' || theme === 'dark') return theme;
    const w = win || (typeof window !== 'undefined' ? window : null);
    try {
      return w && w.matchMedia && w.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (_) {
      return 'dark';
    }
  }

  /**
   * Writes a normalized look onto <html>: data-theme (resolved), data-material,
   * data-radius, data-density, data-code (resolved), data-motion, and --accent.
   * `nativeMaterial` = whether the window really has a system backdrop.
   */
  function applyToRoot(look, el, { nativeMaterial } = {}) {
    if (!look || !el) return;
    const theme = resolveTheme(look.theme);
    const d = el.dataset;
    d.theme = theme;
    d.themePref = look.theme;
    d.material = look.material;
    d.nativeMaterial = nativeMaterial ? 'on' : 'off';
    d.radius = look.radius;
    d.density = look.density;
    d.code = look.codeTheme === 'auto' ? theme : look.codeTheme;
    d.motion = look.reducedMotion ? 'reduced' : 'full';
    const colors = look.accentColors || ACCENTS.blue;
    el.style.setProperty('--accent', theme === 'light' ? colors.light : colors.dark);
  }

  const api = { ACCENTS, LEGACY_ACCENTS, OPTIONS, TEXT_SCALE, IDLE_OPACITY, normalizeAppearance, resolveTheme, applyToRoot };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KnowlyAppearance = api;
})(typeof window !== 'undefined' ? window : null);
