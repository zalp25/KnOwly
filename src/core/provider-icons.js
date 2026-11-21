/**
 * Logos of AI and speech providers (assets/providers/, sources in its
 * README.md). Dual-use: CommonJS and a plain <script> (window.KnowlyProviderIcons).
 *
 * Single-colour marks (mono) are drawn with a CSS mask in the current text
 * colour, so they stay visible in dark and light themes; colour marks are
 * plain images. Styles: src/styles/provider-icons.css (.prov-icon).
 *
 * Ids: providers.js (gemini, anthropic, openai), OPENAI_PRESETS names via
 * PRESET_IDS, speech engines (whisper, azure, stt/catalog.js ids).
 */
(function (root) {
  const ICONS = {
    gemini: { file: 'gemini.svg' },
    anthropic: { file: 'claude.svg' },
    openai: { file: 'openai.svg', mono: true },
    openrouter: { file: 'openrouter.svg', mono: true },
    deepseek: { file: 'deepseek.svg' },
    groq: { file: 'groq.svg' },
    ollama: { file: 'ollama.svg', mono: true },
    lmstudio: { file: 'lmstudio.svg', mono: true },
    whisper: { file: 'openai.svg', mono: true }, // Whisper is OpenAI's model, run locally
    azure: { file: 'azure.svg' },
    soniox: { file: 'soniox.svg' },
    elevenlabs: { file: 'elevenlabs.svg', mono: true },
    speechmatics: { file: 'speechmatics.svg', mono: true }
  };
  // OpenAI-compatible services (providers.js OPENAI_PRESETS keys) → icon id
  const PRESET_IDS = {
    OpenAI: 'openai', OpenRouter: 'openrouter', DeepSeek: 'deepseek', Groq: 'groq',
    'Ollama (локально)': 'ollama', 'LM Studio (локально)': 'lmstudio'
  };
  // Lower-case provider names as they appear in usage rows (usage.json keys)
  const ALIASES = { claude: 'anthropic', 'openai-compatible': 'openai', 'ollama (локально)': 'ollama', 'lm studio (локально)': 'lmstudio', 'lm studio': 'lmstudio' };

  function resolve(id) {
    if (!id) return null;
    if (ICONS[id]) return id;
    if (PRESET_IDS[id]) return PRESET_IDS[id];
    const low = String(id).toLowerCase();
    return ICONS[low] ? low : (ALIASES[low] || null);
  }

  /** DOM element for a provider icon, or null when unknown. base = path to assets/providers/. */
  function element(id, base = '../assets/providers/', className = '') {
    const key = resolve(id);
    if (!key || typeof document === 'undefined') return null;
    const icon = ICONS[key];
    // Absolute: a relative url() inside a CSS variable would resolve against
    // provider-icons.css (src/styles/), not against the page
    const url = new URL(`${base}${icon.file}`, document.baseURI).href;
    let node;
    if (icon.mono) {
      node = document.createElement('span');
      node.style.setProperty('--icon', `url("${url}")`);
      node.setAttribute('role', 'img');
    } else {
      node = document.createElement('img');
      node.src = url;
      node.alt = '';
    }
    node.className = `prov-icon${icon.mono ? ' mono' : ''}${className ? ` ${className}` : ''}`;
    node.dataset.providerIcon = key;
    return node;
  }

  /** Replace every [data-provider-icon] placeholder under rootNode with the real icon. */
  function hydrate(rootNode, base) {
    if (!rootNode || !rootNode.querySelectorAll) return;
    rootNode.querySelectorAll('[data-provider-icon]:not(.prov-icon)').forEach((ph) => {
      const node = element(ph.dataset.providerIcon, base, ph.className);
      if (node) ph.replaceWith(node);
    });
  }

  const api = { ICONS, PRESET_IDS, resolve, element, hydrate };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.KnowlyProviderIcons = api;
})(typeof window !== 'undefined' ? window : null);
