// Characterization of src/services/llm.service.js: what its request builders,
// parsers and error helpers return today, recorded in a JSON snapshot. The
// service is being split into modules; this test must stay green across that
// move. Record a new snapshot only when behaviour is meant to change:
//   UPDATE_SNAPSHOTS=1 npm test llm
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// A fixed environment: no .env is loaded in tests, but the developer's shell may set some
for (const k of Object.keys(process.env)) {
  if (/^(ANSWER_|GEMINI_|ANTHROPIC_|OPENAI_|LLM_|KNOWLEDGE_|AUTO_SCREENSHOT|CONTEXT_HISTORY|HISTORY_TRIM|PROMPT_CACHE|SPECIALIZATION|VOICE_|SPEECH_)/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  KNOWLY_KNOWLEDGE_DIR: path.join(__dirname, 'fixtures', 'knowledge'),
  LLM_PROVIDER: 'gemini',
  GEMINI_MODEL: 'gemini-3-flash',
  ANSWER_LANGUAGE: 'uk',
  ANSWER_STYLE: 'normal',
  KNOWLEDGE_MODE: 'ai',
  CONTEXT_HISTORY: '10'
});

const llm = require('../src/services/llm.service');
const sessionManager = require('../src/managers/session.manager');

const SNAPSHOT = path.join(__dirname, 'fixtures', 'llm-characterization.json');
const SKILL = 'Бази даних';
const BIG = 'Алгоритми великі'; // > 6000 characters: split into sections

/** JSON-safe value of a call: result or error message. */
async function call(fn) {
  try {
    const value = await fn();
    return { value: value === undefined ? '<undefined>' : JSON.parse(JSON.stringify(value)) };
  } catch (error) {
    return { error: error.message };
  }
}

