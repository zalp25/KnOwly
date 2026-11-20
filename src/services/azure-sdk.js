/**
 * The Azure Speech SDK, loaded on first use. It is ~400 files: requiring it
 * at startup cost 0.2 s warm and up to ~9 s with a cold disk cache, even for
 * Whisper-only setups that never touch it.
 */
const logger = require('../core/logger').createServiceLogger('SPEECH');

let sdk;

/** @returns {object|null} the SDK, or null when it is not installed */
function loadAzureSpeechSdk() {
  if (sdk === undefined) {
    try {
      sdk = require('microsoft-cognitiveservices-speech-sdk');
    } catch (error) {
      sdk = null;
      logger.warn('Azure Speech SDK unavailable', { error: error.message });
    }
  }
  return sdk;
}

module.exports = { loadAzureSpeechSdk };
