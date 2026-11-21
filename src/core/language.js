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

const RESPONSE_LANGUAGE_DIRECTIVE = `## Мова відповіді (обов'язково)
- Завжди відповідай українською мовою: пояснення, кроки, висновки.
- Код, назви функцій/змінних, ключові слова мов програмування та усталені англійські терміни (Big O, two pointers, sliding window тощо) залишай англійською.
- Вхідний текст часто є автоматичною транскрипцією мовлення: можливі помилки розпізнавання, відсутність розділових знаків, зрідка російські слова або англійські терміни, записані кирилицею (наприклад «бінарі сьорч», «хеш мапа», «лінкед ліст»). Розумій зміст за контекстом і мовчки виправляй такі помилки, не коментуючи їх.
- Навіть якщо запит частково російською чи англійською — відповідай українською.`;

const WHISPER_INITIAL_PROMPT =
  'Розмова українською мовою про програмування та алгоритми. ' +
  'Масив, рядок, хеш-таблиця, стек, черга, зв\'язний список, дерево, граф, рекурсія, ' +
  'динамічне програмування, binary search, two pointers, sliding window, ' +
  'Python, C++, Java, JavaScript, O(n log n).';

/**
 * English tech terms that come up inside Ukrainian speech. Streaming
 * providers get them as vocabulary (Soniox context terms, ElevenLabs
 * keyterms, Speechmatics additional_vocab, Azure phrase list) so they are
 * spelled in Latin script instead of being transliterated.
 */
const TECH_TERMS = [
  'Python', 'JavaScript', 'TypeScript', 'Java', 'C++', 'C#', 'Go', 'Rust', 'Kotlin', 'SQL',
  'React', 'Node.js', 'Docker', 'Kubernetes', 'Git', 'GitHub', 'Linux', 'API', 'REST', 'JSON',
  'HTTP', 'frontend', 'backend', 'framework', 'deploy', 'commit', 'pull request', 'merge',
  'binary search', 'two pointers', 'sliding window', 'hash map', 'linked list', 'stack', 'queue',
  'heap', 'graph', 'BFS', 'DFS', 'dynamic programming', 'recursion', 'Big O', 'O(n log n)',
  'machine learning', 'neural network', 'LLM', 'prompt', 'dataset', 'NumPy', 'pandas', 'MATLAB'
];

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

const SPEAKER_SOURCES_DIRECTIVE = `## Хто говорить
Транскрипція розмічена за джерелом звуку:
- [${SOURCE_LABELS.system}] — системний звук комп'ютера: інша людина у дзвінку, лектор, відео тощо.
- [${SOURCE_LABELS.mic}] — мікрофон: людина, яка сидить за комп'ютером і якій ти допомагаєш.
Правила:
- Ти допомагаєш саме користувачеві. Репліки співрозмовника — це контекст: запитання, умови задач, пояснення, на які користувачеві треба зреагувати.
- Якщо співрозмовник ставить запитання чи дає задачу — допоможи користувачеві з відповіддю на неї.
- Якщо користувач звертається з власним запитанням — відповідай на нього.
- Розмітка за джерелом, а не за голосом: якщо репліка користувача майже дослівно повторює щойно сказане співрозмовником, це луна з динаміків у мікрофон — ігноруй її.`;

/**
 * Voice requests: the text comes from speech recognition (Whisper / Azure)
 * and may contain misheard words. The model fixes them silently, using the
 * knowledge base and the conversation, inside the same request: no extra
 * round trip, so the answer is not slower.
 */
const TRANSCRIPTION_ERRORS_DIRECTIVE = `## Помилки розпізнавання мови
Текст запитання отримано автоматичним розпізнаванням мовлення, тож окремі слова можуть бути розпізнані неправильно: схожі за звучанням слова, терміни й позначення, записані кирилицею або «на слух» («ес зал» замість S_зал, «хеш меп» замість hash map, «пі вел'ю» замість p-value), пропущені чи злиті слова, неточні числа.
Перед відповіддю подумки (без окремого розбору у відповіді):
- знайди слова, які погано вписуються в зміст запитання;
- звір їх із термінами, формулами й позначеннями з бази знань (якщо вона є), з попередніх реплік розмови та з теми, і обери найімовірніше значення;
- відповідай на виправлене запитання.
Якщо заміна змінює суть запитання (інший термін чи показник), почни відповідь одним коротким рядком: «Розумію як: …». Якщо зміст однозначний, нічого про розпізнавання не пиши. Якщо варіантів кілька й вони рівноймовірні, відповідай на найімовірніший і одним реченням назви інший.`;

const normalizeSpeech = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
const PROMPT_TERMS = new Set(
  WHISPER_INITIAL_PROMPT.split(/[.,]/).map(normalizeSpeech).filter((t) => t && t.split(' ').length <= 3)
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
  WHISPER_INITIAL_PROMPT,
  TECH_TERMS,
  TRANSCRIPTION_HALLUCINATIONS
};
