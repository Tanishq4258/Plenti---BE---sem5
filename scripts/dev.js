/**
 * Plenti Root Development Launcher
 *
 * Ensures the Express + MongoDB backend (port 5000) is running and launches
 * Vite with the project root directory so root `index.html` is served.
 */

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_PORT = Number(process.env.PORT || 5000);
const VITE_BIN = path.join(ROOT_DIR, 'client', 'node_modules', 'vite', 'bin', 'vite.js');
const VITE_CONFIG = path.join(ROOT_DIR, 'vite.config.mjs');

const children = [];
let shuttingDown = false;

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host: '127.0.0.1' });
    socket.setTimeout(600);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      resolve(false);
    });
  });
}

function checkBackendHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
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
  if (!fs.existsSync(VITE_BIN)) {
    console.error('❌ Vite binary not found at:', VITE_BIN);
    console.error('   Run `npm --prefix client install` or install vite, then retry.');
    process.exit(1);
  }

  const portBusy = await isPortOpen(BACKEND_PORT);
  if (portBusy) {
    const healthy = await checkBackendHealth(BACKEND_PORT);
    if (healthy) {
      console.log(`ℹ️  Plenti backend already running on http://localhost:${BACKEND_PORT} — reusing active server.`);
    } else {
      console.warn(`⚠️  Port ${BACKEND_PORT} is currently occupied by another process.`);
    }
  } else {
    console.log(`🚀 Starting Plenti Express backend on http://localhost:${BACKEND_PORT}...`);
    const backend = spawn(process.execPath, ['--watch', path.join(ROOT_DIR, 'server', 'server.js')], {
      cwd: ROOT_DIR,
      stdio: 'inherit'
    });
    children.push(backend);
    backend.on('exit', (code) => {
      if (!shuttingDown && code && code !== 0) {
        console.error(`⚠️  Backend exited with code ${code}`);
      }
    });
  }

  const passThroughArgs = process.argv.slice(2);
  console.log('🌐 Starting Plenti root frontend (root/index.html) via Vite...');
  const vite = spawn(
    process.execPath,
    [VITE_BIN, '--config', VITE_CONFIG, ...passThroughArgs],
    {
      cwd: ROOT_DIR,
      stdio: 'inherit'
    }
  );
  children.push(vite);

  vite.on('exit', (code) => {
    shutdown('SIGTERM');
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error('❌ Failed to start Plenti dev environment:', err);
  shutdown('SIGTERM');
  process.exit(1);
});
