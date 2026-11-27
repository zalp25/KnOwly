const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/core/language');

test('answer language: uk / en / auto, English by default', () => {
  assert.equal(L.answerLanguage({}), 'en');
  assert.equal(L.answerLanguage({ ANSWER_LANGUAGE: 'UK' }), 'uk');
  assert.equal(L.answerLanguage({ ANSWER_LANGUAGE: 'auto' }), 'auto');
  assert.equal(L.answerLanguage({ ANSWER_LANGUAGE: 'de' }), 'en');
});

test('response language directive names the language or follows the question', () => {
  assert.match(L.responseLanguageDirective({ ANSWER_LANGUAGE: 'uk' }), /Always answer in Ukrainian/);
  assert.match(L.responseLanguageDirective({ ANSWER_LANGUAGE: 'en' }), /Always answer in English/);
  assert.match(L.responseLanguageDirective({ ANSWER_LANGUAGE: 'auto' }), /language of the user's latest question/);
});

test('Whisper prompt follows the language', () => {
  assert.equal(L.whisperInitialPrompt('uk'), L.WHISPER_INITIAL_PROMPTS.uk);
  assert.equal(L.whisperInitialPrompt('ru'), L.WHISPER_INITIAL_PROMPTS.uk);
  assert.equal(L.whisperInitialPrompt('en'), L.WHISPER_INITIAL_PROMPTS.en);
});

test('tech terms include the database vocabulary and sounds-like hints', () => {
  for (const t of ['SQL', 'NoSQL', 'PostgreSQL', 'C++']) assert.ok(L.TECH_TERMS.includes(t), t);
  assert.ok(Array.isArray(L.TERM_SOUNDS.SQL) && L.TERM_SOUNDS.SQL.length > 0);
});

test('cleanTranscript: whitespace, repetition loops, repeated sentences', () => {
  assert.equal(L.cleanTranscript('  привіт   світ  '), 'привіт світ');
  assert.equal(L.cleanTranscript(''), '');
  const looped = L.cleanTranscript('дякую за перегляд дякую за перегляд дякую за перегляд');
  assert.ok(looped.length < 30, looped);
  assert.equal(L.cleanTranscript('Що таке стек? Що таке стек?'), 'Що таке стек?');
});
