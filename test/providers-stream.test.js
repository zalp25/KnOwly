// providers.js against a local OpenAI-compatible SSE server: streaming,
// usage from the last chunk, Stop (abort) closing the connection, and the
// usage estimate when the service reports none.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const RC = require('../src/core/request-context');

const server = {
  mode: { usage: true, endless: false, status: 200, rejectReasoning: false },
  bodies: [],
  closedAfter: null,
  http: null,
  url: ''
};

test.before(async () => {
  server.http = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      server.bodies.push(body);
      if (server.mode.rejectReasoning && 'reasoning_effort' in body) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end('{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}');
        return;
      }
      if (server.mode.status !== 200) {
        res.writeHead(server.mode.status, { 'Content-Type': 'application/json' });
        res.end('{"error":"bad key"}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      let i = 0;
      const timer = setInterval(() => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `word${i++} ` } }] })}\n\n`);
        if (!server.mode.endless && i >= 5) {
          clearInterval(timer);
          if (server.mode.usage) {
            res.write(`data: ${JSON.stringify({ model: 'gpt-4o-mini', usage: { prompt_tokens: 1200, completion_tokens: 300 }, choices: [] })}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 10);
      res.on('close', () => { clearInterval(timer); server.closedAfter = i; });
    });
  });
  await new Promise((resolve) => server.http.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, {
    LLM_PROVIDER: 'openai',
    OPENAI_BASE_URL: `http://127.0.0.1:${server.http.address().port}/v1`,
    OPENAI_MODEL: 'gpt-4o-mini',
    OPENAI_API_KEY: 'test-key'
  });
});

test.after(() => new Promise((resolve) => server.http.close(resolve)));

const providers = require('../src/services/providers');
const request = { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] };

async function ask() {
  let text = '';
  let rows = null;
  let error = null;
  try {
    await RC.runCancellable(async () => {
      try {
        await providers.streamGeminiRequest(request, (d) => { text += d; });
      } finally {
        rows = RC.current().usage || [];
      }
    });
  } catch (e) {
    error = e;
  }
  return { text, rows, error };
}

test('streams the answer and takes usage from the last chunk', async () => {
  Object.assign(server.mode, { usage: true, endless: false, status: 200 });
  const { text, rows, error } = await ask();
  assert.equal(error, null);
  assert.equal(text, 'word0 word1 word2 word3 word4 ');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].fields, { in: 1200, out: 300, cacheRead: 0, cacheWrite: 0 });
});

test('no usage from the service: the cost is estimated', async () => {
  Object.assign(server.mode, { usage: false, endless: false, status: 200 });
  const { rows } = await ask();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fields.est, 1);
  assert.ok(rows[0].fields.out > 0);
});

test('Stop aborts at once, closes the connection and estimates the usage', async () => {
  Object.assign(server.mode, { usage: true, endless: true, status: 200 });
  server.closedAfter = null;
  const started = Date.now();
  setTimeout(() => RC.cancelAll(), 120);
  const { text, rows, error } = await ask();
  assert.ok(RC.isAbort(error), `expected an abort, got ${error && error.message}`);
  assert.ok(Date.now() - started < 1000);
  assert.ok(text.length > 0, 'the part streamed before Stop is kept');
  await new Promise((r) => setTimeout(r, 50));
  assert.notEqual(server.closedAfter, null, 'the server saw the connection close');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fields.est, 1);
});

test('a request rejected up front (401) costs nothing', async () => {
  Object.assign(server.mode, { usage: true, endless: false, status: 401 });
  const { rows, error } = await ask();
  assert.match(error.message, /401/);
  assert.equal(rows.length, 0);
});

test('AI_EFFORT: reasoning_effort is sent; a model that rejects it is retried without it', async () => {
  Object.assign(server.mode, { usage: true, endless: false, status: 200, rejectReasoning: false });
  process.env.AI_EFFORT = 'max';
  try {
    server.bodies = [];
    await ask();
    assert.equal(server.bodies[0].reasoning_effort, 'high', 'max is sent as high');

    server.mode.rejectReasoning = true;
    process.env.OPENAI_MODEL = 'no-reasoning-model';
    server.bodies = [];
    const { text, error } = await ask();
    assert.equal(error, null);
    assert.equal(text, 'word0 word1 word2 word3 word4 ');
    assert.equal(server.bodies.length, 2);
    assert.ok(!('reasoning_effort' in server.bodies[1]));
    server.bodies = [];
    await ask();
    assert.equal(server.bodies.length, 1, 'the model is remembered: no second try');

    // helper requests (maxTokens) never get it
    server.mode.rejectReasoning = false;
    process.env.OPENAI_MODEL = 'gpt-4o-mini';
    server.bodies = [];
    await RC.runCancellable(() => providers.streamGeminiRequest(request, null, { maxTokens: 20 }));
    assert.ok(!('reasoning_effort' in server.bodies[0]));
  } finally {
    delete process.env.AI_EFFORT;
    server.mode.rejectReasoning = false;
    process.env.OPENAI_MODEL = 'gpt-4o-mini';
  }
});

test('AI_EFFORT auto sends nothing (the old behaviour)', async () => {
  Object.assign(server.mode, { usage: true, endless: false, status: 200 });
  server.bodies = [];
  await ask();
  assert.ok(!('reasoning_effort' in server.bodies[0]));
});
