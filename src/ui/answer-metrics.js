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
    const cost = costPart(timing.usage);
    if (cost) parts.push(cost);
    return parts.join(' · ');
  }
  // "≈ $0,0012 (3,1K → 420)": the whole answer (plan + answer), main-side
  // spending.js#attachAnswerCost. Hidden for free local models.
  const tokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace('.', ',')}K` : String(Math.round(n)));
  function usd(v) {
    const digits = v >= 0.1 ? 2 : v >= 0.01 ? 3 : 4;
    return `$${v.toFixed(digits).replace('.', ',')}`;
  }
  function costPart(u) {
    if (!u || typeof u !== 'object' || u.free) return '';
    const input = (u.input || 0) + (u.cacheRead || 0);
    const flow = input || u.output ? `${tokens(input)} → ${tokens(u.output || 0)}` : '';
    if (Number.isFinite(u.cost) && u.cost > 0) return flow ? `≈ ${usd(u.cost)} (${flow})` : `≈ ${usd(u.cost)}`;
    return flow;
  }
  function tooltip() {
    const tr = (s) => (root && root.KnowlyI18n ? root.KnowlyI18n.translate(s) : s);
    // One line per number; each line is translated on its own (src/i18n)
    return [
      'Перше слово: скільки чекали на початок відповіді (разом з обдумуванням).',
      'Обдумування: скільки модель міркувала, якщо сервіс це показує.',
      'Усього: від запиту до останнього слова. План: короткий попередній запит (розділи бази, знімок екрана).',
      'Ціна: приблизна вартість плану й відповіді за цінами з KnOwly Settings → Витрати; у дужках токени: вхід → вихід. Для зупиненої відповіді токени оцінено.'
    ].map(tr).join('\n');
  }
  if (root) root.KnowlyMetrics = { format, tooltip };
})(typeof window !== 'undefined' ? window : null);
