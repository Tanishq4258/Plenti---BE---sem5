const {
  cacheGet,
  cacheSet,
  cacheDel,
  cacheDelPattern
} = require('../config/redis');
const baseLogger = require('../config/logger');

const logger = baseLogger.createServiceLogger('cache-middleware');

function buildListingsCacheKey(req) {
  const category = req.query.category || 'all';
  const search = req.query.search || '';
  const status = req.query.status || 'active';
  const businessId = req.query.businessId || 'all';
  return `listings:list:cat=${category}:q=${search}:st=${status}:biz=${businessId}`;
}

function buildListingByIdCacheKey(req) {
  return `listings:item:${req.params.id}`;
}

function buildAdminOverviewCacheKey() {
  return 'admin:overview';
}

/**
 * Cache-Aside (Read-Through) middleware for GET endpoints.
 * Sets `X-Cache: HIT` or `X-Cache: MISS` headers for easy observability.
 */
function cacheResponse(keyBuilder, ttlSeconds = 60) {
  return async (req, res, next) => {
    if (req.method !== 'GET') {
      return next();
    }

    const cacheKey = typeof keyBuilder === 'function' ? keyBuilder(req) : String(keyBuilder);

    try {
      const cached = await cacheGet(cacheKey);
      if (cached !== null) {
        res.setHeader('X-Cache', 'HIT');
        if (req.headers.authorization) {
          res.setHeader('Cache-Control', 'private, no-store');
        }
        return res.status(200).json(cached);
      }
    } catch (err) {
      logger.warn('Cache read failed, falling back to controller', {
        cacheKey,
        error: err.message
      });
    }

    res.setHeader('X-Cache', 'MISS');
    if (req.headers.authorization) {
      res.setHeader('Cache-Control', 'private, no-store');
    }

    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300 && body && body.success !== false) {
        cacheSet(cacheKey, body, ttlSeconds).catch((err) => {
          logger.warn('Async cache write failed', { cacheKey, error: err.message });
        });
      }
      return originalJson(body);
    };

    return next();
  };
}

async function invalidateListingCache(listingId) {
  const tasks = [
    cacheDelPattern('listings:list:*'),
    cacheDel('admin:overview')
  ];
  if (listingId) {
    tasks.push(cacheDel(`listings:item:${listingId}`));
  }
  await Promise.all(tasks);
}

async function invalidateAdminOverviewCache() {
  await cacheDel('admin:overview');
}

async function invalidateOrderRelatedCaches() {
  await Promise.all([
    cacheDelPattern('listings:*'),
    cacheDel('admin:overview')
  ]);
}

module.exports = {
  cacheResponse,
  buildListingsCacheKey,
  buildListingByIdCacheKey,
  buildAdminOverviewCacheKey,
  invalidateListingCache,
  invalidateAdminOverviewCache,
  invalidateOrderRelatedCaches
};
