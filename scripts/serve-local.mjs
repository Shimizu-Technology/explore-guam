#!/usr/bin/env node
/**
 * Loopback-only static production server for dist/.
 * Never binds to LAN interfaces (0.0.0.0 / ::).
 *
 * Usage:
 *   node scripts/serve-local.mjs [--port 4173]
 *   PORT=4173 node scripts/serve-local.mjs
 */

import http from 'node:http';
import { assertCurrentBuild } from './check-build.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '..', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function parsePort() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--port' && args[i + 1]) {
      const parsed = Number.parseInt(args[i + 1], 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
        return parsed;
      }
      throw new Error(`Invalid --port value: ${args[i + 1]}`);
    }
  }
  const envPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 4173;
  if (!Number.isInteger(envPort) || envPort <= 0 || envPort > 65535) {
    throw new Error(`Invalid PORT value: ${process.env.PORT}`);
  }
  return envPort;
}

async function ensureDistExists() {
  try {
    const stat = await fs.stat(path.join(DIST_DIR, 'index.html'));
    if (!stat.isFile()) {
      throw new Error('dist/index.html is not a file');
    }
  } catch {
    console.error('Missing production build at dist/index.html. Run `npm run build` first.');
    process.exit(1);
  }
}

function resolveSafePath(urlPathname) {
  const decoded = decodeURIComponent(urlPathname);
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(DIST_DIR, relative);
  if (!resolved.startsWith(DIST_DIR + path.sep) && resolved !== DIST_DIR) {
    return null;
  }
  return resolved;
}

async function main() {
  await ensureDistExists();
  if (process.argv.includes('--check-build')) assertCurrentBuild(path.dirname(DIST_DIR));
  const port = parsePort();

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const requestUrl = new URL(req.url ?? '/', `http://${HOST}:${port}`);
    const filePath = resolveSafePath(requestUrl.pathname);
    if (!filePath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    try {
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Content-Security-Policy': CSP_HEADER,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-cache',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(data);
      }
    } catch {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Security-Policy': CSP_HEADER,
      });
      res.end('Not Found');
    }
  });

  const shutdown = (signal) => {
    console.log(`\nReceived ${signal}; stopping local Explore Guam server (PID ${process.pid}).`);
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  server.listen(port, HOST, () => {
    console.log(`Explore Guam local build running at http://${HOST}:${port}/`);
    console.log(`Loopback-only (${HOST}); PID ${process.pid}. Stop with Ctrl+C or: kill ${process.pid}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
