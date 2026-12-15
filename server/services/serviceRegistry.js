const http = require('node:http');
const https = require('node:https');
const baseLogger = require('../config/logger');

const logger = baseLogger.createServiceLogger('service-registry');

class ServiceRegistry {
  constructor() {
    this.services = new Map();
    this.ttlMs = Number(process.env.SERVICE_HEARTBEAT_TTL_MS) || 60 * 1000;
  }

  register(serviceInfo) {
    const {
      name,
      version = '1.0.0',
      baseUrl,
      healthEndpoint = '/health',
      routes = [],
      metadata = {}
    } = serviceInfo || {};

    if (!name || !baseUrl) {
      throw new Error('Service registration requires both "name" and "baseUrl".');
    }

    const now = new Date().toISOString();
    const existing = this.services.get(name);
    const normalizedUrl = baseUrl.replace(/\/+$/, '');

    const record = {
      name,
      version,
      baseUrl: normalizedUrl,
      healthEndpoint,
      routes: Array.isArray(routes) ? routes : [],
      status: 'up',
      registeredAt: existing ? existing.registeredAt : now,
      lastHeartbeat: now,
      lastHeartbeatMs: Date.now(),
      metadata
    };

    this.services.set(name, record);
    logger.info(`Registered service "${name}"`, {
      serviceName: name,
      version,
      baseUrl: normalizedUrl,
      routes: record.routes
    });

    return record;
  }

  resolve(name, fallbackUrl = null) {
    const record = this.services.get(name);
    if (!record) return fallbackUrl;

    const ageMs = Date.now() - record.lastHeartbeatMs;
    if (ageMs > this.ttlMs * 2 && record.status === 'down') {
      return fallbackUrl || record.baseUrl;
    }
    return record.baseUrl;
  }

  deregister(name) {
    const removed = this.services.delete(name);
    if (removed) {
      logger.info(`Deregistered service "${name}"`);
    }
    return removed;
  }

  listServices() {
    const now = Date.now();
    return Array.from(this.services.values()).map((svc) => {
      const isSelfMonolith = svc.metadata && svc.metadata.mode === 'monolith';
      const stale = !isSelfMonolith && now - svc.lastHeartbeatMs > this.ttlMs;
      return {
        name: svc.name,
        version: svc.version,
        baseUrl: svc.baseUrl,
        healthEndpoint: svc.healthEndpoint,
        routes: svc.routes,
        status: svc.status === 'down' ? 'down' : (stale ? 'degraded' : 'up'),
        registeredAt: svc.registeredAt,
        lastHeartbeat: isSelfMonolith ? new Date(now).toISOString() : svc.lastHeartbeat,
        metadata: svc.metadata
      };
    });
  }

  probeUrl(targetUrl, timeoutMs = 1500) {
    return new Promise((resolve) => {
      const client = targetUrl.startsWith('https://') ? https : http;
      const req = client.get(targetUrl, (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 400);
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
    });
  }

  async checkHealthAll() {
    const entries = Array.from(this.services.values());
    const results = await Promise.all(
      entries.map(async (svc) => {
        const healthUrl = `${svc.baseUrl}${svc.healthEndpoint}`;
        const ok = await this.probeUrl(healthUrl);
        svc.status = ok ? 'up' : 'down';
        if (ok) {
          svc.lastHeartbeat = new Date().toISOString();
          svc.lastHeartbeatMs = Date.now();
        }
        return {
          name: svc.name,
          version: svc.version,
          baseUrl: svc.baseUrl,
          healthUrl,
          status: svc.status,
          routes: svc.routes,
          lastHeartbeat: svc.lastHeartbeat
        };
      })
    );
    return results;
  }
}

const serviceRegistry = new ServiceRegistry();

module.exports = {
  ServiceRegistry,
  serviceRegistry
};
