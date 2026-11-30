/**
 * LLMService mixin: sending requests: Gemini (SDK, SSE streaming over HTTPS, the
 * alternative HTTPS path), model fallback and retries, thinking-budget support per
 * model, and the hand-over to providers.js for Claude / OpenAI-compatible services.
 * A stopped answer (core/request-context.js) is final: no retry, no fallback.
 */
const https = require('https');
const logger = require('../../core/logger').createServiceLogger('LLM');
const config = require('../../core/config');
const AiEffort = require('../../core/ai-effort');
const providers = require('../providers');
const Usage = require('../../core/usage');
const RequestContext = require('../../core/request-context');
const { PartialStreamError } = require('./shared');

module.exports = {
  async executeRequest(geminiRequest) {
    this.applyResponseLanguage(geminiRequest);
    if (providers.activeProvider() !== 'gemini') {
      return providers.streamGeminiRequest(geminiRequest, null);
    }
    const maxRetries = config.get('llm.gemini.maxRetries');
    const timeout = config.get('llm.gemini.timeout');
    const primaryModel = this.model;
    const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
    const modelsToTry = [primaryModel, ...fallbackModels];

    logger.debug('Executing Gemini request', {
      hasModel: !!this.model,
      hasClient: !!(this._client || this._apiKey),
      requestKeys: Object.keys(geminiRequest),
      timeout,
      maxRetries,
      modelsToTry,
      nodeVersion: process.version,
      platform: process.platform
    });

    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Request timeout')), timeout)
          );

          logger.debug(`Gemini API attempt ${attempt} starting with model ${modelName}`, {
            timestamp: new Date().toISOString(),
            timeout,
            model: modelName
          });

          const requestPromise = this.client.models.generateContent({
            model: modelName,
            contents: geminiRequest.contents,
            config: this._requestForModel(geminiRequest, modelName).generationConfig,
            systemInstruction: geminiRequest.systemInstruction
          });
          const result = await Promise.race([requestPromise, timeoutPromise]);

          if (!result) {
            throw new Error('Empty response from Gemini API');
          }

          Usage.recordGemini(modelName, result.usageMetadata);
          const { text, finishReason } = this.extractTextFromCandidates(result);

          if (finishReason === 'MAX_TOKENS') {
            logger.warn('Gemini response reached max tokens limit', {
              attempt,
              finishReason,
              model: modelName
            });
          }

          logger.debug('Gemini API request successful', {
            attempt,
            model: modelName,
            responseLength: text.length,
            finishReason
          });

          return text;
        } catch (error) {
          const errorInfo = this.analyzeError(error);
          lastError = error;

          // Enhanced error logging for fetch failures
          if (errorInfo.type === 'NETWORK_ERROR') {
            logger.error('Network error details', {
              attempt,
              model: modelName,
              errorMessage: error.message,
              errorStack: error.stack,
              errorName: error.name,
              nodeEnv: process.env.NODE_ENV,
              electronVersion: process.versions.electron,
              chromeVersion: process.versions.chrome,
              nodeVersion: process.versions.node,
              userAgent: this.getUserAgent()
            });
          }

          logger.warn(`Gemini API attempt ${attempt} failed for model ${modelName}`, {
            error: error.message,
            errorType: errorInfo.type,
            isNetworkError: errorInfo.isNetworkError,
            suggestedAction: errorInfo.suggestedAction,
            remainingAttempts: maxRetries - attempt,
            model: modelName
          });

          // For model-unavailable / overloaded / retired / stalled errors, move
          // to the next fallback model immediately instead of burning retries.
          // Model rejected thinkingBudget (e.g. gemini-3.5-flash-lite): retry
          // the same model right away without it.
          if (this._learnUnsupportedThinking(error, modelName, geminiRequest)) {
            attempt--;
            continue;
          }

          const isModelUnavailable = this.shouldSwitchModel(error, errorInfo);

          if (isModelUnavailable && modelName !== modelsToTry[modelsToTry.length - 1]) {
            logger.info(`Switching to fallback model after ${modelName} unavailable`, {
              model: modelName,
              error: error.message
            });
            break; // exit retry loop for this model and try next model
          }

          if (attempt === maxRetries) {
            break; // exit retry loop for this model and try next model
          }

          // Use exponential backoff with jitter for network errors
          const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
          const delay = baseDelay * attempt + Math.random() * 1000;

          logger.debug(`Waiting ${delay}ms before retry ${attempt + 1}`, {
            baseDelay,
            isNetworkError: errorInfo.isNetworkError,
            model: modelName
          });

          await this.delay(delay);
        }
      }
    }

    const finalErrorInfo = this.analyzeError(lastError);
    const finalError = new Error(`Gemini API failed after trying ${modelsToTry.join(', ')}: ${lastError?.message}`);
    finalError.errorAnalysis = finalErrorInfo;
    finalError.originalError = lastError;
    throw finalError;
  },

  /** Safely pull the text delta out of a streamed Gemini chunk. */
  _extractChunkText(chunk) {
    try {
      const t = chunk && chunk.text;
      if (typeof t === 'string') {
        return t;
      }
    } catch (_) {
      // `.text` getter can throw on non-text parts; fall through to manual read.
    }
    try {
      const parts = (chunk && chunk.candidates && chunk.candidates[0] &&
        chunk.candidates[0].content && chunk.candidates[0].content.parts) || [];
      return parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
    } catch (_) {
      return '';
    }
  },

  /**
   * Run a streaming Gemini request with the same model-fallback + retry policy
   * as executeRequest. Accumulates and returns the full text; invokes onDelta
   * for each chunk.
   */
  async executeStreamingRequest(geminiRequest, onDeltaRaw) {
    RequestContext.throwIfAborted(); // stopped while planning
    this.applyResponseLanguage(geminiRequest);
    // Once part of the answer is on screen, a retry would print it twice and
    // pay for it twice: surface the error instead (PartialStreamError).
    let streamed = false;
    const onDelta = (delta) => {
      if (delta) streamed = true;
      if (typeof onDeltaRaw === 'function') onDeltaRaw(delta);
    };
    if (providers.activeProvider() !== 'gemini') {
      try {
        return await providers.streamGeminiRequest(geminiRequest, onDelta);
      } catch (error) {
        if (RequestContext.isAbort(error)) throw error;
        throw streamed ? new PartialStreamError(error) : error;
      }
    }
    const maxRetries = config.get('llm.gemini.maxRetries');
    const apiKey = config.getApiKey('GEMINI');
    const primaryModel = this.model;
    const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
    const modelsToTry = [primaryModel, ...fallbackModels];

    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const fullText = await this._streamRequestForModel(geminiRequest, modelName, apiKey, onDelta);

          if (!fullText) {
            throw new Error('Empty streamed response from Gemini API');
          }

          logger.debug('Gemini streaming request successful', {
            attempt,
            model: modelName,
            responseLength: fullText.length
          });

          return fullText;
        } catch (error) {
          if (RequestContext.isAbort(error)) throw error; // Stop: no retry, no fallback model
          if (streamed) throw new PartialStreamError(error);
          const errorInfo = this.analyzeError(error);
          lastError = error;

          logger.warn(`Gemini streaming attempt ${attempt} failed for model ${modelName}`, {
            error: error.message,
            errorType: errorInfo.type,
            remainingAttempts: maxRetries - attempt,
            model: modelName
          });

          // Model rejected thinkingBudget (e.g. gemini-3.5-flash-lite): retry
          // the same model right away without it.
          if (this._learnUnsupportedThinking(error, modelName, geminiRequest)) {
            attempt--;
            continue;
          }

          const isModelUnavailable = this.shouldSwitchModel(error, errorInfo);

          if (isModelUnavailable && modelName !== modelsToTry[modelsToTry.length - 1]) {
            break; // try next fallback model
          }

          if (attempt === maxRetries) {
            break;
          }

          const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
          const delay = baseDelay * attempt + Math.random() * 1000;
          await this.delay(delay);
        }
      }
    }

    throw lastError || new Error('Gemini streaming request failed');
  },

  /**
   * Some models (e.g. gemini-3.5-flash-lite) answer 400 INVALID_ARGUMENT to
   * thinkingConfig.thinkingBudget. Remember them and send requests without it.
   * Returns true when the model was just learned (caller retries once).
   */
  _learnUnsupportedThinking(error, modelName, request) {
    if (!this.modelsWithoutThinkingBudget) {
      this.modelsWithoutThinkingBudget = new Set();
    }
    const message = (error && error.message) || '';
    const hasThinking = !!(request && request.generationConfig && request.generationConfig.thinkingConfig);
    if (hasThinking && /\b400\b/.test(message) && /INVALID_ARGUMENT|invalid argument/i.test(message) &&
        !this.modelsWithoutThinkingBudget.has(modelName)) {
      this.modelsWithoutThinkingBudget.add(modelName);
      logger.info('Model rejects thinkingConfig; retrying without it', { model: modelName });
      return true;
    }
    return false;
  },

  /**
   * thinkingBudget is a Gemini 2.5 setting; Gemini 3.x models (e.g.
   * gemini-3.5-flash-lite) answer 400 INVALID_ARGUMENT to it, on every path
   * including the connection test. Send it only to 2.5 models that have not
   * rejected it.
   */
  _supportsThinkingBudget(modelName) {
    if (this.modelsWithoutThinkingBudget && this.modelsWithoutThinkingBudget.has(modelName)) return false;
    return /^gemini-2\.5/i.test(String(modelName || '').replace(/^models\//, ''));
  },

  /** Request adjusted for a specific model (drops unsupported thinkingConfig). */
  _requestForModel(request, modelName) {
    if (!request.generationConfig || !request.generationConfig.thinkingConfig ||
        this._supportsThinkingBudget(modelName)) {
      return request;
    }
    const { thinkingConfig, ...generationConfig } = request.generationConfig;
    // Gemini 3 takes thinkingLevel instead of a budget (AI_EFFORT). A model
    // that rejected thinking settings once gets none.
    const name = String(modelName || '').replace(/^models\//, '');
    const rejected = this.modelsWithoutThinkingBudget && this.modelsWithoutThinkingBudget.has(modelName);
    const thinkingLevel = !rejected && /^gemini-3/i.test(name) ? AiEffort.geminiLevelFromBudget(thinkingConfig.thinkingBudget) : null;
    if (thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel };
    return { ...request, generationConfig };
  },

  getPrimaryModel() {
    const fromEnv = (process.env.GEMINI_MODEL || '').trim();
    return fromEnv || config.get('llm.gemini.model');
  },

  /**
   * Errors where retrying the SAME model is pointless and the next fallback
   * should be tried right away: overloaded (503/429), retired or unknown
   * model (404 "no longer available"), or a stalled request (timeout).
   */
  shouldSwitchModel(error, errorInfo = null) {
    const message = (error && error.message) || '';
    return (errorInfo && errorInfo.type === 'RATE_LIMIT_ERROR') ||
      /\b(503|429|404)\b/.test(message) ||
      message.includes('UNAVAILABLE') ||
      message.includes('high demand') ||
      message.includes('NOT_FOUND') ||
      message.includes('no longer available') ||
      /\b400\b/.test(message) ||
      /timeout/i.test(message);
  },

  _streamRequestForModel(geminiRequest, modelName, apiKey, onDelta) {
    // Idle timeout between streamed chunks: a healthy stream starts in ~1-3s,
    // so a shorter limit lets a stalled model fail over quickly.
    const timeout = config.get('llm.gemini.streamTimeout') || config.get('llm.gemini.timeout');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse`;
    const postData = JSON.stringify(this._requestForModel(geminiRequest, modelName));
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
    // Stop closes the connection before the last chunk with the totals:
    // then the usage is estimated (core/usage.js expect / settle).
    Usage.expect('gemini', modelName, geminiRequest);
    let streamed = '';
    let detachAbort = () => {};

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': this.getUserAgent()
      },
      timeout,
      agent
    };

    return new Promise((resolve, reject) => {
      const req = https.request(url, options, (res) => {
        if (res.statusCode !== 200) {
          let errBody = '';
          res.on('data', (c) => { errBody += c; });
          res.on('end', () => reject(new Error(`HTTP ${res.statusCode}: ${errBody}`)));
          return;
        }

        let fullText = '';
        let buffer = '';
        let usageMeta = null; // the last chunk carries the totals

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line.startsWith('data:')) {
              continue;
            }
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') {
              continue;
            }
            try {
              const json = JSON.parse(payload);
              if (json.usageMetadata) usageMeta = json.usageMetadata;
              const piece = this._extractChunkText(json);
              if (piece) {
                fullText += piece;
                streamed = fullText;
                if (typeof onDelta === 'function') {
                  onDelta(piece);
                }
              }
            } catch (_) {
              // Partial JSON across chunk boundaries is rare with line framing;
              // skip anything that doesn't parse cleanly.
            }
          }
        });

        res.on('end', () => {
          Usage.recordGemini(modelName, usageMeta);
          detachAbort(); // a later Stop belongs to the next request
          Usage.settle(fullText); // no totals in the stream: estimate
          resolve(fullText.trim());
        });
        res.on('error', (error) => reject(new Error(`Streaming response error: ${error.message}`)));
      });

      req.on('error', (error) => reject(new Error(`Streaming request failed: ${error.message}`)));
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Streaming request timeout'));
      });

      // Stop / Esc: close the connection, nothing more is billed after this
      const signal = RequestContext.signal();
      if (signal) {
        if (signal.aborted) { req.destroy(); Usage.settle(''); reject(new RequestContext.AbortedError()); return; }
        const onAbort = () => { req.destroy(); Usage.settle(streamed); reject(new RequestContext.AbortedError()); };
        signal.addEventListener('abort', onAbort, { once: true });
        detachAbort = () => signal.removeEventListener('abort', onAbort);
      }

      req.write(postData);
      req.end();
    });
  },

  getUserAgent() {
    try {
      // Try to get user agent from Electron if available
      if (typeof navigator !== 'undefined' && navigator.userAgent) {
        return navigator.userAgent;
      }
      return `Node.js/${process.version} (${process.platform}; ${process.arch})`;
    } catch {
      return 'Unknown';
    }
  },

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  async executeAlternativeRequest(geminiRequest) {
    this.applyResponseLanguage(geminiRequest);
    if (providers.activeProvider() !== 'gemini') {
      return providers.streamGeminiRequest(geminiRequest, null);
    }
    const apiKey = config.getApiKey('GEMINI');
    const primaryModel = this.getPrimaryModel();
    const fallbackModels = config.get('llm.gemini.fallbackModels') || [];
    const modelsToTry = [primaryModel, ...fallbackModels.filter((m) => m !== primaryModel)];

    logger.info('Using alternative HTTPS request method', { modelsToTry });

    let lastError = null;

    for (const modelName of modelsToTry) {
      try {
        const result = await this._executeAlternativeRequestForModel(geminiRequest, modelName, apiKey);
        return result;
      } catch (error) {
        lastError = error;
        logger.warn(`Alternative HTTPS request failed for model ${modelName}`, {
          error: error.message,
          model: modelName
        });

        if (this._learnUnsupportedThinking(error, modelName, geminiRequest)) {
          try {
            return await this._executeAlternativeRequestForModel(geminiRequest, modelName, apiKey);
          } catch (retryError) {
            lastError = retryError;
          }
        }

        const isModelUnavailable = this.shouldSwitchModel(lastError);

        if (!isModelUnavailable && modelName === primaryModel) {
          break;
        }
      }
    }

    throw lastError || new Error('Alternative HTTPS request failed for all models');
  },

  async _executeAlternativeRequestForModel(geminiRequest, modelName, apiKey) {

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

    const postData = JSON.stringify(this._requestForModel(geminiRequest, modelName));

    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': this.getUserAgent()
      },
      timeout: config.get('llm.gemini.timeout'),
      agent
    };

    return new Promise((resolve, reject) => {
      const req = https.request(url, options, (res) => {
        let data = '';
        
        res.on('data', (chunk) => {
          data += chunk;
        });
        
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) {
              reject(new Error(`HTTP ${res.statusCode}: ${data}`));
              return;
            }
            
            const response = JSON.parse(data);
            
            logger.debug('Alternative request response structure', {
              hasResponse: !!response,
              hasCandidates: !!response.candidates,
              candidatesLength: response.candidates?.length,
              responseKeys: Object.keys(response || {}),
              firstCandidateKeys: response.candidates?.[0] ? Object.keys(response.candidates[0]) : []
            });

            Usage.recordGemini(modelName, response.usageMetadata);
            const { text, finishReason } = this.extractTextFromCandidates(response);

            if (finishReason === 'MAX_TOKENS') {
              logger.warn('Gemini alternative response reached max tokens limit', {
                finishReason
              });
            }
            
            logger.info('Alternative request successful', {
              responseLength: text.length,
              statusCode: res.statusCode,
              finishReason
            });
            
            resolve(text.trim());
          } catch (parseError) {
            logger.error('Failed to parse alternative response', {
              error: parseError.message,
              rawResponse: data.substring(0, 500),
              statusCode: res.statusCode
            });
            reject(new Error(`Failed to parse response: ${parseError.message}`));
          }
        });
      });
      
      req.on('error', (error) => {
        reject(new Error(`Alternative request failed: ${error.message}`));
      });
      
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Alternative request timeout'));
      });
      
      req.write(postData);
      req.end();
    });
  }
};
