const { env } = require('../../server/config/env');
const { startMicroservice } = require('../shared/createServiceApp');

startMicroservice({
  name: 'auth-service',
  port: env.authServicePort,
  routes: ['/api/auth', '/api/businesses'],
  mountRoutes: (app) => {
    app.use('/api/auth', require('../../server/routes/authRoutes'));
    app.use('/api/businesses', require('../../server/routes/businessRoutes'));
  }
});
