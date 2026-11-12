/**
 * Knowledge bases = plain Markdown files in one folder (knowledge/*.md).
 * Shared by KnOwly (save an answer to the notes) and KnOwly Settings
 * (create, edit, import, rename, delete, quick notes).
 */
const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 2 * 1024 * 1024; // a base goes into every prompt; keep it sane
const TEXT_EXT = /\.(md|markdown|txt|text)$/i;

function cleanName(name) {
  return String(name || '')
    .replace(/\.(md|markdown|txt|text)$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function createStore(dir) {
  const fileOf = (id) => {
    const clean = cleanName(id);
    if (!clean) throw new Error('Вкажіть назву');
    return path.join(dir, `${clean}.md`);
  };
  const ensureDir = () => fs.mkdirSync(dir, { recursive: true });

  function list() {
    ensureDir();
    return fs.readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.md'))
      .map((f) => {
        const stat = fs.statSync(path.join(dir, f));
        return { id: f.replace(/\.md$/i, ''), file: f, size: stat.size, modified: stat.mtimeMs };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** A free name: "Назва", "Назва (2)", … */
  function freeName(name) {
    const base = cleanName(name) || 'Конспект';
    let candidate = base;
    for (let i = 2; fs.existsSync(path.join(dir, `${candidate}.md`)); i++) candidate = `${base} (${i})`;
    return candidate;
  }

  function create(name, content) {
    const clean = cleanName(name);
    if (!clean) return { ok: false, message: 'Вкажіть назву' };
    ensureDir();
    const file = path.join(dir, `${clean}.md`);
    if (fs.existsSync(file)) return { ok: false, message: 'Така база вже є' };
    const body = typeof content === 'string' && content.trim()
      ? content
      : `# ${clean}\n\nКонспект, факти, формули чи приклади коду — усе це додається до кожного запиту, коли обрано цю базу.\n`;
    fs.writeFileSync(file, body, 'utf8');
    return { ok: true, id: clean };
  }

  function read(id) {
    const file = fileOf(id);
    if (!fs.existsSync(file)) return { ok: false, message: 'Базу не знайдено' };
    return { ok: true, id: cleanName(id), content: fs.readFileSync(file, 'utf8') };
  }

  function write(id, content) {
    const text = String(content ?? '');
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) return { ok: false, message: 'Завеликий файл (понад 2 МБ)' };
    ensureDir();
    const file = fileOf(id);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, id: cleanName(id) };
  }

  /** Add a note to the end of a base (creates the base if needed). */
  function append(id, { title = '', text = '', source = '' } = {}) {
    const body = String(text || '').trim();
    if (!body) return { ok: false, message: 'Порожня нотатка' };
    ensureDir();
    const file = fileOf(id);
    const exists = fs.existsSync(file);
    const date = new Date().toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });
    const heading = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || `Нотатка ${date}`;
    const meta = [`_${date}${source ? ` · ${source}` : ''}_`];
    let prefix = '';
    if (!exists) prefix = `# ${cleanName(id)}\n`;
    else {
      const current = fs.readFileSync(file, 'utf8');
      prefix = current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
    }
    fs.appendFileSync(file, `${prefix}\n## ${heading}\n${meta.join('')}\n\n${body}\n`, 'utf8');
    return { ok: true, id: cleanName(id), created: !exists };
  }

  function rename(id, newName) {
    const from = fileOf(id);
    const clean = cleanName(newName);
    if (!clean) return { ok: false, message: 'Вкажіть назву' };
    const to = path.join(dir, `${clean}.md`);
    if (!fs.existsSync(from)) return { ok: false, message: 'Базу не знайдено' };
    if (from.toLowerCase() !== to.toLowerCase() && fs.existsSync(to)) return { ok: false, message: 'Така база вже є' };
    fs.renameSync(from, to);
    return { ok: true, id: clean };
  }

  /** Import text files: [{ name, content }] → one base per file. */
  function importFiles(files) {
    const results = [];
    (files || []).forEach((f) => {
      const name = String((f && f.name) || '');
      if (!TEXT_EXT.test(name)) {
        results.push({ ok: false, name, message: 'Лише .md і .txt' });
        return;
      }
      const content = String((f && f.content) || '');
      if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
        results.push({ ok: false, name, message: 'Завеликий файл' });
        return;
      }
      const id = freeName(name);
      const body = /\.(md|markdown)$/i.test(name) || /^#\s/m.test(content) ? content : `# ${id}\n\n${content}`;
      write(id, body);
      results.push({ ok: true, name, id });
    });
    return results;
  }

  return { dir, list, create, read, write, append, rename, importFiles, freeName, fileOf };
}

module.exports = { createStore, cleanName, TEXT_EXT };
