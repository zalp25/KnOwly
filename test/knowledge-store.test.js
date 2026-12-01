// core/knowledge-store.js: versions before every change, and a restorable trash.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore, HISTORY_KEEP } = require('../src/core/knowledge-store');

const tmpStore = () => createStore(fs.mkdtempSync(path.join(os.tmpdir(), 'knowly-kb-')));

test('write and append keep the previous text as a version; unchanged text adds none', () => {
  const store = tmpStore();
  store.create('Бази даних', '# v1\n');
  store.write('Бази даних', '# v2\n');
  store.write('Бази даних', '# v2\n'); // same text
  store.append('Бази даних', { title: 'Індекс', text: 'B-tree' });
  const versions = store.history('Бази даних');
  assert.equal(versions.length, 2);
  assert.equal(store.readVersion('Бази даних', versions[0].version).content, '# v2\n', 'newest first');
  assert.equal(store.readVersion('Бази даних', versions[1].version).content, '# v1\n');
  assert.ok(Number.isFinite(versions[0].time));
});

test('restoring a version makes the current text a version too', () => {
  const store = tmpStore();
  store.create('A', 'one');
  store.write('A', 'two');
  const [v] = store.history('A');
  assert.equal(store.restoreVersion('A', v.version).ok, true);
  assert.equal(store.read('A').content, 'one');
  assert.equal(store.readVersion('A', store.history('A')[0].version).content, 'two');
});

test(`only the last ${HISTORY_KEEP} versions are kept`, () => {
  const store = tmpStore();
  store.create('A', 'v0');
  for (let i = 1; i <= HISTORY_KEEP + 5; i++) store.write('A', `v${i}`);
  const versions = store.history('A');
  assert.equal(versions.length, HISTORY_KEEP);
  assert.equal(store.readVersion('A', versions[0].version).content, `v${HISTORY_KEEP + 4}`);
});

test('versions follow a renamed base; the folders are not bases', () => {
  const store = tmpStore();
  store.create('Old', 'x');
  store.write('Old', 'y');
  store.rename('Old', 'New');
  assert.equal(store.history('New').length, 1);
  assert.deepEqual(store.list().map((b) => b.id), ['New']);
});

test('delete moves to the trash; restore brings it back (under a free name if taken)', () => {
  const store = tmpStore();
  store.create('A', 'first');
  const removed = store.remove('A');
  assert.equal(removed.ok, true);
  assert.deepEqual(store.list(), []);
  const [item] = store.trash();
  assert.equal(item.id, 'A');
  store.create('A', 'new one');
  const back = store.restoreTrash(item.key);
  assert.deepEqual(back, { ok: true, id: 'A (2)' });
  assert.equal(store.read('A (2)').content, 'first');
  assert.equal(store.trash().length, 0);
  assert.equal(store.restoreTrash('missing~x').ok, false);
});

test('a version name from outside cannot leave the history folder', () => {
  const store = tmpStore();
  store.create('A', 'x');
  assert.equal(store.readVersion('A', '../../secret').ok, false);
});
