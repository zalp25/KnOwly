/**
 * AI answer text -> safe HTML with formulas (chat and answer window).
 *
 *   KnowlyMath.renderMarkdown(text) -> HTML string
 *
 * Order matters:
 *   1. formulas ($$…$$, \[…\], $…$, \(…\)) are swapped for placeholders, so
 *      markdown never sees their `_` and `*` (it used to turn S_{зал} into
 *      italics and leave the $$ … $$ broken);
 *   2. markdown.js renders the rest, KnowlySafeHtml sanitizes it;
 *   3. placeholders become KaTeX output (bundled, works offline). KaTeX
 *      escapes its input and runs with trust: false, so a formula cannot
 *      inject links or scripts.
 *
 * Needs: markdown.js, safe-html.js and (optionally) katex.min.js loaded
 * before this file. Without KaTeX a simple text fallback is used.
 */
(function (global) {
  const TOKEN = 'KNOWLYMATH';

  // ── 1. Protect formulas ─────────────────────────────────────────────────
  const PATTERNS = [
    { re: /\$\$([\s\S]+?)\$\$/g, display: true },
    { re: /\\\[([\s\S]+?)\\\]/g, display: true },
    { re: /\\\(([\s\S]+?)\\\)/g, display: false },
    // $…$: no space just inside the dollars and no digit right after the
    // closing one, so "costs $5 and $10" stays plain text.
    { re: /\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, display: false }
  ];

  function protect(text) {
    const formulas = [];
    let out = text;
    PATTERNS.forEach(({ re, display }) => {
      out = out.replace(re, (_m, tex) => {
        formulas.push({ tex: tex.trim(), display });
        return `${TOKEN}${formulas.length - 1}X`;
      });
    });
    return { text: out, formulas };
  }

  // markdown.js (Gruber) needs a blank line before a list; models rarely
  // write one ("Висновок:\n- пункт"), and the list ended up as one paragraph.
  function separateLists(text) {
    const isItem = (line) => /^\s*([-*+]|\d+[.)])\s+/.test(line);
    const lines = text.split('\n');
    const out = [];
    lines.forEach((line, i) => {
      const prev = i > 0 ? lines[i - 1] : '';
      if (isItem(line) && prev.trim() && !isItem(prev)) out.push('');
      out.push(line);
    });
    return out.join('\n');
  }

  // ── 3. Render formulas ──────────────────────────────────────────────────
  function escapeHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** Plain-text approximation when KaTeX is not available. */
  function fallbackTex(tex) {
    let s = escapeHtml(tex);
    const sym = {
      '\\cdot': '·', '\\times': '×', '\\pm': '±', '\\le': '≤', '\\leq': '≤', '\\ge': '≥', '\\geq': '≥',
      '\\neq': '≠', '\\to': '→', '\\infty': '∞', '\\in': '∈', '\\sum': '∑', '\\prod': '∏', '\\int': '∫',
      '\\sqrt': '√', '\\approx': '≈', '\\alpha': 'α', '\\beta': 'β', '\\gamma': 'γ', '\\delta': 'δ',
      '\\lambda': 'λ', '\\mu': 'μ', '\\pi': 'π', '\\sigma': 'σ', '\\theta': 'θ', '\\omega': 'ω',
      '\\Delta': 'Δ', '\\Sigma': 'Σ', '\\quad': '  ', '\\qquad': '    ', '\\,': ' '
    };
    s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
    s = s.replace(/\\[a-zA-Z]+|\\[,;:!]/g, (m) => (sym[m] !== undefined ? sym[m] : ''));
    s = s.replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>').replace(/\^([A-Za-z0-9])/g, '<sup>$1</sup>');
    s = s.replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>').replace(/_([A-Za-z0-9])/g, '<sub>$1</sub>');
    return s.replace(/[{}]/g, '');
  }

  function renderTex({ tex, display }) {
    if (global.katex && typeof global.katex.renderToString === 'function') {
      try {
        return global.katex.renderToString(tex, {
          displayMode: display,
          throwOnError: false, // bad TeX shows in red instead of breaking the answer
          trust: false,
          strict: 'ignore',
          output: 'html'
        });
      } catch (_) { /* fall through */ }
    }
    const html = fallbackTex(tex);
    return display ? `<div class="math math-display">${html}</div>` : `<span class="math">${html}</span>`;
  }

  function restore(html, formulas) {
    return html.replace(new RegExp(`${TOKEN}(\\d+)X`, 'g'), (m, i) => (formulas[i] ? renderTex(formulas[i]) : m));
  }

  function renderMarkdown(text) {
    const safe = global.KnowlySafeHtml;
    if (!text) return '';
    const { text: body, formulas } = protect(String(text));
    let html;
    try {
      html = typeof markdown !== 'undefined' && markdown.toHTML
        ? safe.sanitize(markdown.toHTML(separateLists(body)))
        : safe.escape(body).replace(/\n/g, '<br>');
    } catch (error) {
      console.error('Markdown parsing failed:', error);
      html = safe.escape(body).replace(/\n/g, '<br>');
    }
    return restore(html, formulas);
  }

  global.KnowlyMath = { renderMarkdown };
})(window);
