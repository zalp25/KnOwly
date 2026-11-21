/**
 * Shared WebSocket lifecycle for the cloud streaming providers: connect,
 * wait until the provider accepts audio, keepalive, reconnect after a lost
 * connection (audio is buffered meanwhile), graceful stop.
 *
 * A subclass implements:
 *   _url()                 wss URL (with query string)
 *   _headers()             handshake headers (auth)
 *   _onOpen(ws)            send the start/config message; call this._markReady()
 *                          now or when the provider confirms
 *   _onMessage(data, isBinary)
 *   _sendAudio(pcm)        one audio frame (uses this._send)
 *   _sendEnd()             "no more audio" message; the provider then flushes
 *                          its last results and the subclass calls this._finish()
 *   _keepalive()           optional; called after KEEPALIVE_MS without audio
 *
 * `ws` is required on first use only: nothing here loads at app startup.
 */
const { SttStream } = require('./stream');

const READY_TIMEOUT_MS = 10000;
const STOP_TIMEOUT_MS = 4000;
const KEEPALIVE_MS = 8000;
const RECONNECT_DELAYS_MS = [500, 1500, 3000];

class WebSocketSttStream extends SttStream {
  constructor(opts) {
    super(opts);
    this.ws = null;
    this._everReady = false;
    this._attempt = 0;
    this._fatal = null;
    this._lastAudioAt = 0;
    this._keepaliveTimer = null;
    this._finishResolve = null;
  }

  start() {
    return this._connect();
  }

  _connect() {
    const WebSocket = require('ws');
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        if (err) reject(err);
        else resolve();
      };
      this._onReady = () => settle(null);
      this._onFailBeforeReady = (err) => settle(err);

      const readyTimer = setTimeout(() => {
        settle(this._error(`${this.label}: сервер не відповів за ${READY_TIMEOUT_MS / 1000} с`));
        try { this.ws && this.ws.terminate(); } catch (_) { /* closed */ }
      }, READY_TIMEOUT_MS);

      let ws;
      try {
        ws = new WebSocket(this._url(), { headers: this._headers(), handshakeTimeout: READY_TIMEOUT_MS });
      } catch (error) {
        settle(this._error(`${this.label}: ${error.message}`, { fatal: true, cause: error }));
        return;
      }
      this.ws = ws;
      this.ready = false;

