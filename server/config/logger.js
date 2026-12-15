const fs = require('node:fs');
const path = require('node:path');
const winston = require('winston');
const { env } = require('./env');

const LOGS_DIR = path.resolve(__dirname, '..', '..', 'logs');

try {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
} catch {
  // Ignore if filesystem is read-only; console transport still works
}

const normalizeStructuredFormat = winston.format((info) => {
  const {
    timestamp,
    level,
    message,
    service = 'plenti-api',
    requestId = null,
    stack,
    ...rest
  } = info;

  const normalized = {
    timestamp,
    level,
    message,
    service,
    requestId,
    meta: Object.keys(rest).length > 0 ? rest : undefined
  };

  if (stack) {
    normalized.meta = { ...(normalized.meta || {}), stack };
  }

  return normalized;
});

const jsonLogFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZ' }),
  winston.format.errors({ stack: true }),
  normalizeStructuredFormat(),
  winston.format.json()
);

const devConsoleFormat = winston.format.combine(
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.colorize({ all: true }),
  winston.format.printf((info) => {
    const svc = info.service || 'plenti-api';
    const reqPart = info.requestId ? ` [req:${info.requestId}]` : '';
    const extraKeys = Object.keys(info).filter(
      (k) => !['timestamp', 'level', 'message', 'service', 'requestId', 'stack', Symbol.for('level'), Symbol.for('splat')].includes(k)
    );
    const metaPart = extraKeys.length
      ? ` ${JSON.stringify(Object.fromEntries(extraKeys.map((k) => [k, info[k]])))}`
      : '';
    const stackPart = info.stack ? `\n${info.stack}` : '';
    return `${info.timestamp} [${svc}] ${info.level}${reqPart}: ${info.message}${metaPart}${stackPart}`;
  })
);

function buildTransports() {
  const transports = [];

  try {
    transports.push(
      new winston.transports.File({
        filename: path.join(LOGS_DIR, 'error.log'),
        level: 'error',
        format: jsonLogFormat,
        maxsize: 5 * 1024 * 1024,
        maxFiles: 5
      }),
      new winston.transports.File({
        filename: path.join(LOGS_DIR, 'combined.log'),
        format: jsonLogFormat,
        maxsize: 10 * 1024 * 1024,
        maxFiles: 5
      })
    );
  } catch {
    // Console fallback only if file transport creation fails
  }

  transports.push(
    new winston.transports.Console({
      silent: env.isTest && process.env.TEST_LOGS !== '1',
      format: env.isProduction ? jsonLogFormat : devConsoleFormat
    })
  );

  return transports;
}

const logger = winston.createLogger({
  level: env.logLevel,
  defaultMeta: { service: 'plenti-api' },
  transports: buildTransports(),
  exitOnError: false
});

function createServiceLogger(serviceName) {
  return logger.child({ service: serviceName });
}

const morganStream = {
  write: (message) => {
    logger.info(message.trim(), { type: 'http' });
  }
};

logger.createServiceLogger = createServiceLogger;
logger.morganStream = morganStream;
logger.LOGS_DIR = LOGS_DIR;

module.exports = logger;
