const path = require('node:path');
const express = require('express');
const cors = require('cors');
const { createProxyMiddleware } = require('http-proxy-middleware');

const { env, warnings } = require('../server/config/env');
const baseLogger = require('../server/config/logger');
const { connectRedis, getCacheStatus, closeRedis } = require('../server/config/redis');
const { createRequestLoggerMiddleware } = require('../server/middleware/requestLogger');
const { serviceRegistry } = require('../server/services/serviceRegistry');
const discoveryRoutes = require('../server/routes/discoveryRoutes');

const logger = baseLogger.createServiceLogger('plenti-gateway');

// Seed default service registry entries so gateway routes work even before first heartbeat
serviceRegistry.register({
  name: 'auth-service',
  version: '1.0.0',
  baseUrl: env.authServiceUrl,
  healthEndpoint: '/health',
  routes: ['/api/auth', '/api/businesses']
});
serviceRegistry.register({
  name: 'listing-service',
  version: '1.0.0',
  baseUrl: env.listingServiceUrl,
  healthEndpoint: '/health',
  routes: ['/api/listings']
});
serviceRegistry.register({
  name: 'order-service',
  version: '1.0.0',
  baseUrl: env.orderServiceUrl,
  healthEndpoint: '/health',
  routes: ['/api/orders', '/api/payments', '/api/notifications', '/api/admin']
});

function createRateLimiter({ windowMs, max }) {
  const buckets = new Map();

  return (req, res, next) => {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let bucket = buckets.get(clientIp);

    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(clientIp, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      (req.log || logger).warn('API Gateway rate limit exceeded', { clientIp, path: req.originalUrl });
      return res.status(429).json({
        success: false,
        message: 'Too many requests through API Gateway. Please retry shortly.'
      });
    }

    return next();
  };
}

function makeServiceProxy(serviceName, fallbackUrl, pathFilter) {
  return createProxyMiddleware({
    target: fallbackUrl,
    pathFilter,
    router: () => serviceRegistry.resolve(serviceName, fallbackUrl),
    changeOrigin: true,
    on: {
      proxyReq: (proxyReq, req) => {
        if (req.requestId) {
          proxyReq.setHeader('X-Request-Id', req.requestId);
        }
      },
      error: (err, req, res) => {
        const log = req.log || logger;
        log.error(`Gateway proxy error forwarding to ${serviceName}`, {
          serviceName,
          target: serviceRegistry.resolve(serviceName, fallbackUrl),
          error: err.message
        });
        if (!res.headersSent) {
          res.status(502).json({
            success: false,
            service: serviceName,
            message: `Upstream ${serviceName} is currently unavailable`
          });
        }
      }
    }
  });
}

function createGatewayApp() {
  const app = express();

  for (const warning of warnings) {
    logger.warn(warning);
  }

  connectRedis().catch(() => {});

  app.use(
    cors({
      origin: env.corsOrigin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id']
    })
  );

  app.use(createRequestLoggerMiddleware('plenti-gateway'));
  app.use('/api', createRateLimiter({ windowMs: env.rateLimitWindowMs, max: env.rateLimitMax }));

  // Local Gateway endpoints (JSON body parsing scoped only here so proxy bodies stream untouched)
  app.use('/api/discovery', express.json(), discoveryRoutes);

  const buildHealthPayload = async () => {
    const downstream = await serviceRegistry.checkHealthAll();
    const anyDown = downstream.some((svc) => svc.status !== 'up');
    return {
      status: anyDown ? 'degraded' : 'healthy',
      mode: 'microservices-gateway',
      service: 'Plenti API Gateway',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      cache: getCacheStatus(),
      services: downstream
    };
  };

  app.get('/api/gateway/health', async (req, res) => {
    const payload = await buildHealthPayload();
    res.status(200).json(payload);
  });

  app.get('/api/health', async (req, res) => {
    const payload = await buildHealthPayload();
    res.status(200).json(payload);
  });

  // Dynamic Service-Discovery-backed Reverse Proxies
  app.use(makeServiceProxy('auth-service', env.authServiceUrl, ['/api/auth', '/api/businesses']));
  app.use(makeServiceProxy('listing-service', env.listingServiceUrl, ['/api/listings']));
  app.use(makeServiceProxy('order-service', env.orderServiceUrl, ['/api/orders', '/api/payments', '/api/notifications', '/api/admin']));

  // Safe root static portals fallback
  const ROOT_DIR = path.resolve(__dirname, '..');
  app.use('/assets', express.static(path.join(ROOT_DIR, 'assets')));
  const ROOT_HTML_PAGES = new Set([
    'index.html',
    'login.html',
    'signup.html',
    'business-dashboard.html',
    'admin-dashboard.html',
    'customer-dashboard.html'
  ]);
  app.get(['/', ...Array.from(ROOT_HTML_PAGES, (page) => `/${page}`)], (req, res, next) => {
    const pageName = req.path === '/' ? 'index.html' : req.path.slice(1);
    if (!ROOT_HTML_PAGES.has(pageName)) return next();
    return res.sendFile(path.join(ROOT_DIR, pageName));
  });

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      message: `API Gateway route ${req.originalUrl} not found`
    });
  });

  app.use((err, req, res, next) => {
    const log = req.log || logger;
    log.error('API Gateway unhandled error', { error: err.message, stack: err.stack });
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Internal Gateway Error'
    });
  });

  return app;
}

if (require.main === module) {
  const app = createGatewayApp();
  const server = app.listen(env.gatewayPort, () => {
    logger.info(`Plenti API Gateway listening on port ${env.gatewayPort}`);
    logger.info(`Gateway health: http://localhost:${env.gatewayPort}/api/gateway/health`);
  });

  const shutdown = async () => {
    await closeRedis();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createGatewayApp
};
