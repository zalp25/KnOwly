// AI_EFFORT: one setting, each provider's own form (core/ai-effort.js) and
// the Gemini request it produces (llm.service.js + llm/transport.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const AiEffort = require('../src/core/ai-effort');

test('level: unknown or empty values are auto', () => {
  assert.equal(AiEffort.level({}), 'auto');
  assert.equal(AiEffort.level({ AI_EFFORT: 'HIGH ' }), 'high');
  assert.equal(AiEffort.level({ AI_EFFORT: 'turbo' }), 'auto');
});

test('per-provider mapping', () => {
  assert.equal(AiEffort.anthropicEffort('auto'), 'low', 'auto keeps the old Claude default');
  assert.equal(AiEffort.anthropicEffort('max'), 'max');
  assert.equal(AiEffort.openaiEffort('auto'), null);
  assert.equal(AiEffort.openaiEffort('max'), 'high');
  assert.equal(AiEffort.geminiBudget('auto'), 0);
  assert.equal(AiEffort.geminiBudget('max'), -1);
  assert.equal(AiEffort.geminiLevelFromBudget(0), null);
  assert.equal(AiEffort.geminiLevelFromBudget(1024), 'low');
  assert.equal(AiEffort.geminiLevelFromBudget(4096), 'medium');
  assert.equal(AiEffort.geminiLevelFromBudget(-1), 'high');
});

test('Gemini requests: budget for 2.5, thinkingLevel for 3.x, none for helpers', () => {
  const llm = require('../src/services/llm.service');
  try {
    process.env.AI_EFFORT = 'medium';
    const cfg = llm.getGenerationConfig();
    assert.deepEqual(cfg.thinkingConfig, { thinkingBudget: 4096 });
    assert.ok(cfg.maxOutputTokens >= 4096 + 4096, 'room for thinking');
    const req = { generationConfig: cfg };
    assert.deepEqual(llm._requestForModel(req, 'gemini-2.5-flash').generationConfig.thinkingConfig, { thinkingBudget: 4096 });
    assert.deepEqual(llm._requestForModel(req, 'gemini-3.5-flash').generationConfig.thinkingConfig, { thinkingLevel: 'medium' });
    // helper / test requests pass their own thinkingConfig
    const helper = llm.getGenerationConfig({ thinkingConfig: { thinkingBudget: 0 } });
    assert.equal(llm._requestForModel({ generationConfig: helper }, 'gemini-3.5-flash').generationConfig.thinkingConfig, undefined);

    delete process.env.AI_EFFORT;
    const auto = llm.getGenerationConfig();
    assert.equal(llm._requestForModel({ generationConfig: auto }, 'gemini-3.5-flash').generationConfig.thinkingConfig, undefined, 'auto: model default');
  } finally {
    delete process.env.AI_EFFORT;
  }
});
