// Dev aid for the capture tools (KNOWLY_CAPTURE_DUMP=1): returns an expression
// that lists visible interface text still containing Cyrillic after
// translation (content such as chat messages and answers is excluded, as in
// src/ui/i18n-dom.js). Used with webContents.executeJavaScript.
const SKIP = 'script, style, code, pre, textarea, [data-no-i18n], [contenteditable], ' +
  '.message:not(.system) .message-text, .markdown-content, .vp-text, .row .text, .interim-overlay, .kselect-native';

const AUDIT_JS = `(() => {
  const CYR = /[А-ЯІЇЄҐа-яіїєґ]/;
  const SKIP = ${JSON.stringify(SKIP)};
  const out = new Set();
  const visible = (el) => el && el.getClientRects().length > 0 && !el.closest(SKIP);
  const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n;
  while ((n = it.nextNode())) {
    if (n.nodeType === 3) { if (CYR.test(n.nodeValue) && visible(n.parentElement)) out.add(n.nodeValue.replace(/\\s+/g, ' ').trim()); }
    else if (!n.closest(SKIP)) for (const a of ['title', 'placeholder', 'aria-label', 'data-tip']) { const v = n.getAttribute(a); if (v && CYR.test(v)) out.add('[' + a + '] ' + v); }
  }
  return [...out];
})()`;

module.exports = { AUDIT_JS };
