const Redis = require('ioredis');
const { env } = require('./env');
const baseLogger = require('./logger');

const logger = baseLogger.createServiceLogger('redis-cache');

// In-memory fallback Map cache used whenever Redis is unavailable locally
const memoryCache = new Map();
let redisClient = null;
let redisReady = false;
let fallbackWarned = false;
let connectPromise = null;

function cleanupExpiredEntry(key) {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt && Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value;
}

function wildcardToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function createRedisClient() {
  if (redisClient) return redisClient;

  const client = new Redis(env.redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 2000,
    retryStrategy(times) {
      if (times > 2) {
        return null; // Stop retrying and stay on in-memory fallback
      }
      return Math.min(times * 250, 1000);
    }
  });

  client.on('connect', () => {
    logger.info('Redis TCP connection established', { url: env.redisUrl });
  });

  client.on('ready', () => {
    redisReady = true;
    fallbackWarned = false;
    logger.info('Redis client ready for caching operations');
  });

  client.on('error', (err) => {
    redisReady = false;
    if (!fallbackWarned) {
      fallbackWarned = true;
      logger.warn('Redis unavailable; using in-memory fallback cache', {
        reason: err.message,
        url: env.redisUrl
      });
    }
  });

  client.on('close', () => {
    redisReady = false;
  });

  redisClient = client;
  return client;
}

async function connectRedis() {
  if (process.env.DISABLE_REDIS === 'true') {
    if (!fallbackWarned) {
      fallbackWarned = true;
      logger.info('Redis disabled by DISABLE_REDIS=true; using in-memory fallback cache');
    }
    return false;
  }

  if (redisReady) return true;
  if (connectPromise) return connectPromise;

  const client = createRedisClient();
  connectPromise = client
    .connect()
    .then(() => {
      redisReady = client.status === 'ready';
      return redisReady;
    })
    .catch(() => {
      redisReady = false;
      return false;
    })
    .finally(() => {
      connectPromise = null;
    });

  return connectPromise;
}

async function cacheGet(key) {
  if (redisReady && redisClient) {
    try {
      const raw = await redisClient.get(key);
      if (raw !== null) {
        return JSON.parse(raw);
      }
    } catch (err) {
      logger.warn('Redis GET failed, checking memory fallback', { key, error: err.message });
    }
  }

  const memRaw = cleanupExpiredEntry(key);
  if (memRaw !== null) {
    return JSON.parse(memRaw);
  }
  return null;
}

async function cacheSet(key, value, ttlSeconds = 60) {
  const serialized = JSON.stringify(value);
  const ttl = Math.max(1, Number(ttlSeconds) || 60);

  if (redisReady && redisClient) {
    try {
      await redisClient.set(key, serialized, 'EX', ttl);
      return true;
    } catch (err) {
      logger.warn('Redis SET failed, storing in memory fallback', { key, error: err.message });
    }
  }

  memoryCache.set(key, {
    value: serialized,
    expiresAt: Date.now() + ttl * 1000
  });
  return true;
}

async function cacheDel(key) {
  memoryCache.delete(key);

  if (redisReady && redisClient) {
    try {
      await redisClient.del(key);
    } catch (err) {
      logger.warn('Redis DEL failed', { key, error: err.message });
    }
  }
}

async function cacheDelPattern(pattern) {
  const regex = wildcardToRegex(pattern);
  for (const key of Array.from(memoryCache.keys())) {
    if (regex.test(key)) {
      memoryCache.delete(key);
    }
  }

  if (redisReady && redisClient) {
    try {
      const keys = await redisClient.keys(pattern);
      if (keys.length > 0) {
        await redisClient.del(...keys);
      }
    } catch (err) {
      logger.warn('Redis pattern invalidation failed', { pattern, error: err.message });
    }
  }
}

function getCacheStatus() {
  return {
    backend: redisReady ? 'redis' : 'memory-fallback',
    connected: redisReady,
    memoryEntries: memoryCache.size
  };
}

async function closeRedis() {
  memoryCache.clear();
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      redisClient.disconnect();
    }
    redisClient = null;
    redisReady = false;
  }
}

module.exports = {
  connectRedis,
  cacheGet,
  cacheSet,
  cacheDel,
  cacheDelPattern,
  getCacheStatus,
  closeRedis
};
