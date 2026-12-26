'use strict';

// PHASE-05 p05t1 — acceptance tests for the upgraded CLI Monitor TUI and
// `maestro monitor -web` / `--web` (PLAN decisions D-005 and D-006).
//
// Written test-first: the additive snapshot metadata, the monitor-demo.html
// palette/header/progress bars/search/Help shortcut and the loopback web
// monitor are not implemented yet, so every case fails on the missing
// feature (never on a fixture or syntax mistake) until p05t2 and p05t3 land.
//
// Fixed contract under test:
//   Snapshot  readSnapshot(root) adds `generatedAt` (ISO string),
//             `phases[].title` (sanitized, from `# PHASE-NN — <Title>`) and
//             `agents[].type` ('delegate' for `cli:*`, 'agent' otherwise).
//   TUI       color:true writes monitor-demo.html palette SGR colors;
//             color:false writes zero SGR `\x1b[...m`; the header shows
//             MAESTRO MONITOR, LIVE/PAUSED, AGENTS, CLI DELEGATES, FOLLOW
//             and the architecture status; Overview at 120x36 draws `█░`
//             progress bars and degrades cleanly at 48x12; `/` filters list
//             views live and Esc clears it; `7` opens Help alongside `?`.
//   Web       `maestro monitor -web` and `--web` serve a loopback-only
//             (127.0.0.1) read-only HTTP server: 200/405/404/204/403
//             routes, strict CSP, security headers, the monitor-demo.html
//             HTML/CSS/JS palette and UI, live `maestro-monitor.v1` JSON
//             over readSnapshot, XSS-safe shell, zero writes and clean
//             shutdown. `--port` invalid exits 2; outside a project exits 2.
//   Docs      references/cli.md, README.md and README.ar.md document
//             `maestro monitor -web` / `--web`.
//
// Isolation: temporary projects and a temporary MAESTRO_HOME only, no real
// home, no real agent CLI, loopback HTTP only. Every spawned server child is
// killed in a finally block so the suite can never hang.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { withHome, runCli } = require('../helpers.js');
const { readSnapshot } = require('../../lib/monitor/snapshot.js');
const { startMonitor } = require('../../lib/monitor/tui.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BIN = path.join(REPO_ROOT, 'bin', 'maestro.js');

const MARKERS = {
  objective: 'TASK-OBJECTIVE-MARKER',
  plan: 'PLAN-VIEW-MARKER',
  phaseObjective: 'PHASE-OBJECTIVE-MARKER',
  secret: 'ghp_0123456789abcdefghijklmnopqrstuvwxyz',
  session: 'fixture-session-0001',
  rawMessage: 'RAW-ASSISTANT-MESSAGE-MARKER',
  rawArgument: 'UNSHOWN-TOOL-ARGUMENT-MARKER',
  xss: '<script>window.__xss=1</script>',
  xssMarker: 'HOSTILE-XSS-MARKER',
};

// --- temporary directories ---------------------------------------------------

const tempDirs = [];

process.on('exit', () => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // a locked temp dir must not crash the test process at exit
    }
  }
});

function tempDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-monitor-upgrade-${label}-`));
  tempDirs.push(dir);
  return dir;
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function sha256File(file) {
  return sha256Text(fs.readFileSync(file));
}

// --- the fixture project -----------------------------------------------------

// A small real MAESTRO project: four phases with titles and every status
// family, one task with a contract and brief, a live CLI run linked to its
// run log, a recent native agent event, two recorded file edits, an active
// session with a hidden session id and token hash, a configured architecture
// manifest, and hostile `<script>` text + a credential that must never leak.
function buildFixture() {
  const root = tempDir('project');
  const write = (rel, content) => {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
  };
  const writeJson = (rel, obj) => write(rel, `${JSON.stringify(obj, null, 2)}\n`);

  write('src/app.js', 'export const app = true;\n');

  const contractText = `${JSON.stringify(
    {
      task_id: 'monup',
      objective: `${MARKERS.objective} upgrade the live monitor (deploy token ${MARKERS.secret})`,
      context: `A temporary fixture project. Hostile ${MARKERS.xss} marker ${MARKERS.xssMarker}.`,
      scope: ['tests/acceptance/p12-monitor-upgrade.test.js'],
      constraints: [`Never display the credential ${MARKERS.secret}.`],
      assumptions: ['the fixture is synthetic and disposable'],
      verification: ['node --check tests/acceptance/p12-monitor-upgrade.test.js'],
      expected_output: 'a focused acceptance test file',
      completion_criteria: ['node --test tests/acceptance/p12-monitor-upgrade.test.js'],
    },
    null,
    2,
  )}\n`;
  write('.maestro/evidence/03/monup/contract.json', contractText);
  const contractSha = sha256Text(contractText);
  write('.maestro/evidence/03/monup/brief.md', `# Task monup\n\n${MARKERS.objective}\n`);

  write('.maestro/project/PLAN.md', `# Plan\n\n${MARKERS.plan}\n\n${MARKERS.xss}\n`);
  write('.maestro/project/GOAL.md', '# Goal\n\nA live read-only monitor.\n');
  write(
    '.maestro/project/phases/PHASE-01.md',
    '# PHASE-01 — Foundation\n\n## Objective\nLay the foundation.\n',
  );
  write(
    '.maestro/project/phases/PHASE-02.md',
    '# PHASE-02 — Review Loop\n\n## Objective\nReview the work.\n',
  );
  write(
    '.maestro/project/phases/PHASE-03.md',
    [
      '# PHASE-03 — Monitor Upgrade',
      '',
      '## Objective',
      MARKERS.phaseObjective,
      '',
      '## Scope',
      '- tests/acceptance/p12-monitor-upgrade.test.js',
      '',
      '## Out of scope',
      '- product code',
      '',
      '## Acceptance tests',
      '- tests/acceptance/p12-monitor-upgrade.test.js',
      '',
      '## Atomic tasks',
      '- monup',
      '',
    ].join('\n'),
  );
  write(
    '.maestro/project/phases/PHASE-04.md',
    '# PHASE-04 — Archive\u202e Cleanup\n\n## Objective\nArchive the mission.\n',
  );

  writeJson('.maestro/project/phases.json', {
    phases: {
      '01': { status: 'completed', file: '.maestro/project/phases/PHASE-01.md' },
      '02': { status: 'in_progress', file: '.maestro/project/phases/PHASE-02.md' },
      '03': { status: 'in_progress', file: '.maestro/project/phases/PHASE-03.md' },
      '04': { status: 'pending', file: '.maestro/project/phases/PHASE-04.md' },
    },
    tasks: {
      monup: {
        phase: '03',
        status: 'in_progress',
        implementer: 'kimi',
        contract: { path: '.maestro/evidence/03/monup/contract.json', sha256: contractSha },
        review: {},
      },
    },
  });
  writeJson('.maestro/project/delegation.json', {
    delegation: 'cli',
    set_by: 'owner-terminal',
    ts: '2026-12-01T00:00:00.000Z',
  });
  writeJson('.maestro/project/state.json', { state: 'executing', plan: 'frozen', plan_revision: 'r1' });

  writeJson('.maestro/session/current.json', {
    delegation: 'cli',
    host: 'kimi',
    session_id: MARKERS.session,
    started_at: '2026-12-01T00:00:00.000Z',
    closed: false,
  });
  const tokenSha = sha256Text('fixture-executor-token');
  writeJson('.maestro/session/active-runs.json', [
    {
      token_sha256: tokenSha,
      run_id: 'run-live-1',
      engine: 'codex',
      task_id: 'monup',
      phase: '03',
      started_at: new Date().toISOString(),
    },
  ]);
  write(
    '.maestro/session/monitor-events.jsonl',
    `${JSON.stringify({
      ts: new Date().toISOString(),
      host: 'kimi',
      actor: 'subagent:agent-7',
      stage: 'start',
      tool: 'Write',
      paths: ['src/app.js'],
      ok: true,
    })}\n`,
  );

  write(
    '.maestro/audit/changes.jsonl',
    [
      JSON.stringify({
        ts: '2026-12-01T00:00:01.000Z',
        tool: 'Write',
        paths: ['src/app.js'],
        actor: 'subagent:agent-7',
        ok: true,
      }),
      JSON.stringify({
        ts: '2026-12-01T00:00:02.000Z',
        tool: 'Edit',
        paths: ['src/second.js'],
        actor: 'subagent:agent-8',
        ok: true,
      }),
    ].join('\n') + '\n',
  );

  write(
    '.maestro/evidence/03/monup/run/events.jsonl',
    `${JSON.stringify({
      role: 'assistant',
      content: MARKERS.rawMessage,
      tool_calls: [
        {
          type: 'function',
          id: 'call_1',
          function: {
            name: 'Write',
            arguments: JSON.stringify({ file_path: 'src/live-target.js', content: MARKERS.rawArgument }),
          },
        },
      ],
    })}\n`,
  );

  writeJson('.maestro/setup/manifest.json', {
    version: '1.0.0',
    mode: 'greenfield',
    status: 'active',
    docs: [],
    adrs: [],
  });
  writeJson('.maestro/setup/policy.json', { policy: 'advisory' });
  writeJson('.maestro/setup/protection.json', { enabled: true });

  return { root, tokenSha };
}

// --- the injected TTY --------------------------------------------------------

class FakeInput extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
    super();
    this.isTTY = true;
    this.isRaw = false;
    this.columns = columns;
    this.rows = rows;
    this.rawMode = null;
    this.rawModeCalls = [];
  }

  setRawMode(mode) {
    this.rawModeCalls.push(mode);
    this.rawMode = mode;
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

  send(data) {
    this.emit('data', Buffer.from(String(data), 'utf8'));
  }
}

class FakeOutput extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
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

  resize(columns, rows) {
    this.columns = columns;
    this.rows = rows;
    this.emit('resize');
  }
}

// Enough of ANSI to know what is on the screen: cursor moves and erases.
class Screen {
  constructor(columns, rows) {
    this.cols = columns;
    this.rows = rows;
    this.grid = Array.from({ length: rows }, () => new Array(columns).fill(' '));
    this.r = 0;
    this.c = 0;
  }

