/**
 * AppController mixin: what answers cost and the spending limit.
 *
 *   attachAnswerCost(llmResult)  usage collected by the running answer (plan +
 *                                answer, core/usage.js collector) → metadata.timing.usage,
 *                                shown under the answer (src/ui/answer-metrics.js)
 *   checkUsageLimit()            today / this month against USAGE_LIMIT_DAY /
 *                                USAGE_LIMIT_MONTH (USD, .env): AI chip colour +
 *                                one toast per threshold and period. Warn only:
 *                                requests are never blocked.
 */
const Usage = require('../core/usage');
const RequestContext = require('../core/request-context');
const { prefs } = require('./env');
const logger = require('../core/logger').createServiceLogger('SPENDING');

const WARN_AT = 0.8;

function limitFromEnv(name) {
  const value = Number(String(process.env[name] || '').replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function levelOf(spent, limit) {
  if (!limit) return 'off';
  if (spent >= limit) return 'over';
  return spent >= limit * WARN_AT ? 'warn' : 'ok';
}

const RANK = { off: 0, ok: 1, warn: 2, over: 3 };

function money(usd) {
  if (usd >= 100) return `$${usd.toFixed(0)}`;
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(usd >= 0.1 ? 2 : 3)}`;
}

module.exports = {
  /** Add the answer's cost to llmResult.metadata.timing.usage (null when nothing was collected). */
  attachAnswerCost(llmResult) {
    if (!llmResult) return llmResult;
    try {
      const ctx = RequestContext.current();
      const rows = ctx && ctx.usage;
      if (!rows || !rows.length) return llmResult;
      const summary = Usage.summarize(rows, Usage.prices());
      const metadata = llmResult.metadata || {};
      llmResult.metadata = { ...metadata, timing: { ...(metadata.timing || {}), usage: summary } };
    } catch (error) {
      logger.warn('Cannot compute the answer cost', { error: error.message });
    }
    return llmResult;
  },

  /** Spending against the limits; cached in this._usageLimit for the quick state. */
  usageLimitState() {
    const limits = { day: limitFromEnv('USAGE_LIMIT_DAY'), month: limitFromEnv('USAGE_LIMIT_MONTH') };
    if (!limits.day && !limits.month) return { level: 'off' };
    const totals = Usage.totals();
    const day = { spent: totals.day, limit: limits.day, level: levelOf(totals.day, limits.day) };
    const month = { spent: totals.month, limit: limits.month, level: levelOf(totals.month, limits.month) };
    const level = RANK[day.level] >= RANK[month.level] ? day.level : month.level;
    return { level, day, month, today: totals.today, monthKey: totals.monthKey };
  },

  /** After each answer and when the limits change: chip state + one toast per threshold. */
  checkUsageLimit({ toast = true } = {}) {
    let state;
    try {
      state = this.usageLimitState();
    } catch (error) {
      logger.warn('Cannot read spending totals', { error: error.message });
      return null;
    }
    const before = this._usageLimit && this._usageLimit.level;
    this._usageLimit = state;
    // Dev screenshots (KNOWLY_CAPTURE) show the chip only: no toast, nothing saved
    if (toast && state.level !== 'off' && !process.env.KNOWLY_CAPTURE) this.notifyUsageLimit(state);
    if (before !== state.level) this.broadcastQuickState();
    return state;
  },

  notifyUsageLimit(state) {
    const saved = prefs.get().usageLimitNotified || {};
    const notified = {};
    const periods = [
      ['day', state.today, state.day, 'Витрати за сьогодні'],
      ['month', state.monthKey, state.month, 'Витрати за місяць']
    ];
    let changed = false;
    for (const [period, stamp, info, label] of periods) {
      // Keep only the marks of the current day / month
      Object.keys(saved).filter((k) => k.startsWith(`${period}:${stamp}:`)).forEach((k) => { notified[k] = true; });
      if (info.level !== 'warn' && info.level !== 'over') continue;
      const key = `${period}:${stamp}:${info.level}`;
      if (notified[key]) continue;
      notified[key] = true;
      changed = true;
      const percent = `${Math.round((info.spent / info.limit) * 100)}%`;
      this.toast(info.level === 'over'
        ? `${label}: ${money(info.spent)} — ліміт ${money(info.limit)} перевищено (${percent})`
        : `${label}: ${money(info.spent)} з ${money(info.limit)} (${percent})`);
    }
    if (changed || Object.keys(saved).length !== Object.keys(notified).length) {
      try { prefs.set({ usageLimitNotified: notified }); } catch (_) { /* best effort */ }
    }
  },

  /** For getQuickState: the last computed state (no file reads on every broadcast). */
  usageLimitForQuickState() {
    if (!this._usageLimit) {
      try { this._usageLimit = this.usageLimitState(); } catch (_) { this._usageLimit = { level: 'off' }; }
    }
    return this._usageLimit;
  }
};
