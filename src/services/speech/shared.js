/**
 * Helpers shared by speech.service.js and its modules in this folder.
 */
const path = require('path');
const { spawn } = require('child_process');
const logger = require('../../core/logger').createServiceLogger('SPEECH');

// Repo / app root: a relative WHISPER_COMMAND or WHISPER_PYTHON (".venv-whisper/...")
// is meant relative to it, not to whatever folder the app was started from.
const APP_ROOT = path.resolve(__dirname, '..', '..', '..');

// Both are loaded on first use, not at startup: the Azure SDK only when Azure
// is the provider, the recorder only when the native mic path records.
let recorder;
function loadRecorder() {
  if (recorder === undefined) {
    try {
      recorder = require('node-record-lpcm16');
    } catch (error) {
      recorder = null;
      logger.warn('Local audio recorder dependency unavailable', { error: error.message });
    }
  }
  return recorder;
}

/**
 * spawnSync's result shape ({ status, stdout, stderr, error }) without
 * blocking the main process: the Whisper probes start Python, which takes
 * 0.2 s warm and seconds with a cold disk cache.
 */
function runProbe(command, args, { timeout = 8000, env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      // No shell: see _probeWhisperModuleFast.
      child = spawn(command, args, { windowsHide: true, ...(env && { env }) });
    } catch (error) {
      resolve({ status: null, stdout: '', stderr: '', error });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, ...result });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) { /* already gone */ }
      finish({ status: null, error: new Error(`Probe timed out after ${timeout} ms`) });
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (error) => finish({ status: null, error }));
    child.on('close', (status) => finish({ status, error: null }));
  });
}

// The persistent Whisper worker (Python + torch) starts this long after the
// client is ready, so it does not compete with the windows for the disk.
const WORKER_START_DELAY_MS = 2000;
const WHISPER_PROMPT_TERMS = 30; // note terms added to the Whisper initial prompt

module.exports = { APP_ROOT, loadRecorder, runProbe, WORKER_START_DELAY_MS, WHISPER_PROMPT_TERMS };
