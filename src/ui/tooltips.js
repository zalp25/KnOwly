// Tooltips of KnOwly's windows. A native `title` tooltip is a separate OS
// window without screen-capture protection, so it showed up in screen shares
// even when KnOwly itself did not. Every `title` is moved to `data-tip`
// (the moment it is set) and the main process draws it in a protected window
// (window.manager.js → showTooltip).
(function () {
  const api = window.electronAPI;
  if (!api || !api.showTooltip) return;

  const DELAY_MS = 450;     // like the native tooltip
  const QUICK_MS = 60;      // moving to a neighbour while a tip is shown
  let current = null;       // element under the cursor that has a tip
  let suppressed = null;    // clicked: no tip until the cursor leaves it
  let timer = null;
  let shown = false;
  let hiddenAt = 0;

  function adopt(el) {
    if (!el.hasAttribute('title')) return;
    el.setAttribute('data-tip', el.getAttribute('title'));
    el.removeAttribute('title');
  }

  function adoptAll(root) {
    if (root.nodeType !== 1) return;
    adopt(root);
    root.querySelectorAll('[title]').forEach(adopt);
  }

  /** Nearest element with a tip; an empty title (a deliberate "no tooltip") stops the search. */
  function tipTarget(node) {
    for (let el = node && node.nodeType === 1 ? node : node && node.parentElement; el; el = el.parentElement) {
      adopt(el);
      if (el.hasAttribute('data-tip')) return el.getAttribute('data-tip') ? el : null;
    }
    return null;
  }

  function show() {
    timer = null;
    if (!current || !current.isConnected || current === suppressed) return;
    const text = current.getAttribute('data-tip');
    if (!text) return hide();
    const r = current.getBoundingClientRect();
    // On the bar the tip goes under the whole bar, not under the (shorter) button
    const bar = current.closest('.command-tab');
    const v = bar ? bar.getBoundingClientRect() : r;
    api.showTooltip(text, { left: r.left, top: v.top, width: r.width, height: v.height });
    shown = true;
  }

  function hide() {
    clearTimeout(timer);
    timer = null;
    if (shown) {
      api.hideTooltip();
      hiddenAt = Date.now();
    }
    shown = false;
  }

  function onOver(event) {
    const target = tipTarget(event.target);
    if (target === current) return;
    const quick = shown || Date.now() - hiddenAt < 300;
    hide();
    current = target;
    if (suppressed && suppressed !== target) suppressed = null;
    if (target && target !== suppressed) timer = setTimeout(show, quick ? QUICK_MS : DELAY_MS);
  }

  function dismiss() {
    if (current) suppressed = current;
    hide();
  }

  function leave() {
    hide();
    current = null;
    suppressed = null;
  }

  function start() {
    adoptAll(document.documentElement);
    new MutationObserver((mutations) => {
      mutations.forEach((m) => {
        if (m.type === 'attributes') {
          if (!m.target.hasAttribute('title')) return; // our own removal
          adopt(m.target);
          // The text changed while the tip is up (e.g. a status chip): redraw.
          if (m.target === current && shown) show();
        } else {
          m.addedNodes.forEach(adoptAll);
        }
      });
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

    document.addEventListener('mouseover', onOver, true);
    document.documentElement.addEventListener('mouseleave', leave);
    ['mousedown', 'wheel', 'keydown', 'contextmenu'].forEach((type) => document.addEventListener(type, dismiss, true));
    window.addEventListener('blur', leave);
    document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
    if (api.onInteractionModeChanged) api.onInteractionModeChanged(() => leave());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
