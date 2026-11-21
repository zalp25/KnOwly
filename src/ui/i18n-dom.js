/*
 * Translates a page's interface into the chosen language (src/core/i18n.js).
 *
 * The HTML and scripts stay Ukrainian; this walks text nodes and a few
 * attributes, remembers each node's Ukrainian original (so switching back
 * and forth is lossless) and keeps watching for text set later by scripts,
 * the main process or IPC messages. Content is never touched: chat
 * messages, AI answers, transcripts, inputs and anything under
 * [data-no-i18n].
 *
 *   KnowlyI18nDom.setLanguage('en')   // retranslates the whole page
 * The first language comes from ?lang= in the page URL (no flash of Ukrainian).
 */
(function () {
  const I18n = window.KnowlyI18n;
  if (!I18n) return;
  const CYR = /[А-ЯІЇЄҐа-яіїєґ]/;
  const ATTRS = ['title', 'placeholder', 'aria-label', 'data-tip', 'alt'];
  const SKIP = 'script, style, code, pre, textarea, [data-no-i18n], [contenteditable], ' +
    '.message:not(.system) .message-text, .markdown-content, .vp-said, .row .text, .interim-overlay, .kselect-native';
  const textOrig = new WeakMap(); // Text → { src, out }
  const attrOrig = new WeakMap(); // Element → { [attr]: { src, out } }

  const skipped = (el) => !el || (el.closest && el.closest(SKIP));

  function doText(node) {
    const value = node.nodeValue;
    const rec = textOrig.get(node);
    const src = rec && value === rec.out ? rec.src : value;
    if (!src || !CYR.test(src) || skipped(node.parentElement)) return;
    const out = I18n.translate(src);
    textOrig.set(node, { src, out });
    if (out !== value) node.nodeValue = out;
  }

  function doAttrs(el) {
    if (!el.getAttribute) return;
    const field = /^(TEXTAREA|INPUT)$/.test(el.tagName) && !el.closest('[data-no-i18n]');
    if (field ? skipped(el.parentElement) : skipped(el)) return;
    let recs = attrOrig.get(el);
    for (const name of ATTRS) {
      const value = el.getAttribute(name);
      if (!value) continue;
      const rec = recs && recs[name];
      const src = rec && value === rec.out ? rec.src : value;
      if (!CYR.test(src)) continue;
      const out = I18n.translate(src);
      if (!recs) { recs = {}; attrOrig.set(el, recs); }
      recs[name] = { src, out };
      if (out !== value) el.setAttribute(name, out);
    }
  }

  function walk(rootNode) {
    if (!rootNode) return;
    if (rootNode.nodeType === 3) { doText(rootNode); return; }
    if (rootNode.nodeType !== 1 && rootNode.nodeType !== 9) return;
    if (rootNode.nodeType === 1) doAttrs(rootNode);
    const it = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n;
    while ((n = it.nextNode())) {
      if (n.nodeType === 3) doText(n);
      else doAttrs(n);
    }
  }

  let lang = 'uk';
  function setLanguage(l) {
    lang = I18n.setLanguage(l);
    document.documentElement.lang = lang;
    walk(document.body || document.documentElement);
  }

  // Text and attributes set later (renders, IPC messages, tooltips)
  const observer = new MutationObserver((records) => {
    if (lang === 'uk') return; // the page is already Ukrainian
    for (const r of records) {
      if (r.type === 'characterData') doText(r.target);
      else if (r.type === 'attributes') doAttrs(r.target);
      else r.addedNodes.forEach((n) => walk(n));
    }
  });

  function start() {
    const fromUrl = new URLSearchParams(location.search).get('lang');
    setLanguage(fromUrl || I18n.getLanguage());
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  window.KnowlyI18nDom = { setLanguage, translate: (s) => I18n.translate(s), walk };
})();
