/**
 * Global shortcuts shown in the overlay (ℹ) and in KnOwly Settings.
 * Works both as a CommonJS module and as a plain <script> (window.KNOWLY_SHORTCUTS).
 * The handlers themselves are registered in main.js (setupGlobalShortcuts).
 *   [accelerator, label, description, group]
 */
(function (root) {
  const SHORTCUTS = [
    ['CommandOrControl+Shift+S', 'Ctrl+Shift+S', 'Скріншот (одразу до ШІ або в чат — за налаштуванням)', 'Запити'],
    ['CommandOrControl+Alt+S', 'Ctrl+Alt+S', 'Скріншот у поле чату (дописати питання)', 'Запити'],
    ['Alt+R', 'Alt+R', 'Почати / зупинити слухання', 'Запити'],
    ['CommandOrControl+Shift+Enter', 'Ctrl+Shift+Enter', 'Надіслати голосовий запит зараз', 'Запити'],
    ['CommandOrControl+Shift+M', 'Ctrl+Shift+M', 'Голос: одразу до ШІ ⇄ в поле чату', 'Запити'],
    ['CommandOrControl+Shift+Y', 'Ctrl+Shift+Y', 'Копіювати останню відповідь', 'Запити'],
    ['CommandOrControl+Shift+C', 'Ctrl+Shift+C', 'Чат', 'Вікна'],
    ['CommandOrControl+Shift+K', 'Ctrl+Shift+K', 'Швидкі налаштування', 'Вікна'],
    ['CommandOrControl+,', 'Ctrl+,', 'Усі налаштування', 'Вікна'],
    ['CommandOrControl+Shift+V', 'Ctrl+Shift+V', 'Показати / сховати вікна', 'Вікна'],
    ['Alt+A', 'Alt+A', 'Кліки крізь вікно (вкл / викл)', 'Вікна'],
    ['CommandOrControl+Alt+Up', 'Ctrl+Alt+↑ / ↓', 'Менш / більш прозоро', 'Вікна'],
    ['CommandOrControl+Up', 'Ctrl+↑ / ↓', 'Попередня / наступна база знань', 'Контекст'],
    ['CommandOrControl+Shift+\\', 'Ctrl+Shift+\\', 'Очистити історію розмови', 'Контекст'],
  ];
  if (typeof module !== 'undefined' && module.exports) module.exports = { SHORTCUTS };
  if (root) root.KNOWLY_SHORTCUTS = SHORTCUTS;
})(typeof window !== 'undefined' ? window : null);
