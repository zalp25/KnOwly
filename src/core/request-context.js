/**
 * Per-answer context in the main process (AsyncLocalStorage): everything an
 * answer awaits — the planning request, the streamed answer, retries — sees
 * the same context without passing it through every function.
 *
 *   runCancellable(fn)  run one answer with its own AbortController
 *   cancelAll()         Stop / Esc / hotkey: abort every running answer
 *   signal()            the current answer's AbortSignal (network layer)
 *
 * An aborted answer is final: callers rethrow AbortedError instead of
 * retrying or falling back to another model.
 */
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const active = new Set();

class AbortedError extends Error {
  constructor() {
    super('Answer stopped by the user');
    this.name = 'AbortedError';
    this.isAbort = true;
  }
}

function current() {
  return als.getStore() || null;
}

function signal() {
  const ctx = current();
  return ctx && ctx.controller ? ctx.controller.signal : null;
}

function runCancellable(fn, extra = {}) {
  const ctx = { controller: new AbortController(), ...extra };
  active.add(ctx);
  return Promise.resolve()
    .then(() => als.run(ctx, fn))
    .finally(() => active.delete(ctx));
}

/** Abort every running answer; returns how many were running. */
function cancelAll() {
  let count = 0;
  for (const ctx of active) {
    if (!ctx.controller.signal.aborted) {
      ctx.controller.abort();
      count += 1;
    }
  }
  return count;
}

function throwIfAborted() {
  const s = signal();
  if (s && s.aborted) throw new AbortedError();
}

/** Our AbortedError, fetch's AbortError, the Anthropic SDK's APIUserAbortError. */
function isAbort(error) {
  if (!error) return false;
  return !!(error.isAbort || error.name === 'AbortError' || error.name === 'APIUserAbortError' ||
    (error.constructor && error.constructor.name === 'APIUserAbortError'));
}

module.exports = { AbortedError, current, signal, runCancellable, cancelAll, throwIfAborted, isAbort };
