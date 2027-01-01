'use strict';

// `maestro monitor -web` — the loopback web monitor.
//
// A read-only HTTP server bound strictly to 127.0.0.1: it serves the static
// shell, stylesheet and client script, and `GET /api/snapshot` over the same
// readSnapshot(root) the TUI uses. Every request is checked for a loopback
// Host header and every response carries a strict Content-Security-Policy.
// Nothing is written anywhere and SIGINT/SIGTERM close the server cleanly.

const http = require('node:http');
const { spawn } = require('node:child_process');

const { readSnapshot, snapshotFingerprint } = require('./snapshot.js');
const ui = require('./web-ui.js');

const HOST = '127.0.0.1';
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// The Host header must name loopback only: 127.0.0.1, localhost, or the same
// with the bound port appended.
function hostAllowed(host, port) {
  if (typeof host !== 'string') return false;
  const match = /^(127\.0\.0\.1|localhost)(?::(\d+))?$/i.exec(host.trim());
  if (!match) return false;
  if (match[2] === undefined) return true;
  return Number(match[2]) === Number(port);
}

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function send(res, head, status, contentType, body, extra) {
  setSecurityHeaders(res);
  if (extra) {
    for (const [key, value] of Object.entries(extra)) res.setHeader(key, value);
  }
  if (contentType) res.setHeader('Content-Type', contentType);
  const buffer = body === null || body === undefined ? Buffer.alloc(0) : Buffer.from(String(body), 'utf8');
  res.setHeader('Content-Length', String(buffer.length));
  res.writeHead(status);
  if (head) res.end();
  else res.end(buffer);
}

function createHandler({ root, interval, getPort }) {
  const html = ui.shell(interval);
  const css = ui.css;
  const client = ui.client;
  // Keep the legacy and learning snapshots independent.
  const caches = {
    legacy: { fingerprint: null, body: null },
    learning: { fingerprint: null, body: null },
  };
  return function handler(req, res) {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      send(res, false, 405, 'text/plain; charset=utf-8', 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
      return;
    }
    const head = method === 'HEAD';
    if (!hostAllowed(req.headers.host, getPort())) {
      send(res, head, 403, 'text/plain; charset=utf-8', 'Forbidden\n');
      return;
    }
    let url;
    try {
      url = new URL(req.url, `http://${HOST}`);
    } catch {
      url = new URL('/', `http://${HOST}`);
    }
    const pathname = url.pathname;
    if (pathname === '/') {
      send(res, head, 200, 'text/html; charset=utf-8', html, { 'Cache-Control': 'no-store' });
      return;
    }
    if (pathname === '/app.css') {
      send(res, head, 200, 'text/css; charset=utf-8', css);
      return;
    }
    if (pathname === '/app.js') {
      send(res, head, 200, 'application/javascript; charset=utf-8', client);
      return;
    }
    if (pathname === '/api/snapshot') {
      let body;
      try {
        // The fingerprint is taken before the read, so a record that changes
        // during it is read again on the next poll rather than served stale.
        const learning = url.searchParams.get('learning') === '1';
        const cache = learning ? caches.learning : caches.legacy;
        const options = { learning };
        const fingerprint = snapshotFingerprint(root, options);
        if (cache.body === null || cache.fingerprint !== fingerprint) {
          cache.body = JSON.stringify(readSnapshot(root, options));
          cache.fingerprint = fingerprint;
        }
        body = cache.body;
      } catch {
        send(res, head, 500, 'application/json; charset=utf-8', JSON.stringify({ error: 'snapshot failed' }), {
          'Cache-Control': 'no-store',
        });
        return;
      }
      send(res, head, 200, 'application/json; charset=utf-8', body, { 'Cache-Control': 'no-store' });
      return;
    }
    if (pathname === '/favicon.ico') {
      send(res, head, 204, null, '');
      return;
    }
    send(res, head, 404, 'text/plain; charset=utf-8', 'Not Found\n');
  };
}

// Open the default browser, strictly validated against the loopback URL.
function openBrowser(url) {
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) return;
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    if (typeof child.unref === 'function') child.unref();
  } catch {
    // The opener is best effort.
  }
}

function startWeb(options) {
  const opts = options || {};
  const root = opts.root;
  const interval = Number.isFinite(opts.interval) ? opts.interval : ui.INTERVAL_DEFAULT;
  const requestedPort = Number.isInteger(opts.port) && opts.port >= 0 && opts.port <= 65535 ? opts.port : 0;
  const out = opts.output || process.stdout;
  const noOpen = Boolean(opts.noOpen);
  let boundPort = requestedPort;

  const server = http.createServer(createHandler({ root, interval, getPort: () => boundPort }));

  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    try {
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    } catch {
      // The server may already be closing.
    }
    server.close(() => {
      process.exit(0);
    });
    const timer = setTimeout(() => process.exit(0), 500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  server.on('error', (err) => {
    if (typeof opts.onError === 'function') opts.onError(err);
    else {
      process.stderr.write(`maestro monitor: ${err && err.message ? err.message : err}\n`);
      process.exit(1);
    }
  });

  server.listen(requestedPort, HOST, () => {
    const address = server.address();
    boundPort = address && typeof address === 'object' ? address.port : requestedPort;
    const url = `http://${HOST}:${boundPort}/`;
    out.write(`${url}\n`);
    if (!noOpen) openBrowser(url);
  });

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return {
    server,
    url: () => `http://${HOST}:${boundPort}/`,
    shutdown,
  };
}

module.exports = { startWeb, hostAllowed, CSP, HOST };
