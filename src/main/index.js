/**
 * KnOwly main process entry point (package.json → "main").
 *
 * Order matters: ./env loads .env into process.env before any service
 * module reads it, and Chromium switches must be set before "ready".
 */
const trace = require('./startup-trace');
trace.mark('main script start');
const { app } = require('electron');
app.once('ready', () => trace.mark('app ready'));
trace.span('require env (.env, settings)', () => require('./env'));
const { applyChromiumSwitches } = require('./chromium');

applyChromiumSwitches(app);

const logger = trace.span('require logger (winston)', () => require('../core/logger')).createServiceLogger('MAIN');

// The speech path spawns external processes (Whisper, sox/arecord). A missing
// binary makes node-record-lpcm16 emit an unhandled 'error' that would quit
// the whole app when the user clicks the mic. Log it and stay alive; the
// speech service shows a friendly status instead.
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception (kept alive)', { error: err && err.message, stack: err && err.stack });
});
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection (kept alive)', { reason: String((reason && reason.message) || reason) });
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const AppController = trace.span('require app-controller (all services)', () => require('./app-controller'));
  const controller = trace.span('AppController constructor', () => new AppController());
  app.on('second-instance', () => controller.handleSecondInstance());
}
