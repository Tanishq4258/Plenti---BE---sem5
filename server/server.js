const express = require('express');
const cors = require('cors');
const path = require('path');

const { env, warnings } = require('./config/env');
const logger = require('./config/logger');
const connectDB = require('./config/db');
const { connectRedis, getCacheStatus, closeRedis } = require('./config/redis');
const { createRequestLoggerMiddleware } = require('./middleware/requestLogger');
const { serviceRegistry } = require('./services/serviceRegistry');
const discoveryRoutes = require('./routes/discoveryRoutes');

function createApp() {
  const app = express();

  // Body Parser Middleware (preserves rawBody for Razorpay HMAC webhook verification)
  app.use(express.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    }
  }));
  app.use(express.urlencoded({ extended: true }));

  // Enable CORS for frontend clients
  app.use(
    cors({
      origin: env.corsOrigin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id']
    })
  );

  // Request-ID + Morgan HTTP Access Logs -> Winston
  app.use(createRequestLoggerMiddleware('plenti-api'));

  // API Health Check
  app.get('/api/health', (req, res) => {
    res.status(200).json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      service: 'Plenti Surplus Food Marketplace API',
      version: '1.0.0',
      mode: 'monolith',
      cache: getCacheStatus()
    });
  });

  // Service Discovery
  app.use('/api/discovery', discoveryRoutes);

  // Mount Routes
  app.use('/api/auth', require('./routes/authRoutes'));
  app.use('/api/businesses', require('./routes/businessRoutes'));
  app.use('/api/listings', require('./routes/listingRoutes'));
  app.use('/api/orders', require('./routes/orderRoutes'));
  app.use('/api/payments', require('./routes/paymentRoutes'));
  app.use('/api/notifications', require('./routes/notificationRoutes'));
  app.use('/api/admin', require('./routes/adminRoutes'));

  // Serve root static assets & explicit frontend HTML entry points (without exposing server/ or .env)
  const ROOT_DIR = path.join(__dirname, '..');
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

  // 404 handler for undefined routes
  app.use((req, res) => {
    res.status(404).json({
      success: false,
      message: `API route ${req.originalUrl} not found`
    });
  });

  // Centralized Error Handling Middleware
  app.use((err, req, res, next) => {
    (req.log || logger).error('Server Error', { error: err.message, stack: err.stack });
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Internal Server Error'
    });
  });

  return app;
}

if (require.main === module) {
  for (const warning of warnings) {
    logger.warn(warning);
  }

  // Connect to MongoDB and Redis (with in-memory fallback if Redis is unavailable)
  connectDB();
  connectRedis().catch(() => {});

  const PORT = env.port;
  const localBaseUrl = `http://127.0.0.1:${PORT}`;
  serviceRegistry.register({
    name: 'auth-service',
    version: '1.0.0',
    baseUrl: localBaseUrl,
    healthEndpoint: '/api/health',
    routes: ['/api/auth', '/api/businesses'],
    metadata: { mode: 'monolith' }
  });
  serviceRegistry.register({
    name: 'listing-service',
    version: '1.0.0',
    baseUrl: localBaseUrl,
    healthEndpoint: '/api/health',
    routes: ['/api/listings'],
    metadata: { mode: 'monolith' }
  });
  serviceRegistry.register({
    name: 'order-service',
    version: '1.0.0',
    baseUrl: localBaseUrl,
    healthEndpoint: '/api/health',
    routes: ['/api/orders', '/api/payments', '/api/notifications', '/api/admin'],
    metadata: { mode: 'monolith' }
  });

  const app = createApp();
  const server = app.listen(PORT, () => {
    logger.info(`Plenti Server running on port ${PORT} in ${env.nodeEnv} mode`);
    logger.info(`Base API URL: http://localhost:${PORT}/api`);
  });

  const shutdown = async () => {
    await closeRedis();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
