'use strict';

// PHASE-01 p01t5 — test-first acceptance suite for the monitor phase:
// deviations 22, 23, 24 and 35 to 39 of .maestro/setup/brownfield-analysis.md.
//
// Every top-level test name starts with the deviation it covers (D-009) and
// names the required behaviour, never an internal function or variable.
//
// Written test-first: PHASE-05 has not landed, so the cases below fail on the
// behaviour they require (never on a fixture or on a syntax mistake).
//
// The monitor is driven through the surfaces it publishes, not through the
// modules behind them: the read model through `maestro monitor --json`, the
// browser page through the loopback server the CLI starts itself
// (`maestro monitor -web`), the terminal frame through the interactive
// monitor of the package. Node built-ins only; the shared harness of
// tests/acceptance/p15-p01-harness.test.js supplies the temporary roots and
// the CLI runner.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

const { makeTempRoot, runCli } = require('./p15-p01-harness.test.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MONITOR_DIR = path.join(REPO_ROOT, 'lib', 'monitor');
const BIN = path.join(REPO_ROOT, 'bin', 'maestro.js');

// The in-session markers of lib/core/owner.js. A child of the test never
// inherits them: an ambient owner terminal must not decide a refusal.
const OWNER_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
  'MAESTRO_OWNER_TERMINAL',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The environment of a child of the test: no in-session marker, and a fresh
// global home.
function childEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!OWNER_MARKERS.includes(key.toUpperCase())) env[key] = value;
  }
  env.MASTRO_HOME = makeTempRoot('home');
  return env;
}

/* ==========================================================================
   FIXTURES
   ========================================================================== */

function write(root, rel, content) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

// The records of an initialized project: enough for the monitor to answer.
function initProject(root, { phases = {}, tasks = {} } = {}) {
  write(root, '.maestro/project/state.json', `${JSON.stringify({ state: 'executing', plan: 'frozen', plan_revision: 'r1' }, null, 2)}\n`);
  write(root, '.maestro/project/phases.json', `${JSON.stringify({ phases, tasks }, null, 2)}\n`);
  write(root, '.maestro/project/PLAN.md', '# PLAN\n\nNothing to see here.\n');
  write(root, '.maestro/setup/manifest.json', `${JSON.stringify({ version: '1.0.0', mode: 'brownfield', status: 'active', docs: [], adrs: [] }, null, 2)}\n`);
  write(root, '.maestro/setup/policy.json', `${JSON.stringify({ policy: 'advisory' })}\n`);
  write(root, '.maestro/setup/protection.json', `${JSON.stringify({ enabled: true })}\n`);
  for (const [id, phase] of Object.entries(phases)) {
    write(root, `.maestro/project/phases/PHASE-${id}.md`, `# PHASE-${id} — ${id}\n\n## Objective\n\nThe objective of ${id}.\n`);
    assert.ok(phase && typeof phase.status === 'string', `the fixture phase ${id} has a status`);
  }
  return root;
}

// The published read model of the monitor: the JSON of `maestro monitor
// --json`, the surface a user (and any other tool) reads.
function monitorJson(root) {
  const res = runCli(['monitor', '--json'], { root });
  assert.strictEqual(res.status, 0, `maestro monitor --json exits 0 (stderr: ${res.stderr})`);
  return JSON.parse(res.stdout);
}

/* ==========================================================================
   THE TERMINAL SURFACE
   ========================================================================== */

class FakeInput extends EventEmitter {
  constructor({ columns, rows }) {
    super();
    this.isTTY = true;
    this.isRaw = false;
    this.columns = columns;
    this.rows = rows;
  }

  setRawMode() {
    return this;
  }

  resume() {
    return this;
  }

  pause() {
    return this;
  }

  setEncoding() {
    return this;
  }
}

class FakeOutput extends EventEmitter {
  constructor({ columns, rows }) {
    super();
    this.isTTY = true;
    this.columns = columns;
    this.rows = rows;
    this.chunks = [];
  }

  write(chunk) {
    this.chunks.push(typeof chunk === 'string' ? chunk : String(chunk));
    return true;
  }

