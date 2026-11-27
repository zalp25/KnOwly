/**
 * SpeechService mixin: local Whisper settings and set-up: model, language, device,
 * initial prompt (with the note terms), VAD numbers, capture mode, finding Python and
 * the whisper module, the persistent worker.
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const logger = require('../../core/logger').createServiceLogger('SPEECH');
const config = require('../../core/config');
const whisperModels = require('../../core/whisper-models');
const stt = require('../stt');
const { APP_ROOT, runProbe, WHISPER_PROMPT_TERMS } = require('./shared');

module.exports = {
  /** Model setting as configured: a model name or "auto" (resolved by the worker). */
  _getWhisperModel() {
    return String(this._getSetting('whisperModel') || process.env.WHISPER_MODEL || config.get('speech.whisper.model') || whisperModels.DEFAULT_MODEL).trim().toLowerCase();
  },

  _getWhisperModelDir() {
    const configured = this._getSetting('whisperModelDir') || process.env.WHISPER_MODEL_DIR || '';
    // Honor an absolute configured dir. Empty or relative values (the old
    // `.whisper-models` default resolved against an unstable cwd) are replaced
    // with the stable userData location the installer downloads weights into,
    // so --model_dir and download_root always agree.
    if (configured && path.isAbsolute(configured)) {
      return configured;
    }
    return this._getUserDataModelDir() || configured;
  },

  /**
   * Absolute model-weights dir under Electron userData — matches
   * WhisperInstaller.modelDir so transcription finds downloaded models.
   */
  _getUserDataModelDir() {
    try {
      const { app } = require('electron');
      return path.join(app.getPath('userData'), '.whisper-models');
    } catch (_) {
      return '';
    }
  },

  _getWhisperInitialPrompt() {
    // An explicit WHISPER_INITIAL_PROMPT wins; otherwise the hint matches the language
    const value = process.env.WHISPER_INITIAL_PROMPT || require('../../core/language').whisperInitialPrompt(this._getWhisperLanguage()) || '';
    if (value.trim().toLowerCase() === 'none') return '';
    // Whisper's prompt is short (~224 tokens): the language hint plus the top
    // terms of the active notes (SPEECH_VOCAB_FROM_NOTES), not the whole list.
    if (process.env.WHISPER_INITIAL_PROMPT || !require('../../core/knowledge-terms').enabled()) return value.trim();
    const terms = stt.getNoteTerms().slice(0, WHISPER_PROMPT_TERMS);
    return terms.length ? `${value.trim()} ${terms.join(', ')}.` : value.trim();
  },

  _getWhisperLanguage() {
    return whisperModels.normalizeLanguage(this._getSetting('whisperLanguage') || process.env.WHISPER_LANGUAGE || config.get('speech.whisper.language') || 'uk');
  },

  /**
   * Absolute path for a configured file. Relative values are tried against the
   * app root first, then the current folder; the first that exists wins.
   */
  _resolveLocalPath(value) {
    const normalized = path.normalize(value);
    if (path.isAbsolute(normalized)) return normalized;
    const candidates = [path.resolve(APP_ROOT, normalized), path.resolve(normalized)];
    return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
  },

  /** The repo-local venv a developer setup creates (`.venv-whisper` next to package.json). */
  _getAppRootWhisperCandidate() {
    const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
    const ext = process.platform === 'win32' ? '.exe' : '';
    const python = path.join(APP_ROOT, '.venv-whisper', binDir, `python${ext}`);
    return fs.existsSync(python) ? { command: python, baseArgs: ['-m', 'whisper'] } : null;
  },

  /**
   * Real interpreter path behind a launcher on PATH (`py -3`, `python`), so the
   * persistent worker can start even when Whisper was found that way. Without
   * it every phrase spawned a fresh Whisper CLI: Python, torch and the model
   * were loaded again each time (5-10 s per phrase).
   */
  async _pythonExecutableOf(command, pyArgs = []) {
    try {
      const probe = await runProbe(command, [...pyArgs, '-c', 'import sys; print(sys.executable)'], {
        timeout: 8000,
        // Without it a Cyrillic path ("Документи") comes back in the console code page.
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
      });
      const exe = String(probe.stdout || '').trim().split(/\r?\n/).pop();
      return !probe.error && probe.status === 0 && exe && fs.existsSync(exe) ? exe : null;
    } catch (_) {
      return null;
    }
  },

  _getWhisperSegmentMs() {
    const rawValue = this._getSetting('whisperSegmentMs') || process.env.WHISPER_SEGMENT_MS || config.get('speech.whisper.segmentMs') || 4000;
    const parsed = Number(rawValue);
    return Number.isFinite(parsed) ? Math.max(2000, parsed) : 4000;
  },

  _vadNumber(settingKey, envKey, configPath, fallback, min) {
    const raw = this._getSetting(settingKey) || process.env[envKey] || config.get(configPath) || fallback;
    const parsed = Number(raw);
    const value = Number.isFinite(parsed) ? parsed : fallback;
    return typeof min === 'number' ? Math.max(min, value) : value;
  },

  _isVadEnabled() {
    const override = this._getSetting('whisperVadEnabled');
    if (override === false || override === 'false') return false;
    if (override === true || override === 'true') return true;
    if (process.env.WHISPER_VAD_ENABLED === 'false') return false;
    const configured = config.get('speech.whisper.vadEnabled');
    return configured !== false;
  },

  _getSilenceHangoverMs() {
    return this._vadNumber('whisperSilenceHangoverMs', 'WHISPER_SILENCE_HANGOVER_MS', 'speech.whisper.silenceHangoverMs', 700, 200);
  },

  _getMinUtteranceMs() {
    return this._vadNumber('whisperMinUtteranceMs', 'WHISPER_MIN_UTTERANCE_MS', 'speech.whisper.minUtteranceMs', 350, 100);
  },

  _getMaxUtteranceMs() {
    return this._vadNumber('whisperMaxUtteranceMs', 'WHISPER_MAX_UTTERANCE_MS', 'speech.whisper.maxUtteranceMs', 15000, 2000);
  },

  _getPreRollMs() {
    return this._vadNumber('whisperPreRollMs', 'WHISPER_PRE_ROLL_MS', 'speech.whisper.preRollMs', 300, 0);
  },

  _getVadEnergyFloor() {
    return this._vadNumber('whisperVadEnergyFloor', 'WHISPER_VAD_ENERGY_FLOOR', 'speech.whisper.vadEnergyFloor', 0.008, 0.0005);
  },

  _isManualCaptureMode() {
    return this._getWhisperCaptureMode() === 'manual';
  },

  _getWhisperCaptureMode() {
    const configured = String(
      this._getSetting('whisperCaptureMode') || process.env.WHISPER_CAPTURE_MODE || ''
    ).trim().toLowerCase();
    if (configured === 'manual' || configured === 'vad') {
      return configured;
    }

    // Backward compatibility for existing local configurations.
    if (process.env.WHISPER_MANUAL_CAPTURE !== undefined) {
      return process.env.WHISPER_MANUAL_CAPTURE === 'false' ? 'vad' : 'manual';
    }
    return 'vad';
  },

  _getManualCaptureMaxMs() {
    const parsed = Number(process.env.WHISPER_MANUAL_MAX_MS || 90000);
    return Number.isFinite(parsed) ? Math.max(5000, parsed) : 90000;
  },

  _getWhisperDevice() {
    return String(process.env.WHISPER_DEVICE || 'auto').trim().toLowerCase();
  },

  async _getWhisperPythonPath() {
    const configuredPython = String(process.env.WHISPER_PYTHON || '').trim();
    if (configuredPython) {
      const resolvedPython = this._resolveLocalPath(configuredPython);
      if (fs.existsSync(resolvedPython)) {
        return resolvedPython;
      }
    }

    const userDataCandidate = this._getUserDataWhisperCandidate();
    if (userDataCandidate && fs.existsSync(userDataCandidate.command)) {
      return userDataCandidate.command;
    }

    if (!this.whisperCommand) {
      const local = this._getAppRootWhisperCandidate();
      return local ? local.command : null;
    }

    const command = path.normalize(this.whisperCommand.command);
    const baseArgs = this.whisperCommand.baseArgs;
    const moduleIndex = baseArgs.indexOf('-m');
    const isModuleForm = moduleIndex !== -1 && baseArgs[moduleIndex + 1] === 'whisper';
    if (isModuleForm && fs.existsSync(command)) {
      return command;
    }

    const pythonName = process.platform === 'win32' ? 'python.exe' : 'python';
    const siblingPython = path.join(path.dirname(command), pythonName);
    if (path.dirname(command) !== '.' && fs.existsSync(siblingPython)) {
      return siblingPython;
    }

    // A launcher on PATH: `py -3 -m whisper`, `python -m whisper`.
    if (isModuleForm) {
      return this._pythonExecutableOf(command, baseArgs.slice(0, moduleIndex));
    }
    // A bare `whisper` script on PATH: its interpreter sits next to it.
    try {
      const where = await runProbe(process.platform === 'win32' ? 'where' : 'which', [command], { timeout: 4000 });
      const found = String(where.stdout || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      const sibling = found ? path.join(path.dirname(found), pythonName) : null;
      if (sibling && fs.existsSync(sibling)) return sibling;
    } catch (_) {
      // fall through
    }
    return null;
  },

  _getWhisperWorkerScriptPath() {
    const sourcePath = path.join(APP_ROOT, 'scripts', 'whisper_worker.py');
    return sourcePath.includes('app.asar')
      ? sourcePath.replace('app.asar', 'app.asar.unpacked')
      : sourcePath;
  },

  /**
   * Model the worker runs, for the speech chip: the loaded one if any, else
   * "auto" resolved from what the worker reported; null while unknown.
   * " · ЦП" marks the CPU on a machine that has a usable GPU.
   */
  getWhisperModelInUse() {
    const setting = this._getWhisperModel();
    const info = this.whisperWorker.readyInfo;
    const cudaOk = Boolean(info && info.cuda_available);
    const active = this.whisperWorker.active;
    if (active) return active.device === 'cpu' && cudaOk ? `${active.model} · ЦП` : active.model;
    if (!info) return setting === 'auto' ? null : setting;
    const onGpu = cudaOk && this._getWhisperDevice() !== 'cpu';
    const model = whisperModels.resolveModel(setting, onGpu, onGpu ? info.vram_gb : null);
    return !onGpu && cudaOk ? `${model} · ЦП` : model;
  },

  async _configureWhisperWorker() {
    const pythonPath = await this._getWhisperPythonPath();
    const scriptPath = this._getWhisperWorkerScriptPath();
    // Reloading turbo takes ~10 s, so keep the model for 10 minutes of silence.
    const idleUnloadMs = Math.max(10000, Number(process.env.WHISPER_GPU_IDLE_MS || 600000));
    this.whisperWorker.configure({ pythonPath, scriptPath, idleUnloadMs });
    this.whisperWorker.active = null; // settings may have changed: the chip recomputes

    logger.info('Whisper worker configuration', {
      configured: this.whisperWorker.isConfigured(),
      pythonPath,
      scriptPath,
      device: this._getWhisperDevice(),
      idleUnloadMs
    });
  },

  /**
   * Build a whisper candidate pointing at the app-local venv inside
   * Electron's userData directory. This is where the onboarding installer
   * creates the venv in packaged builds.
   */
  _getUserDataWhisperCandidate() {
    try {
      const { app } = require('electron');
      const userData = app.getPath('userData');
      const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
      const ext = process.platform === 'win32' ? '.exe' : '';
      const python = path.join(userData, '.venv-whisper', binDir, `python${ext}`);
      if (fs.existsSync(python)) {
        return { command: python, baseArgs: ['-m', 'whisper'] };
      }
    } catch (_) {
      // electron may not be available in unit tests
    }
    return null;
  },

  async _resolveWhisperCommand() {
    const configured = this._getSetting('whisperCommand') || process.env.WHISPER_COMMAND;
    const candidates = [];

    if (configured) {
      candidates.push(...this._expandConfiguredWhisperCandidates(configured));
    }

    // Persistent app venv (highest priority after explicit config)
    const userDataVenv = this._getUserDataWhisperCandidate();
    if (userDataVenv) {
      candidates.push({ ...userDataVenv, source: 'app userData venv' });
    }

    // Repo-local venv (running KnOwly from the source folder)
    const appRootVenv = this._getAppRootWhisperCandidate();
    if (appRootVenv) {
      candidates.push({ ...appRootVenv, source: 'app folder venv' });
    }

    // Platform-aware fallback candidates (higher priority = tried first)
    candidates.push({ command: 'whisper', baseArgs: [], source: 'system PATH' });
    if (process.platform === 'win32') {
      candidates.push({ command: 'whisper.exe', baseArgs: [], source: 'system PATH (exe)' });
      candidates.push({ command: 'py', baseArgs: ['-3', '-m', 'whisper'], source: 'py launcher' });
    }
    candidates.push({ command: 'python3', baseArgs: ['-m', 'whisper'], source: 'python3 module' });
    candidates.push({ command: 'python', baseArgs: ['-m', 'whisper'], source: 'python module' });

    for (const candidate of candidates) {
      if (!candidate || !candidate.command) {
        continue;
      }

      const resolved = await this._probeWhisperCandidate(candidate);
      if (resolved) {
        logger.info('Whisper command resolved', {
          command: resolved.command,
          baseArgs: resolved.baseArgs,
          source: resolved.source || candidate.source || 'unknown'
        });
        return resolved;
      }
    }

    logger.warn('No Whisper CLI candidate succeeded after probing all fallbacks');
    return null;
  },

  /**
   * Fast, torch-free check for python `-m whisper` candidates. Importing the
   * whisper package pulls in torch/numba and can take well over 8 s on a cold
   * cache (first run after install), which made `--help` time out and the mic
   * button stay hidden until a second launch. `importlib.util.find_spec`
   * confirms the module is installed without importing it, returning in well
   * under a second. Returns the candidate on success, else null.
   */
  async _probeWhisperModuleFast(candidate) {
    const mIdx = candidate.baseArgs.indexOf('-m');
    if (mIdx === -1 || candidate.baseArgs[mIdx + 1] !== 'whisper') {
      return null; // not a `-m whisper` form (e.g. a whisper binary)
    }
    const pyArgs = candidate.baseArgs.slice(0, mIdx);
    const script = 'import importlib.util,sys; sys.exit(0 if importlib.util.find_spec("whisper") else 1)';
    try {
      // No shell: an absolute .exe runs directly. shell:true on Windows does
      // NOT quote args, so a spaced path like
      //   C:\Users\CANDAN SINGH\...\python.exe
      // would be split at the space and the probe would wrongly fail —
      // hiding the mic for any user whose profile name contains a space.
      const probe = await runProbe(candidate.command, [...pyArgs, '-c', script], { timeout: 8000 });
      if (!probe.error && probe.status === 0) {
        return candidate;
      }
    } catch (_) {
      return null;
    }
    return null;
  },

  /**
   * Probe a single candidate: exists check → fast module check → spawn --help.
   * Returns the working candidate object, or null on failure.
   */
  async _probeWhisperCandidate(candidate) {
    const cmd = candidate.command;
    const args = [...candidate.baseArgs, '--help'];

    // Fast path: skip spawnSync if the file clearly doesn't exist
    if (path.isAbsolute(cmd) || cmd.includes(path.sep) || cmd.includes('/')) {
      try {
        const normalized = path.normalize(cmd);
        if (!fs.existsSync(normalized)) {
          logger.debug('Whisper probe skipped: file does not exist', {
            command: cmd,
            normalized
          });
          return null;
        }
      } catch (e) {
        // fs.existsSync can throw on invalid paths; treat as missing
        return null;
      }
    }

    // Cheap torch-free check first so the mic appears on the first run.
    const fast = await this._probeWhisperModuleFast(candidate);
    if (fast) {
      logger.debug('Whisper module confirmed via find_spec', { command: cmd });
      return fast;
    }

    let probe;
    try {
      // First `import whisper` (torch/numba) can be slow on a cold cache.
      // No shell — see _probeWhisperModuleFast: shell:true on Windows splits
      // spaced paths (e.g. "C:\Users\CANDAN SINGH\...") and breaks the probe.
      probe = await runProbe(cmd, args, { timeout: 30000 });
    } catch (spawnErr) {
      logger.debug('Whisper probe spawn error', {
        command: cmd,
        error: spawnErr.message
      });
      return null;
    }

    const output = `${probe.stdout || ''}\n${probe.stderr || ''}`;
    const noModule = output.includes('No module named whisper');
    // Only real argparse help counts: an error such as "can't open file
    // ...whisper-script.py" also contains the word "whisper".
    const isHelpOutput = /usage:/i.test(output);

    if (!probe.error && probe.status === 0 && !noModule) {
      return candidate;
    }

    // Some whisper builds exit with non-zero on --help but still print usage
    if (!probe.error && !noModule && isHelpOutput) {
      logger.debug('Whisper probe accepted non-zero help output', {
        command: cmd,
        status: probe.status
      });
      return candidate;
    }

    logger.debug('Whisper probe failed', {
      command: cmd,
      status: probe.status,
      error: probe.error ? probe.error.message : null,
      noModule,
      isHelpOutput,
      outputPreview: output.substring(0, 200)
    });
    return null;
  },

  _expandConfiguredWhisperCandidates(rawCommand) {
    const parsed = this._parseCommand(rawCommand);
    if (!parsed) {
      return [];
    }

    const candidates = [];
    // Normalize forward slashes to platform separator before trying anything
    const normalizedCmd = path.normalize(parsed.command);

    candidates.push({
      command: normalizedCmd,
      baseArgs: parsed.baseArgs,
      source: 'configured (normalized)'
    });

    const looksLikePath = normalizedCmd.includes(path.sep) || normalizedCmd.includes('/');
    const resolvedPath = looksLikePath ? this._resolveLocalPath(normalizedCmd) : path.resolve(normalizedCmd);
    if (resolvedPath !== normalizedCmd) {
      candidates.push({
        command: resolvedPath,
        baseArgs: parsed.baseArgs,
        source: 'configured (resolved)'
      });
    }

    if (process.platform === 'win32') {
      const base = normalizedCmd;
      // Try .exe / .cmd / .bat variants when extension is missing
      if (!/\.(exe|cmd|bat)$/i.test(base)) {
        candidates.push({ command: `${base}.exe`, baseArgs: parsed.baseArgs, source: 'configured (.exe)' });
        candidates.push({ command: `${base}.cmd`, baseArgs: parsed.baseArgs, source: 'configured (.cmd)' });
        if (resolvedPath !== base) {
          candidates.push({ command: `${resolvedPath}.exe`, baseArgs: parsed.baseArgs, source: 'configured (resolved .exe)' });
        }
      }
      // Some Windows venvs create whisper-script.py alongside whisper.exe
      const scriptPath = (looksLikePath ? resolvedPath : base).replace(/\.exe$/i, '') + '-script.py';
      if (fs.existsSync(scriptPath)) {
        candidates.push({ command: 'python', baseArgs: [scriptPath, ...parsed.baseArgs], source: 'configured (script.py)' });
      }
      // The venv's own python with -m whisper goes first: it is confirmed
      // without importing torch, and the persistent worker can use it directly.
      const venvPython = path.join(path.dirname(looksLikePath ? resolvedPath : base), 'python.exe');
      if (looksLikePath && fs.existsSync(venvPython)) {
        candidates.unshift({ command: venvPython, baseArgs: ['-m', 'whisper', ...parsed.baseArgs], source: 'configured (venv python -m whisper)' });
      }
    } else {
      // On Unix, try the directory's python3 with -m whisper if the configured path looks like a venv entry point
      const venvPython3 = path.join(path.dirname(normalizedCmd), 'python3');
      if (fs.existsSync(venvPython3)) {
        candidates.push({ command: venvPython3, baseArgs: ['-m', 'whisper', ...parsed.baseArgs], source: 'configured (venv python3 -m whisper)' });
      }
      const venvPython = path.join(path.dirname(normalizedCmd), 'python');
      if (fs.existsSync(venvPython)) {
        candidates.push({ command: venvPython, baseArgs: ['-m', 'whisper', ...parsed.baseArgs], source: 'configured (venv python -m whisper)' });
      }
    }

    return candidates;
  },

  _parseCommand(rawCommand) {
    // Respect double-quoted segments so Windows userData paths like
    // "C:\Users\CANDAN SINGH\...\python.exe" survive intact.
    const trimmed = String(rawCommand || '').trim();
    if (!trimmed) {
      return null;
    }
    const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) || [trimmed];
    const normalized = parts.map((p) => p.replace(/^"|"$/g, '')).filter(Boolean);
    if (normalized.length === 0) {
      return null;
    }

    return {
      command: normalized[0],
      baseArgs: normalized.slice(1)
    };
  }
};
