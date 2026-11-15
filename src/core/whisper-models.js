/**
 * Whisper model catalog shared by the speech service and KnOwly Settings.
 *
 * Weights are never shipped with the app or kept in git: Whisper downloads a
 * model into the userData `.whisper-models` folder the first time it is used
 * (or when "Завантажити" is pressed in KnOwly Settings).
 *
 * "auto" picks the best model the machine can run fast:
 *   - NVIDIA GPU with a CUDA build of PyTorch -> turbo (large-v3-turbo):
 *     near large-v3 quality for Ukrainian, ~0.5-1 s per phrase on a laptop GPU
 *   - CPU only -> small: the largest model that still answers in a few seconds
 */

const MODELS = [
  { id: 'tiny', file: 'tiny.pt', sizeMb: 75, label: 'tiny', note: 'найшвидша, слабо розуміє українську' },
  { id: 'base', file: 'base.pt', sizeMb: 145, label: 'base', note: 'швидка, якість нижче середньої' },
  { id: 'small', file: 'small.pt', sizeMb: 485, label: 'small', note: 'найкраща без відеокарти', cpuPick: true },
  { id: 'medium', file: 'medium.pt', sizeMb: 1530, label: 'medium', note: 'добре, але повільніша за turbo' },
  { id: 'turbo', file: 'large-v3-turbo.pt', sizeMb: 1620, label: 'turbo', note: 'найкраща з відеокартою: майже якість large-v3, у кілька разів швидша', gpuPick: true },
  { id: 'large-v3', file: 'large-v3.pt', sizeMb: 3090, label: 'large-v3', note: 'максимальна якість, потрібно 10 ГБ відеопам\'яті' }
];

const DEFAULT_MODEL = 'auto';

/** Model actually loaded for a setting ("auto" depends on the GPU). */
function resolveModel(name, hasCuda) {
  const id = String(name || DEFAULT_MODEL).trim().toLowerCase();
  if (!id || id === 'auto') return hasCuda ? 'turbo' : 'small';
  return id;
}

function modelInfo(id) {
  return MODELS.find((m) => m.id === id) || null;
}

/**
 * Whisper language code from what a user may type. "ua" is the country code
 * (Whisper rejects it with "Unsupported language"); the language is "uk".
 */
function normalizeLanguage(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return 'uk';
  const aliases = {
    ua: 'uk', 'uk-ua': 'uk', ukr: 'uk', ukrainian: 'uk', 'українська': 'uk',
    en: 'en', 'en-us': 'en', 'en-gb': 'en', english: 'en',
    detect: 'auto'
  };
  return aliases[v] || v;
}

module.exports = { MODELS, DEFAULT_MODEL, resolveModel, modelInfo, normalizeLanguage };
