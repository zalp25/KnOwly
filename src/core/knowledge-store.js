/**
 * Knowledge bases = plain Markdown files in one folder (knowledge/*.md).
 * Shared by KnOwly (save an answer to the notes) and KnOwly Settings
 * (create, edit, import, rename, delete, quick notes).
 *
 * Safety net (0.5.0):
 *   .history/<id>/<time>.md  the previous text before every change (write,
 *                            append, a restored version); the last
 *                            HISTORY_KEEP per base
 *   .trash/<id>~<time>.md    deleted bases, restorable; the last TRASH_KEEP
 * Dot folders are not bases: the loader and list() read only *.md files.
 */
const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 2 * 1024 * 1024; // a base goes into every prompt; keep it sane
const TEXT_EXT = /\.(md|markdown|txt|text)$/i;
const HISTORY_KEEP = 10;
const TRASH_KEEP = 30;
// 2026-12-01T02-15-30-123Z: sortable, safe in a file name
const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, '-');
const fromStamp = (value) => {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/.exec(value);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
};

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
  const historyDir = (id) => path.join(dir, '.history', cleanName(id));
  const trashDir = path.join(dir, '.trash');

  /** Keep the current text of a base before it changes. */
  function snapshot(id) {
    const file = fileOf(id);
    if (!fs.existsSync(file)) return;
    const hdir = historyDir(id);
    fs.mkdirSync(hdir, { recursive: true });
    let time = Date.now();
    while (fs.existsSync(path.join(hdir, `${stamp(new Date(time))}.md`))) time += 1;
    fs.copyFileSync(file, path.join(hdir, `${stamp(new Date(time))}.md`));
    const old = fs.readdirSync(hdir).filter((n) => n.endsWith('.md')).sort().slice(0, -HISTORY_KEEP);
    old.forEach((n) => fs.rmSync(path.join(hdir, n), { force: true }));
  }

  /** Saved versions of a base, newest first: [{ version, time, size }]. */
  function history(id) {
    const hdir = historyDir(id);
    if (!fs.existsSync(hdir)) return [];
    return fs.readdirSync(hdir).filter((n) => n.endsWith('.md')).sort().reverse().map((n) => {
      const version = n.slice(0, -3);
      return { version, time: fromStamp(version), size: fs.statSync(path.join(hdir, n)).size };
    });
  }

  function readVersion(id, version) {
    const file = path.join(historyDir(id), `${path.basename(String(version))}.md`);
    if (!fs.existsSync(file)) return { ok: false, message: 'Версію не знайдено' };
    return { ok: true, id: cleanName(id), version, content: fs.readFileSync(file, 'utf8') };
  }

  /** Bring a version back (the current text becomes a version itself). */
  function restoreVersion(id, version) {
    const v = readVersion(id, version);
    if (!v.ok) return v;
    return write(id, v.content);
  }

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
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return { ok: true, id: cleanName(id) };
    snapshot(id);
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
      snapshot(id);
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
    // the versions follow the base
    const fromHistory = historyDir(id);
    const toHistory = historyDir(clean);
    if (fs.existsSync(fromHistory) && fromHistory.toLowerCase() !== toHistory.toLowerCase() && !fs.existsSync(toHistory)) {
      fs.renameSync(fromHistory, toHistory);
    }
    return { ok: true, id: clean };
  }

  /** Delete = move to .trash (restorable from KnOwly Settings). */
  function remove(id) {
    const file = fileOf(id);
    if (!fs.existsSync(file)) return { ok: false, message: 'Базу не знайдено' };
    fs.mkdirSync(trashDir, { recursive: true });
    const key = `${cleanName(id)}~${stamp()}`;
    fs.renameSync(file, path.join(trashDir, `${key}.md`));
    trash().slice(TRASH_KEEP).forEach((t) => fs.rmSync(path.join(trashDir, `${t.key}.md`), { force: true }));
    return { ok: true, key };
  }

  /** Deleted bases, newest first: [{ key, id, time, size }]. */
  function trash() {
    if (!fs.existsSync(trashDir)) return [];
    return fs.readdirSync(trashDir).filter((n) => n.endsWith('.md')).map((n) => {
      const key = n.slice(0, -3);
      const cut = key.lastIndexOf('~');
      return {
        key,
        id: cut > 0 ? key.slice(0, cut) : key,
        time: fromStamp(key.slice(cut + 1)),
        size: fs.statSync(path.join(trashDir, n)).size
      };
    }).sort((a, b) => b.time - a.time);
  }

  /** Back from the trash, under a free name if that one is taken again. */
  function restoreTrash(key) {
    const file = path.join(trashDir, `${path.basename(String(key))}.md`);
    if (!fs.existsSync(file)) return { ok: false, message: 'У кошику цього немає' };
    const item = trash().find((t) => t.key === key);
    ensureDir();
    const id = freeName(item ? item.id : key);
    fs.renameSync(file, path.join(dir, `${id}.md`));
    return { ok: true, id };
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

  return { dir, list, create, read, write, append, rename, importFiles, freeName, fileOf, history, readVersion, restoreVersion, remove, trash, restoreTrash };
}

module.exports = { createStore, cleanName, TEXT_EXT, HISTORY_KEEP, TRASH_KEEP };
