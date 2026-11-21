/**
 * Cloud speech providers as data: .env keys, models, where to get a key,
 * price notes, plus a cheap key check and a model list over REST. Shared by
 * the stream registry (index.js) and KnOwly Settings (settings-app/main.js,
 * which passes the plain data to its page). No network module loads until
 * a check actually runs.
 *
 * Endpoints, auth and prices were checked against the providers' docs
 * (2026-11-21); see each entry.
 */

/** GET/POST JSON over https; never throws. → { status, json, text, error, ms } */
function httpJson({ url, method = 'GET', headers = {}, body = null, timeoutMs = 12000 }) {
  const https = require('https');
  const started = Date.now();
  return new Promise((resolve) => {
    let req;
    try {
      const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
      req = https.request(url, {
        method,
        headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...headers },
        timeout: timeoutMs
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { if (text.length < 200000) text += d; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
          resolve({ status: res.statusCode, json, text, ms: Date.now() - started });
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (error) => resolve({ status: 0, error: error.message, ms: Date.now() - started }));
      if (payload) req.write(payload);
      req.end();
    } catch (error) {
      resolve({ status: 0, error: error.message, ms: Date.now() - started });
    }
  });
}

/** Ukrainian result for "Перевірити". */
function checkResult(res, { okMessage, label }) {
  if (res.status >= 200 && res.status < 300) return { ok: true, ms: res.ms, message: okMessage || `Працює · ${res.ms} мс` };
  if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, message: `${label}: ключ не прийнято (${res.status})` };
  if (res.error) return { ok: false, message: `${label}: немає з'єднання (${res.error})` };
  const detail = (res.json && (res.json.error_message || res.json.message || res.json.detail && (res.json.detail.message || res.json.detail))) || res.text || '';
  return { ok: false, status: res.status, message: `${label}: помилка ${res.status} ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 160)}`.trim() };
}

