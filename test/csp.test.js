// The pages run without 'unsafe-inline' scripts: no inline <script> blocks,
// no on*= handlers, and every CSP's script-src stays strict.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const pages = ['windows/chat.html', 'windows/index.html', 'windows/llm-response.html', 'windows/tooltip.html', 'windows/transcripts.html', 'windows/splash.html', 'settings-app/index.html'];

for (const page of pages) {
  test(page, () => {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'inline <script> block');
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, 'inline event handler attribute');
    const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
    assert.ok(csp, 'page has a CSP');
    const scriptSrc = /script-src([^;]*)/.exec(csp[1]);
    if (scriptSrc) assert.doesNotMatch(scriptSrc[1], /unsafe-inline|unsafe-eval/);
  });
}

test('UI scripts do not build inline handlers', () => {
  const dir = path.join(ROOT, 'src', 'ui');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(code, /\son(click|load|error|change|input)="/, file);
  }
});
