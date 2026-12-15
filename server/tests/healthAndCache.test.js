process.env.NODE_ENV = 'test';
process.env.SKIP_DOTENV = '1';
process.env.DISABLE_REDIS = 'true';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('node:express'.replace('node:', ''));

const { validateEnv } = require('../config/env');
const logger = require('../config/logger');
const { cacheSet, cacheGet, getCacheStatus, closeRedis } = require('../config/redis');
const {
  cacheResponse,
  buildListingsCacheKey,
  invalidateListingCache
} = require('../middleware/cache');
const { serviceRegistry } = require('../services/serviceRegistry');
const { createApp } = require('../server');
const { createGatewayApp } = require('../../gateway/gateway');

function startServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

function stopServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function runTests() {
  let passed = 0;
  const runCase = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  await runCase('env validator parses defaults and catches invalid ports', async () => {
    const validResult = validateEnv({ strict: false });
    assert.equal(validResult.valid, true);
    assert.equal(validResult.env.port, 5000);

    const prevPort = process.env.PORT;
    process.env.PORT = 'invalid_port';
    const invalidResult = validateEnv({ strict: false });
    assert.equal(invalidResult.valid, false);
    assert.ok(invalidResult.errors.length > 0);
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
  });

  await runCase('Winston logger creates log transports and writes structured JSON logs', async () => {
    const reqLogger = logger.createServiceLogger('unit-test');
    const testMarker = `unit-8-log-check-${Date.now()}`;
    reqLogger.info(testMarker, { requestId: 'test-req-123', check: true });
    reqLogger.error(`${testMarker}-error`, { requestId: 'test-req-123' });

    await new Promise((r) => setTimeout(r, 150));

    const combinedLogPath = path.join(logger.LOGS_DIR, 'combined.log');
    const errorLogPath = path.join(logger.LOGS_DIR, 'error.log');
    assert.ok(fs.existsSync(combinedLogPath), 'logs/combined.log should exist');
    assert.ok(fs.existsSync(errorLogPath), 'logs/error.log should exist');

    const combinedContent = fs.readFileSync(combinedLogPath, 'utf8');
    assert.ok(combinedContent.includes(testMarker), 'combined.log should contain structured log entry');
  });

  await runCase('Redis module falls back gracefully and supports cache HIT/MISS + invalidation', async () => {
    await cacheSet('test:key', { ok: true }, 30);
    const hit = await cacheGet('test:key');
    assert.deepEqual(hit, { ok: true });
    assert.equal(getCacheStatus().backend, 'memory-fallback');

    const mockApp = express();
    let dbQueryCount = 0;
    mockApp.get('/api/listings', cacheResponse(buildListingsCacheKey, 60), (req, res) => {
      dbQueryCount += 1;
      res.status(200).json({ success: true, count: 1, data: [{ id: '1', dbQueryCount }] });
    });

    const { server, url } = await startServer(mockApp);
    try {
      const r1 = await fetch(`${url}/api/listings?category=Bakery`);
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('x-cache'), 'MISS');
      const b1 = await r1.json();
      assert.equal(b1.data[0].dbQueryCount, 1);

      const r2 = await fetch(`${url}/api/listings?category=Bakery`);
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('x-cache'), 'HIT');
      const b2 = await r2.json();
      assert.equal(b2.data[0].dbQueryCount, 1);

      await invalidateListingCache('1');

      const r3 = await fetch(`${url}/api/listings?category=Bakery`);
      assert.equal(r3.status, 200);
      assert.equal(r3.headers.get('x-cache'), 'MISS');
      const b3 = await r3.json();
      assert.equal(b3.data[0].dbQueryCount, 2);
    } finally {
      await stopServer(server);
    }
  });

  await runCase('Monolith Express app serves /api/health, X-Request-Id, and service discovery', async () => {
    const app = createApp();
    const { server, url } = await startServer(app);
    try {
      const healthRes = await fetch(`${url}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.ok(healthRes.headers.get('x-request-id'), 'X-Request-Id header must be present');
      const healthJson = await healthRes.json();
      assert.equal(healthJson.status, 'healthy');

      const regRes = await fetch(`${url}/api/discovery/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'test-service',
          version: '1.0.0',
          baseUrl: url,
          healthEndpoint: '/api/health',
          routes: ['/api/health']
        })
      });
      assert.equal(regRes.status, 200);

      const listRes = await fetch(`${url}/api/discovery/services?probe=true`);
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      const found = listJson.data.find((s) => s.name === 'test-service');
      assert.ok(found, 'Registered service should appear in discovery response');
      assert.equal(found.status, 'up');

      serviceRegistry.deregister('test-service');
    } finally {
      await stopServer(server);
    }
  });

  await runCase('API Gateway exposes /api/gateway/health, rate limit headers, and discovery', async () => {
    const gatewayApp = createGatewayApp();
    const { server, url } = await startServer(gatewayApp);
    try {
      const gwRes = await fetch(`${url}/api/gateway/health`);
      assert.equal(gwRes.status, 200);
      assert.ok(gwRes.headers.get('x-request-id'));
      assert.ok(gwRes.headers.get('x-ratelimit-limit'));
      const gwJson = await gwRes.json();
      assert.equal(gwJson.mode, 'microservices-gateway');
      assert.ok(Array.isArray(gwJson.services));
    } finally {
      await stopServer(server);
    }
  });

  await closeRedis();
  console.log(`\nAll ${passed} Unit 8 backend checks passed.`);
}

runTests().catch(async (err) => {
  console.error('TEST FAILURE:', err);
  await closeRedis();
  process.exit(1);
});