  get text() {
    return this.chunks.join('');
  }
}

function stripAnsi(text) {
  return String(text)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

// One frame of the terminal monitor, without the escape sequences. The frame
// is drawn from the published read model, so the terminal surface is measured
// on the same picture the browser page is measured on.
function terminalFrame(snapshot) {
  let startMonitor;
  try {
    ({ startMonitor } = require(path.join(MONITOR_DIR, 'tui.js')));
  } catch (err) {
    assert.fail(`the monitor still exposes its interactive terminal surface: ${err.message}`);
  }
  const columns = 200;
  const rows = 50;
  const input = new FakeInput({ columns, rows });
  const output = new FakeOutput({ columns, rows });
  const stop = startMonitor({
    input,
    output,
    read: () => snapshot,
    interval: 60000,
    mouse: false,
    color: false,
    exitOnSignal: false,
  });
  try {
    return stripAnsi(output.text);
  } finally {
    stop();
  }
}

/* ==========================================================================
   THE BROWSER SURFACE
   ========================================================================== */

// The loopback web monitor, started the way a user starts it: the CLI serves
// it and prints its url. The server is a child process, so the test reads the
// published surface and never the module behind it.
async function startWebServer(root) {
  const child = spawn(process.execPath, [BIN, 'monitor', '-web', '--no-open', '--port', '0'], {
    cwd: root,
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const url = await new Promise((resolve, reject) => {
    let seen = '';
    const timer = setTimeout(() => reject(new Error('the web monitor printed no url')), 15000);
    const fail = (err) => {
      clearTimeout(timer);
      reject(err);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      seen += chunk;
      const match = /http:\/\/127\.0\.0\.1:\d+\//.exec(seen);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[0]);
    });
    child.on('error', fail);
    child.on('exit', (code) => fail(new Error(`the web monitor exited with ${code}`)));
  });
  return {
    port: new URL(url).port,
    close() {
      child.kill();
    },
  };
}

function httpGet(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', agent: false }, (res) => {
      const parts = [];
      res.on('data', (chunk) => parts.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(parts).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error(`timed out requesting ${pathname}`)));
    req.end();
  });
}

// One element of the fake DOM. Every write is recorded with the sink it went
// into: an HTML sink (innerHTML, outerHTML, insertAdjacentHTML) turns its
// value into live markup, a text sink (textContent) shows its value as text.
function makeElement(tag, writes) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    attrs: {},
    children: [],
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) {
      el.children.push(child);
      return child;
    },
    removeChild() {},
    setAttribute(name, value) {
      el.attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : null;
    },
    removeAttribute(name) {
      delete el.attrs[name];
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(el.attrs, name);
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getElementsByTagName() {
      return [];
    },
    closest() {
      return null;
    },
    matches() {
      return false;
    },
    focus() {},
    blur() {},
    scrollIntoView() {},
    insertAdjacentHTML(position, value) {
      writes.push({ sink: 'html', value: String(value) });
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, width: 0, height: 0 };
    },
  };
  let inner = '';
  let text = '';
  Object.defineProperty(el, 'innerHTML', {
    get() {
      return inner;
    },
    set(value) {
      inner = String(value);
      writes.push({ sink: 'html', value: inner });
    },
  });
  Object.defineProperty(el, 'outerHTML', {
    get() {
      return inner;
    },
    set(value) {
      inner = String(value);
      writes.push({ sink: 'html', value: inner });
    },
  });
  Object.defineProperty(el, 'textContent', {
    get() {
      return text;
    },
    set(value) {
      text = String(value);
      writes.push({ sink: 'text', value: text });
    },
  });
  return el;
}

