/**
 * Startup timing, for benchmarking only. Required first by src/main/index.js.
 *
 * Fully inert unless KNOWLY_STARTUP_TRACE=<file.jsonl> is set: every export
 * is then a no-op (span() just calls its function), nothing is hooked, logged
 * or written, and no window is touched.
 *
 * When set: marks are epoch times in ms (renderer paint entries line up with
 * main-process marks), reported from the moment the OS started the process
 * (process.uptime), which also covers Electron's own boot. Once the bar has
 * painted, the trace (with the slowest require() calls) is appended to the
 * file and printed as a table to stdout.
 * KNOWLY_STARTUP_TRACE_QUIT=1: quits once start-up has fully finished (all
 * windows, 'onAppReady done'; at most 30 s), printing "startup complete" or
 * "startup TIMEOUT" (exit code 2). scripts/smoke.js relies on this.
 */
const TRACE_FILE = process.env.KNOWLY_STARTUP_TRACE || '';

if (!TRACE_FILE) {
  const noop = () => {};
  module.exports = {
    mark: noop,
    span: (name, fn) => fn(),
    spanAsync: (name, fn) => fn(),
    finish: noop,
    tracePaint: noop,
    enabled: false
  };
  return;
}

const { performance } = require('perf_hooks');

const now = () => performance.timeOrigin + performance.now();
const PROCESS_START = now() - process.uptime() * 1000;
const marks = [];
const requires = [];
let finished = false;
let initDone = false;
let initDoneAt = 0;

function mark(name, extra) {
  if (name === 'onAppReady done') {
    initDone = true;
    initDoneAt = now();
  }
  if (finished) return;
  marks.push({ name, t: now(), ...(extra || {}) });
}

/** Time a synchronous step; records its duration. */
function span(name, fn) {
  const start = now();
  try {
    return fn();
  } finally {
    if (!finished) marks.push({ name, t: now(), dur: now() - start });
  }
}

/** Time an async step; records its duration. */
async function spanAsync(name, fn) {
  const start = now();
  try {
    return await fn();
  } finally {
    if (!finished) marks.push({ name, t: now(), dur: now() - start });
  }
}

// Inclusive time of every require() that takes ≥ 15 ms.
{
  const Module = require('module');
  const originalLoad = Module._load;
  let depth = 0;
  Module._load = function tracedLoad(request, parent, isMain) {
    const start = now();
    depth += 1;
    try {
      return originalLoad.apply(this, arguments);
    } finally {
      depth -= 1;
      const dur = now() - start;
      if (dur >= 15 && !finished) {
        const from = parent && parent.filename ? parent.filename.replace(/\\/g, '/').replace(/^.*?\/(src|node_modules)\//, '$1/') : '?';
        requires.push({ request, from, depth, dur: Math.round(dur) });
      }
    }
  };
}

const rel = (t) => Math.round(t - PROCESS_START);

function table() {
  const rows = marks
    .slice()
    .sort((a, b) => a.t - b.t)
    .map((m) => `${String(rel(m.t)).padStart(7)} ms  ${m.name}${m.dur != null ? `  (${Math.round(m.dur)} ms)` : ''}`);
  const slow = requires
    .filter((r) => r.depth <= 3)
    .sort((a, b) => b.dur - a.dur)
    .slice(0, 25)
    .map((r) => `${String(r.dur).padStart(7)} ms  ${'  '.repeat(r.depth)}require('${r.request}') from ${r.from}`);
  return `── KnOwly startup (ms since process start) ──\n${rows.join('\n')}` +
    (slow.length ? `\n── slowest require() (inclusive) ──\n${slow.join('\n')}` : '');
}

/** Called once the bar has painted; logs and (optionally) writes the trace. */
function finish(logger) {
  if (finished) return;
  finished = true;
  const get = (name) => {
    const m = marks.find((x) => x.name === name);
    return m ? rel(m.t) : null;
  };
  if (logger) {
    logger.info('Startup timing', {
      appReady: get('app ready'),
      mainShown: get('window main: shown'),
      mainFirstPaint: get('window main: first contentful paint'),
      initDone: get('onAppReady done')
    });
  }
  try {
    const fs = require('fs');
    const record = {
      at: new Date().toISOString(),
      packaged: require('electron').app.isPackaged,
      marks: marks.map((m) => ({ name: m.name, ms: rel(m.t), dur: m.dur != null ? Math.round(m.dur) : undefined })),
      requires: requires.filter((r) => r.depth <= 3).sort((a, b) => b.dur - a.dur).slice(0, 40)
    };
    fs.appendFileSync(TRACE_FILE, `${JSON.stringify(record)}\n`);
    process.stdout.write(`${table()}\n`);
  } catch (error) {
    process.stdout.write(`startup trace failed: ${error.message}\n`);
  }
  if (process.env.KNOWLY_STARTUP_TRACE_QUIT) {
    // Not right after the bar: the other windows are still being created,
    // and quitting under them logs bogus "Failed to initialize windows".
    const since = Date.now();
    const tick = () => {
      if (!initDone && Date.now() - since < 30000) {
        setTimeout(tick, 100);
        return;
      }
      process.stdout.write(initDone ? `startup complete at ${rel(initDoneAt)} ms\n` : 'startup TIMEOUT: onAppReady did not finish\n');
      setTimeout(() => require('electron').app.exit(initDone ? 0 : 2), 200);
    };
    tick();
  }
}

/**
 * Renderer side: reads the paint entries of a window through
 * executeJavaScript, so the pages need no extra code.
 */
function tracePaint(win, type, logger) {
  const read = () => win.webContents.executeJavaScript(
    `(() => { const p = performance.getEntriesByType('paint'); const o = performance.timeOrigin;
       const f = (n) => { const e = p.find((x) => x.name === n); return e ? o + e.startTime : null; };
       const nav = performance.getEntriesByType('navigation')[0];
       return { origin: o, fp: f('first-paint'), fcp: f('first-contentful-paint'),
                dcl: nav ? o + nav.domContentLoadedEventEnd : null }; })()`,
    true
  );
  const poll = (tries) => {
    if (win.isDestroyed()) return;
    read().then((r) => {
      if (!r.fcp && tries > 0) {
        setTimeout(() => poll(tries - 1), 100);
        return;
      }
      if (r.origin) mark(`window ${type}: renderer navigation start`, { t: r.origin });
      if (r.dcl) mark(`window ${type}: DOMContentLoaded`, { t: r.dcl });
      if (r.fp) mark(`window ${type}: first paint`, { t: r.fp });
      if (r.fcp) mark(`window ${type}: first contentful paint`, { t: r.fcp });
      if (type === 'main') finish(logger);
    }).catch(() => { if (type === 'main') finish(logger); });
  };
  poll(30);
}

module.exports = { mark, span, spanAsync, finish, tracePaint, enabled: true };
