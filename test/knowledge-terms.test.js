const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractTerms, termsForFile, enabled } = require('../src/core/knowledge-terms');

const FIXTURE = path.join(__dirname, 'fixtures', 'knowledge', 'Бази даних.md');
const md = fs.readFileSync(FIXTURE, 'utf8');

test('terms come from headings, bold, inline code and Latin words', () => {
  const terms = extractTerms(md);
  for (const t of ['PostgreSQL', 'MongoDB', 'SQL', 'NoSQL', 'ACID', 'Первинний ключ', 'SELECT', 'Read Committed', 'Redis', 'C#']) {
    assert.ok(terms.includes(t), `missing ${t}`);
  }
});

test('fenced code and pinned sections are skipped', () => {
  const terms = extractTerms(md);
  // only inside ```sql … ```
  assert.ok(!terms.includes('BEGIN'));
  assert.ok(!terms.includes('accounts'));
  // only inside the pinned "Системний промт [завжди]" section
  assert.ok(!terms.includes('English'));
  assert.ok(!terms.some((t) => /Системний/.test(t)));
});

test('headings and bold terms rank above passing mentions', () => {
  const terms = extractTerms(md);
  assert.ok(terms.indexOf('PostgreSQL') < terms.indexOf('Cassandra'));
  assert.ok(terms.indexOf('Індекси') < terms.indexOf('Java'));
});

test('case-insensitive dedupe keeps the most common spelling', () => {
  const terms = extractTerms('# T\n## A\nPostgreSQL, PostgreSQL і postgresql. **PostgreSQL**\n## B\nтекст');
  assert.equal(terms.filter((t) => t.toLowerCase() === 'postgresql').length, 1);
  assert.ok(terms.includes('PostgreSQL'));
});

test('a plain word that only repeats part of a phrase is dropped, acronyms stay', () => {
  const terms = extractTerms('# T\n## Ізоляція\nRead Committed і Repeatable Read. Read. SQL і SQL Server.');
  assert.ok(terms.includes('Read Committed'));
  assert.ok(!terms.includes('Read'));
  assert.ok(terms.includes('SQL'));
});

test('limit and speakable filter', () => {
  assert.equal(extractTerms(md, { limit: 5 }).length, 5);
  const terms = extractTerms('# T\n## A\n`int x = 5;` `a->b` `std::vector` `123` **дуже дуже довгий жирний вираз з багатьох слів**');
  assert.ok(!terms.includes('int x = 5;'));
  assert.ok(!terms.includes('123'));
  assert.ok(!terms.some((t) => t.split(' ').length > 4));
});

test('empty input', () => {
  assert.deepEqual(extractTerms(''), []);
  assert.deepEqual(extractTerms(null), []);
});

test('termsForFile caches by mtime and re-reads after a change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowly-terms-'));
  const file = path.join(dir, 'Base.md');
  fs.writeFileSync(file, '# Base\n## Graphs\n**Dijkstra** and BFS.');
  const first = termsForFile(file);
  assert.ok(first.includes('Dijkstra'));
  assert.equal(termsForFile(file), first, 'second call is served from the cache');
  fs.writeFileSync(file, '# Base\n## Trees\n**AVL** rotations and more text here.');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  const second = termsForFile(file);
  assert.ok(second.includes('AVL'));
  assert.ok(!second.includes('Dijkstra'));
  assert.deepEqual(termsForFile(path.join(dir, 'missing.md')), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SPEECH_VOCAB_FROM_NOTES is on unless switched off', () => {
  assert.equal(enabled({}), true);
  assert.equal(enabled({ SPEECH_VOCAB_FROM_NOTES: 'true' }), true);
  for (const off of ['false', '0', 'off', 'no', 'FALSE']) assert.equal(enabled({ SPEECH_VOCAB_FROM_NOTES: off }), false);
});
