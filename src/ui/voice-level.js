// Voice level on the bar's mic button: while listening, the red button grows
// a soft ring with the loudness of the microphone / PC sound captured in this
// window (main-window.js). One AnalyserNode per source, one animation loop;
// CSS reads --voice (0..1) and .speaking (styles in windows/index.html).
// Off with «Менше анімацій» (html[data-motion="reduced"]).
(function () {
  const sources = new Map(); // key → { analyser, data }
  let target = null;
  let frame = 0;
  let level = 0;
  let lastPaint = 0;

  // RMS → 0..1 on a dB scale: -52 dB (room noise) = 0, -12 dB (loud voice) = 1
  function loudness(analyser, data) {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / data.length);
    if (rms <= 0) return 0;
    const db = 20 * Math.log10(rms);
    return Math.min(1, Math.max(0, (db + 52) / 40));
  }

  function paint(value) {
    if (!target) return;
    target.style.setProperty('--voice', value.toFixed(3));
    target.classList.toggle('speaking', value > 0.12);
  }

  function tick(now) {
    frame = 0;
    if (!sources.size || !target) return;
    if (document.documentElement.dataset.motion === 'reduced') {
      paint(0);
    } else if (now - lastPaint >= 33) { // ~30 fps is enough for a ring
      lastPaint = now;
      let peak = 0;
      sources.forEach(({ analyser, data }) => { peak = Math.max(peak, loudness(analyser, data)); });
      // fast attack, slow release: the ring follows syllables without flicker
      level = peak > level ? level + (peak - level) * 0.6 : level + (peak - level) * 0.15;
      paint(level < 0.01 ? 0 : level);
    }
    frame = requestAnimationFrame(tick);
  }

  function attach(key, audioContext, sourceNode, button) {
    try {
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      sourceNode.connect(analyser);
      sources.set(key, { analyser, data: new Float32Array(analyser.fftSize) });
      target = button || target;
      if (!frame) frame = requestAnimationFrame(tick);
    } catch (_) { /* the ring is decoration only */ }
  }

  function detach(key) {
    const entry = sources.get(key);
    if (entry) {
      try { entry.analyser.disconnect(); } catch (_) { /* context closed */ }
      sources.delete(key);
    }
    if (!sources.size) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      level = 0;
      paint(0);
    }
  }

  window.KnowlyVoiceLevel = { attach, detach };
})();
