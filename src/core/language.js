/**
 * Single place for everything language-related (Ukrainian-first).
 *
 * - RESPONSE_LANGUAGE_DIRECTIVE is appended to the system instruction of
 *   every Gemini request (see LLMService.applyResponseLanguage).
 * - WHISPER_INITIAL_PROMPT biases local Whisper towards Ukrainian spelling
 *   and towards correct spelling of common English tech terms.
 * - TRANSCRIPTION_HALLUCINATIONS are phrases Whisper tends to invent on
 *   silence/noise for uk/ru audio; they are dropped like the English ones.
 */

/**
 * Answer language (KnOwly Settings → Відповіді → Мова відповідей, .env
 * ANSWER_LANGUAGE = uk | en | auto). The system prompt is English to save
 * tokens; this section, placed last, is what sets the language of the answer.
 */
const ANSWER_LANGUAGES = ['uk', 'en', 'auto'];
function answerLanguage(env = process.env) {
  const v = String(env.ANSWER_LANGUAGE || '').trim().toLowerCase();
  return ANSWER_LANGUAGES.includes(v) ? v : 'en';
}
const LANGUAGE_NAMES = { uk: 'Ukrainian', en: 'English' };
function responseLanguageDirective(env = process.env) {
  const lang = answerLanguage(env);
  const keep = '- Keep code, identifiers, commands and established English technical terms (Big O, two pointers, sliding window…) as they are.';
  const note = '- These instructions and the knowledge base may be in another language; that never changes the language of the answer.';
  if (lang === 'auto') {
    return `## Response language (mandatory)
- Answer in the language of the user's latest question (Ukrainian, English, Russian…). If it mixes languages, use the dominant one.
- Speech recognition may spell English terms in Cyrillic or mishear a few words; that does not change the language of the question.
${note}
${keep}`;
  }
  return `## Response language (mandatory)
- Always answer in ${LANGUAGE_NAMES[lang]}: explanations, steps and conclusions, whatever language the question is in.
${note}
${keep}`;
}
// Kept for callers that want the current directive as a value
const RESPONSE_LANGUAGE_DIRECTIVE = responseLanguageDirective();

// Whisper initial prompt: biases spelling towards the subject's terms. It must
// match the recognition language (a Ukrainian hint pulls English speech
// towards Ukrainian spelling), see whisperInitialPrompt().
const WHISPER_INITIAL_PROMPTS = {
  uk: 'Розмова українською мовою про програмування та алгоритми. ' +
    'Масив, рядок, хеш-таблиця, стек, черга, зв\'язний список, дерево, граф, рекурсія, ' +
    'динамічне програмування, binary search, two pointers, sliding window, ' +
    'Python, C++, Java, JavaScript, O(n log n).',
  en: 'A conversation about programming and algorithms. Array, string, hash table, stack, queue, ' +
    'linked list, tree, graph, recursion, dynamic programming, binary search, two pointers, ' +
    'sliding window, Python, C++, Java, JavaScript, O(n log n).'
};
const WHISPER_INITIAL_PROMPT = WHISPER_INITIAL_PROMPTS.uk;
function whisperInitialPrompt(language) {
  const l = String(language || '').toLowerCase();
  if (l === 'uk' || l === 'ua' || l === 'ru') return WHISPER_INITIAL_PROMPTS.uk;
  if (l === 'auto') return ''; // no bias when the language is detected
  return WHISPER_INITIAL_PROMPTS.en;
}

/**
 * English tech terms that come up inside Ukrainian speech. Streaming
 * providers get them as vocabulary (Soniox context terms, ElevenLabs
 * keyterms, Speechmatics additional_vocab, Azure phrase list) so they are
 * spelled in Latin script instead of being transliterated.
 */
const TECH_TERMS = [
  'Python', 'JavaScript', 'TypeScript', 'Java', 'C++', 'C#', 'Go', 'Rust', 'Kotlin', 'SQL', 'NoSQL',
  'PostgreSQL', 'MySQL', 'MongoDB', 'Redis', 'database', 'query', 'index', 'transaction',
  'React', 'Node.js', 'Docker', 'Kubernetes', 'Git', 'GitHub', 'Linux', 'API', 'REST', 'JSON',
  'HTTP', 'frontend', 'backend', 'framework', 'deploy', 'commit', 'pull request', 'merge',
  'binary search', 'two pointers', 'sliding window', 'hash map', 'linked list', 'stack', 'queue',
  'heap', 'graph', 'BFS', 'DFS', 'dynamic programming', 'recursion', 'Big O', 'O(n log n)',
  'machine learning', 'neural network', 'LLM', 'prompt', 'dataset', 'NumPy', 'pandas', 'MATLAB'
];

/**
 * How English acronyms sound when read by Ukrainian / Russian speakers (or a
 * TTS voice): cloud recognizers that support it (Speechmatics additional_vocab
 * sounds_like) map these sounds to the term instead of the nearest word.
 */
const TERM_SOUNDS = {
  SQL: ['ес кю ель', 'ескюель', 'еск юель', 'сіквел', 'сиквел', 'эс кью эль'],
  NoSQL: ['ноу ес кю ель', 'ноу ескюель', 'ноу еск юель', 'ноу сіквел', 'ноу сиквел', 'но эс кью эль'],
  MySQL: ['май ес кю ель', 'май сіквел', 'май сиквел'],
  PostgreSQL: ['постгрес', 'постгре ес кю ель', 'постгрес кю ель'],
  API: ['ей пі ай', 'апі', 'эй пи ай', 'апи'],
  JSON: ['джейсон', 'джсон'],
  HTTP: ['ейч ті ті пі', 'эйч ти ти пи'],
  BFS: ['бі еф ес', 'би эф эс'],
  DFS: ['ді еф ес', 'ди эф эс'],
  LLM: ['ел ел ем', 'эл эл эм'],
  'C++': ['сі плюс плюс', 'си плюс плюс'],
  'C#': ['сі шарп', 'си шарп'],
  GitHub: ['гітхаб', 'гитхаб']
};

