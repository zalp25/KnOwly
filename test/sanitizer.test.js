// src/ui/lib/safe-html.js in a real Chromium DOM (Electron, hidden window):
// AI answers can be steered by text on a screenshot or in notes, so scripts,
// handlers and unsafe URLs must never survive into a KnOwly window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CASES = [
  '<p>Hello <b>world</b></p>',
  '<script>alert(1)</script><p>after</p>',
  '<img src="x" onerror="alert(1)">',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="https://example.com" target="_blank" onclick="x()">ok</a>',
  '<iframe src="https://evil"></iframe><svg><script>1</script></svg>text',
  '<div style="background:url(javascript:1)" class="c">s</div>',
  '<img src="data:image/png;base64,AAAA" alt="a"><img src="data:text/html;base64,AAAA">',
  '<custom-tag>kept text</custom-tag><!-- comment -->',
  '<a href="mailto:a@b.c">mail</a><a href=" JaVaScRiPt:alert(1)">y</a>',
  '<form action="x"><input value="1"></form>tail'
];

const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;

test('the sanitizer strips scripts, handlers and unsafe URLs', { skip: noDisplay && 'no display (run under xvfb)', timeout: 90000 }, () => {
  const casesFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'knowly-sanitize-')), 'cases.json');
  fs.writeFileSync(casesFile, JSON.stringify(CASES));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [path.join(__dirname, 'electron', 'sanitize-runner.js'), casesFile];
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  const run = spawnSync(require('electron'), args, { env, encoding: 'utf8', timeout: 80000 });
  const line = String(run.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `no result from Electron: ${run.stdout} ${run.stderr}`);
  const out = JSON.parse(line.slice('RESULT '.length));

  assert.equal(out[0], '<p>Hello <b>world</b></p>');
  assert.equal(out[1], '<p>after</p>');
  assert.doesNotMatch(out[2], /onerror/);
  assert.doesNotMatch(out[3], /javascript/i);
  assert.match(out[4], /href="https:\/\/example\.com"/);
  assert.match(out[4], /rel="noopener noreferrer"/);
  assert.doesNotMatch(out[4], /onclick|target/);
  assert.equal(out[5], 'text');
  assert.doesNotMatch(out[6], /style/);
  assert.match(out[6], /class="c"/);
  assert.match(out[7], /src="data:image\/png;base64,AAAA"/);
  assert.doesNotMatch(out[7], /data:text\/html/);
  assert.equal(out[8], 'kept text');
  assert.match(out[9], /mailto:a@b\.c/);
  assert.doesNotMatch(out[9], /javascript/i);
  assert.equal(out[10], 'tail');
  for (const html of out) assert.doesNotMatch(html, /<script|on\w+=|javascript:/i);
});
