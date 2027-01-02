'use strict';

// S-013 — monitor web server CSP and security headers match the documented
// contract (references/cli.md:143). Starts maestro monitor --web --no-open
// on 127.0.0.1 with a free port in a disposable initialized temp project,
// checks the exact CSP string, the security headers and the documented status
// codes (200, 204, 404, 405 with Allow, 403 on a non-loopback Host), then
// stops the server and asserts no file under the temp project changed.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const BIN = path.join(REPO_ROOT, 'bin', 'maestro.js');

const EXPECTED_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Every file under root mapped to its relative path -> sha256.
function manifest(root) {
  const out = new Map();
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = rel ? rel + '/' + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, child);
      else if (entry.isSymbolicLink()) out.set(child, 'link:' + fs.readlinkSync(abs));
      else if (entry.isFile()) out.set(child, sha256File(abs));
    }
  };
  walk(root, '');
  return out;
}

function manifestDiff(before, after) {
  const diffs = [];
  for (const [file, sha] of after) {
    if (!before.has(file)) diffs.push('added ' + file);
    else if (before.get(file) !== sha) diffs.push('changed ' + file);
  }
  for (const file of before.keys()) if (!after.has(file)) diffs.push('removed ' + file);
  return diffs;
}

function spawnWeb(root, env) {
  const child = spawn(process.execPath, [BIN, 'monitor', '--web', '--no-open', '--port', '0'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const server = { child, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    server.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    server.stderr += chunk;
  });
  server.exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    child.on('error', (error) => resolve({ error }));
  });
  return server;
}

async function waitForWebUrl(server, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(server.stdout);
    if (match) return { url: match[0], port: Number(match[1]) };
    if (server.child.exitCode !== null || server.child.signalCode !== null) {
      throw new Error(
        'maestro monitor web exited before printing a URL (code ' + server.child.exitCode + ', stderr: ' + server.stderr.trim() + ')',
      );
    }
    await sleep(25);
  }
  throw new Error('timed out waiting for the web URL (stdout: ' + server.stdout + ', stderr: ' + server.stderr + ')');
}

function awaitExit(server, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    server.exited.then((info) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(info);
      }
    });
  });
}

async function stopWebServer(server) {
  if (!server || !server.child) return null;
  const { child } = server;
  if (child.exitCode !== null || child.signalCode !== null) return await server.exited;
  try {
    child.kill('SIGTERM');
  } catch {
    // The child may already be gone.
  }
  let info = await awaitExit(server, 3000);
  if (!info) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Nothing left to kill.
    }
    info = await awaitExit(server, 1500);
  }
  return info;
}

function httpRequest(port, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: options.method || 'GET',
        headers: options.headers || {},
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timed out requesting ' + pathname)));
    req.end();
  });
}

function header(res, name) {
  const value = res.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : value;
}

test('S-013 — monitor web sends the documented CSP and security headers and status codes without writing', async () => {
  const root = mkProject();
  let env;
  withHome((home, childEnv) => {
    env = childEnv;
  });
  const init = runCli(['init'], { cwd: root, env });
  assert.strictEqual(init.status, 0, 'maestro init in the fixture root exits 0 (stderr: ' + init.stderr + ')');
  const before = manifest(root);

  let server = null;
  try {
    server = spawnWeb(root, env);
    const { port } = await waitForWebUrl(server);
    assert.ok(port > 0, 'an ephemeral loopback port was chosen');
    const loopbackHost = '127.0.0.1:' + port;

    const rootRes = await httpRequest(port, '/', { headers: { Host: loopbackHost } });
    assert.strictEqual(rootRes.status, 200, 'GET / returns 200 (stderr: ' + server.stderr.trim() + ')');
    assert.strictEqual(
      header(rootRes, 'content-security-policy'),
      EXPECTED_CSP,
      'GET / carries the exact documented Content-Security-Policy',
    );
    assert.strictEqual(header(rootRes, 'x-content-type-options'), 'nosniff', 'X-Content-Type-Options is nosniff');
    assert.strictEqual(header(rootRes, 'x-frame-options'), 'DENY', 'X-Frame-Options is DENY');
    assert.strictEqual(header(rootRes, 'referrer-policy'), 'no-referrer', 'Referrer-Policy is no-referrer');

    const favicon = await httpRequest(port, '/favicon.ico', { headers: { Host: loopbackHost } });
    assert.strictEqual(favicon.status, 204, 'GET /favicon.ico returns 204');

    const missing = await httpRequest(port, '/does-not-exist', { headers: { Host: loopbackHost } });
    assert.strictEqual(missing.status, 404, 'GET /does-not-exist returns 404');

    const post = await httpRequest(port, '/', { method: 'POST', headers: { Host: loopbackHost } });
    assert.strictEqual(post.status, 405, 'POST / returns 405');
    assert.strictEqual(header(post, 'allow'), 'GET, HEAD', '405 carries Allow: GET, HEAD');

    const spoof = await httpRequest(port, '/', { headers: { Host: 'evil.example' } });
    assert.strictEqual(spoof.status, 403, 'a non-loopback Host returns 403');

    const stopped = await stopWebServer(server);
    assert.ok(stopped, 'the web server exits on SIGTERM');
    server = null;

    assert.deepStrictEqual(manifestDiff(before, manifest(root)), [], 'no file under the temp project changed');
  } finally {
    if (server) await stopWebServer(server);
  }
});
