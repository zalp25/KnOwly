const test = require('node:test');
const assert = require('node:assert/strict');
const RC = require('../src/core/request-context');

test('each answer gets its own context, visible across awaits', async () => {
  const seen = [];
  await Promise.all([1, 2].map((n) => RC.runCancellable(async () => {
    await new Promise((r) => setTimeout(r, 5 * n));
    seen.push(RC.current().tag);
  }, { tag: n })));
  assert.deepEqual(seen.sort(), [1, 2]);
  assert.equal(RC.current(), null);
  assert.equal(RC.signal(), null);
});

test('cancelAll aborts every running answer and counts them', async () => {
  const runs = [1, 2].map(() => RC.runCancellable(() => new Promise((resolve, reject) => {
    RC.signal().addEventListener('abort', () => reject(new RC.AbortedError()), { once: true });
  })));
  await new Promise((r) => setImmediate(r));
  assert.equal(RC.cancelAll(), 2);
  for (const run of runs) await assert.rejects(run, (e) => RC.isAbort(e));
  assert.equal(RC.cancelAll(), 0, 'finished answers are forgotten');
});

test('throwIfAborted inside a stopped answer', async () => {
  await assert.rejects(RC.runCancellable(async () => {
    RC.cancelAll();
    RC.throwIfAborted();
  }), RC.AbortedError);
  RC.throwIfAborted(); // outside an answer: no-op
});

test('isAbort recognises the error shapes of fetch and the Anthropic SDK', () => {
  assert.ok(RC.isAbort(new RC.AbortedError()));
  const fetchAbort = new Error('aborted');
  fetchAbort.name = 'AbortError';
  assert.ok(RC.isAbort(fetchAbort));
  class APIUserAbortError extends Error {}
  assert.ok(RC.isAbort(new APIUserAbortError('x')));
  assert.ok(!RC.isAbort(new Error('network')));
  assert.ok(!RC.isAbort(null));
});
