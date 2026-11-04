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

module.exports = {
  SOURCE_LABELS,
  SPEAKER_SOURCES_DIRECTIVE,
  RESPONSE_LANGUAGE_DIRECTIVE,
  WHISPER_INITIAL_PROMPT,
  TRANSCRIPTION_HALLUCINATIONS
};