      ws.on('unexpected-response', (_req, res) => {
        const status = res.statusCode;
        let body = '';
        res.on('data', (d) => { if (body.length < 2000) body += d; });
        res.on('end', () => {
          const auth = status === 401 || status === 403;
          const err = this._error(auth
            ? `${this.label}: ключ API не прийнято (${status}). Перевірте його в KnOwly Settings → Слухання.`
            : `${this.label}: сервер відхилив з'єднання (${status}) ${body.slice(0, 200)}`.trim(), { auth, fatal: true });
          this._fatal = err;
          settle(err);
          if (this._everReady) this.emit('error', err);
        });
      });
      ws.on('open', () => {
        try {
          this._onOpen(ws);
        } catch (error) {
          settle(this._error(`${this.label}: ${error.message}`, { fatal: true, cause: error }));
        }
      });
      ws.on('message', (data, isBinary) => {
        try {
          this._onMessage(data, isBinary);
        } catch (error) {
          this.logger.warn('STT message handling failed', { provider: this.label, error: error.message });
        }
      });
      ws.on('error', (error) => {
        if (!settled) settle(this._error(`${this.label}: ${error.message}`, { cause: error }));
        else this.logger.warn('STT socket error', { provider: this.label, error: error.message });
      });
      ws.on('close', (code, reason) => {
        this.ready = false;
        this._stopKeepalive();
        const why = String(reason || '');
        if (!settled) settle(this._fatal || this._error(`${this.label}: з'єднання закрито (${code}) ${why}`.trim()));
        this._onClosed(code, why);
      });
    });
  }

  /** The provider accepts audio: flush what was buffered while connecting. */
  _markReady() {
    if (this.ready) return;
    this.ready = true;
    this._everReady = true;
    this._attempt = 0;
    this._lastAudioAt = Date.now();
    this._startKeepalive();
    this._flushPending();
    if (this._onReady) this._onReady();
  }

  /** A provider error message. Fatal ones end the stream (no reconnect). */
  _providerError(err) {
    if (err.fatal) this._fatal = err;
    if (!this.ready && !this._everReady && this._onFailBeforeReady) {
      this._onFailBeforeReady(err);
      return;
    }
    this.emit('error', err);
  }

  _onClosed(code, reason) {
    if (this._finishResolve) {
      this._finishResolve();
      this._finishResolve = null;
    }
    if (this.stopping || this.closed) {
      this._markClosed();
      return;
    }
    // Lost mid-session: retry unless the provider said it is hopeless.
    if (this._everReady && !this._fatal && this._attempt < RECONNECT_DELAYS_MS.length) {
      const delay = RECONNECT_DELAYS_MS[this._attempt];
      this._attempt += 1;
      this.logger.warn('STT connection lost; reconnecting', { provider: this.label, code, reason, attempt: this._attempt });
      this.emit('reconnecting', this._attempt);
      setTimeout(() => {
        if (this.stopping || this.closed) return;
        this._connect().catch((err) => {
          if (err.fatal || this._attempt >= RECONNECT_DELAYS_MS.length) {
            this.emit('error', this._error(`${this.label}: не вдалося перепідключитися. ${err.message}`, { fatal: true, auth: err.auth }));
            this._markClosed();
          } else {
            this._onClosed(0, err.message);
          }
        });
      }, delay);
      return;
    }
    if (this._everReady && !this._fatal) {
      this.emit('error', this._error(`${this.label}: з'єднання втрачено (${code})`, { fatal: true }));
    }
    this._markClosed();
  }

  _markClosed() {
    if (this.closed) return;
    this.closed = true;
    this._stopKeepalive();
    this.emit('closed');
  }

  _send(data) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(data);
      return true;
    } catch (error) {
      this.logger.warn('STT send failed', { provider: this.label, error: error.message });
      return false;
    }
  }

  write(pcm) {
    super.write(pcm);
    this._lastAudioAt = Date.now();
  }

  _startKeepalive() {
    this._stopKeepalive();
    if (typeof this._keepalive !== 'function') return;
    this._keepaliveTimer = setInterval(() => {
      if (this.ready && Date.now() - this._lastAudioAt > KEEPALIVE_MS) {
        this._keepalive();
        this._lastAudioAt = Date.now();
      }
    }, 2000);
    this._keepaliveTimer.unref?.();
  }

  _stopKeepalive() {
    if (this._keepaliveTimer) clearInterval(this._keepaliveTimer);
    this._keepaliveTimer = null;
  }

  /** The provider sent its last results after _sendEnd(). */
  _finish() {
    if (this._finishResolve) {
      this._finishResolve();
      this._finishResolve = null;
    }
  }

  async stop() {
    if (this.closed) return;
    this.stopping = true;
    const ws = this.ws;
    if (ws && ws.readyState === 1 && this.ready) {
      const done = new Promise((resolve) => { this._finishResolve = resolve; });
      try { this._sendEnd(); } catch (_) { /* closing anyway */ }
      await Promise.race([done, new Promise((r) => setTimeout(r, STOP_TIMEOUT_MS))]);
    }
    try { if (this.ws) this.ws.close(1000); } catch (_) { /* already closed */ }
    setTimeout(() => { try { if (this.ws && this.ws.readyState !== 3) this.ws.terminate(); } catch (_) { /* gone */ } }, 1000).unref?.();
    this._markClosed();
  }
}

module.exports = { WebSocketSttStream };
