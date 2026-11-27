const test = require('node:test');
const assert = require('node:assert/strict');
const KS = require('../src/core/knowledge-select');

// A base big enough to be split (over SMALL_BASE_CHARS, 3+ sections).
const filler = (word, n) => Array.from({ length: n }, (_, i) => `${word} речення номер ${i} про цю тему.`).join(' ');
const BASE = [
  '# Алгоритми',
  'Вступ до конспекту.',
  '## Системний промт',
  'Відповідай коротко.',
  '## Графи',
  `Пошук у ширину BFS і пошук у глибину DFS. ${filler('Граф', 60)}`,
  '## Сортування',
  `Швидке сортування quicksort і сортування злиттям mergesort. ${filler('Сортування', 60)}`,
  '## Динамічне програмування',
  `Мемоізація і таблиці. ${filler('Динаміка', 60)}`,
  '```',
  '## not a heading inside code',
  '```'
].join('\n');

test('splitSections: single top # title stays in the preamble, fences are respected', () => {
  const { preamble, sections } = KS.splitSections(BASE);
  assert.match(preamble, /^# Алгоритми/);
  assert.deepEqual(sections.map((s) => s.title), ['Системний промт', 'Графи', 'Сортування', 'Динамічне програмування']);
  assert.deepEqual(sections.map((s) => s.index), [1, 2, 3, 4]);
});

test('isPinned: rules sections and [завжди] / [always] marks', () => {
  assert.ok(KS.isPinned({ title: 'Системний промт' }));
  assert.ok(KS.isPinned({ title: '1. Інструкції' }));
  assert.ok(KS.isPinned({ title: 'Формули [завжди]' }));
  assert.ok(KS.isPinned({ title: 'Formulas [always]' }));
  assert.ok(!KS.isPinned({ title: 'Графи' }));
});

test('small bases are sent whole', () => {
  const small = '# A\n## B\nтекст\n## C\nтекст\n## D\nтекст';
  assert.equal(KS.shouldSplit(small), false);
  assert.equal(KS.selectKnowledge(small, { mode: 'smart', query: 'B' }), small);
});

test('full mode and empty query return the whole base', () => {
  assert.equal(KS.selectKnowledge(BASE, { mode: 'full', query: 'графи' }), BASE);
  assert.equal(KS.selectKnowledge(BASE, { mode: 'smart', query: '' }), BASE);
});

test('smart mode picks the matching section and keeps the pinned one', () => {
  const out = KS.selectKnowledge(BASE, { mode: 'smart', query: 'як працює пошук у ширину BFS на графі?' });
  assert.match(out, /## Графи/);
  assert.match(out, /## Системний промт/);
  assert.doesNotMatch(out, /## Сортування\n/);
  assert.match(out, /Other sections of this knowledge base were not included: .*Сортування/);
});

test('ai mode: picked section numbers', () => {
  const out = KS.selectKnowledge(BASE, { mode: 'ai', picked: [3] });
  assert.match(out, /## Сортування/);
  assert.match(out, /## Системний промт/);
  assert.doesNotMatch(out, /## Графи\n/);
});

test('tableOfContents lists unpinned sections with a preview', () => {
  const toc = KS.tableOfContents(BASE).split('\n');
  assert.equal(toc.length, 3);
  assert.match(toc[0], /^2\. Графи — Пошук у ширину/);
  assert.ok(toc[0].length < 140);
});

test('parsePicked: numbers within range, unique, capped', () => {
  assert.deepEqual(KS.parsePicked('2, 5, 7', 6), [2, 5]);
  assert.deepEqual(KS.parsePicked('[3,3,1]', 4), [3, 1]);
  assert.deepEqual(KS.parsePicked('0', 4), []);
  assert.deepEqual(KS.parsePicked('1 2 3 4 5 6 7 8 9 10', 10).length, 8);
  assert.deepEqual(KS.parsePicked(null, 3), []);
});

test('stems: lowercase, stop words dropped, long words cut', () => {
  assert.deepEqual(KS.stems('Що таке Сортування злиттям'), ['таке', 'сорту', 'злитт']);
});