async function collect() {
  const out = {};
  const err = (message) => Object.assign(new Error(message), {});

  out.generationConfig = await call(() => llm.getGenerationConfig());
  out.generationConfigOverride = await call(() => llm.getGenerationConfig({ maxOutputTokens: 64 }));
  out.historyLimit = await call(() => llm.historyLimit());
  out.primaryModel = await call(() => llm.getPrimaryModel());

  // Requests with an empty conversation, then with history
  sessionManager.clear();
  out.requestPlain = await call(() => llm.buildGeminiRequest('Що таке первинний ключ?', SKILL, [], 'python', null));
  out.requestPicked = await call(() => llm.buildGeminiRequest('What is a graph?', BIG, [], null, { mode: 'ai', picked: [3] }));
  out.requestSmart = await call(() => llm.buildGeminiRequest('як працює BFS на графі', BIG, [], null, { mode: 'smart', query: 'як працює BFS на графі' }));
  out.requestNoSkill = await call(() => llm.buildGeminiRequest('hello', 'None', [], null, null));
  out.transcriptionRequest = await call(() => llm.buildIntelligentTranscriptionRequest('як працює індекс у базі', SKILL, [], 'cpp', null));
  sessionManager.addUserInput('Що таке SQL?', 'chat');
  sessionManager.addModelResponse('SQL — мова запитів.', { skill: SKILL });
  sessionManager.addUserInput('А NoSQL?', 'chat');
  sessionManager.addModelResponse('NoSQL — бази без жорсткої схеми.', { skill: SKILL });
  out.requestWithHistory = await call(() => llm.buildGeminiRequest('Порівняй їх', SKILL, [], 'python', null));
  out.transcriptionWithHistory = await call(() => llm.buildIntelligentTranscriptionRequest('а що швидше', SKILL, [], 'python', null));
  out.previousQuestion = await call(() => llm.previousQuestion());
  out.recentHistory = await call(() => llm.recentHistory(sessionManager).map((e) => ({ role: e.role, content: e.content })));
  sessionManager.clear();

  out.transcriptionPrompt = await call(() => llm.getIntelligentTranscriptionPrompt(SKILL, 'cpp'));
  out.formatUserMessage = await call(() => llm.formatUserMessage('test question', SKILL));
  out.enforceLanguage = await call(() => llm.enforceProgrammingLanguage('Write code', 'python'));
  out.imageParts = await call(() => llm.buildImageParts('AAAA', 'image/png', SKILL, 'python', { userText: 'що тут?' }));
  out.imageInstruction = await call(() => llm.formatImageInstruction(SKILL, 'java'));
  out.historyContents = await call(() => llm.historyContents([
    { role: 'user', content: 'q1' }, { role: 'model', content: 'a1' }, { role: 'system', content: 'note' }
  ]));
  out.responseLanguage = await call(() => llm.applyResponseLanguage({ contents: [], systemInstruction: { parts: [{ text: 'sys' }] } }));
  out.candidates = await call(() => llm.extractTextFromCandidates({ candidates: [{ content: { parts: [{ text: 'Hi' }, { text: ' there' }] } }] }));
  out.chunkText = await call(() => llm._extractChunkText({ candidates: [{ content: { parts: [{ text: 'x' }, { thought: true, text: 't' }] } }] }));
  out.requestForModel = {};
  for (const model of ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3-flash', 'gemini-3.1-pro', 'gemini-2.5-flash-lite']) {
    out.requestForModel[model] = await call(() => llm._requestForModel({ contents: [], generationConfig: { temperature: 0.4, thinkingConfig: { thinkingBudget: 0 } } }, model));
    out[`thinking:${model}`] = await call(() => llm._supportsThinkingBudget(model));
  }
  out.switchModel = {};
  for (const message of ['HTTP 503: UNAVAILABLE', 'HTTP 429: quota', 'HTTP 404: model is no longer available', 'HTTP 400: bad', 'Streaming request timeout', 'HTTP 401: key', 'random']) {
    out.switchModel[message] = await call(() => llm.shouldSwitchModel(err(message)));
  }
  out.analyzeError = {};
  for (const message of ['HTTP 401: API key not valid', 'HTTP 429: Resource has been exhausted', 'getaddrinfo ENOTFOUND generativelanguage.googleapis.com', 'Streaming request timeout', 'HTTP 503: The model is overloaded', 'HTTP 400: User location is not supported', 'something odd']) {
    out.analyzeError[message] = await call(() => llm.analyzeError(err(message)));
  }
  out.fallback = await call(() => llm.generateFallbackResponse('Що таке стек?', SKILL));
  out.intelligentFallback = await call(() => llm.generateIntelligentFallbackResponse('Що таке стек?', SKILL));
  out.notReady = await call(() => llm.notReadyMessage());

  // Planning / voice filter with the model call replaced: what is asked, how replies are read
  const asked = [];
  const original = llm.quickAsk;
  const replies = {
    plan: ['SCREEN: no\nSECTIONS: 3, 4', 'SCREEN: yes\nSECTIONS: 0', 'garbage', ''],
    classify: ['ANSWER', 'SKIP: small talk', 'skip', '']
  };
  try {
    out.plan = [];
    for (const reply of replies.plan) {
      llm.quickAsk = async (system, user, max) => { asked.push({ system, user, max }); return reply; };
      out.plan.push(await call(() => llm.planRequest('Як працює BFS?', BIG, { allowScreen: true })));
    }
    llm.quickAsk = async (system, user, max) => { asked.push({ system, user, max }); return 'SCREEN: yes\nSECTIONS: 2'; };
    out.planNoScreen = await call(() => llm.planRequest('Як працює BFS?', BIG, { allowScreen: false }));
    out.planSmallBase = await call(() => llm.planRequest('Як працює індекс?', SKILL, { allowScreen: true }));
    out.planNone = await call(() => llm.planRequest('Як працює індекс?', 'None', { allowScreen: true }));
    out.classify = [];
    for (const reply of replies.classify) {
      llm.quickAsk = async (system, user, max) => { asked.push({ system, user, max }); return reply; };
      out.classify.push(await call(() => llm.classifyUtterance('ну от у мене таке питання про індекси і транзакції в базі')));
    }
    llm.quickAsk = async () => { throw new Error('must not be called'); };
    out.classifyFiller = await call(() => llm.classifyUtterance('ага, ок'));
    out.classifyQuestion = await call(() => llm.classifyUtterance('Що таке індекс?'));
  } finally {
    llm.quickAsk = original;
  }
  out.asked = asked;
  return out;
}

test('llm.service behaviour matches the recorded snapshot', async () => {
  const actual = await collect();
  if (process.env.UPDATE_SNAPSHOTS || !fs.existsSync(SNAPSHOT)) {
    fs.writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, 2)}\n`);
  }
  const expected = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  for (const key of Object.keys(expected)) {
    assert.deepEqual(actual[key], expected[key], `changed: ${key}`);
  }
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
});

test('the public API keeps its methods', () => {
  const expected = [
    'initializeClient', 'isReady', 'getStats', 'updateApiKey', 'testConnection', 'planRequest', 'classifyUtterance',
    'processImageWithSkillStream', 'processTextWithSkillStream', 'processTranscriptionWithIntelligentResponseStream',
    'generateIntelligentFallbackResponse', 'executeStreamingRequest', 'executeRequest', 'quickAsk'
  ];
  for (const name of expected) assert.equal(typeof llm[name], 'function', name);
});
