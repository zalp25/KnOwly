/**
 * How hard the AI thinks before answering (.env AI_EFFORT): one setting
 * that each provider gets in its own form.
 *   auto   - the old behaviour: Claude effort "low", Gemini 2.5 no thinking,
 *            Gemini 3 its default, OpenAI-compatible nothing sent
 *   low | medium | high | max
 * Claude: output_config.effort; Gemini 2.5: thinkingBudget; Gemini 3:
 * thinkingLevel; OpenAI-compatible: reasoning_effort (models without
 * reasoning reject it: providers.js retries without it once).
 * The short helper requests (plan, voice filter) never think.
 */
const LEVELS = ['auto', 'low', 'medium', 'high', 'max'];

// Gemini 2.5 thinking budget in tokens (-1 = dynamic, the model decides)
const GEMINI_BUDGET = { auto: 0, low: 1024, medium: 4096, high: 12288, max: -1 };

function level(env = process.env) {
  const v = String(env.AI_EFFORT || '').trim().toLowerCase();
  return LEVELS.includes(v) ? v : 'auto';
}

function anthropicEffort(lvl = level()) {
  return lvl === 'auto' ? 'low' : lvl;
}

function openaiEffort(lvl = level()) {
  if (lvl === 'auto') return null;
  return lvl === 'max' ? 'high' : lvl;
}

function geminiBudget(lvl = level()) {
  return GEMINI_BUDGET[lvl];
}

/** Extra output tokens for Gemini: thinking counts against maxOutputTokens. */
function geminiOutputExtra(lvl = level()) {
  const budget = GEMINI_BUDGET[lvl];
  if (budget === -1) return 16384;
  return budget > 0 ? budget : 0;
}

/**
 * Gemini 3 takes thinkingLevel instead of a budget. null = leave the field
 * out (budget 0 or auto: the model's default).
 */
function geminiLevelFromBudget(budget) {
  if (!Number.isFinite(budget) || budget === 0) return null;
  if (budget < 0 || budget > 8192) return 'high';
  return budget > 2048 ? 'medium' : 'low';
}

module.exports = { LEVELS, level, anthropicEffort, openaiEffort, geminiBudget, geminiOutputExtra, geminiLevelFromBudget };