  feed(text) {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\x1b') {
        const seq = readEscape(text, i);
        i = seq.next;
        this.apply(seq);
        continue;
      }
      i += 1;
      if (ch === '\n') {
        this.r = Math.min(this.rows - 1, this.r + 1);
        this.c = 0;
        continue;
      }
      if (ch === '\r') {
        this.c = 0;
        continue;
      }
      if (ch < ' ') continue;
      if (this.r < 0 || this.r >= this.rows || this.c < 0 || this.c >= this.cols) continue;
      this.grid[this.r][this.c] = ch;
      this.c += 1;
    }
  }

  apply(seq) {
    if (seq.kind !== 'csi') return;
    const body = seq.params.startsWith('?') ? seq.params.slice(1) : seq.params;
    const nums = body.split(';').map((v) => (v === '' ? 0 : Number.parseInt(v, 10) || 0));
    const clampRow = (v) => Math.max(0, Math.min(this.rows - 1, v));
    const clampCol = (v) => Math.max(0, Math.min(this.cols - 1, v));
    if (seq.final === 'H' || seq.final === 'f') {
      this.r = clampRow((nums[0] || 1) - 1);
      this.c = clampCol((nums[1] || 1) - 1);
      return;
    }
    if (seq.final === 'K') {
      for (let c = this.c; c < this.cols; c += 1) this.grid[this.r][c] = ' ';
      return;
    }
    if (seq.final === 'J') {
      for (let c = this.c; c < this.cols; c += 1) this.grid[this.r][c] = ' ';
      for (let r = this.r + 1; r < this.rows; r += 1) this.grid[r] = new Array(this.cols).fill(' ');
    }
  }

  line(index) {
    return this.grid[index].join('').replace(/\s+$/, '');
  }

  text() {
    return this.grid.map((_, index) => this.line(index)).join('\n');
  }

  top(lines) {
    return this.grid.slice(0, lines).map((_, index) => this.line(index)).join('\n');
  }
}

