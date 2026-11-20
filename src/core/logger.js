const path = require('path');
const os = require('os');

// winston + daily rotation cost ~0.15 s to load, so they are set up after
// the bar is on screen (start()). Until then entries are buffered with their
// own timestamps and replayed in order; errors also go to stderr right away.
const START_FALLBACK_MS = 5000;
const BUFFER_LIMIT = 2000;

const pad = (n, w = 2) => String(n).padStart(w, '0');
function formatTime(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

class Logger {
  constructor() {
    this.logDir = path.join(os.homedir(), '.KnOwly', 'logs');
    this.logger = null;
    this.buffer = [];
    const timer = setTimeout(() => this.start(), START_FALLBACK_MS);
    if (timer.unref) timer.unref();
  }

  /** Load winston and flush what was logged so far. Safe to call twice. */
  start() {
    if (this.logger) return;
    this.setupLogger();
    const pending = this.buffer;
    this.buffer = null;
    pending.forEach(({ level, message, meta }) => this.logger.log(level, message, meta));
  }

  write(level, message, meta) {
    if (this.logger) {
      this.logger.log(level, message, meta);
      return;
    }
    const entry = { level, message, meta: { ...meta, timestamp: formatTime(new Date()) } };
    if (this.buffer.length < BUFFER_LIMIT) this.buffer.push(entry);
    if (level === 'error') process.stderr.write(`${entry.meta.timestamp} ERROR [${meta.service || ''}] ${message}
`);
  }

  setupLogger() {
    const winston = require('winston');
    const DailyRotateFile = require('winston-daily-rotate-file');
    // Like winston.format.timestamp, but keeps the time of a buffered entry.
    const keepTimestamp = winston.format((info) => {
      if (!info.timestamp) info.timestamp = formatTime(new Date());
      return info;
    });
    const logFormat = winston.format.combine(
      keepTimestamp(),
      winston.format.errors({ stack: true }),
      winston.format.printf(({ timestamp, level, message, stack, service, ...meta }) => {
        const metaStr = Object.keys(meta).length ? JSON.stringify(meta, null, 2) : '';
        const serviceStr = service ? `[${service}]` : '';
        const stackStr = stack ? `\n${stack}` : '';
        return `${timestamp} ${level.toUpperCase()} ${serviceStr} ${message}${stackStr}${metaStr ? `\n${metaStr}` : ''}`;
      })
    );

    this.logger = winston.createLogger({
      level: process.env.LOG_LEVEL || 'info',
      format: logFormat,
      defaultMeta: { pid: process.pid },
      transports: [
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.colorize(),
            logFormat
          ),
          stderrLevels: ['error', 'warn']
        }),
        new DailyRotateFile({
          filename: path.join(this.logDir, 'application-%DATE%.log'),
          datePattern: 'YYYY-MM-DD',
          maxSize: '20m',
          maxFiles: '14d',
          level: 'info'
        }),
        new DailyRotateFile({
          filename: path.join(this.logDir, 'error-%DATE%.log'),
          datePattern: 'YYYY-MM-DD',
          maxSize: '20m',
          maxFiles: '30d',
          level: 'error'
        })
      ],
      exceptionHandlers: [
        new winston.transports.File({
          filename: path.join(this.logDir, 'exceptions.log')
        })
      ],
      rejectionHandlers: [
        new winston.transports.File({
          filename: path.join(this.logDir, 'rejections.log')
        })
      ]
    });
  }

  createServiceLogger(serviceName) {
    return {
      debug: (message, meta = {}) => this.write('debug', message, { service: serviceName, ...meta }),
      info: (message, meta = {}) => this.write('info', message, { service: serviceName, ...meta }),
      warn: (message, meta = {}) => this.write('warn', message, { service: serviceName, ...meta }),
      error: (message, meta = {}) => this.write('error', message, { service: serviceName, ...meta }),
      logPerformance: (operation, startTime, metadata = {}) => this.logPerformance(operation, startTime, { service: serviceName, ...metadata })
    };
  }

  getSystemMetrics() {
    return {
      memory: process.memoryUsage(),
      uptime: process.uptime(),
      platform: process.platform,
      nodeVersion: process.version
    };
  }

  logPerformance(operation, startTime, metadata = {}) {
    const duration = Date.now() - startTime;
    this.write('info', `Performance: ${operation} completed`, {
      service: 'PERFORMANCE',
      duration: `${duration}ms`,
      ...metadata
    });
    return duration;
  }
}

module.exports = new Logger();