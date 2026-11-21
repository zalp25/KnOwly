const path = require('path');

class ConfigManager {
  constructor() {
    this.loadConfiguration();
  }

  loadConfiguration() {
    this.config = {
      window: {
        minWidth: 300,
        minHeight: 400,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          preload: path.join(__dirname, '..', 'preload', 'preload.js')
        }
      },

      llm: {
        gemini: {
          // Override with GEMINI_MODEL in .env.
          model: 'gemini-3.1-flash-lite',
          // Tried in order when the primary is overloaded (503) or stalls.
          // gemini-2.5-flash-lite was removed: Google retired it (404), and
          // retrying it added ~6s to every failover.
          fallbackModels: ['gemini-3.5-flash-lite', 'gemini-3.5-flash'],
          maxRetries: 3,
          timeout: 30000,
          // Idle timeout for streamed answers (time without any new chunk).
          streamTimeout: 12000,
          fallbackEnabled: true,
          enableFallbackMethod: true,
          generation: {
            temperature: 0.7,
            topK: 32,
            topP: 0.9,
            maxOutputTokens: 4096,
            thinkingConfig: { thinkingBudget: 0 }
          }
        }
      },

      speech: {
        provider: 'azure',
        // Also capture desktop/system sound (the other person in a call, a
        // lecture video...) as a separate, labelled source. Windows only.
        // Override with CAPTURE_SYSTEM_AUDIO=false.
        captureSystemAudio: true,
        azure: {
          language: 'en-US',
          enableDictation: true,
          enableAudioLogging: false,
          outputFormat: 'detailed'
        },
        whisper: {
          model: 'auto', // turbo with an NVIDIA GPU, small on the CPU (src/core/whisper-models.js)
          // A fixed language is far more accurate than 'auto' (auto-detect
          // often mislabels Ukrainian as Russian). New users: English;
          // KnOwly Settings → Слухання → Мова changes it.
          language: 'en',
          // Biases decoding towards Ukrainian spelling + English tech terms.
          // The hint follows the Whisper language (core/language.js whisperInitialPrompt);
          // override with WHISPER_INITIAL_PROMPT, "none" disables it.
          // segmentMs is the legacy fixed-window size and now acts as the
          // hard upper bound for a single utterance when VAD is enabled.
          segmentMs: 4000,
          // Voice-activity-detection driven segmentation. Instead of cutting
          // audio on a blind timer (which splits sentences mid-word), we flush
          // a segment when the speaker pauses. This makes transcription align
          // with natural utterance boundaries.
          vadEnabled: true,
          // Trailing silence (ms) that ends an utterance and triggers a flush.
          silenceHangoverMs: 700,
          // Minimum accumulated speech (ms) before a pause counts as an
          // utterance — guards against coughs/clicks producing empty flushes.
          minUtteranceMs: 350,
          // Hard cap (ms): force-flush a long monologue even without a pause.
          maxUtteranceMs: 15000,
          // Pre-roll (ms) of audio kept before speech onset so the first
          // syllable isn't clipped when we start capturing.
          preRollMs: 300,
          // Absolute RMS energy floor (normalized 0..1). Energy below this is
          // always treated as silence regardless of the adaptive noise floor.
          vadEnergyFloor: 0.008
        }
      },

      session: {
        maxMemorySize: 1000,
        compressionThreshold: 500
      },

      stealth: {
        noAttachConsole: true
      }
    };
  }

  get(keyPath) {
    return keyPath.split('.').reduce((obj, key) => obj?.[key], this.config);
  }

  getApiKey(service) {
    const envKey = `${service.toUpperCase()}_API_KEY`;
    return process.env[envKey];
  }

}

module.exports = new ConfigManager();