function readEscape(text, start) {
  const next = text[start + 1];
  if (next === '[') {
    let j = start + 2;
    let params = '';
    while (j < text.length && !/[A-Za-z`]/.test(text[j])) {
      params += text[j];
      j += 1;
    }
    const final = text[j] || '';
    return { next: j + (final ? 1 : 0), kind: 'csi', params, final };
  }
  if (next === ']') {
    let j = start + 2;
    while (j < text.length && text[j] !== '\x07') j += 1;
    return { next: j + 1, kind: 'osc', params: '', final: '' };
  }
  return { next: start + 2, kind: 'esc', params: next || '', final: '' };
}

function startTui(fx, options = {}) {
  const columns = options.columns || 100;
  const rows = options.rows || 30;
  const input = new FakeInput({ columns, rows });
  const output = new FakeOutput({ columns, rows });
  const screen = new Screen(columns, rows);
  let fed = 0;
  const stop = startMonitor({
    input,
    output,
    read: options.read || (() => readSnapshot(fx.root)),
    interval: options.interval === undefined ? 5000 : options.interval,
    mouse: options.mouse === undefined ? true : options.mouse,
    color: options.color,
    exitOnSignal: false,
  });
  const sync = () => {
    const text = output.text;
    screen.feed(text.slice(fed));
    fed = text.length;
  };
  sync();
  return { input, output, screen, stop, sync };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function settle() {
  for (let i = 0; i < 8; i += 1) await sleep(10);
}

// --- color palette helpers ---------------------------------------------------

// The monitor-demo.html design tokens: background, panel, mint, lavender,
// cyan, amber, coral and gold.
const PALETTE_RGB = [
  [5, 9, 18],
  [10, 18, 31],
  [110, 247, 198],
  [185, 168, 255],
  [103, 216, 255],
  [255, 197, 107],
  [255, 125, 125],
  [255, 224, 138],
];

function xterm256ToRgb(code) {
  if (code < 16) return null;
  if (code >= 232) {
    const value = 8 + (code - 232) * 10;
    return [value, value, value];
  }
  const n = code - 16;
  const levels = [0, 95, 135, 175, 215, 255];
  return [levels[Math.floor(n / 36)], levels[Math.floor((n % 36) / 6)], levels[n % 6]];
}

// Every foreground/background color of an SGR sequence in the output.
function extractColors(text) {
  const out = [];
  const re = /\x1b\[([0-9;]*)m/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const parts = match[1].split(';').filter((part) => part !== '').map(Number);
    for (let i = 0; i < parts.length; i += 1) {
      const code = parts[i];
      if (code !== 38 && code !== 48) continue;
      if (parts[i + 1] === 2 && i + 4 < parts.length) {
        out.push([parts[i + 2], parts[i + 3], parts[i + 4]]);
        i += 4;
      } else if (parts[i + 1] === 5 && i + 2 < parts.length) {
        const rgb = xterm256ToRgb(parts[i + 2]);
        if (rgb) out.push(rgb);
        i += 2;
      }
    }
  }
  return out;
}

function paletteDistance(rgb) {
  return Math.min(
    ...PALETTE_RGB.map((token) =>
      Math.sqrt((rgb[0] - token[0]) ** 2 + (rgb[1] - token[1]) ** 2 + (rgb[2] - token[2]) ** 2),
    ),
  );
}

// --- the project tree manifest (the monitor must write nothing) --------------

function manifest(root) {
  const out = new Map();
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, child);
      else if (entry.isSymbolicLink()) out.set(child, `link:${fs.readlinkSync(abs)}`);
      else if (entry.isFile()) out.set(child, sha256File(abs));
    }
  };
  walk(root, '');
  return out;
}

function manifestDiff(before, after) {
  const diffs = [];
  for (const [file, sha] of after) {
    if (!before.has(file)) diffs.push(`added ${file}`);
    else if (before.get(file) !== sha) diffs.push(`changed ${file}`);
  }
  for (const file of before.keys()) if (!after.has(file)) diffs.push(`removed ${file}`);
  return diffs;
}

// --- the loopback HTTP helpers ----------------------------------------------

function spawnWeb(root, args, home) {
  const child = spawn(process.execPath, [BIN, 'monitor', ...args], {
    cwd: root,
    env: { ...process.env, MAESTRO_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const server = { child, stdout: '', stderr: '', exited: null };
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
        `maestro monitor web exited before printing a URL (code ${server.child.exitCode}, signal ${server.child.signalCode}, stderr: ${server.stderr.trim()})`,
      );
    }
    await sleep(25);
  }
  throw new Error(`timed out waiting for the web URL (stdout: ${server.stdout}, stderr: ${server.stderr})`);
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
        host: options.host || '127.0.0.1',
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
    req.setTimeout(5000, () => req.destroy(new Error(`timed out requesting ${pathname}`)));
    req.end(options.body);
  });
}

function header(res, name) {
  const value = res.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : value;
}

// A connection that must NOT succeed (a refused port or a loopback-only bind).
function expectRefused(host, port) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host, port, path: '/', method: 'GET', agent: false, timeout: 1500 },
      (res) => {
        res.resume();
        reject(new Error(`the monitor server answered on ${host}:${port} (status ${res.statusCode})`));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
    req.on('error', () => resolve());
    req.end();
  });
}

function nonLoopbackIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item && item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return null;
}

function hasElement(html, id) {
  return new RegExp(`(?:id\\s*=\\s*["']${id}["']|#${id}\\b)`).test(html);
}

function hasPixelLogo(js) {
  if (js.includes('10001') && js.includes('11011') && js.includes('10101')) return true;
  return /logo/i.test(js) && /(?:5\s*[x×]\s*7|7\s*[x×]\s*5|pixel)/i.test(js);
}

// --- snapshot metadata -------------------------------------------------------

test('readSnapshot exposes additive generatedAt, sanitized phase titles and agent types', () => {
  const fx = buildFixture();
  const snap = readSnapshot(fx.root);

  assert.strictEqual(snap.version, 'maestro-monitor.v1', 'the schema version is unchanged');
  assert.strictEqual(typeof snap.generatedAt, 'string');
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(snap.generatedAt), `generatedAt is ISO (${snap.generatedAt})`);
  assert.ok(!Number.isNaN(Date.parse(snap.generatedAt)), 'generatedAt parses as a date');

  const phase = (id) => snap.phases.find((item) => item.id === id);
  assert.ok(phase('01') && phase('03') && phase('04'), 'the phases are listed');
  assert.strictEqual(phase('01').title, 'Foundation', 'the phase title is parsed from the heading');
  assert.strictEqual(phase('03').title, 'Monitor Upgrade', 'the em-dash title is parsed');
  assert.ok(
    !/[\u202a-\u202e\u2066-\u2069\x00-\x1f\x7f]/.test(phase('04').title),
    `the phase title is sanitized (${JSON.stringify(phase('04').title)})`,
  );
  assert.ok(phase('04').title.includes('Archive') && phase('04').title.includes('Cleanup'));

  const delegate = snap.agents.find((agent) => typeof agent.actor === 'string' && agent.actor.startsWith('cli:'));
  assert.ok(delegate, 'the live CLI run is listed as an agent');
  assert.strictEqual(delegate.type, 'delegate', 'a cli:* agent is a delegate');
  const native = snap.agents.find((agent) => agent.actor === 'subagent:agent-7');
  assert.ok(native, 'the native agent is listed');
  assert.strictEqual(native.type, 'agent', 'a non-cli agent is an agent');
  for (const agent of snap.agents) {
    assert.ok(agent.type === 'delegate' || agent.type === 'agent', `every agent has a type (${agent.type})`);
  }
});

// --- upgraded CLI TUI --------------------------------------------------------

test('the colored CLI monitor emits monitor-demo.html palette SGR colors', () => {
  const fx = buildFixture();
  const tui = startTui(fx, { columns: 120, rows: 36, color: true });
  try {
    const colors = extractColors(tui.output.text);
    assert.ok(colors.length > 0, '24-bit TrueColor or 256-color SGR sequences are written');
    const matched = new Set();
    for (const rgb of colors) {
      if (paletteDistance(rgb) <= 45) matched.add(rgb.join(','));
    }
    assert.ok(
      matched.size >= 3,
      `at least three monitor-demo.html palette colors are used (got ${[...matched].join(' | ') || 'none'})`,
    );
  } finally {
    tui.stop();
  }
});

test('color: false writes zero SGR sequences, including the teardown', () => {
  const fx = buildFixture();
  const tui = startTui(fx, { color: false });
  try {
    assert.ok(!/\x1b\[[0-9;]*m/.test(tui.output.text), 'the first frame carries no SGR');
  } finally {
    tui.stop();
  }
  assert.ok(!/\x1b\[[0-9;]*m/.test(tui.output.text), 'the whole session carries no SGR');
});

test('the header shows MAESTRO MONITOR, LIVE/PAUSED, AGENTS, DELEGATES, FOLLOW and architecture status', async () => {
  const fx = buildFixture();
  const tui = startTui(fx, { columns: 120, rows: 36, color: false });
  try {
    const head = tui.screen.top(6);
    assert.ok(head.includes('MAESTRO MONITOR'), `the title is in the header (${JSON.stringify(head)})`);
    assert.ok(/\bLIVE\b(?![\s-]*AGENTS)/.test(head), 'the LIVE indicator is in the header');
    assert.ok(/\bAGENTS\b/.test(head), 'the separate AGENTS count is in the header');
    assert.ok(/\b(?:DELEGATES|CLI)\b/.test(head), 'the separate CLI/DELEGATES count is in the header');
    assert.ok(/\bFOLLOW\b/.test(head), 'the FOLLOW badge is in the header');
    assert.ok(/\b(?:ARCH|ARCHITECTURE|SETUP)\b/i.test(head), 'the architecture status is in the header');

    tui.input.send(' ');
    await settle();
    tui.sync();
    assert.ok(/\bPAUSED\b/.test(tui.screen.top(6)), 'pausing shows PAUSED in the header');
  } finally {
    tui.stop();
  }
});

test('Overview draws phase progress bars at 120x36 and fits a 48x12 terminal', () => {
  const fx = buildFixture();
  const wide = startTui(fx, { columns: 120, rows: 36, color: false });
  try {
    const text = wide.screen.text();
    assert.ok(text.includes('█'), 'the filled progress block is drawn');
    assert.ok(text.includes('░'), 'the empty progress block is drawn');
    assert.ok(/[█░]{4,}/.test(text), 'the phase bars are compact strings of blocks');
  } finally {
    wide.stop();
  }

  const small = startTui(fx, { columns: 48, rows: 12, color: false });
  try {
    const text = small.screen.text();
    assert.ok(text.includes('MAESTRO MONITOR'), 'the header is there');
    assert.ok(text.includes('Overview'), 'the tabs are there');
    assert.ok(text.includes('run-live-1'), 'the list is there');
    for (const line of text.split('\n')) {
      assert.ok(line.length <= 48, `the line fits the terminal (${line.length})`);
    }
  } finally {
    small.stop();
  }
});

test('/ filters list views live and Esc clears the search', async () => {
  const fx = buildFixture();
  const tui = startTui(fx, { columns: 100, rows: 30, color: false });
  try {
    tui.input.send('4');
    await settle();
    tui.sync();
    const before = tui.screen.text();
    assert.ok(before.includes('app.js'), 'the first file is listed');
    assert.ok(before.includes('second.js'), 'the second file is listed');

    tui.input.send('/');
    await settle();
    tui.input.send('second');
    await settle();
    tui.sync();
    const filtered = tui.screen.text();
    assert.ok(filtered.includes('second.js'), 'the matching file stays');
    assert.ok(!filtered.includes('app.js'), 'the non-matching file is filtered out');

    tui.input.send('\x1b');
    await settle();
    tui.sync();
    const cleared = tui.screen.text();
    assert.ok(cleared.includes('app.js'), 'Esc clears the search');
    assert.ok(cleared.includes('second.js'), 'the whole list is back');
  } finally {
    tui.stop();
  }
});

test('7 opens the Help view alongside ?', async () => {
  const fx = buildFixture();
  const tui = startTui(fx, { columns: 100, rows: 30, color: false });
  try {
    tui.input.send('?');
    await settle();
    tui.sync();
    assert.ok(tui.screen.text().includes('HELP'), '? opens the Help view');

    tui.input.send('1');
    await settle();
    tui.sync();
    assert.ok(!/the keys of the monitor/i.test(tui.screen.text()), 'the Help view closed');

    tui.input.send('7');
    await settle();
    tui.sync();
    const help = tui.screen.text();
    assert.ok(help.includes('HELP'), '7 opens the Help view');
    assert.ok(/keys/i.test(help), 'the Help content is shown');
  } finally {
    tui.stop();
  }
});

// --- CLI surface for the web monitor ----------------------------------------

test('monitor --help and maestro --help document -web/--web, --port and --no-open', () => {
  const fx = buildFixture();
  const help = withHome((home, env) => runCli(['monitor', '--help'], { cwd: fx.root, env }));
  assert.strictEqual(help.status, 0, `monitor --help exits 0 (stderr: ${help.stderr})`);
  for (const token of ['-web', '--port', '--no-open', '--interval']) {
    assert.ok(help.stdout.includes(token), `monitor --help documents ${token}`);
  }
  assert.match(help.stdout, /-web|--web/, 'monitor --help documents the web flag');

  const globalHelp = withHome((home, env) => runCli(['--help'], { cwd: fx.root, env }));
  assert.strictEqual(globalHelp.status, 0, `maestro --help exits 0 (stderr: ${globalHelp.stderr})`);
  assert.match(globalHelp.stdout, /monitor/i, 'maestro --help names monitor');
  for (const token of ['-web', '--port', '--no-open']) {
    assert.ok(globalHelp.stdout.includes(token), `maestro --help documents ${token}`);
  }
  assert.match(globalHelp.stdout, /-web|--web/, 'maestro --help documents the web flag');
});

test('an invalid --port is a usage error (exit 2)', () => {
  const fx = buildFixture();
  const cases = [
    ['-web', '--no-open', '--port', '70000'],
    ['-web', '--no-open', '--port', 'abc'],
    ['--web', '--no-open', '--port'],
  ];
  for (const args of cases) {
    const res = withHome((home, env) => runCli(['monitor', ...args], { cwd: fx.root, env }));
    assert.strictEqual(res.status, 2, `usage error for "monitor ${args.join(' ')}" (stderr: ${res.stderr})`);
    assert.match(res.stderr, /port/i, `the message names the port (stderr: ${res.stderr})`);
  }
  const interval = withHome((home, env) =>
    runCli(['monitor', '-web', '--no-open', '--interval', '100'], { cwd: fx.root, env }),
  );
  assert.strictEqual(interval.status, 2, `an invalid --interval with -web exits 2 (stderr: ${interval.stderr})`);
});

test('maestro monitor -web outside a project exits 2 and creates no file', () => {
  const dir = tempDir('noproject');
  const res = withHome((home, env) => runCli(['monitor', '-web', '--no-open'], { cwd: dir, env }));
  assert.strictEqual(res.status, 2, `exit 2 outside a project (stdout: ${res.stdout}, stderr: ${res.stderr})`);
  assert.match(`${res.stdout}${res.stderr}`, /project|init/i, 'the message says what is missing');
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'no file was created');
});

// --- web monitor: static UI, CSP, XSS ---------------------------------------

test('maestro monitor -web binds to 127.0.0.1 and serves the strict CSP monitor-demo.html UI', async () => {
  const fx = buildFixture();
  const home = tempDir('home');
  let server = null;
  try {
    server = spawnWeb(fx.root, ['-web', '--no-open', '--port', '0'], home);
    const { url, port } = await waitForWebUrl(server);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/, `the printed URL is loopback (${url})`);
    assert.ok(port > 0, 'an ephemeral port was chosen');
    assert.ok(!/0\.0\.0\.0/.test(server.stdout + server.stderr), 'the server never reports binding 0.0.0.0');
    const lan = nonLoopbackIPv4();
    if (lan) await expectRefused(lan, port);

    const rootRes = await httpRequest(port, '/');
    assert.strictEqual(rootRes.status, 200, 'GET / returns 200');
    assert.match(String(header(rootRes, 'content-type')), /text\/html/i, 'GET / is HTML');
    const csp = String(header(rootRes, 'content-security-policy') || '');
    for (const directive of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'"]) {
      assert.ok(csp.includes(directive), `the CSP contains ${directive} (${csp})`);
    }
    assert.ok(!/unsafe-inline/i.test(csp), `the CSP has no unsafe-inline (${csp})`);
    assert.strictEqual(String(header(rootRes, 'x-content-type-options')).toLowerCase(), 'nosniff');
    assert.strictEqual(String(header(rootRes, 'x-frame-options')).toLowerCase(), 'deny');
    assert.strictEqual(String(header(rootRes, 'referrer-policy')).toLowerCase(), 'no-referrer');
    const html = rootRes.body;
    assert.ok(html.includes('crt-overlay'), 'the CRT overlay is in the UI');
    assert.ok(hasElement(html, 'app'), 'the #app root is in the UI');
    assert.ok(hasElement(html, 'toast'), 'the #toast element is in the UI');
    assert.ok(hasElement(html, 'overlay-root'), 'the #overlay-root element is in the UI');
    assert.ok(html.includes('/app.css'), 'the HTML links /app.css');
    assert.ok(html.includes('/app.js'), 'the HTML loads /app.js');
    assert.ok(!html.includes('window.__xss'), 'hostile script text is not injected into GET /');
    assert.ok(!html.includes(MARKERS.xssMarker), 'project data is not embedded into GET /');

    const css = await httpRequest(port, '/app.css');
    assert.strictEqual(css.status, 200, 'GET /app.css returns 200');
    assert.match(String(header(css, 'content-type')), /text\/css/i, 'GET /app.css is CSS');
    const cssLower = css.body.toLowerCase();
    for (const token of ['#050912', '#0a121f', '#6ef7c6', '#b9a8ff', '#67d8ff', '#ffc56b', '#ff7d7d', '#ffe08a']) {
      assert.ok(cssLower.includes(token), `the CSS carries the palette token ${token}`);
    }
    for (const selector of ['.crt-overlay', '.live-tile', '.inline-detail', '.modal']) {
      assert.ok(css.body.includes(selector), `the CSS carries ${selector}`);
    }
    assert.ok(/prefers-reduced-motion/i.test(css.body), 'the CSS honours prefers-reduced-motion');

    const jsRes = await httpRequest(port, '/app.js');
    assert.strictEqual(jsRes.status, 200, 'GET /app.js returns 200');
    assert.match(String(header(jsRes, 'content-type')), /javascript/i, 'GET /app.js is JavaScript');
    const js = jsRes.body;
    const jsLower = js.toLowerCase();
    assert.ok(js.includes('/api/snapshot'), 'the client polls /api/snapshot');
    assert.ok(/fetch\s*\(/.test(js), 'the client fetches the snapshot');
    assert.ok(/interval|setinterval|settimeout/i.test(js), 'the client polls on an interval');
    for (const view of ['overview', 'agents', 'activity', 'files', 'plan', 'tasks', 'help']) {
      assert.ok(jsLower.includes(view), `the client includes the ${view} view`);
    }
    assert.ok(hasPixelLogo(js), 'the 5x7 pixel M logo is in the client');
    assert.ok(/search/i.test(js) && /filter/i.test(js), 'the client has search and filters');
    assert.ok(/back/i.test(js) && /(?:stack|history)/i.test(js), 'the client has the Back stack');
    assert.ok(/link|cross/i.test(js), 'the client cross-links entities');
    assert.ok(/modal/i.test(js), 'the client has record modals');
    assert.ok(/keyboard/i.test(js) && /overlay/i.test(js), 'the client has the keyboard overlay');
    assert.ok(/pause/i.test(js) && /follow/i.test(js) && /refresh/i.test(js), 'the client has pause, follow and refresh');
    assert.ok(js.includes('&amp;') && js.includes('&lt;'), 'the client HTML-escapes dynamic text');
    assert.ok(/(?:escape|esc\s*\()/i.test(js), 'the client has an escaping helper');
    assert.ok(!js.includes(MARKERS.xssMarker), 'project data is not embedded into GET /app.js');
    for (const forbidden of [
      'PRIMARY_WORKERS',
      'EVENT_SEED_COUNT',
      'seedEvents',
      'makeEvent',
      'demoNow',
      'EXTRA_NAMES',
      'scope-warden',
      'tui-composer',
      'query-sifter',
      'fictional',
      'Math.random',
    ]) {
      assert.ok(!js.includes(forbidden), `the client never fabricates demo data (${forbidden})`);
    }

    const result = await stopWebServer(server);
    assert.ok(result, 'the server exits cleanly on SIGTERM');
    server = null;
    await expectRefused('127.0.0.1', port);
  } finally {
    if (server) await stopWebServer(server);
  }
});

// --- web monitor: live snapshot API, methods and Host validation ------------

test('GET /api/snapshot is live, read-only and safe; mutations, 405, 404, 204 and Host 403 hold', async () => {
  const fx = buildFixture();
  const home = tempDir('home');
  let server = null;
  try {
    server = spawnWeb(fx.root, ['-web', '--no-open', '--port', '0'], home);
    const { port } = await waitForWebUrl(server);

    const api = await httpRequest(port, '/api/snapshot');
    assert.strictEqual(api.status, 200, 'GET /api/snapshot returns 200');
    assert.match(String(header(api, 'content-type')), /application\/json/i, 'the API is JSON');
    assert.match(String(header(api, 'cache-control')), /no-store/i, 'the API is never cached');
    const raw = api.body;
    const snap = JSON.parse(raw);
    assert.strictEqual(snap.version, 'maestro-monitor.v1', 'the snapshot schema version');
    assert.strictEqual(path.resolve(String(snap.root)), path.resolve(fx.root), 'the snapshot root is the project');
    assert.strictEqual(typeof snap.generatedAt, 'string', 'the API exposes the additive generatedAt');
    assert.ok(Array.isArray(snap.warnings), 'the API exposes warnings');
    assert.ok(snap.architecture && typeof snap.architecture === 'object', 'the API exposes the architecture summary');
    assert.strictEqual(snap.architecture.configured, true, 'the configured architecture is reported');
    assert.ok(JSON.stringify(snap).includes(MARKERS.objective), 'the task objective is shown');
    for (const forbidden of [
      MARKERS.secret,
      MARKERS.session,
      fx.tokenSha,
      MARKERS.rawMessage,
      MARKERS.rawArgument,
    ]) {
      assert.ok(!raw.includes(forbidden), `the API never leaks ${forbidden.slice(0, 24)}`);
    }

    // A new recorded edit and a refused path land while the server is running.
    fs.appendFileSync(
      path.join(fx.root, '.maestro', 'audit', 'changes.jsonl'),
      `${JSON.stringify({
        ts: '2026-12-01T00:00:09.000Z',
        tool: 'Write',
        paths: ['src/live-mutation.js'],
        actor: 'subagent:agent-9',
        ok: true,
      })}\n${JSON.stringify({
        ts: '2026-12-01T00:00:10.000Z',
        tool: 'Write',
        paths: ['../../outside/escape.txt'],
        actor: 'subagent:agent-9',
        ok: true,
      })}\n`,
    );
    const live = await httpRequest(port, '/api/snapshot');
    const liveSnap = JSON.parse(live.body);
    assert.ok(
      liveSnap.files.some((file) => file.path === 'src/live-mutation.js'),
      'the live snapshot reflects a new project mutation without a restart',
    );
    assert.ok(
      liveSnap.warnings.some((warning) => /outside the project/i.test(warning)),
      'the live snapshot reflects the new warning',
    );

    assert.strictEqual((await httpRequest(port, '/api/snapshot', { method: 'POST' })).status, 405, 'POST is 405');
    assert.strictEqual((await httpRequest(port, '/nope')).status, 404, 'an unknown path is 404');
    assert.strictEqual((await httpRequest(port, '/favicon.ico')).status, 204, 'the favicon is 204');
    const spoof = await httpRequest(port, '/', { headers: { Host: 'evil.example.com' } });
    assert.strictEqual(spoof.status, 403, 'a spoofed Host is refused with 403');

    const result = await stopWebServer(server);
    assert.ok(result, 'the server exits cleanly on SIGTERM');
    server = null;
    await expectRefused('127.0.0.1', port);
  } finally {
    if (server) await stopWebServer(server);
  }
});

// --- --web alias, --interval and zero writes --------------------------------

test('maestro monitor --web accepts --interval, writes zero files and shuts down cleanly', async () => {
  const fx = buildFixture();
  const home = tempDir('home');
  const beforeRoot = manifest(fx.root);
  const beforeHome = manifest(home);
  let server = null;
  try {
    server = spawnWeb(fx.root, ['--web', '--no-open', '--port', '0', '--interval', '250'], home);
    const { url, port } = await waitForWebUrl(server);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/, '--web prints the loopback URL');

    assert.strictEqual((await httpRequest(port, '/')).status, 200, 'GET / works under --web');
    assert.strictEqual((await httpRequest(port, '/app.css')).status, 200, 'GET /app.css works under --web');
    assert.strictEqual((await httpRequest(port, '/app.js')).status, 200, 'GET /app.js works under --web');
    assert.strictEqual((await httpRequest(port, '/api/snapshot')).status, 200, 'GET /api/snapshot works under --web');
    assert.strictEqual((await httpRequest(port, '/nope')).status, 404, 'GET /nope is 404');
    assert.strictEqual(
      (await httpRequest(port, '/api/snapshot', { method: 'POST' })).status,
      405,
      'POST /api/snapshot is 405',
    );

    const result = await stopWebServer(server);
    assert.ok(result, 'the server exits cleanly on SIGTERM');
    server = null;
    await expectRefused('127.0.0.1', port);

    assert.deepStrictEqual(manifestDiff(beforeRoot, manifest(fx.root)), [], 'the project tree is unchanged');
    assert.deepStrictEqual(manifestDiff(beforeHome, manifest(home)), [], 'MAESTRO_HOME is unchanged');
  } finally {
    if (server) await stopWebServer(server);
  }
});

// --- documentation -----------------------------------------------------------

test('references/cli.md, README.md and README.ar.md document maestro monitor -web / --web', () => {
  for (const rel of ['references/cli.md', 'README.md', 'README.ar.md']) {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const line = text
      .split(/\r?\n/)
      .find((item) => /maestro\s+monitor/i.test(item) && /(?:-web|--web)/i.test(item));
    assert.ok(line, `${rel} documents maestro monitor -web / --web`);
  }
});

// --- F-002: one status vocabulary shared by the TUI and the web client ------

test('one shared status vocabulary classifies the real MAESTRO phase and task statuses for the TUI and the web client', () => {
  const status = require('../../lib/monitor/status.js');
  const viewsModule = require('../../lib/monitor/views.js');
  const layout = require('../../lib/monitor/layout.js');
  const { client } = require('../../lib/monitor/web-ui.js');

  for (const token of ['accepted', 'complete', 'completed', 'done', 'finished', 'merged', 'closed', 'archived', 'verified', 'ok']) {
    assert.strictEqual(status.isDone(token), true, `status.js classifies ${token} as done`);
    assert.strictEqual(status.isDone(` ${token.toUpperCase()} `), true, `the comparison trims and ignores case (${token})`);
    assert.strictEqual(status.taskClass(token), 'done', `taskClass(${token}) is done`);
  }
  for (const token of [
    'tests_defined', 'in_progress', 'in-progress', 'running', 'executing', 'active', 'evidence_collected', 'rework',
    'delegated', 'under_review', 'review', 'in_review', 'returned', 'reviewed',
  ]) {
    assert.strictEqual(status.isDone(token), false, `${token} is not done`);
    assert.strictEqual(status.isActiveStatus(token), true, `status.js classifies ${token} as active`);
  }
  const phaseBuckets = {
    accepted: 'done', under_review: 'review', returned: 'queued', evidence_collected: 'active',
    delegated: 'active', pending: 'queued', mystery: 'queued',
  };
  const taskBuckets = {
    accepted: 'done', delegated: 'running', rework: 'running', returned: 'review', reviewed: 'review',
    blocked: 'failed', open: 'queued', mystery: 'unknown',
  };
  for (const [token, bucket] of Object.entries(phaseBuckets)) {
    assert.strictEqual(status.phaseClass(token), bucket, `phaseClass(${token}) is ${bucket}`);
  }
  for (const [token, bucket] of Object.entries(taskBuckets)) {
    assert.strictEqual(status.taskClass(token), bucket, `taskClass(${token}) is ${bucket}`);
  }

  for (const token of [
    'accepted', 'under_review', 'delegated', 'returned', 'reviewed', 'rework', 'tests_defined', 'evidence_collected', 'queued', 'blocked',
  ]) {
    assert.ok(client.includes(`"${token}"`), `the client script carries the shared status ${token}`);
  }

  const snapshot = {
    phases: [
      { id: '01', status: 'accepted' },
      { id: '02', status: 'under_review' },
      { id: '03', status: 'pending' },
    ],
    tasks: [
      { id: 't1', phase: '02', status: 'accepted' },
      { id: 't2', phase: '02', status: 'delegated' },
    ],
  };
  assert.strictEqual(viewsModule.phasePercent(snapshot.phases[0], snapshot), 100, 'an accepted phase is 100% in the TUI');
  assert.strictEqual(viewsModule.phasePercent(snapshot.phases[1], snapshot), 50, 'an under_review phase counts its accepted task');
  assert.strictEqual(viewsModule.phasePercent(snapshot.phases[2], snapshot), 0, 'a pending phase stays at 0%');
  const state = { paused: false, spin: 0, updatedAt: '2026-12-01T00:00:00.000Z', follow: true };
  const header = layout.headerRows(snapshot, state, 120, false).map((row) => row.map((span) => span.text).join('')).join('\n');
  assert.match(header, /phases 1\/3/, `the TUI header counts the accepted phase as done (${JSON.stringify(header)})`);
});
