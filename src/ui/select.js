/*
 * KnowlySelect: a styled dropdown over a native <select> (no libraries).
 *
 * Chromium's customizable <select> (appearance: base-select) arrived in
 * Chromium 135; Electron 29 ships 122, and the native popup is an OS
 * window that ignores the theme. This keeps the <select> in the DOM (hidden)
 * as the source of truth, so existing code that reads .value, sets
 * .value / .innerHTML or listens to 'change' keeps working unchanged.
 *
 *   KnowlySelect.autoEnhance(document, (select) => 'field' | 'plain' | null)
 *
 * Variants: 'field' looks like a text field, 'plain' is text + chevron
 * (overlay bar pickers). The menu is a sibling of the button, so clicks
 * inside it count as clicks inside the surrounding popover.
 * Styles: src/styles/select.css.
 */
(function (root) {
  if (!root || !root.document) return;
  const doc = root.document;
  const VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  let current = null; // the open instance

  function closeOpen() { if (current) current.close(); }

  function enhance(select, variant = 'field') {
    if (!select || select.__knowlySelect || select.multiple) return null;
    const wrap = doc.createElement('span');
    wrap.className = `kselect kselect-${variant} ${select.className}`.trim();
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.classList.add('kselect-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'kselect-button';
    button.setAttribute('aria-haspopup', 'listbox');
    if (select.title) button.title = select.title;
    const label = doc.createElement('span');
    label.className = 'kselect-label';
    const chevron = doc.createElement('span');
    chevron.className = 'kselect-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    button.append(label, chevron);
    const menu = doc.createElement('div');
    menu.className = 'kselect-menu';
    menu.setAttribute('role', 'listbox');
    wrap.append(button, menu);

    let active = -1;
    const inst = { select, button, menu, open, close, sync };
    select.__knowlySelect = inst;

    function sync() {
      const opt = select.options[select.selectedIndex];
      label.textContent = opt ? opt.textContent : '';
      addIcon(label, opt);
      // Options that must not be translated (e.g. language names) stay as they are
      label.toggleAttribute('data-no-i18n', !!(opt && opt.hasAttribute('data-no-i18n')));
      button.disabled = select.disabled;
      wrap.classList.toggle('is-disabled', select.disabled);
      if (menu.classList.contains('is-open')) renderItems();
    }

    // Programmatic changes (select.value = …) fire no event: hook the setters
    Object.defineProperty(select, 'value', {
      configurable: true,
      get() { return VALUE.get.call(select); },
      set(v) { VALUE.set.call(select, v); sync(); }
    });
    Object.defineProperty(select, 'selectedIndex', {
      configurable: true,
      get() { return INDEX.get.call(select); },
      set(v) { INDEX.set.call(select, v); sync(); }
    });
    new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'selected', 'label'] });

    /** Keeps an item visible inside the menu (scrollIntoView would also scroll the page). */
    function reveal(el) {
      if (!el) return;
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (top < menu.scrollTop) menu.scrollTop = top - 4;
      else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight + 4;
    }

    /** Provider logo before the text: <option data-icon="<provider id>"> (src/core/provider-icons.js). */
    function addIcon(target, opt) {
      const icons = root.KnowlyProviderIcons;
      if (!opt || !opt.dataset.icon || !icons) return;
      const node = icons.element(opt.dataset.icon);
      if (node) target.prepend(node);
    }

    function renderItems() {
      menu.textContent = '';
      Array.from(select.options).forEach((opt, i) => {
        if (opt.hidden) return;
        const item = doc.createElement('div');
        item.className = 'kselect-item';
        item.setAttribute('role', 'option');
        item.dataset.index = String(i);
        item.textContent = opt.textContent;
        addIcon(item, opt);
        if (opt.hasAttribute('data-no-i18n')) item.setAttribute('data-no-i18n', '');
        if (opt.disabled) item.classList.add('is-disabled');
        if (i === select.selectedIndex) { item.classList.add('is-selected'); item.setAttribute('aria-selected', 'true'); }
        if (i === active) item.classList.add('is-active');
        menu.appendChild(item);
      });
    }

    function place() {
      const r = button.getBoundingClientRect();
      const vw = root.innerWidth;
      const vh = root.innerHeight;
      menu.style.minWidth = `${Math.round(r.width)}px`;
      menu.style.maxHeight = '';
      const mh = Math.min(menu.scrollHeight, 320);
      const below = vh - r.bottom - 8;
      // The overlay bar grows its window for open menus, so it never flips
      const grows = !!wrap.closest('[data-kselect-grow]');
      const up = !grows && below < mh && r.top > below;
      menu.style.maxHeight = `${grows ? 320 : Math.max(120, Math.min(320, up ? r.top - 8 : below))}px`;
      menu.style.top = up ? '' : `${Math.round(r.bottom + 4)}px`;
      menu.style.bottom = up ? `${Math.round(vh - r.top + 4)}px` : '';
      const left = Math.min(r.left, Math.max(4, vw - menu.offsetWidth - 4));
      menu.style.left = `${Math.round(grows ? r.left : left)}px`;
    }

    function open() {
      if (select.disabled) return;
      closeOpen();
      current = inst;
      active = select.selectedIndex;
      renderItems();
      menu.classList.add('is-open');
      wrap.classList.add('is-open');
      button.setAttribute('aria-expanded', 'true');
      place();
      const sel = menu.querySelector('.is-selected');
      reveal(sel);
      root.dispatchEvent(new Event('knowly-menu-changed'));
    }

    function close() {
      if (current === inst) current = null;
      menu.classList.remove('is-open');
      wrap.classList.remove('is-open');
      button.setAttribute('aria-expanded', 'false');
      root.dispatchEvent(new Event('knowly-menu-changed'));
    }

    function choose(i) {
      const opt = select.options[i];
      if (!opt || opt.disabled) return;
      const changed = i !== select.selectedIndex;
      INDEX.set.call(select, i);
      sync();
      close();
      button.focus();
      if (changed) {
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    function move(delta) {
      const n = select.options.length;
      let i = active;
      for (let step = 0; step < n; step++) {
        i = (i + delta + n) % n;
        const opt = select.options[i];
        if (opt && !opt.disabled && !opt.hidden) break;
      }
      active = i;
      renderItems();
      const el = menu.querySelector('.is-active');
      reveal(el);
    }

    button.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menu.classList.contains('is-open')) close(); else open();
    });
    menu.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus on the button
    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = e.target.closest('.kselect-item');
      if (item) choose(Number(item.dataset.index));
    });
    menu.addEventListener('mousemove', (e) => {
      const item = e.target.closest('.kselect-item');
      if (!item || Number(item.dataset.index) === active) return;
      menu.querySelectorAll('.is-active').forEach((n) => n.classList.remove('is-active'));
      item.classList.add('is-active');
      active = Number(item.dataset.index);
    });
    button.addEventListener('keydown', (e) => {
      const isOpen = menu.classList.contains('is-open');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen) open(); else move(e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!isOpen) open(); else choose(active);
      } else if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === 'Tab' && isOpen) {
        close();
      } else if (e.key.length === 1 && isOpen) {
        // Type-ahead: jump to the next option starting with that letter
        const k = e.key.toLowerCase();
        const n = select.options.length;
        for (let step = 1; step <= n; step++) {
          const i = (active + step) % n;
          if ((select.options[i].textContent || '').trim().toLowerCase().startsWith(k)) { active = i; renderItems(); break; }
        }
        const el = menu.querySelector('.is-active');
        reveal(el);
      }
    });

    sync();
    return inst;
  }

  doc.addEventListener('mousedown', (e) => {
    if (current && !current.select.parentNode.contains(e.target)) current.close();
  }, true);
  root.addEventListener('blur', closeOpen);

  /** Enhances every <select> under `scope` now and those added later. */
  function autoEnhance(scope, pick) {
    const run = (node) => {
      const list = node.matches && node.matches('select') ? [node] : Array.from(node.querySelectorAll ? node.querySelectorAll('select') : []);
      list.forEach((s) => {
        const variant = pick ? pick(s) : 'field';
        if (variant) enhance(s, variant);
      });
    };
    run(scope);
    new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => { if (n.nodeType === 1) run(n); })))
      .observe(scope.body || scope, { childList: true, subtree: true });
  }

  root.KnowlySelect = { enhance, autoEnhance, closeOpen };
})(typeof window !== 'undefined' ? window : null);
