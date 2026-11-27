#!/usr/bin/env node
/**
 * Smoke test: starts KnOwly with a fresh profile, waits until start-up has
 * fully finished (all windows, deferred services) and quits. Fails when the
 * app does not finish starting, exits with an error, or KnOwly logs an ERROR line.
 * Also prints the time until the bar was shown.
 *
 * Usage: node scripts/smoke.js [--settings] [--runs N]
 *   --settings  start KnOwly Settings instead (window shown, then quit)
 *   --runs N    start N times and report the median "bar shown" time
 *
 * The real .env / knowly-settings.json / notes are only read, never written:
 * the profile lives in a temp folder (and the onboarding wizard is archived,
 * so nothing opens by itself).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const settings = args.includes('--settings');
const runsIdx = args.indexOf('--runs');
const runs = runsIdx >= 0 ? Math.max(1, Number(args[runsIdx + 1]) || 1) : 1;

function runOnce(i) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knowly-smoke-'));
  const trace = path.join(tmp, 'trace.jsonl');
  const env = { ...process.env, KNOWLY_STARTUP_TRACE: trace, KNOWLY_STARTUP_TRACE_QUIT: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const electronArgs = [settings ? path.join(ROOT, 'settings-app') : ROOT, `--user-data-dir=${path.join(tmp, 'profile')}`];
  // Headless Linux CI (xvfb): no sandbox helper, and no GPU (capturePage fails with UnknownVizError)
  if (process.platform === 'linux') electronArgs.push('--no-sandbox', '--disable-gpu');
  if (settings) {
    // KnOwly Settings has no startup trace: its capture mode loads one page and quits.
    env.KNOWLY_SETTINGS_CAPTURE = path.join(tmp, 'settings-shots');
    env.KNOWLY_SETTINGS_CAPTURE_PAGES = 'connections';
  }
  const started = Date.now();
  const run = spawnSync(require('electron'), electronArgs, { env, encoding: 'utf8', timeout: 90000 });
  const output = `${run.stdout || ''}\n${run.stderr || ''}`;
  const problems = [];
  if (run.error) problems.push(`could not run: ${run.error.message}`);
  if (run.status !== 0) problems.push(`exit code ${run.status}${run.signal ? ` (${run.signal})` : ''}`);
  // KnOwly's logger lines ("2026-01-01 10:00:00.000 ERROR [TAG] …"). Chromium's own
  // "[pid:…:ERROR:bus.cc]" noise on headless Linux (no D-Bus, no GPU) is not ours.
  const errors = output.split('\n').filter((l) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)? ERROR\b/.test(l.trim()));
  if (errors.length) problems.push(`error lines:\n  ${errors.join('\n  ')}`);

  let barShownMs = null;
  let paintMs = null;
  let initMs = null;
  if (settings) {
    if (!fs.existsSync(path.join(env.KNOWLY_SETTINGS_CAPTURE, 'connections.png'))) problems.push('KnOwly Settings did not render its page');
  } else {
    const done = /startup complete at (\d+) ms/.exec(output);
    if (!done) problems.push('start-up did not complete');
    else initMs = Number(done[1]);
    try {
      const record = JSON.parse(fs.readFileSync(trace, 'utf8').trim().split('\n').pop());
      const shown = record.marks.find((m) => m.name === 'window main: shown');
      barShownMs = shown ? shown.ms : null;
      const paint = record.marks.find((m) => m.name === 'window main: first contentful paint');
      paintMs = paint ? paint.ms : null;
    } catch (_) {
      problems.push('no startup trace written');
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  const label = `run ${i + 1}/${runs}: ${Date.now() - started} ms total${barShownMs != null ? `, bar shown at ${barShownMs} ms, first paint at ${paintMs} ms, all windows ready at ${initMs} ms` : ''}`;
  return { ok: !problems.length, problems, barShownMs, paintMs, initMs, label, output };
}

const results = [];
for (let i = 0; i < runs; i++) {
  const r = runOnce(i);
  results.push(r);
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.label}`);
  if (!r.ok) {
    console.log(r.problems.map((p) => `  - ${p}`).join('\n'));
    console.log('--- app output (last 40 lines) ---');
    console.log(r.output.trim().split('\n').slice(-40).join('\n'));
  }
}
function summary(name, key) {
  const v = results.map((r) => r[key]).filter((x) => x != null).sort((a, b) => a - b);
  if (v.length) console.log(`${name}: median ${v[Math.floor(v.length / 2)]} ms (min ${v[0]}, max ${v[v.length - 1]})`);
}
summary('bar shown', 'barShownMs');
summary('first paint', 'paintMs');
summary('all windows ready', 'initMs');
process.exit(results.every((r) => r.ok) ? 0 : 1);