const TRANSCRIPTION_HALLUCINATIONS = [
  // Ukrainian
  'дякую за перегляд',
  'дякуємо за перегляд',
  'дякую за увагу',
  'підписуйтесь на канал',
  'підписуйтеся на канал',
  'продовження далі',
  'субтитри створено спільнотою amara org',
  'субтитри зроблені спільнотою amara org',
  // Russian (Whisper often emits these on silence)
  'спасибо за просмотр',
  'продолжение следует',
  'субтитры сделал dimatorzok',
  'субтитры создавал dimatorzok',
  'редактор субтитров а синецкая корректор а егорова'
];

// Speaker labels by audio source (not by voice): system sound vs microphone.
const SOURCE_LABELS = {
  system: 'Співрозмовник',
  mic: 'Користувач'
};

const SPEAKER_SOURCES_DIRECTIVE = `## Who is speaking
The transcript is labelled by audio source, not by voice:
- [${SOURCE_LABELS.system}] — the computer's system audio: the other person in a call, a lecturer, a video.
- [${SOURCE_LABELS.mic}] — the microphone: the person at the computer, whom you are helping.
Rules:
- You help the user. The other speaker's lines are context: questions, task statements and explanations the user has to respond to.
- If the other speaker asks a question or sets a task, help the user answer it.
- If the user asks their own question, answer it.
- If a user line nearly repeats what the other speaker just said, it is echo from the speakers into the microphone: ignore it.`;

/**
 * Voice requests: the text comes from speech recognition (Whisper / Azure)
 * and may contain misheard words. The model fixes them silently, using the
 * knowledge base and the conversation, inside the same request: no extra
 * round trip, so the answer is not slower.
 */
const TRANSCRIPTION_ERRORS_DIRECTIVE = `## Speech recognition errors (important)
The question was produced by automatic speech recognition and is often garbled. Expect:
- misheard and similar-sounding words; terms, formulas and symbols spelled by ear, often in Cyrillic ("хеш меп" = hash map, "пі вел'ю" = p-value, "ес зал" = S_зал);
- split, merged or missing words, wrong numbers and units, no punctuation, sentences cut in the middle;
- a few words from another speaker, speaker echo or background noise mixed in;
- false technical terms: the recognizer is biased towards a fixed vocabulary (stack, heap, merge, DFS, BFS, hash map…), so an unclear word is often replaced by one of these even when the speaker meant something else;
- English acronyms read letter by letter with Ukrainian or Russian pronunciation ("ес-кю-ель" / "еск'юель" = SQL, "ноу ес-кю-ель" = NoSQL, "ей-пі-ай" = API, "джейсон" = JSON).
Treat the text as a noisy hint of what was asked. Before answering, silently:
- find the words that do not fit the meaning of the question;
- match them against the terms, formulas and symbols of the knowledge base (if any), the earlier conversation and the topic, and pick the most likely intended meaning;
- prefer the reading that makes a natural, common question ("difference between SQL and NoSQL" over "difference between heap and no merge"), judging by sound similarity, not by the literal words;
- answer the corrected question.
Never show this reasoning: no weighing of readings, no "or", "better", "actually" about the wording. Do not quote or discuss recognition errors.
Only if your correction changes what is asked (another term or quantity), start with exactly one short line with the corrected question, labelled in the answer language ("Розумію як: …" in Ukrainian, "Understood as: …" in English), then go straight to the answer. If two readings are equally likely, answer the more likely one and mention the other in one sentence at the end.`;

const normalizeSpeech = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
const PROMPT_TERMS = new Set(
  Object.values(WHISPER_INITIAL_PROMPTS).join('. ').split(/[.,]/).map(normalizeSpeech).filter((t) => t && t.split(' ').length <= 3)
);

/**
 * Last guard against recognizer artifacts before a transcript reaches the
 * chat or the AI: sentences that are just the Whisper prompt's term list
 * (Whisper echoes it on noise), repetition loops ("стек, черга, стек,
 * черга…") and the same sentence twice in a row.
 */
function cleanTranscript(text) {
  let out = String(text || '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  // Repetition loops: the same chunk (8+ chars) three or more times in a row
  out = out.replace(/(\S.{7,}?)(?:[\s,;.]+\1){2,}/gu, '$1');
  const kept = [];
  for (const sentence of out.split(/(?<=[.!?…])\s+/)) {
    const parts = sentence.split(/[,;]/).map(normalizeSpeech).filter(Boolean);
    const promptHits = parts.filter((p) => PROMPT_TERMS.has(p)).length;
    if (parts.length >= 3 && promptHits / parts.length >= 0.6) continue;
    const norm = normalizeSpeech(sentence);
    if (!norm) continue;
    if (kept.length && normalizeSpeech(kept[kept.length - 1]) === norm) continue;
    kept.push(sentence);
  }
  return kept.join(' ').trim();
}

module.exports = {
  cleanTranscript,
  SOURCE_LABELS,
  SPEAKER_SOURCES_DIRECTIVE,
  TRANSCRIPTION_ERRORS_DIRECTIVE,
  RESPONSE_LANGUAGE_DIRECTIVE,
  responseLanguageDirective,
  answerLanguage,
  ANSWER_LANGUAGES,
  WHISPER_INITIAL_PROMPT,
  WHISPER_INITIAL_PROMPTS,
  whisperInitialPrompt,
  TECH_TERMS,
  TERM_SOUNDS,
  TRANSCRIPTION_HALLUCINATIONS
};
