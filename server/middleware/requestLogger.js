const crypto = require('node:crypto');
const morgan = require('morgan');
const baseLogger = require('../config/logger');

morgan.token('request-id', (req) => req.requestId || '-');

/**
 * Attaches X-Request-Id + child Winston logger and pipes Morgan HTTP logs to Winston.
 */
function createRequestLoggerMiddleware(serviceName = 'plenti-api') {
  const serviceLogger = baseLogger.createServiceLogger(serviceName);

  const attachRequestContext = (req, res, next) => {
    const incomingId = req.headers['x-request-id'];
    const requestId = typeof incomingId === 'string' && incomingId.trim()
      ? incomingId.trim()
      : crypto.randomUUID();

    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    req.log = serviceLogger.child({ requestId });
    next();
  };

  const httpAccessLogger = morgan(
    ':method :url :status :res[content-length] - :response-time ms [requestId=:request-id]',
    {
      stream: {
        write: (message) => {
          const trimmed = message.trim();
          const match = trimmed.match(/\[requestId=([^\]]+)\]$/);
          const requestId = match && match[1] !== '-' ? match[1] : null;
          serviceLogger.info(trimmed, { type: 'http', requestId });
        }
      }
    }
  );

  return [attachRequestContext, httpAccessLogger];
}

module.exports = {
  createRequestLoggerMiddleware
};
