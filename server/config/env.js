const path = require('node:path');
const dotenv = require('dotenv');

if (process.env.SKIP_DOTENV !== '1') {
  dotenv.config({ path: path.join(__dirname, '..', '.env') });
}

const VALID_NODE_ENVS = new Set(['development', 'test', 'production']);

function parsePort(value, fallback, name, errors) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    errors.push(`${name} must be a valid TCP port (1-65535), received "${value}"`);
    return fallback;
  }
  return parsed;
}

function validateEnv(options = {}) {
  const { strict = process.env.STRICT_ENV_VALIDATION === 'true' } = options;
  const warnings = [];
  const errors = [];

  const nodeEnv = process.env.NODE_ENV || 'development';
  if (!VALID_NODE_ENVS.has(nodeEnv)) {
    warnings.push(`Unknown NODE_ENV "${nodeEnv}", expected one of development, test, production.`);
  }

  const port = parsePort(process.env.PORT, 5000, 'PORT', errors);
  const gatewayPort = parsePort(process.env.GATEWAY_PORT, 5000, 'GATEWAY_PORT', errors);
  const authServicePort = parsePort(process.env.AUTH_SERVICE_PORT, 5001, 'AUTH_SERVICE_PORT', errors);
  const listingServicePort = parsePort(process.env.LISTING_SERVICE_PORT, 5002, 'LISTING_SERVICE_PORT', errors);
  const orderServicePort = parsePort(process.env.ORDER_SERVICE_PORT, 5003, 'ORDER_SERVICE_PORT', errors);

  const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/plenti_db';
  if (!process.env.MONGO_URI) {
    warnings.push('MONGO_URI is not set; defaulting to local mongodb://127.0.0.1:27017/plenti_db');
  } else if (!mongoUri.startsWith('mongodb://') && !mongoUri.startsWith('mongodb+srv://')) {
    errors.push('MONGO_URI must start with "mongodb://" or "mongodb+srv://"');
  }

  const jwtSecret = process.env.JWT_SECRET || 'plenti_super_secure_jwt_secret_key_2026_xyz987';
  if (!process.env.JWT_SECRET) {
    if (nodeEnv === 'production' && strict) {
      errors.push('JWT_SECRET must be set in production');
    } else {
      warnings.push('JWT_SECRET is not set; using development fallback secret');
    }
  }

  const env = {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    port,
    mongoUri,
    jwtSecret,
    jwtExpire: process.env.JWT_EXPIRE || '7d',
    redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
    logLevel: process.env.LOG_LEVEL || (nodeEnv === 'production' ? 'info' : 'debug'),
    corsOrigin: process.env.CORS_ORIGIN || '*',
    gatewayPort,
    authServicePort,
    listingServicePort,
    orderServicePort,
    authServiceUrl: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authServicePort}`,
    listingServiceUrl: process.env.LISTING_SERVICE_URL || `http://127.0.0.1:${listingServicePort}`,
    orderServiceUrl: process.env.ORDER_SERVICE_URL || `http://127.0.0.1:${orderServicePort}`,
    serviceRegistryUrl: process.env.SERVICE_REGISTRY_URL || `http://127.0.0.1:${gatewayPort}`,
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60 * 1000,
    rateLimitMax: Number(process.env.RATE_LIMIT_MAX) || 300
  };

  if (errors.length > 0 && strict) {
    throw new Error(`Environment validation failed:\n - ${errors.join('\n - ')}`);
  }

  return { env, warnings, errors, valid: errors.length === 0 };
}

const { env, warnings, errors, valid } = validateEnv();

module.exports = {
  env,
  warnings,
  errors,
  valid,
  validateEnv
};