// The served client script, executed against a minimal DOM: every string it
// writes into the page is collected with the sink it went into, so a test can
// read what a browser shows and where it shows it.
async function renderPage(clientJs, snapshot) {
  const writes = [];
  const byId = {
    app: makeElement('div', writes),
    toast: makeElement('div', writes),
    'overlay-root': makeElement('div', writes),
  };
  const document = {
    documentElement: makeElement('html', writes),
    body: makeElement('body', writes),
    activeElement: null,
    getElementById(id) {
      return byId[id] || null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement(tag) {
      return makeElement(tag, writes);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  let nextTimer = 1;
  const window = {
    document,
    scrollX: 0,
    scrollY: 0,
    pageXOffset: 0,
    pageYOffset: 0,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    scrollTo() {},
    setTimeout() {
      const id = nextTimer;
      nextTimer += 1;
      return id;
    },
    clearTimeout() {},
    setInterval() {
      const id = nextTimer;
      nextTimer += 1;
      return id;
    },
    clearInterval() {},
    requestAnimationFrame() {
      return 0;
    },
    cancelAnimationFrame() {},
    performance: { now: () => 0 },
  };
  const sandbox = {
    document,
    window,
    console,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    setInterval: window.setInterval,
    clearInterval: window.clearInterval,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    performance: window.performance,
    fetch() {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(snapshot))),
      });
    },
  };
  const context = vm.createContext(sandbox);
  let error = null;
  try {
    vm.runInContext(clientJs, context, { filename: 'app.js' });
  } catch (err) {
    error = err;
  }
  for (let i = 0; i < 80; i += 1) await Promise.resolve();
  return {
    writes,
    text: writes.map((write) => write.value).join('\n'),
    error,
  };
}

// The percentage a surface shows for a phase: the first one that follows the
// id of the phase in the text the surface produced.
function percentNear(text, id, window) {
  const match = new RegExp(`${id}[\\s\\S]{0,${window}}?(\\d{1,3})\\s*%`).exec(text);
  return match ? Number(match[1]) : null;
}

// Every string of a published value, recursively.
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => strings(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => strings(item, out));
  return out;
}

/* ==========================================================================
   DEVIATION 22 — the containment gate of the monitor
   ========================================================================== */

