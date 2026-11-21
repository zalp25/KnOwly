/**
 * Interface language (KnOwly Settings → Вигляд → Мова інтерфейсу): uk | en | ru.
 *
 * Ukrainian is the source language: the code and pages keep their Ukrainian
 * text, and a translation is looked up by that text (src/i18n/dict-*.js,
 * entries 'укр': ['English', 'Русский']). Entries with {0}, {1}… are
 * patterns for strings built at runtime («Незбережених змін: {0}»).
 *
 * - Pages: src/ui/i18n-dom.js translates the DOM (also text set later).
 * - Main process: t('Сховати «{0}»', title) for native menus and dialogs.
 * Works both as a CommonJS module and as a plain <script> (window.KnowlyI18n).
 */
(function (root) {
  const LANGS = { uk: 'Українська', en: 'English', ru: 'Русский' };
  const INDEX = { en: 0, ru: 1 };
  const CYR = /[А-ЯІЇЄҐа-яіїєґ]/;
  const exact = new Map(); // normalized Ukrainian → [en, ru]
  const patterns = []; // { re, order, tr, literal }
  let lang = 'uk';

  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  // New users get English; Ukrainian stays the source text of the code
  const DEFAULT_LANG = 'en';
  const normalizeLang = (l) => (LANGS[l] ? l : DEFAULT_LANG);

  function register(entries) {
    for (const [uk, tr] of Object.entries(entries || {})) {
      const key = norm(uk);
      if (!/\{\d+\}/.test(key)) { exact.set(key, tr); continue; }
      const order = [];
      let literal = 0;
      const src = key.split(/(\{\d+\})/).map((part) => {
        const m = /^\{(\d+)\}$/.exec(part);
        if (m) { order.push(m[1]); return '([\\s\\S]*?)'; }
        literal += part.length;
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      patterns.push({ re: new RegExp(`^${src}$`), order, tr, literal });
    }
    // The most specific pattern wins
    patterns.sort((a, b) => b.literal - a.literal);
  }

  /** Translation of a Ukrainian interface string (whitespace around it kept). */
  function translate(text, to = lang) {
    if (to === 'uk' || text === null || text === undefined) return text;
    const i = INDEX[to];
    const s = String(text);
    if (i === undefined || !CYR.test(s)) return text;
    const lead = /^\s*/.exec(s)[0];
    const trail = /\s*$/.exec(s)[0];
    const core = norm(s);
    const hit = exact.get(core);
    if (hit) return lead + hit[i] + trail;
    for (const p of patterns) {
      const m = p.re.exec(core);
      if (!m) continue;
      // Very short patterns ("{0} с") must not swallow whole sentences
      if (p.literal < 4 && m.slice(1).some((v) => CYR.test(v))) continue;
      const values = {};
      p.order.forEach((n, k) => { values[n] = translate(m[k + 1], to); });
      return lead + p.tr[i].replace(/\{(\d+)\}/g, (_, n) => values[n] ?? '') + trail;
    }
    return text;
  }

  /** t('Сховати «{0}»', title): fills the Ukrainian template, then translates it. */
  function t(template, ...args) {
    const filled = String(template).replace(/\{(\d+)\}/g, (_, n) => (args[n] ?? ''));
    return translate(filled);
  }

  function setLanguage(l) { lang = normalizeLang(l); return lang; }
  function getLanguage() { return lang; }

  const api = { LANGS, DEFAULT_LANG, register, translate, t, setLanguage, getLanguage, normalizeLang };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KnowlyI18n = api;
})(typeof window !== 'undefined' ? window : null);
