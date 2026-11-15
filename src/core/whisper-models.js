/**
 * Whisper model catalog shared by the speech service and KnOwly Settings.
 *
 * Weights are downloaded once, the first time a model is used (or with
 * "Завантажити" in KnOwly Settings), into the userData `.whisper-models`
 * folder, and reused from there on every start. They are never shipped with
 * the app or kept in git.
 *
 * "auto" picks the best model the machine runs fast:
 *   - NVIDIA GPU with a CUDA build of PyTorch and >= 5 GB of video memory
 *     -> turbo (large-v3-turbo): near large-v3 quality for Ukrainian
 *   - otherwise -> small: the largest model that stays quick on a CPU
 *
 * Memory and speed, measured on an RTX 4060 Laptop (8 GB) and a Ryzen 7
 * 7435HS for a 7 s phrase (others estimated from the parameter count):
 *   small  GPU 1.0 GB, 0.6 s   CPU 2.3 s
 *   turbo  GPU 3.3 GB, 0.4 s   CPU 6.7 s
 *
 * Works both as a CommonJS module and as a plain <script> (window.KnowlyWhisperModels).
 */
(function (root) {
const MODELS = [
  { id: 'tiny', file: 'tiny.pt', sizeMb: 75, vramGb: 0.5, ramGb: 1, cpu: 'fast', label: 'tiny', note: 'найшвидша, слабо розуміє українську' },
  { id: 'base', file: 'base.pt', sizeMb: 145, vramGb: 0.6, ramGb: 1, cpu: 'fast', label: 'base', note: 'швидка, якість нижче середньої' },
  { id: 'small', file: 'small.pt', sizeMb: 485, vramGb: 1.0, ramGb: 2, cpu: 'ok', label: 'small', note: 'найкраща без відеокарти' },
  { id: 'medium', file: 'medium.pt', sizeMb: 1530, vramGb: 3.5, ramGb: 5, cpu: 'slow', label: 'medium', note: 'повільніша за turbo' },
  { id: 'turbo', file: 'large-v3-turbo.pt', sizeMb: 1620, vramGb: 3.3, ramGb: 5, cpu: 'slow', label: 'turbo', note: 'найкраща з відеокартою' },
  { id: 'large-v3', file: 'large-v3.pt', sizeMb: 3090, vramGb: 6.6, ramGb: 8, cpu: 'unusable', label: 'large-v3', note: 'максимальна якість, лише для потужної відеокарти' }
];

const DEFAULT_MODEL = 'auto';
// turbo needs 3.3 GB; the desktop, browser and games hold some video memory too
const AUTO_TURBO_MIN_VRAM_GB = 5;

/** Model actually loaded for a setting ("auto" depends on the GPU). */
function resolveModel(name, hasCuda, vramGb = null) {
  const id = String(name || DEFAULT_MODEL).trim().toLowerCase();
  if (!id || id === 'auto') {
    const bigEnough = vramGb === null || vramGb === undefined || vramGb >= AUTO_TURBO_MIN_VRAM_GB;
    return hasCuda && bigEnough ? 'turbo' : 'small';
  }
  return id;
}

function modelInfo(id) {
  return MODELS.find((m) => m.id === id) || null;
}

/**
 * Will this model run well here? Returns { level: 'ok' | 'warn' | 'bad', text }.
 * device: 'cuda' or 'cpu' (what will actually be used); vramGb / ramGb: totals.
 */
function assessModel(id, { device, vramGb, ramGb } = {}) {
  const m = modelInfo(id);
  if (!m) return { level: 'ok', text: '' };
  if (ramGb && ramGb < m.ramGb + 2) {
    return { level: 'bad', text: `${m.id}: замало оперативної пам'яті (${ramGb} ГБ)`, detail: `Потрібно ~${m.ramGb} ГБ вільної оперативної пам'яті` };
  }
  if (device === 'cuda') {
    if (vramGb && vramGb < m.vramGb + 0.5) {
      return { level: 'bad', text: `${m.id} не влізе у ${vramGb} ГБ відеопам'яті`, detail: `Оберіть ${vramGb >= 2 ? 'small' : 'base'} або процесор` };
    }
    if (vramGb && vramGb < m.vramGb + 2) {
      return { level: 'warn', text: `${m.id} займе майже всю відеопам'ять`, detail: `На ${vramGb} ГБ ігри чи інші програми можуть не вміститися поруч` };
    }
    return { level: 'ok', text: '' };
  }
  if (m.cpu === 'unusable') return { level: 'bad', text: `${m.id} на процесорі дуже повільна`, detail: 'Оберіть small або відеокарту' };
  if (m.cpu === 'slow') return { level: 'warn', text: `${m.id} на процесорі повільна (~7 с)`, detail: 'Для процесора краще small (~2 с на фразу)' };
  return { level: 'ok', text: '' };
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

  const api = { MODELS, DEFAULT_MODEL, AUTO_TURBO_MIN_VRAM_GB, resolveModel, modelInfo, assessModel, normalizeLanguage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KnowlyWhisperModels = api;
})(typeof window !== 'undefined' ? window : null);
