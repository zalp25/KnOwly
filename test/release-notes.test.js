const test = require('node:test');
const assert = require('node:assert/strict');
const { sectionFor } = require('../scripts/release-notes');

const CHANGELOG = '# Changelog\r\n\r\n## 0.5.0 — 2026-12-01\r\n\r\n### Додано\r\n- A\r\n\r\n## 0.5.0-alpha.2 — 2026-11-27\r\n\r\n- B\r\n';

test('the section of one version, without the next one', () => {
  assert.equal(sectionFor(CHANGELOG, '0.5.0'), '### Додано\n- A');
  assert.equal(sectionFor(CHANGELOG, '0.5.0-alpha.2'), '- B');
  assert.equal(sectionFor(CHANGELOG, '0.6.0'), null);
});