const CATALOG = {
  // docs.soniox.com: wss://stt-rt.soniox.com/transcribe-websocket, Bearer auth,
  // GET https://api.soniox.com/v1/models (transcription_mode real_time | async).
  soniox: {
    label: 'Soniox',
    keyEnv: 'SONIOX_API_KEY',
    modelEnv: 'SONIOX_MODEL',
    defaultModel: 'stt-rt-v6',
    models: [{ id: 'stt-rt-v6', name: 'stt-rt-v6 · поточна модель реального часу' }],
    dynamicModels: true,
    keyUrl: 'https://console.soniox.com',
    pricing: 'Близько $0,12 за годину звуку (stt-rt-v6). Безкоштовних кредитів у документації не вказано.',
    hint: 'Розпізнає мішану мову (українська, англійські терміни, російська) з автоматичним визначенням мови; словник термінів передається як контекст.',
    async test(key) {
      const res = await httpJson({ url: 'https://api.soniox.com/v1/models', headers: { Authorization: `Bearer ${key}` } });
      const n = res.json && Array.isArray(res.json.models) ? res.json.models.filter((m) => m.transcription_mode === 'real_time').length : 0;
      return checkResult(res, { label: 'Soniox', okMessage: `Працює · ${res.ms} мс${n ? ` · моделей реального часу: ${n}` : ''}` });
    },
    async listModels(key) {
      const res = await httpJson({ url: 'https://api.soniox.com/v1/models', headers: { Authorization: `Bearer ${key}` } });
      if (!(res.json && Array.isArray(res.json.models))) return { ok: false, ...checkResult(res, { label: 'Soniox' }) };
      const models = res.json.models
        .filter((m) => m.transcription_mode === 'real_time')
        .map((m) => ({ id: m.id, name: m.aliased_model_id ? `${m.id} → ${m.aliased_model_id}` : (m.name && m.name !== m.id ? `${m.id} · ${m.name}` : m.id) }));
      return { ok: true, models };
    }
  },

  // elevenlabs.io/docs: wss://api.elevenlabs.io/v1/speech-to-text/realtime,
  // header xi-api-key; model_id scribe_v3_live | scribe_v2_realtime.
  elevenlabs: {
    label: 'ElevenLabs',
    keyEnv: 'ELEVENLABS_API_KEY',
    modelEnv: 'ELEVENLABS_STT_MODEL',
    defaultModel: 'scribe_v3_live',
    models: [
      { id: 'scribe_v3_live', name: 'Scribe v3 Live · кінець репліки за змістом, кілька мов у фразі' },
      { id: 'scribe_v2_realtime', name: 'Scribe v2 Realtime · кінець фрази за паузою' }
    ],
    extraEnv: [{
      env: 'ELEVENLABS_KEYTERMS', setting: 'keyterms', default: 'on', label: 'Словник термінів',
      options: [{ id: 'on', name: 'Увімкнено (+$0,08/год)' }, { id: 'off', name: 'Вимкнено' }]
    }],
    keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
    pricing: '$0,22 за годину звуку (Scribe v3 Live і v2 Realtime), словник термінів +$0,08/год. Безкоштовний план має невеликий місячний ліміт (див. elevenlabs.io/pricing/api).',
    hint: 'Ключу потрібен дозвіл «Speech to Text». Мова визначається автоматично; v3 Live розуміє кілька мов в одній фразі.',
    test(key, model) {
      return require('./elevenlabs').probe(key, model);
    }
  },

  // docs.speechmatics.com: wss://{eu|us|au}.rt.speechmatics.com/v2, Bearer auth;
  // key check = temporary realtime key: POST https://mp.speechmatics.com/v1/jwts?type=rt.
  speechmatics: {
    label: 'Speechmatics',
    keyEnv: 'SPEECHMATICS_API_KEY',
    modelEnv: 'SPEECHMATICS_MODEL',
    defaultModel: 'enhanced',
    models: [
      { id: 'enhanced', name: 'Enhanced · найточніша, українська + словник термінів' },
      { id: 'standard', name: 'Standard · дешевша' },
      { id: 'melia-1', name: 'Melia 1 · кілька мов сама, без словника термінів' },
      { id: 'oak-1', name: 'Oak 1 · кілька мов сама, без словника термінів' }
    ],
    extraEnv: [{
      env: 'SPEECHMATICS_REGION', setting: 'region', default: 'eu', label: 'Регіон',
      options: [{ id: 'eu', name: 'Європа (eu)' }, { id: 'us', name: 'США (us)' }, { id: 'au', name: 'Австралія (au)' }]
    }],
    keyUrl: 'https://portal.speechmatics.com/settings/api-keys/',
    pricing: 'Реальний час: Enhanced $0,80/год, Standard $0,45/год, Melia 1 $0,40/год. При реєстрації $100 кредитів на 12 місяців без картки; на безкоштовному — до 2 одночасних сесій.',
    hint: 'Enhanced і Standard розпізнають одну мову (перша з «Мов розмови»), англійські терміни йдуть через словник. Melia 1 / Oak 1 самі перемикаються між мовами. Автовизначення мови в реальному часі Speechmatics не підтримує.',
    async test(key) {
      const res = await httpJson({ url: 'https://mp.speechmatics.com/v1/jwts?type=rt', method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: { ttl: 60 } });
      return checkResult(res, { label: 'Speechmatics' });
    }
  }
};

/** Plain data for the settings page (no functions). */
function publicCatalog() {
  return Object.fromEntries(Object.entries(CATALOG).map(([id, p]) => [id, {
    id, label: p.label, keyEnv: p.keyEnv, modelEnv: p.modelEnv, defaultModel: p.defaultModel,
    models: p.models, dynamicModels: !!p.dynamicModels, keyUrl: p.keyUrl, pricing: p.pricing, hint: p.hint,
    extraEnv: p.extraEnv || []
  }]));
}

/** .env keys KnOwly Settings may read/write for the cloud providers. */
function envKeys() {
  return Object.values(CATALOG).flatMap((p) => [p.keyEnv, p.modelEnv, ...(p.extraEnv || []).map((e) => e.env)]);
}

module.exports = { CATALOG, publicCatalog, envKeys, httpJson };
