// Transcript history window (windows/transcripts.html).
// Moved out of the page so its CSP needs no 'unsafe-inline' for scripts.
(function () {
  const api = window.electronAPI;
  const list = document.getElementById('list');
  const STATUS = { answered: 'Відповідь', skipped: 'Пропущено', input: 'У поле вводу', pending: 'Чекає' };
  const REASONS = { filler: 'вигук', 'model: skip': 'не питання', empty: 'порожнє' };
  let entries = [];
  let filter = 'all';

  const time = (ms) => new Date(ms).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  function render() {
    const shown = entries.filter((e) => filter === 'all' || e.status === filter);
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.textContent = '';
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = entries.length ? 'Нічого з цим фільтром.' : "Тут з'являтиметься все, що почуло розпізнавання, і що з ним сталося.";
      list.appendChild(empty);
      return;
    }
    shown.forEach((e) => {
      const row = document.createElement('div');
      row.className = `row ${e.status}`;
      const meta = document.createElement('div');
      meta.className = 'meta';
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = e.source === 'system' ? 'Співрозмовник' : e.source === 'typed' ? 'Ви (написано)' : 'Ви';
      const at = document.createElement('span');
      at.textContent = time(e.at);
      const badge = document.createElement('span');
      badge.className = `badge ${e.status}`;
      const reason = e.status === 'skipped' && e.reason ? ` · ${REASONS[e.reason] || e.reason}` : '';
      badge.textContent = (STATUS[e.status] || e.status) + reason;
      meta.append(who, at, badge);
      const text = document.createElement('div');
      text.className = 'text';
      text.textContent = e.text;
      const acts = document.createElement('div');
      acts.className = 'acts';
      const mk = (label, icon, action, cls) => {
        const b = document.createElement('button');
        b.type = 'button';
        if (cls) b.className = cls;
        b.innerHTML = `<i class="fas ${icon}"></i>`;
        b.append(label);
        b.addEventListener('click', () => api && api.transcriptAction({ action, id: e.id }));
        return b;
      };
      acts.append(mk('У поле вводу', 'fa-i-cursor', 'insert'), mk('Запитати ШІ', 'fa-paper-plane', 'ask', 'ask'));
      row.append(meta, text, acts);
      list.appendChild(row);
    });
    if (atBottom) list.scrollTop = list.scrollHeight;
  }

  document.getElementById('filters').addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    filter = b.dataset.f;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  });
  document.getElementById('closeBtn').addEventListener('click', () => api && api.toggleTranscripts && api.toggleTranscripts(false));
  document.getElementById('clearBtn').addEventListener('click', () => api && api.clearTranscriptLog && api.clearTranscriptLog());
  // Own question: goes to the history (as typed) and to the AI
  const askText = document.getElementById('askText');
  const askSend = document.getElementById('askSend');
  askText.addEventListener('input', () => { askSend.disabled = !askText.value.trim(); });
  document.getElementById('askOwn').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = askText.value.trim();
    if (!text || !api || !api.transcriptAction) return;
    askText.value = '';
    askSend.disabled = true;
    api.transcriptAction({ action: 'ask', text });
  });

  if (!api) return;
  api.getTranscriptLog().then((all) => { entries = Array.isArray(all) ? all : []; render(); list.scrollTop = list.scrollHeight; }).catch(() => {});
  api.onTranscriptLog((_e, msg) => {
    if (!msg) return;
    if (msg.type === 'reset') entries = Array.isArray(msg.entries) ? msg.entries : [];
    if (msg.type === 'add' && msg.entry) entries.push(msg.entry);
    if (msg.type === 'update' && Array.isArray(msg.ids)) {
      entries.forEach((e) => { if (msg.ids.includes(e.id)) { e.status = msg.status; e.reason = msg.reason || ''; } });
    }
    if (entries.length > 300) entries = entries.slice(-300);
    render();
  });
})();
