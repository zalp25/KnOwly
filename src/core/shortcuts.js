/**
 * Global shortcuts: the list of actions, their default combinations, and the
 * helpers both apps need (labels, comparison, conflict checks).
 *
 * Works both as a CommonJS module and as a plain <script> (window.KnowlyShortcuts).
 * The handlers themselves live in main.js (setupGlobalShortcuts). User overrides
 * are stored in knowly-settings.json → "shortcuts": { actionId: accelerator }.
 * An empty string means "turned off".
 */
(function (root) {
  const ACTIONS = [
    { id: 'screenshot', def: 'CommandOrControl+Shift+S', title: 'Скріншот (одразу до ШІ або в чат — за налаштуванням)', group: 'Запити' },
    { id: 'screenshotToChat', def: 'CommandOrControl+Alt+S', title: 'Скріншот у поле чату (дописати питання)', group: 'Запити' },
    { id: 'listen', def: 'Alt+R', title: 'Почати / зупинити слухання', group: 'Запити' },
    { id: 'sendVoice', def: 'CommandOrControl+Shift+Enter', title: 'Надіслати голосовий запит зараз', group: 'Запити' },
    { id: 'voiceMode', def: 'CommandOrControl+Shift+M', title: 'Голос: одразу до ШІ ⇄ в поле чату', group: 'Запити' },
    { id: 'answerStyle', def: '', title: 'Наступний стиль відповіді (коротко / просто / іспит / детально)', group: 'Запити' },
    { id: 'stopAnswer', def: 'CommandOrControl+Shift+X', title: 'Зупинити відповідь ШІ', group: 'Запити' },
    { id: 'copyAnswer', def: 'CommandOrControl+Shift+Y', title: 'Копіювати останню відповідь', group: 'Запити' },
    { id: 'saveAnswer', def: '', title: 'Зберегти останню відповідь у конспект (активна база)', group: 'Запити' },

    { id: 'chat', def: 'CommandOrControl+Shift+C', title: 'Чат', group: 'Вікна' },
    { id: 'transcripts', def: '', title: 'Історія транскрипцій', group: 'Вікна' },
    { id: 'quickSettings', def: 'CommandOrControl+Shift+K', title: 'Швидкі налаштування', group: 'Вікна' },
    { id: 'settings', def: 'CommandOrControl+,', title: 'Усі налаштування', group: 'Вікна' },
    { id: 'toggleVisibility', def: 'CommandOrControl+Shift+V', title: 'Сховати KnOwly повністю / повернути', group: 'Вікна' },
    { id: 'clickThrough', def: 'Alt+A', title: 'Кліки крізь вікно (вкл / викл)', group: 'Вікна' },
    { id: 'opacityMore', def: 'CommandOrControl+Alt+Up', title: 'Менш прозоро', group: 'Вікна' },
    { id: 'opacityLess', def: 'CommandOrControl+Alt+Down', title: 'Більш прозоро', group: 'Вікна' },
    // when: 'clickThrough' = registered only while clicks go through the windows,
    // so the combination stays free for other programs the rest of the time
    // (Ctrl+←/→ is "one word left / right" in every text field).
    { id: 'moveLeft', def: 'CommandOrControl+Left', title: 'Посунути вікна вліво (коли кліки йдуть крізь вікно)', group: 'Вікна', when: 'clickThrough' },
    { id: 'moveRight', def: 'CommandOrControl+Right', title: 'Посунути вікна вправо (коли кліки йдуть крізь вікно)', group: 'Вікна', when: 'clickThrough' },
    { id: 'alwaysOnTop', def: '', title: 'Повернути вікна KnOwly поверх усіх', group: 'Вікна' },

    { id: 'kbPrev', def: 'CommandOrControl+Up', title: 'Попередня база знань (у режимі «крізь вікно» — вікна вгору)', group: 'Контекст' },
    { id: 'kbNext', def: 'CommandOrControl+Down', title: 'Наступна база знань (у режимі «крізь вікно» — вікна вниз)', group: 'Контекст' },
    { id: 'clearHistory', def: 'CommandOrControl+Shift+\\', title: 'Очистити історію розмови', group: 'Контекст' },
  ];

  // Combinations Windows (or nearly every program) already uses. `block` ones
  // cannot work at all; the rest work, but KnOwly would take them away from
  // every other program while it runs.
  const RESERVED = [
    ['Alt+Tab', 'Windows: перемикання вікон', 'block'],
    ['Alt+Shift+Tab', 'Windows: перемикання вікон', 'block'],
    ['Alt+F4', 'Windows: закрити вікно', 'block'],
    ['Ctrl+Alt+Delete', 'Windows: екран безпеки', 'block'],
    ['Ctrl+Shift+Escape', 'Windows: диспетчер завдань', 'block'],
    ['Ctrl+Escape', 'Windows: меню «Пуск»', 'block'],
    ['Alt+Escape', 'Windows: перемикання вікон', 'warn'],
    ['Alt+Space', 'Windows: системне меню вікна', 'warn'],
    ['Ctrl+Alt+Tab', 'Windows: перемикання вікон', 'warn'],
    ['PrintScreen', 'Windows: знімок екрана', 'warn'],
    ['Alt+PrintScreen', 'Windows: знімок активного вікна', 'warn'],
    ['Ctrl+C', 'Копіювати — у всіх програмах', 'warn'],
    ['Ctrl+V', 'Вставити — у всіх програмах', 'warn'],
    ['Ctrl+X', 'Вирізати — у всіх програмах', 'warn'],
    ['Ctrl+Z', 'Скасувати — у всіх програмах', 'warn'],
    ['Ctrl+Y', 'Повторити — у всіх програмах', 'warn'],
    ['Ctrl+A', 'Виділити все — у всіх програмах', 'warn'],
    ['Ctrl+S', 'Зберегти — у всіх програмах', 'warn'],
    ['Ctrl+F', 'Пошук — у всіх програмах', 'warn'],
    ['Ctrl+P', 'Друк — у всіх програмах', 'warn'],
    ['Ctrl+N', 'Нове вікно / документ', 'warn'],
    ['Ctrl+O', 'Відкрити файл', 'warn'],
    ['Ctrl+W', 'Закрити вкладку', 'warn'],
    ['Ctrl+T', 'Нова вкладка в браузері', 'warn'],
    ['Ctrl+R', 'Оновити сторінку', 'warn'],
    ['Ctrl+Tab', 'Наступна вкладка', 'warn'],
    ['Ctrl+Shift+Tab', 'Попередня вкладка', 'warn'],
    ['Ctrl+Shift+T', 'Браузер: відкрити закриту вкладку', 'warn'],
    ['Ctrl+Shift+N', 'Браузер: вікно інкогніто · Провідник: нова папка', 'warn'],
    ['Ctrl+Shift+I', 'Браузер: інструменти розробника', 'warn'],
    ['Ctrl+Shift+Z', 'Повторити — у багатьох програмах', 'warn'],
    ['Ctrl+Shift+Delete', 'Браузер: очистити історію', 'warn'],
    ['Ctrl+Left', 'Текст: перехід на слово вліво', 'warn'],
    ['Ctrl+Right', 'Текст: перехід на слово вправо', 'warn'],
    ['Ctrl+Backspace', 'Текст: видалити слово', 'warn'],
    ['Alt+Left', 'Браузер / Провідник: назад', 'warn'],
    ['Alt+Right', 'Браузер / Провідник: вперед', 'warn'],
    ['F5', 'Оновити', 'warn'],
    ['F11', 'Повноекранний режим', 'warn'],
  ];

  const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Win'];
  const MOD_ALIASES = {
    commandorcontrol: 'Ctrl', cmdorctrl: 'Ctrl', control: 'Ctrl', ctrl: 'Ctrl', command: 'Ctrl', cmd: 'Ctrl',
    alt: 'Alt', option: 'Alt', altgr: 'Alt', shift: 'Shift', super: 'Win', meta: 'Win', win: 'Win'
  };
  const KEY_ALIASES = { esc: 'Escape', return: 'Enter', del: 'Delete', ins: 'Insert', printscreen: 'PrintScreen', prtsc: 'PrintScreen' };

  /** Canonical form for comparison: "Ctrl+Shift+S". '' for an empty value. */
  function normalize(accelerator) {
    if (!accelerator) return '';
    const parts = String(accelerator).split('+');
    // "Ctrl+Shift+Plus" or a trailing "+" key
    const keyRaw = parts.length > 1 && parts[parts.length - 1] === '' ? 'Plus' : parts[parts.length - 1];
    const mods = new Set();
    parts.slice(0, -1).forEach((p) => { const m = MOD_ALIASES[p.trim().toLowerCase()]; if (m) mods.add(m); });
    let key = keyRaw.trim();
    const lower = key.toLowerCase();
    if (KEY_ALIASES[lower]) key = KEY_ALIASES[lower];
    else if (key.length === 1) key = key.toUpperCase();
    else key = key.charAt(0).toUpperCase() + key.slice(1);
    return [...MOD_ORDER.filter((m) => mods.has(m)), key].join('+');
  }

  const ARROWS = { Up: '↑', Down: '↓', Left: '←', Right: '→' };
  /** Human label: "Ctrl+Alt+↑". */
  function label(accelerator) {
    const n = normalize(accelerator);
    if (!n) return '';
    return n.split('+').map((k) => ARROWS[k] || k).join('+');
  }

  /** Effective { actionId: accelerator } after the user's overrides. */
  function effective(overrides) {
    const o = overrides && typeof overrides === 'object' ? overrides : {};
    const out = {};
    ACTIONS.forEach((a) => {
      out[a.id] = typeof o[a.id] === 'string' ? o[a.id] : a.def;
    });
    return out;
  }

  /** Is this a combination a global shortcut can use? */
  function isUsable(accelerator) {
    const n = normalize(accelerator);
    if (!n) return false;
    const parts = n.split('+');
    const key = parts[parts.length - 1];
    if (MOD_ORDER.includes(key)) return false; // modifiers only
    const hasMod = parts.length > 1;
    return hasMod || /^F([1-9]|1\d|2[0-4])$/.test(key) || key === 'PrintScreen';
  }

  /**
   * Problems of one action's combination: [{ level: 'error'|'warn', text }].
   * `all` = effective { id: accelerator } for duplicates.
   */
  function conflicts(id, accelerator, all) {
    const n = normalize(accelerator);
    if (!n) return [];
    const out = [];
    if (!isUsable(accelerator)) {
      out.push({ level: 'error', text: 'Додайте Ctrl, Alt або Shift (без модифікатора можна лише F1–F24)' });
    }
    ACTIONS.forEach((a) => {
      if (a.id !== id && normalize(all[a.id]) === n) {
        out.push({ level: 'error', text: `Уже використовується в KnOwly: «${a.title}»` });
      }
    });
    const action = ACTIONS.find((a) => a.id === id);
    const onlyClickThrough = !!(action && action.when === 'clickThrough');
    RESERVED.forEach(([acc, text, level]) => {
      // taken only in click-through mode: other programs keep it otherwise
      if (onlyClickThrough && level !== 'block') return;
      if (normalize(acc) === n) out.push({ level: level === 'block' ? 'error' : 'warn', text: `${text}${level === 'block' ? '' : '. KnOwly перехопить її в усіх програмах'}` });
    });
    if (n.split('+').includes('Win')) {
      out.push({ level: 'warn', text: 'Більшість комбінацій з Win зайняті Windows і можуть не спрацювати' });
    }
    return out;
  }

  const api = { ACTIONS, RESERVED, normalize, label, effective, isUsable, conflicts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KnowlyShortcuts = api;
})(typeof window !== 'undefined' ? window : null);
