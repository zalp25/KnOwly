/**
 * Buttons of the overlay bar that can be reordered and hidden in KnOwly Settings
 * (Панель) or with a right click on the bar. Saved in knowly-settings.json →
 * "barLayout": { order: [ids], hidden: [ids] }.
 *
 * Works both as a CommonJS module and as a plain <script> (window.KnowlyBar).
 */
(function (root) {
  const ITEMS = [
    { id: 'screenshot', title: 'Скріншот', icon: 'fa-camera', hint: 'Знімок екрана для ШІ' },
    { id: 'mic', title: 'Мікрофон', icon: 'fa-microphone', hint: 'Почати / зупинити слухання' },
    { id: 'skill', title: 'База знань', icon: 'fa-brain', hint: 'Вибір конспекту для запитів' },
    { id: 'language', title: 'Мова програмування', icon: 'fa-code', hint: 'Мова для прикладів коду' },
    { id: 'answerStyle', title: 'Стиль відповіді', icon: 'fa-comment-dots', hint: 'Коротко, просто, як на іспиті, детально' },
    { id: 'aiChip', title: 'Стан ШІ', icon: 'fa-robot', hint: 'Модель і стан підключення' },
    { id: 'speechChip', title: 'Стан розпізнавання', icon: 'fa-wave-square', hint: 'Whisper / Azure, що слухаю' },
    { id: 'chat', title: 'Чат', icon: 'fa-comments', hint: 'Відкрити вікно чату', defaultHidden: true },
    { id: 'transcripts', title: 'Історія транскрипцій', icon: 'fa-closed-captioning', hint: 'Усе, що почуло розпізнавання, і що з ним сталося' },
    { id: 'notes', title: 'Конспект', icon: 'fa-thumbtack', hint: 'Зберегти останню відповідь у базу знань', defaultHidden: true },
    { id: 'quick', title: 'Швидкі налаштування', icon: 'fa-sliders', hint: 'Завжди видима: через неї повертаються приховані кнопки', locked: true },
    { id: 'info', title: 'Гарячі клавіші', icon: 'fa-circle-info', hint: 'Список комбінацій' },
    { id: 'settings', title: 'Усі налаштування', icon: 'fa-gear', hint: 'Відкрити налаштування', defaultHidden: true },
  ];
  const IDS = ITEMS.map((i) => i.id);
  const byId = (id) => ITEMS.find((i) => i.id === id);

  /** Valid { order, hidden } for any saved value (including none / old versions). */
  function normalize(layout) {
    const saved = layout && typeof layout === 'object' ? layout : {};
    const savedOrder = Array.isArray(saved.order) ? saved.order.filter((id) => IDS.includes(id)) : [];
    const order = [...new Set(savedOrder)];
    const added = IDS.filter((id) => !order.includes(id)); // new in this version / never saved
    added.forEach((id) => {
      // keep the default position: insert after the item that precedes it by default
      const idx = IDS.indexOf(id);
      const prev = IDS.slice(0, idx).reverse().find((p) => order.includes(p));
      order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, id);
    });
    const hiddenBase = Array.isArray(saved.hidden) ? saved.hidden : [];
    const hidden = new Set(hiddenBase.filter((id) => IDS.includes(id)));
    added.forEach((id) => { if (byId(id).defaultHidden) hidden.add(id); });
    ITEMS.forEach((i) => { if (i.locked) hidden.delete(i.id); });
    return { order, hidden: order.filter((id) => hidden.has(id)) };
  }

  const DEFAULT = normalize(null);

  const api = { ITEMS, IDS, byId, normalize, DEFAULT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KnowlyBar = api;
})(typeof window !== 'undefined' ? window : null);
