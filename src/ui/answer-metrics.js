// Answer metrics line (chat and answer window): "перше слово 0,9 с · обдумування 1,2 с · усього 3,4 с · план 0,3 с".
// timing = answers.js#answerPlanned metadata.timing. Plain <script>: window.KnowlyMetrics.
(function (root) {
  const sec = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} с`;
  function format(timing) {
    if (!timing || typeof timing !== 'object') return '';
    const parts = [];
    if (Number.isFinite(timing.firstTokenMs)) parts.push(`перше слово ${sec(timing.firstTokenMs)}`);
    if (timing.thinkingMs) parts.push(`обдумування ${sec(timing.thinkingMs)}`);
    if (Number.isFinite(timing.totalMs)) parts.push(`усього ${sec(timing.totalMs)}`);
    if (timing.planMs) parts.push(`план ${sec(timing.planMs)}`);
    return parts.join(' · ');
  }
  function tooltip() {
    const tr = (s) => (root && root.KnowlyI18n ? root.KnowlyI18n.translate(s) : s);
    // One line per number; each line is translated on its own (src/i18n)
    return [
      'Перше слово: скільки чекали на початок відповіді (разом з обдумуванням).',
      'Обдумування: скільки модель міркувала, якщо сервіс це показує.',
      'Усього: від запиту до останнього слова. План: короткий попередній запит (розділи бази, знімок екрана).'
    ].map(tr).join('\n');
  }
  if (root) root.KnowlyMetrics = { format, tooltip };
})(typeof window !== 'undefined' ? window : null);
