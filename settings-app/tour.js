// A short guided tour of KnOwly Settings: dims the page, lights up one place
// at a time and explains it. Shown once (after the installer: --tour, or on
// the first start), again from «Про програму» → «Показати тур».
// Text is Ukrainian; src/ui/i18n-dom.js translates it like the rest of the page.
(function () {
  const STEPS = [
    {
      title: 'Вітаємо в KnOwly!',
      text: 'KnOwly — панель поверх усіх вікон, яка відповідає на питання з ваших конспектів: текстом, голосом і за скріншотом. За хвилину покажемо, що тут де. Тур можна пропустити й повторити пізніше.'
    },
    {
      page: 'connections',
      target: () => card('#key-gemini'),
      title: 'Крок 1. Ключ ШІ',
      text: 'Вставте API-ключ хоча б одного сервісу ШІ. Найпростіше — Gemini: безкоштовний ключ за посиланням «Отримати безкоштовний ключ». Натисніть «Перевірити», а потім «Зберегти» внизу вікна. Ключі зберігаються лише на цьому комп\'ютері.'
    },
    {
      page: 'connections',
      target: () => card('[id^="conn-stt-"]'),
      title: 'Ключі розпізнавання мови',
      text: 'Щоб KnOwly слухав лекцію чи питання вголос, потрібен сервіс розпізнавання: Soniox, ElevenLabs, Speechmatics або Azure (у кожного є безкоштовний ліміт). Без ключа можна використати локальний Whisper, якщо встановлено Python.'
    },
    {
      page: 'model',
      target: () => card('[data-env="LLM_PROVIDER"]'),
      title: 'Моделі ШІ',
      text: 'Тут обирається активний провайдер. Нижче — каталог моделей: позначте ★ ті, якими користуєтеся, і лише вони будуть у швидкому меню на панелі.'
    },
    {
      page: 'model',
      target: () => card('[data-env="AI_EFFORT"]'),
      title: 'Рівень роздумів',
      text: '«Авто» — швидкі відповіді. Для складних задач і коду підніміть рівень: відповідь буде точнішою, але повільнішою й дорожчою.'
    },
    {
      page: 'answers',
      target: () => card('[data-env="ANSWER_STYLE"]'),
      title: 'Як відповідати',
      text: 'Мова, стиль (коротко, просто, як на іспиті, детально), складність і довжина відповідей. Стиль також перемикається на самій панелі.'
    },
    {
      page: 'speech',
      target: () => card('[data-env="SYSTEM_AUDIO_MODE"]'),
      title: 'Слухання',
      text: 'Що слухати: лише мікрофон, лише звук ПК (наприклад, лекцію в Zoom) або обидва. Нижче обирається сервіс розпізнавання та його модель.'
    },
    {
      page: 'knowledge',
      target: () => firstCard('page-knowledge'),
      title: 'Бази знань',
      text: 'Ваші конспекти у форматі Markdown (.md). ШІ відповідає з обраного конспекту, а на панелі між ними можна перемикатися. Імпортуйте готові файли або створіть нову базу тут.'
    },
    {
      page: 'usage',
      target: () => card('[data-env="USAGE_LIMIT_DAY"]'),
      title: 'Витрати',
      text: 'Скільки коштують запити до ШІ й розпізнавання (приблизно, за цінами провайдерів). Задайте ліміт на день чи місяць — KnOwly попередить, коли наблизитеся до нього.'
    },
    {
      page: 'appearance',
      target: () => row('[data-pref="ghostMode"]'),
      title: 'Режим-привид',
      text: 'Коли увімкнено, KnOwly не видно на скріншотах, у записі екрана й під час демонстрації (Zoom, Teams, Meet, OBS). Тут же — тема, акцент, прозорість і мова інтерфейсу.'
    },
    {
      page: 'shortcuts',
      target: () => document.getElementById('shortcutGroups'),
      title: 'Гарячі клавіші',
      text: 'Працюють з будь-якої програми: скріншот, слухання, показати чи сховати KnOwly, стоп відповіді. Клацніть на комбінацію, щоб змінити її.'
    },
    {
      target: () => document.getElementById('openKnowly'),
      title: 'Готово!',
      text: 'Збережіть зміни й запускайте KnOwly: панель з\'явиться вгорі екрана. Шестерня на панелі відкриває ці налаштування, а тур можна повторити в «Про програму».',
      last: true
    }
  ];

  function card(selector) {
    const node = document.querySelector(selector);
    return node ? node.closest('.card') || node : null;
  }
  function firstCard(pageId) {
    const page = document.getElementById(pageId);
    return page ? page.querySelector('.card') : null;
  }
  function row(selector) {
    const node = document.querySelector(selector);
    return node ? node.closest('.toggle-row') || node : null;
  }
  const goPage = (page) => {
    const button = document.querySelector(`.nav-item[data-page="${page}"]`);
    if (button && !button.classList.contains('active')) button.click();
  };

  let root = null;
  let spot = null;
  let box = null;
  let index = 0;
  let onDone = null;
  let target = null;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function build() {
    root = el('div', 'tour');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    spot = el('div', 'tour-spot');
    box = el('div', 'tour-card');
    root.append(spot, box);
    root.addEventListener('click', (event) => { if (event.target === root) event.stopPropagation(); });
    document.body.appendChild(root);
    window.addEventListener('resize', place);
    document.addEventListener('keydown', onKey, true);
  }

  function onKey(event) {
    if (!root) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    else if (event.key === 'ArrowRight' || event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); next(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); back(); }
  }

  function render() {
    const step = STEPS[index];
    box.textContent = '';
    const head = el('div', 'tour-head');
    head.append(el('span', 'tour-count', `${index + 1} / ${STEPS.length}`));
    const skip = el('button', 'tour-skip', step.last ? '' : 'Пропустити');
    skip.hidden = !!step.last;
    skip.addEventListener('click', finish);
    head.append(skip);
    const dots = el('div', 'tour-dots');
    STEPS.forEach((_, i) => dots.append(el('i', i === index ? 'on' : '')));
    const nav = el('div', 'tour-nav');
    const prev = el('button', 'btn ghost small', 'Назад');
    prev.disabled = index === 0;
    prev.addEventListener('click', back);
    const forward = el('button', 'btn primary small', step.last ? 'Почати роботу' : index === 0 ? 'Почати тур' : 'Далі');
    forward.addEventListener('click', next);
    nav.append(dots, prev, forward);
    box.append(head, el('h3', 'tour-title', step.title), el('p', 'tour-text', step.text), nav);
    setTimeout(() => forward.focus(), 0);
  }

  function show(i) {
    index = Math.max(0, Math.min(STEPS.length - 1, i));
    const step = STEPS[index];
    if (step.page) goPage(step.page);
    root.classList.add('moving');
    render();
    // let the page switch, then bring the target into view and measure it
    setTimeout(() => {
      target = step.target ? step.target() : null;
      if (target) target.scrollIntoView({ block: 'center', behavior: 'instant' });
      setTimeout(() => { place(); root.classList.remove('moving'); }, 60);
    }, step.page ? 120 : 0);
  }

  function place() {
    if (!root) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardW = Math.min(380, vw - 32);
    box.style.width = `${cardW}px`;
    const boxH = box.offsetHeight;
    if (!target || !target.getClientRects().length) {
      spot.style.cssText = `left:${vw / 2}px;top:${vh / 2}px;width:0;height:0;`;
      box.style.left = `${(vw - cardW) / 2}px`;
      box.style.top = `${Math.max(16, (vh - boxH) / 2)}px`;
      root.classList.add('centered');
      return;
    }
    root.classList.remove('centered');
    const pad = 6;
    const r = target.getBoundingClientRect();
    const top = Math.max(8, r.top - pad);
    const bottom = Math.min(vh - 8, r.bottom + pad);
    spot.style.cssText = `left:${r.left - pad}px;top:${top}px;width:${r.width + pad * 2}px;height:${bottom - top}px;`;
    // the card goes right of the target, else below, else above, else over it
    let left;
    let y;
    if (r.right + 16 + cardW <= vw - 16) {
      left = r.right + 16;
      y = r.top;
    } else if (r.left - 16 - cardW >= 16) {
      left = r.left - 16 - cardW;
      y = r.top;
    } else {
      left = Math.min(Math.max(16, r.left + (r.width - cardW) / 2), vw - cardW - 16);
      y = bottom + 12 + boxH <= vh - 16 ? bottom + 12 : top - 12 - boxH;
    }
    box.style.left = `${left}px`;
    box.style.top = `${Math.min(Math.max(16, y), vh - boxH - 16)}px`;
  }

  function next() {
    if (index >= STEPS.length - 1) finish();
    else show(index + 1);
  }
  function back() {
    if (index > 0) show(index - 1);
  }

  function finish() {
    if (!root) return;
    window.removeEventListener('resize', place);
    document.removeEventListener('keydown', onKey, true);
    root.classList.add('closing');
    const node = root;
    root = null;
    setTimeout(() => node.remove(), 180);
    const done = onDone;
    onDone = null;
    if (done) done();
  }

  function start(options = {}) {
    if (root) return;
    onDone = options.onDone || null;
    build();
    show(0);
  }

  window.KnowlyTour = { start, steps: STEPS.length };
})();
