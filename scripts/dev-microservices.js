/**
 * Plenti Microservices + API Gateway Development Runner
 *
 * Launches:
 *  - auth-service (port 5001)
 *  - listing-service (port 5002)
 *  - order-service (port 5003)
 *  - API Gateway (port 5000 / GATEWAY_PORT)
 */

const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

const PROCESS_SPECS = [
  { name: 'auth-service', script: path.join(ROOT_DIR, 'services', 'auth-service', 'index.js') },
  { name: 'listing-service', script: path.join(ROOT_DIR, 'services', 'listing-service', 'index.js') },
  { name: 'order-service', script: path.join(ROOT_DIR, 'services', 'order-service', 'index.js') },
  { name: 'api-gateway', script: path.join(ROOT_DIR, 'gateway', 'gateway.js'), delayMs: 600 }
];

const children = [];
let stopping = false;

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal || 'SIGTERM');
    }
  }
}

process.on('SIGINT', () => {
  shutdown('SIGINT');
  process.exit(0);
});

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
  process.exit(0);
});

async function main() {
  for (const spec of PROCESS_SPECS) {
    if (spec.delayMs) {
      await new Promise((r) => setTimeout(r, spec.delayMs));
    }

    const child = spawn(process.execPath, [spec.script], {
      cwd: ROOT_DIR,
      stdio: 'inherit'
    });

    child.on('exit', (code) => {
      if (!stopping && code && code !== 0) {
        console.error(`⚠️ ${spec.name} exited with code ${code}`);
      }
    });

    children.push(child);
  }
}

main().catch((err) => {
  console.error('❌ Failed to launch microservices mode:', err);
  shutdown('SIGTERM');
  process.exit(1);
});
