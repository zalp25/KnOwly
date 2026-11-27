/**
 * Helpers shared by llm.service.js and its modules in this folder.
 */
/** AUTO_SCREENSHOT=auto (default): the AI may ask for a screenshot of the screen. */
function autoScreenshotEnabled() {
  return String(process.env.AUTO_SCREENSHOT || 'auto').toLowerCase() !== 'off';
}

/** A streamed answer already reached the screen: retrying would duplicate text and cost. */
class PartialStreamError extends Error {
  constructor(cause) {
    super(cause && cause.message ? cause.message : String(cause));
    this.name = 'PartialStreamError';
    this.cause = cause;
  }
}

// Voice filter (classifyUtterance): a question mark or a question / request
// word near the start means "answer" without asking the model.
const QUESTION_HINT = /\?|^(?:\S+\s+){0,4}(що|як|чому|навіщо|нащо|коли|де|куди|звідки|хто|який|яка|яке|які|котр\S*|скільки|чи|поясни\S*|розкаж\S*|напиш\S*|покаж\S*|порівня\S*|наведи|допомож\S*|переклад\S*|розв'?яж\S*|дай|назви|визнач\S*|опиши|можеш|можете|что|как|почему|зачем|какой|какая|какие|сколько|объясн\S*|расскаж\S*|напиши|помоги|what|how|why|when|where|who|which|explain|tell|write|show|compare|solve|help|define|describe|translate|can you|could you|give me|list)(?=[\s,.:;!…]|$)/iu;
// (\b is ASCII-only in JS, so word ends are spelled out above.) Utterances made
// only of these words are filler: no call, no answer.
const FILLER_WORDS = new Set(('ага угу ок окей ok okay так ні ну ясно зрозуміло зрозумів зрозуміла дякую спасибі добре ' +
  'ладно хм ем еее да понял поняла спасибо yeah yes no right sure thanks ясненько супер класно ну так').split(' '));
const isFiller = (text) => {
  const words = text.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.every((w) => FILLER_WORDS.has(w));
};

module.exports = { autoScreenshotEnabled, PartialStreamError, QUESTION_HINT, FILLER_WORDS, isFiller };
