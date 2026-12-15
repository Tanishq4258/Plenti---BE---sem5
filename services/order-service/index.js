const { env } = require('../../server/config/env');
const { startMicroservice } = require('../shared/createServiceApp');

startMicroservice({
  name: 'order-service',
  port: env.orderServicePort,
  routes: ['/api/orders', '/api/payments', '/api/notifications', '/api/admin'],
  mountRoutes: (app) => {
    app.use('/api/orders', require('../../server/routes/orderRoutes'));
    app.use('/api/payments', require('../../server/routes/paymentRoutes'));
    app.use('/api/notifications', require('../../server/routes/notificationRoutes'));
    app.use('/api/admin', require('../../server/routes/adminRoutes'));
  }
});
