const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Usage = require('../src/core/usage');
const RC = require('../src/core/request-context');

function tempFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'knowly-usage-')), 'usage.json');
}

test.afterEach(() => {
  Usage.flushSync();
  Usage.configure(null);
});

test('records are merged into the file per day and row key', () => {
  const file = tempFile();
  Usage.configure(file);
  Usage.recordAnthropic('claude-haiku-5-5', { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 });
  Usage.recordAnthropic('claude-haiku-5-5', { input_tokens: 10, output_tokens: 2 });
  Usage.recordGemini('gemini-3-flash', { promptTokenCount: 300, cachedContentTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 10 });
  Usage.recordOpenAI('OpenRouter', 'openai/gpt-4o-mini', { prompt_tokens: 70, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 20 } });
  Usage.recordSpeech('soniox', 'stt-rt-v6', 61.4);
  Usage.recordSpeech('soniox', 'stt-rt-v6', 0.2); // too short: ignored
  Usage.flushSync();
  const day = JSON.parse(fs.readFileSync(file, 'utf8')).days[Usage.dayKey()];
  assert.deepEqual(day['llm|anthropic|claude-haiku-5-5'], { n: 2, in: 110, out: 22, cacheRead: 50 });
  assert.deepEqual(day['llm|gemini|gemini-3-flash'], { n: 1, in: 200, out: 50, cacheRead: 100 });
  assert.deepEqual(day['llm|openrouter|openai/gpt-4o-mini'], { n: 1, in: 50, out: 7, cacheRead: 20 });
  assert.deepEqual(day['stt|soniox|stt-rt-v6'], { n: 1, sec: 61 });
});

test('the file is merged, not overwritten (prices set by KnOwly Settings survive)', () => {
  const file = tempFile();
  Usage.setPrice(file, 'llm|anthropic|claude-haiku-5-5', { in: 9, out: 9 });
  Usage.configure(file);
  Usage.recordTokens('anthropic', 'claude-haiku-5-5', { input: 1 });
  Usage.flushSync();
  const data = Usage.read(file);
  assert.deepEqual(data.prices['llm|anthropic|claude-haiku-5-5'], { in: 9, out: 9 });
  assert.equal(data.days[Usage.dayKey()]['llm|anthropic|claude-haiku-5-5'].in, 1);
  Usage.clear(file);
  assert.deepEqual(Usage.read(file).days, {});
  assert.ok(Usage.read(file).prices['llm|anthropic|claude-haiku-5-5']);
});

test('a running answer collects its own rows (even without a usage file)', async () => {
  let rows;
  await RC.runCancellable(async () => {
    Usage.recordTokens('anthropic', 'claude-haiku-5-5', { input: 1000, output: 100 });
    await new Promise((r) => setTimeout(r, 5)); // survives awaits
    Usage.recordTokens('gemini', 'gemini-3-flash', { input: 500, output: 50 });
    rows = RC.current().usage;
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].key, 'llm|anthropic|claude-haiku-5-5');
  const sum = Usage.summarize(rows, {});
  assert.equal(sum.input, 1500);
  assert.equal(sum.output, 150);
  assert.equal(sum.estimated, false);
  assert.ok(sum.cost > 0);
});

test('expect / settle: an estimate only when the provider reported nothing', async () => {
  const request = {
    systemInstruction: { parts: [{ text: 'x'.repeat(300) }] },
    contents: [{ role: 'user', parts: [{ text: 'y'.repeat(30) }, { inlineData: { data: 'AAAA' } }] }]
  };
  assert.equal(Usage.estimateRequestTokens(request), 100 + 10 + 1500);
  await RC.runCancellable(async () => {
    Usage.expect('anthropic', 'claude-haiku-5-5', request);
    Usage.recordTokens('anthropic', 'claude-haiku-5-5', { input: 7, output: 3 });
    Usage.settle('streamed text'); // reported: no estimate
    Usage.expect('anthropic', 'claude-haiku-5-5', request);
    Usage.settle('z'.repeat(30)); // stopped: estimate
    const rows = RC.current().usage;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1].fields, { in: 1610, out: 10, cacheRead: 0, cacheWrite: 0, est: 1 });
    assert.equal(Usage.summarize(rows, {}).estimated, true);
  });
  // outside an answer nothing happens
  Usage.expect('anthropic', 'claude-haiku-5-5', request);
  Usage.settle('text');
});

test('summarize: free local models, unknown prices', () => {
  assert.equal(Usage.summarize([{ key: 'llm|ollama|llama3', fields: { in: 10, out: 5 } }], {}).free, true);
  const unknown = Usage.summarize([{ key: 'llm|x|mystery', fields: { in: 10, out: 5 } }], {});
  assert.equal(unknown.cost, null);
  assert.equal(unknown.free, false);
  assert.equal(Usage.summarize([], {}).free, false);
});

test('totals: today and this month, including pending increments', () => {
  const file = tempFile();
  const today = Usage.dayKey();
  const month = today.slice(0, 7);
  const otherDay = `${month}-${today.endsWith('-01') ? '02' : '01'}`;
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    days: {
      [otherDay]: { 'llm|x|m': { in: 1e6 } },
      '1999-01-01': { 'llm|x|m': { in: 1e6 } }
    },
    prices: { 'llm|x|m': { in: 1, out: 1 } }
  }));
  Usage.configure(file);
  Usage.recordTokens('x', 'm', { input: 5e5 }); // pending, not flushed yet
  const t = Usage.totals();
  assert.ok(Math.abs(t.day - 0.5) < 1e-9);
  assert.ok(Math.abs(t.month - 1.5) < 1e-9);
  assert.equal(t.today, today);
});
