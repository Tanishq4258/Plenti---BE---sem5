import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default {
  root: __dirname,
  publicDir: false,
  server: {
    host: true,
    port: 5173,
    strictPort: false,
    open: process.env.PLENTI_NO_OPEN === '1' ? false : '/index.html',
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true
      }
    }
  },
  preview: {
    port: 4173
  }
};