test('deviation 22 — the monitor reads the setup files of the project through its own containment gate: a file outside the project is not read and no read is unbounded', () => {
  const outside = makeTempRoot('outside');
  fs.writeFileSync(path.join(outside, 'manifest.json'), `${JSON.stringify({
    version: '9.9.9',
    mode: 'greenfield',
    status: 'active',
    docs: [],
    adrs: [{ id: 'ADR-999', title: 'OUTSIDE-THE-PROJECT-MARKER', status: 'proposed', domain: 'monitor', file: 'adrs/ADR-999.md' }],
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(outside, 'policy.json'), `${JSON.stringify({ policy: 'strict' })}\n`);
  fs.writeFileSync(path.join(outside, 'protection.json'), `${JSON.stringify({ enabled: false })}\n`);

  const escaped = makeTempRoot('p05-setup-escape');
  initProject(escaped, { phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } } });
  fs.rmSync(path.join(escaped, '.maestro', 'setup'), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(escaped, '.maestro', 'setup'), 'junction');

  const fromOutside = monitorJson(escaped);
  const publishedOutside = JSON.stringify(fromOutside);

  assert.strictEqual(fromOutside.version, 'maestro-monitor.v1', 'the monitor still answers for a project whose setup directory points elsewhere');
  assert.ok(!publishedOutside.includes('OUTSIDE-THE-PROJECT-MARKER'), 'a setup file outside the project is not published');
  assert.ok(!publishedOutside.includes('9.9.9'), 'the version of a setup file outside the project is not published');

  // The architecture block is read through the same gate; a block that is
  // missing or empty is not a failure of the gate itself.
  const outsideArchitecture = fromOutside.architecture && typeof fromOutside.architecture === 'object' ? fromOutside.architecture : {};
  assert.notStrictEqual(outsideArchitecture.version, '9.9.9', 'the architecture block does not report the version of a file outside the project');
  const outsideAdrs = Array.isArray(outsideArchitecture.pending_adrs) ? outsideArchitecture.pending_adrs : [];
  assert.ok(
    !outsideAdrs.some((adr) => adr && adr.title === 'OUTSIDE-THE-PROJECT-MARKER'),
    'no pending ADR of a file outside the project is published',
  );

  const huge = makeTempRoot('p05-setup-bound');
  initProject(huge, { phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } } });
  const manifest = {
    version: '1.0.0',
    mode: 'brownfield',
    status: 'active',
    docs: [],
    // The record of the ADR sits behind eight megabytes of padding: it is
    // only readable by a read that is not bounded.
    pad: 'x'.repeat(8 * 1024 * 1024),
    adrs: [{ id: 'ADR-777', title: 'BEYOND-THE-READ-BOUND-MARKER', status: 'proposed', domain: 'monitor', file: 'adrs/ADR-777.md' }],
  };
  fs.writeFileSync(path.join(huge, '.maestro', 'setup', 'manifest.json'), JSON.stringify(manifest));

  const fromHuge = monitorJson(huge);
  const publishedHuge = JSON.stringify(fromHuge);

  assert.strictEqual(fromHuge.version, 'maestro-monitor.v1', 'the monitor still answers for a project with an oversized setup file');
  assert.ok(!publishedHuge.includes('BEYOND-THE-READ-BOUND-MARKER'), 'a setup file larger than the read bound is not read whole');
  const hugeArchitecture = fromHuge.architecture && typeof fromHuge.architecture === 'object' ? fromHuge.architecture : {};
  const hugeAdrs = Array.isArray(hugeArchitecture.pending_adrs) ? hugeArchitecture.pending_adrs : [];
  assert.ok(
    !hugeAdrs.some((adr) => adr && adr.title === 'BEYOND-THE-READ-BOUND-MARKER'),
    'no record beyond the read bound is published',
  );
});

/* ==========================================================================
   DEVIATION 23 — the invariant the monitor states about itself
   ========================================================================== */

test('deviation 23 — loading the read model of the monitor loads none of the CLI\'s own loaders, so the invariant the monitor states about itself holds', () => {
  // Every module of the monitor is loaded in one fresh process and the
  // modules it pulls in are listed. The CLI's own loaders recover an
  // interrupted write, so the monitor must never reach them.
  const script = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    `const dir = ${JSON.stringify(MONITOR_DIR)};`,
    'const files = [];',
    '(function walk(current) {',
    "  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {",
    '    const abs = path.join(current, entry.name);',
    '    if (entry.isDirectory()) walk(abs);',
    "    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(abs);",
    '  }',
    '})(dir);',
    'for (const file of files) require(file);',
    "process.stdout.write(Object.keys(require.cache).join('\\n'));",
  ].join('\n');
  const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });

  assert.strictEqual(res.status, 0, `the modules of the monitor load in a fresh process (stderr: ${res.stderr})`);
  const loaded = res.stdout.split('\n').filter((line) => line !== '');
  assert.ok(loaded.length > 0, 'the fresh process loaded the modules of the monitor');

  for (const loader of ['setup.js', 'state.js', 'phases.js']) {
    const suffix = path.join('lib', 'core', loader);
    const hits = loaded.filter((file) => file.endsWith(suffix));
    assert.deepStrictEqual(hits, [], `lib/core/${loader} is not loaded by the monitor`);
  }
});

/* ==========================================================================
   DEVIATION 24 — one classifier for both surfaces
   ========================================================================== */

test('deviation 24 — one classifier decides the status and the progress of a phase, so the terminal monitor and the browser page report the same progress for the same project', async () => {
  const root = makeTempRoot('p05-classifier');
  initProject(root, {
    phases: {
      p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' },
      p15beta: { status: 'returned', file: '.maestro/project/phases/PHASE-p15beta.md' },
    },
  });

  const terminal = terminalFrame(monitorJson(root));

  const server = await startWebServer(root);
  let page = '';
  try {
    const snapshotRes = await httpGet(server.port, '/api/snapshot');
    const clientRes = await httpGet(server.port, '/app.js');
    assert.strictEqual(snapshotRes.status, 200, 'GET /api/snapshot returns 200');
    assert.strictEqual(clientRes.status, 200, 'GET /app.js returns 200');
    const rendered = await renderPage(clientRes.body, JSON.parse(snapshotRes.body));
    assert.strictEqual(rendered.error, null, `the served client script runs (${rendered.error && rendered.error.message})`);
    page = rendered.text;
  } finally {
    server.close();
  }

  for (const id of ['p15alpha', 'p15beta']) {
    const fromTerminal = percentNear(terminal, id, 300);
    const fromBrowser = percentNear(page, id, 800);
    assert.notStrictEqual(fromTerminal, null, `the terminal monitor shows the progress of phase ${id}`);
    assert.notStrictEqual(fromBrowser, null, `the browser page shows the progress of phase ${id}`);
    assert.strictEqual(
      fromBrowser,
      fromTerminal,
      `both surfaces report the same progress for phase ${id} (terminal ${fromTerminal}%, browser ${fromBrowser}%)`,
    );
  }
});

/* ==========================================================================
   DEVIATION 35 — credentials in the brief and in the plan
   ========================================================================== */

test('deviation 35 — a credential in the brief of a task or in the plan of the project is masked before the monitor publishes it', () => {
  const root = makeTempRoot('p05-secrets');
  initProject(root, {
    phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } },
    tasks: { p15task: { phase: 'p15alpha', status: 'running', implementer: 'kimi' } },
  });
  write(root, '.maestro/project/PLAN.md', [
    '# PLAN',
    '',
    'Deploy with api_key: AKIAIOSFODNN7EXAMPLE and token: ghp_0123456789abcdefghijklmnop.',
    'The secret: 8f14e45fceea167a5a36dedd4bea2543 and password: correct-horse-battery-staple.',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0',
    '',
  ].join('\n'));
  write(root, '.maestro/evidence/p15alpha/p15task/brief.md', [
    '# Brief',
    '',
    'Use api_key=sk-live-abcdefghijklmnopqrstuvwx and password: s3cr3t-passphrase-value.',
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAx1234567890abcdef',
    '-----END RSA PRIVATE KEY-----',
    '',
  ].join('\n'));

  const snapshot = monitorJson(root);
  const published = JSON.stringify(snapshot);
  const credentials = [
    'AKIAIOSFODNN7EXAMPLE',
    'ghp_0123456789abcdefghijklmnop',
    '8f14e45fceea167a5a36dedd4bea2543',
    'correct-horse-battery-staple',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0',
    'sk-live-abcdefghijklmnopqrstuvwx',
    's3cr3t-passphrase-value',
    'MIIEowIBAAKCAQEAx1234567890abcdef',
  ];

  for (const credential of credentials) {
    assert.ok(!published.includes(credential), `the published snapshot carries no credential (${credential.slice(0, 12)}...)`);
  }

  assert.ok(snapshot.plan.text.includes('Deploy with'), 'the sentence around a masked credential survives in the plan');
  const task = snapshot.tasks.find((item) => item.id === 'p15task');
  assert.ok(task, 'the task of the fixture is published');
  assert.ok(task.brief.text.includes('# Brief'), 'the brief of the task is still published');
  assert.ok(task.brief.text.includes('Use'), 'the sentence around a masked credential survives in the brief');
});

/* ==========================================================================
   DEVIATION 36 — markup from the project never becomes live markup
   ========================================================================== */

test('deviation 36 — the browser page renders every value of the project as text, so markup in a key/value row or in an empty-state placeholder never becomes live markup', async () => {
  const root = makeTempRoot('p05-markup');
  initProject(root, { phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } } });
  write(root, '.maestro/audit/changes.jsonl', `${JSON.stringify({
    ts: '2026-12-25T10:00:00.000Z',
    actor: 'subagent:<img src=x onerror=HOSTILE-ACTOR>',
    tool: 'Write',
    paths: ['src/<img src=x onerror=HOSTILE-PATH>.js'],
    ok: true,
  })}\n`);
  write(root, '.maestro/session/monitor-events.jsonl', `${JSON.stringify({
    ts: '2026-12-25T10:00:01.000Z',
    actor: 'subagent:<img src=x onerror=HOSTILE-REC>',
    tool: 'Edit',
    stage: 'finish',
    paths: ['src/<img src=x onerror=HOSTILE-RECPATH>.js'],
    host: '<img src=x onerror=HOSTILE-HOST>',
    ok: true,
  })}\n`);

  const server = await startWebServer(root);
  let writes = [];
  try {
    const snapshotRes = await httpGet(server.port, '/api/snapshot');
    const clientRes = await httpGet(server.port, '/app.js');
    assert.strictEqual(snapshotRes.status, 200, 'GET /api/snapshot returns 200');
    assert.strictEqual(clientRes.status, 200, 'GET /app.js returns 200');
    const rendered = await renderPage(clientRes.body, JSON.parse(snapshotRes.body));
    assert.strictEqual(rendered.error, null, `the served client script runs (${rendered.error && rendered.error.message})`);
    writes = rendered.writes;
  } finally {
    server.close();
  }

  // The sink of every write is known: an HTML sink turns its value into
  // markup, a text sink shows its value as text.
  const htmlWrites = writes.filter((write) => write.sink === 'html').map((write) => write.value);
  const textWrites = writes.filter((write) => write.sink === 'text').map((write) => write.value);

  const hostile = [
    'subagent:<img src=x onerror=HOSTILE-ACTOR>',
    'src/<img src=x onerror=HOSTILE-PATH>.js',
    'subagent:<img src=x onerror=HOSTILE-REC>',
    'src/<img src=x onerror=HOSTILE-RECPATH>.js',
    '<img src=x onerror=HOSTILE-HOST>',
  ];

  for (const value of hostile) {
    const marker = /onerror=([A-Z-]+)/.exec(value)[1];
    assert.ok(
      !htmlWrites.some((written) => written.includes(value)),
      `no HTML sink carries live markup for ${marker}`,
    );
    assert.ok(
      textWrites.some((written) => written.includes(value)) || htmlWrites.some((written) => written.includes(marker)),
      `the page shows ${marker} as text`,
    );
  }
});

/* ==========================================================================
   DEVIATION 37 — no absolute path in monitor --json
   ========================================================================== */

test('deviation 37 — `maestro monitor --json` publishes no absolute path: the root field keeps its place in maestro-monitor.v1 and is published relative to the project', () => {
  const root = makeTempRoot('p05-json');
  initProject(root, { phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } } });

  const res = runCli(['monitor', '--json'], { root });

  assert.strictEqual(res.status, 0, `maestro monitor --json exits 0 (stderr: ${res.stderr})`);
  const snapshot = JSON.parse(res.stdout);
  assert.strictEqual(snapshot.version, 'maestro-monitor.v1', 'the schema version is unchanged');

  for (const key of [
    'version', 'generatedAt', 'root', 'state', 'plan', 'host', 'hostSource', 'delegation',
    'architecture', 'session', 'latestTransition', 'phases', 'tasks', 'agents', 'runs',
    'activity', 'files', 'warnings',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(snapshot, key), `maestro-monitor.v1 still carries "${key}"`);
  }

  assert.strictEqual(typeof snapshot.root, 'string', 'the root field is still a string');
  assert.ok(!path.isAbsolute(snapshot.root), `the root field is not an absolute path (got ${JSON.stringify(snapshot.root)})`);

  const native = root;
  const slashed = root.split(path.sep).join('/');
  for (const value of strings(snapshot)) {
    assert.ok(!value.includes(native) && !value.includes(slashed), `no published value carries the absolute project path (${value})`);
    assert.ok(!path.isAbsolute(value), `no published value is an absolute path (${value})`);
  }
});

/* ==========================================================================
   DEVIATION 38 — an unchanged project is served from the cache
   ========================================================================== */

test('deviation 38 — the loopback monitor serves an unchanged project from its cache, and a changed file is read again by the next poll', async () => {
  const root = makeTempRoot('p05-cache');
  initProject(root, { phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } } });

  const server = await startWebServer(root);
  try {
    const first = await httpGet(server.port, '/api/snapshot');
    assert.strictEqual(first.status, 200, 'GET /api/snapshot returns 200');

    await sleep(150);

    const second = await httpGet(server.port, '/api/snapshot');
    assert.strictEqual(second.status, 200, 'the second poll returns 200');
    assert.strictEqual(second.body, first.body, 'two polls of an unchanged project return the same snapshot');
    assert.strictEqual(
      JSON.parse(second.body).generatedAt,
      JSON.parse(first.body).generatedAt,
      'the snapshot of an unchanged project is not rebuilt',
    );

    write(root, '.maestro/project/state.json', `${JSON.stringify({ state: 'review', plan: 'frozen', plan_revision: 'r1' }, null, 2)}\n`);

    // A cache may hold the old snapshot for a refresh interval, so the change
    // is looked for within a bounded time instead of on the next poll only.
    let third = null;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      third = await httpGet(server.port, '/api/snapshot');
      if (third.body !== second.body) break;
      await sleep(250);
    }
    assert.notStrictEqual(third.body, second.body, 'a changed file is read again');
    assert.strictEqual(JSON.parse(third.body).state, 'review', 'the new state is published');
  } finally {
    server.close();
  }
});

/* ==========================================================================
   DEVIATION 39 — the browser client in its own module
   ========================================================================== */

// Every file under lib/monitor, whatever its extension: the client, the
// stylesheet and the shell may live in any of them.
function monitorFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...monitorFiles(abs));
    else if (entry.isFile()) found.push(abs);
  }
  return found;
}

// The distinctive lines of a served payload: the lines long enough to be
// read as the payload itself and not as a coincidence.
function distinctiveLines(body) {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 24);
}

// How much of a served payload each file under lib/monitor holds. A file
// holds the payload when it holds at least half of what the payload has of
// files: a payload spread over several modules is not held whole by one of
// them.
function payloadHolders(files, body) {
  const lines = distinctiveLines(body);
  const matched = files.map((file) => lines.filter((line) => file.text.includes(line)).length);
  const best = matched.length ? Math.max(...matched) : 0;
  return {
    lines,
    matched,
    best,
    holds(index) {
      return best > 0 && matched[index] >= best * 0.5;
    },
  };
}

test('deviation 39 — the browser client lives in its own module: no module under lib/monitor holds the page shell, the stylesheet and the client script together', async () => {
  const root = makeTempRoot('p05-client-module');
  initProject(root, { phases: { p15alpha: { status: 'in_progress', file: '.maestro/project/phases/PHASE-p15alpha.md' } } });

  const server = await startWebServer(root);
  let served;
  try {
    served = {
      shell: await httpGet(server.port, '/'),
      css: await httpGet(server.port, '/app.css'),
      client: await httpGet(server.port, '/app.js'),
    };
  } finally {
    server.close();
  }

  assert.strictEqual(served.shell.status, 200, 'GET / returns the page shell');
  assert.strictEqual(served.css.status, 200, 'GET /app.css returns the stylesheet');
  assert.strictEqual(served.client.status, 200, 'GET /app.js returns the client script');
  assert.match(String(served.client.headers['content-type']), /javascript/i, 'GET /app.js is JavaScript');
  assert.ok(served.client.body.length > 1000, 'the client script is still served whole');

  const files = monitorFiles(MONITOR_DIR).map((abs) => ({
    name: path.relative(MONITOR_DIR, abs).split(path.sep).join('/'),
    text: fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n'),
  }));

  const shell = payloadHolders(files, served.shell.body);
  const style = payloadHolders(files, served.css.body);
  const client = payloadHolders(files, served.client.body);

  const clientHolders = files.filter((_, index) => client.matched[index] >= Math.max(1, client.lines.length * 0.05));
  assert.ok(clientHolders.length >= 1, 'the browser client script is held by a module under lib/monitor');

  const together = files.filter((_, index) => shell.holds(index) && style.holds(index) && client.holds(index));
  assert.deepStrictEqual(
    together.map((file) => file.name),
    [],
    'no module under lib/monitor holds the shell, the stylesheet and the client script together',
  );
});
