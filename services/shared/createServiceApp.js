const express = require('express');
const cors = require('cors');
const http = require('node:http');
const { env } = require('../../server/config/env');
const connectDB = require('../../server/config/db');
const { connectRedis, getCacheStatus, closeRedis } = require('../../server/config/redis');
const baseLogger = require('../../server/config/logger');
const { createRequestLoggerMiddleware } = require('../../server/middleware/requestLogger');

function registerWithGateway(gatewayUrl, payload, logger) {
  return new Promise((resolve) => {
    try {
      const url = new URL('/api/discovery/register', gatewayUrl);
      const body = JSON.stringify(payload);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port || 80,
          path: url.pathname,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)
          },
          timeout: 1500
        },
        (res) => {
          res.resume();
          resolve(res.statusCode >= 200 && res.statusCode < 300);
        }
      );
      req.on('error', (err) => {
        logger.debug('Gateway not reachable yet for service registration', {
          gatewayUrl,
          error: err.message
        });
        resolve(false);
      });
      req.write(body);
      req.end();
    } catch {
      resolve(false);
    }
  });
}

/**
 * Shared bootstrap helper for decoupled Plenti domain microservices.
 * Reuses existing Express controllers, routes, Mongoose models, and middleware.
 */
async function startMicroservice({ name, port, routes = [], mountRoutes }) {
  const logger = baseLogger.createServiceLogger(name);

  await connectDB();
  connectRedis().catch(() => {});

  const app = express();
  app.use(express.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    }
  }));
  app.use(express.urlencoded({ extended: true }));
  app.use(
    cors({
      origin: env.corsOrigin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id']
    })
  );

  app.use(createRequestLoggerMiddleware(name));

  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'healthy',
      service: name,
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      cache: getCacheStatus()
    });
  });

  if (typeof mountRoutes === 'function') {
    mountRoutes(app);
  }

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      service: name,
      message: `Route ${req.originalUrl} not found`
    });
  });

  app.use((err, req, res, next) => {
    const log = req.log || logger;
    log.error('Microservice Error', { error: err.message, stack: err.stack });
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Internal Server Error'
    });
  });

  const server = app.listen(port, () => {
    logger.info(`${name} listening on port ${port}`);
  });

  const registryUrl = process.env.SERVICE_REGISTRY_URL || env.serviceRegistryUrl;
  const selfHost = process.env.SERVICE_HOST || '127.0.0.1';
  const payload = {
    name,
    version: '1.0.0',
    baseUrl: `http://${selfHost}:${port}`,
    healthEndpoint: '/health',
    routes
  };

  registerWithGateway(registryUrl, payload, logger);
  const heartbeatInterval = setInterval(() => {
    registerWithGateway(registryUrl, payload, logger);
  }, 15000);
  heartbeatInterval.unref();

  const shutdown = async () => {
    clearInterval(heartbeatInterval);
    await closeRedis();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { app, server };
}

module.exports = {
  startMicroservice
};
