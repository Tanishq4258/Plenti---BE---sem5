const { env } = require('../../server/config/env');
const { startMicroservice } = require('../shared/createServiceApp');

startMicroservice({
  name: 'listing-service',
  port: env.listingServicePort,
  routes: ['/api/listings'],
  mountRoutes: (app) => {
    app.use('/api/listings', require('../../server/routes/listingRoutes'));
  }
});
