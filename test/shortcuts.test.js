const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/core/shortcuts');

test('every action has a unique id and a usable default', () => {
  const ids = S.ACTIONS.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  const defaults = S.effective({});
  for (const a of S.ACTIONS) {
    if (!a.def) continue;
    assert.ok(S.isUsable(a.def), `${a.id}: ${a.def}`);
  }
  // No two actions share a default combination
  const used = Object.values(defaults).filter(Boolean).map(S.normalize);
  assert.equal(new Set(used).size, used.length);
});

test('Stop has its own default hotkey', () => {
  const stop = S.ACTIONS.find((a) => a.id === 'stopAnswer');
  assert.ok(stop);
  assert.equal(S.normalize(stop.def), S.normalize('CommandOrControl+Shift+X'));
});

test('normalize is order- and case-insensitive', () => {
  assert.equal(S.normalize('shift+ctrl+x'), S.normalize('Control+Shift+X'));
});

test('isUsable: modifiers required except F-keys and PrintScreen', () => {
  assert.equal(S.isUsable('X'), false);
  assert.equal(S.isUsable('Ctrl+Shift'), false);
  assert.equal(S.isUsable('F9'), true);
  assert.equal(S.isUsable('Ctrl+Alt+K'), true);
});

test('conflicts: duplicates, reserved combinations, overrides', () => {
  const all = S.effective({});
  const stopDef = all.stopAnswer;
  const dup = S.conflicts('copyAnswer', stopDef, all);
  assert.ok(dup.some((c) => c.level === 'error' && /Уже використовується/.test(c.text)));
  assert.ok(S.conflicts('copyAnswer', 'X', all).some((c) => c.level === 'error'));
  assert.ok(S.conflicts('copyAnswer', 'Win+Alt+Q', all).some((c) => c.level === 'warn'));
  const overridden = S.effective({ stopAnswer: '' });
  assert.equal(overridden.stopAnswer, '', 'an empty override switches the hotkey off');
});

test('moving the windows (Ctrl+←/→) is taken only in click-through mode: no "all programs" warning for it', () => {
  const all = S.effective({});
  assert.equal(S.ACTIONS.find((a) => a.id === 'moveLeft').when, 'clickThrough');
  assert.deepEqual(S.conflicts('moveLeft', 'CommandOrControl+Left', all), []);
  // the same combination on an always-on action still warns
  assert.ok(S.conflicts('screenshot', 'CommandOrControl+Left', { ...all, moveLeft: '' })
    .some((c) => c.level === 'warn' && /перехопить/.test(c.text)));
});
