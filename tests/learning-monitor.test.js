'use strict';

// Phase 01 / p01t4 — the red monitor suite for PHASE-08
// (tests/learning-monitor.test.js; SC-06, SC-08).
//
// PHASE-08 presents learning in the existing read-only terminal and web
// monitors through one bounded, separately versioned projection of both
// stores. This suite reads the shared read model directly (lib/monitor/
// snapshot.js), drives the interactive terminal monitor with injected streams
// (the tests/monitor-tui.test.js harness) and starts the REAL `maestro monitor
// -web` child process on a sandbox project.
//
// ============================================================================
// Contract this suite codes against
// ============================================================================
//
//   Shared read model (lib/monitor/snapshot.js)
//     readSnapshot(root) stays the legacy `maestro-monitor.v1` snapshot: same
//     fields, NO `learning` key.
//
//     readSnapshot(root, { learning: true }) — the opt-in snapshot used by the
//     two interactive views — returns the same v1 snapshot fields under the new
//     outer version 'maestro-monitor.v2' (a shape change is a new version,
//     never an edit of maestro-monitor.v1; .maestro/setup/08) plus:
//       learning: {
//         version: 'maestro-learning.monitor.v1',
//         project: {
//           available: boolean,
//           lessons: { total, candidate, confirmed, approved, deprecated,
//                      rejected },          // numbers, always present
//           recurring: number,
//           exceptions: number,
//           architectureSuggestions: number,
//           proposals: { pending, deferred },   // project-local proposals only
//           recent: [{ id, status }]            // <= 5, newest first, safe metadata only (no prose)
//         },
//         global: {
//           available: boolean,
//           lessons: { total, candidate, confirmed, approved, deprecated,
//                      rejected },
//           technologies: [{ name, count }]      // bounded distribution
//         },
//         mission: {
//           available: boolean,
//           retrieved, included, applicable, applied, ignored, violated,
//           repeatedViolations, contradictions
//         },
//         warnings: [string]
//       }
//
//     Missing store: available:true with zero counts and no directory created.
//     Damaged/unreadable store: available:false with a warning; the other scope
//     and other projects stay usable; the monitor never repairs, rewrites or
//     writes either store.
//     Output bounds: recent <= 5 items and no lesson title/description/
//     correction, evidence digest, source path or project identity; the whole
//     learning projection with 30+ long stored lessons stays within 8 KiB.
//     The mission section aggregates this project's recorded usage outcomes
//     (retrieved/included/applicable/applied/ignored/violated and the
//     repeated/contradiction counters); lesson totals stay separate.
//
//   Web monitor (lib/monitor/web.js + lib/monitor/web-client.js)
//     GET /api/snapshot remains the legacy v1 snapshot (no learning key).
//     GET /api/snapshot?learning=1 returns the opt-in v2 snapshot. The snapshot
//     cache fingerprint includes changes in BOTH learning stores (and the
//     mission records), so a record added to either store is visible on the
//     next poll without a restart, and a damaged store returns 200 with its
//     scope `available:false`. Requests stay read-only (GET/HEAD only, POST
//     405), keep the loopback Host check and strict CSP, and never expose
//     lesson/draft prose. The served /app.js includes the Learning view and
//     requests the opt-in snapshot with `learning=1`.
//
//   Terminal monitor (lib/monitor/tui.js + lib/monitor/views.js)
//     A dedicated document view id `learning`, label `Learning`, key `8`
//     (7 and ? stay Help for compatibility; Help names Learning). It renders
//     the three headings PROJECT LEARNING, GLOBAL LEARNING and CURRENT
//     MISSION with safe counts and the recent safe lesson IDs, never lesson
//     or proposal prose, refreshes on `r` after a store change, fits a 48x12
//     terminal, and is read-only. `maestro monitor --help` documents the
//     Learning view and its key.
//
// Isolation: one tests/fixtures/learning.js sandbox per test (temp project,
// temp MAESTRO_HOME, temp user home); MAESTRO_HOME is isolated in process
// before any readSnapshot call. Lessons are seeded through the trusted core
// store (PHASE-03) and owner proposals through the real CLI (PHASE-05). The
// real home, the real installation and this repository are never written.
//
// Expected red causes on the current tree:
//   * readSnapshot ignores the opt-in option (no `learning` projection) — PHASE-08;
//   * lib/core/learning-store.js and lib/core/learning-evidence.js are missing —
//     PHASE-03/04;
//   * `maestro learning` is not a registered command — PHASE-05;
//   * the terminal/web monitor have no Learning view or opt-in request — PHASE-08.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const fx = require('./fixtures/learning.js');
const lessons = require('./fixtures/learning-lessons.js');
const { readSnapshot } = require('../lib/monitor/snapshot.js');
const { startMonitor } = require('../lib/monitor/tui.js');

const BIN = path.join(fx.REPO_ROOT, 'bin', 'maestro.js');
const NODE_OK = `"${process.execPath}" -e "process.exit(0)"`;

function loadModule(rel, name) {
  const file = path.join(fx.REPO_ROOT, rel);
  try {
    return require(file);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes(name)) {
      throw new Error(`${rel} is not implemented yet: ${err.message}`);
    }
    throw err;
  }
}

function cleanupSandbox(sb) {
  try {
    sb.cleanup();
  } catch {
    // Left for the exit hook; never deleted blindly.
  }
}

function withMonitor(label, fn) {
  const sb = fx.sandbox(label);
  const saved = process.env.MAESTRO_HOME;
  process.env.MAESTRO_HOME = sb.home;
  try {
    return fn(sb);
  } finally {
    if (saved === undefined) delete process.env.MAESTRO_HOME;
    else process.env.MAESTRO_HOME = saved;
    cleanupSandbox(sb);
  }
}

async function withMonitorAsync(label, fn) {
  const sb = fx.sandbox(label);
  const saved = process.env.MAESTRO_HOME;
  process.env.MAESTRO_HOME = sb.home;
  try {
    return await fn(sb);
  } finally {
    if (saved === undefined) delete process.env.MAESTRO_HOME;
    else process.env.MAESTRO_HOME = saved;
    cleanupSandbox(sb);
  }
}

function runOk(sb, proj, args, what, opts = {}) {
  const res = sb.run(args, { cwd: proj, ...opts });
  assert.strictEqual(
    res.status,
    0,
    `${what} must exit 0 (got ${res.status}); stdout=${res.stdout} stderr=${res.stderr}`,
  );
  return res;
}

function learning(sb, proj, args, opts = {}) {
  return sb.run(['learning', ...args], { cwd: proj, json: true, ...opts });
}

function learningOk(sb, proj, args, opts = {}) {
  const res = learning(sb, proj, args, opts);
  assert.strictEqual(
    res.status,
    0,
    `maestro learning ${args.join(' ')} must exit 0 (got ${res.status}); stdout=${res.stdout} stderr=${res.stderr}`,
  );
  assert.ok(res.json && typeof res.json === 'object', `learning ${args[0]} prints one JSON document: ${res.stdout.slice(0, 200)}`);
  assert.strictEqual(res.json.ok, true, `learning ${args[0]} reports ok:true: ${JSON.stringify(res.json)}`);
  return res.json;
}

function writeJson(proj, rel, value) {
  const file = path.join(proj, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

function fingerprint(dir) {
  const out = {};
  const walk = (current, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs, child);
      else if (ent.isFile()) out[child] = lessons.sha256(fs.readFileSync(abs));
      else out[child] = 'not-a-plain-file';
    }
  };
  walk(dir, '');
  return out;
}

function appendRecords(store, sb, proj, scope, records) {
  const handle = store.open({ scope, projectRoot: proj, home: sb.home });
  try {
    const { ids } = handle.appendBatch(records);
    return ids;
  } finally {
    handle.close();
  }
}

function lessonRecord(i, overrides = {}) {
  return lessons.record({
    title: `Retry busy file rename EPERM lesson ${i}`,
    category: 'implementation',
    description: `Retry a busy file rename EPERM failure in the fsx component for lesson ${i}.`,
    cause: `Another process held the target file open during rename ${i}.`,
    correction: `Retry the rename with a short backoff for lesson ${i}.`,
    prevention: `Use the shared retry helper for every rename in lesson ${i}.`,
    tags: ['rename', 'busy', 'EPERM', 'retry'],
    technologies: ['node'],
    os: [...lessons.ALL_OS],
    components: ['fsx'],
    evidence: [lessons.digest(`monitor:record:${i}`)],
    ...overrides,
  });
}

// A torn line appended to the newest journal segment of a learning store.
function corruptStore(dir) {
  const journal = path.join(dir, 'journal');
  const segments = fs.readdirSync(journal).sort();
  assert.ok(segments.length >= 1, `the store ${dir} has at least one journal segment`);
  const newest = segments
    .map((name) => ({ name, mtime: fs.statSync(path.join(journal, name)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name))
    .slice(-1)[0].name;
  fs.appendFileSync(path.join(journal, newest), '{"schema":"maestro-learning.v1","seq":999999,"id":"PL-');
}

// --- the terminal monitor harness (tests/monitor-tui.test.js pattern) --------

class FakeInput extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
    super();
    this.isTTY = true;
    this.isRaw = false;
    this.columns = columns;
    this.rows = rows;
  }
  setRawMode() { return this; }
  resume() { return this; }
  pause() { return this; }
  setEncoding() { return this; }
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
  get text() { return this.chunks.join(''); }
}

// A small screen model: enough ANSI to know what is on the screen.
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
      if (ch === '\n') { this.r = Math.min(this.rows - 1, this.r + 1); this.c = 0; continue; }
      if (ch === '\r') { this.c = 0; continue; }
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
  line(index) { return this.grid[index].join('').replace(/\s+$/, ''); }
  text() { return this.grid.map((_, index) => this.line(index)).join('\n'); }
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
};

// The interactive monitor reading the opt-in learning snapshot of `proj`.
function startTui(proj, { columns = 100, rows = 30 } = {}) {
  const input = new FakeInput({ columns, rows });
  const output = new FakeOutput({ columns, rows });
  const screen = new Screen(columns, rows);
  let fed = 0;
  const stop = startMonitor({
    input,
    output,
    read: () => readSnapshot(proj, { learning: true }),
    interval: 60000,
    mouse: false,
    color: false,
    exitOnSignal: false,
  });
  const sync = () => {
    const text = output.text;
    screen.feed(text.slice(fed));
    fed = text.length;
  };
  sync();
  return {
    input,
    screen,
    stop,
    sync,
    text() {
      sync();
      return screen.text();
    },
  };
}

// --- the loopback web monitor child process --------------------------------

function startWebServer(sb, proj) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [BIN, 'monitor', '-web', '--no-open', '--port', '0'],
      { cwd: proj, env: sb.env(), stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`the web monitor printed no loopback url: ${stderr}`));
    }, 15000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`the web monitor exited early with ${code}: ${stderr}`));
    });
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      stdout += chunk;
      const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(stdout);
      if (!match) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        port: Number(match[1]),
        close: () =>
          new Promise((done) => {
            if (child.exitCode !== null) {
              done();
              return;
            }
            const t = setTimeout(() => {
              child.kill('SIGKILL');
              done();
            }, 3000);
            child.once('exit', () => {
              clearTimeout(t);
              done();
            });
            child.kill();
          }),
      });
    });
  });
}

function httpGet(port, pathname, { method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method, agent: false },
      (res) => {
        const parts = [];
        res.on('data', (chunk) => parts.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(parts).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error(`timed out requesting ${pathname}`)));
    req.end();
  });
}

// --- real mission walk for the owner-proposal fixture -----------------------

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship MAESTRO-SKILL per the approved goal.',
  '## Intent', '- Literal ask: ship MAESTRO-SKILL.',
  '## End result', 'MAESTRO-SKILL ships.',
  '## Problem', 'The mission is not complete.',
  '## What exists now', 'A repository with the mission state.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the maestro CLI per the approved goal.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing; no GUI.',
  '',
  '## Architecture',
  '- One CLI (bin/maestro.js) over lib/ modules; state under .maestro/.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- Gate ordering may need adjustment.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const ACCEPTANCE_TEST_TEXT = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 acceptance: the CLI is alive', () => {",
  '  assert.ok(true);',
  '});',
  '',
].join('\n');

const PHASE_01_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Prove the phase lifecycle end to end.',
  '',
  '## Scope',
  '- src/util.js',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/util.js',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  `- ${NODE_OK}`,
  '',
  '## Atomic tasks',
  '- t1: make the acceptance test pass',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function ensureMission(sb, proj) {
  const projectDir = path.join(proj, '.maestro', 'project');
  const phasesPath = path.join(projectDir, 'phases.json');
  if (fs.existsSync(phasesPath)) {
    const doc = JSON.parse(fs.readFileSync(phasesPath, 'utf8'));
    if (doc.phases && doc.phases['01'] && doc.phases['01'].status === 'in_progress') return;
  }
  if (!fs.existsSync(path.join(projectDir, 'state.json'))) runOk(sb, proj, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(sb, proj, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(sb, proj, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(sb, proj, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(sb, proj, ['plan', 'submit'], 'maestro plan submit');
  runOk(sb, proj, ['questions', 'check'], 'maestro questions check');
  runOk(sb, proj, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(sb, proj, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(proj, 'PHASE-01.md'), PHASE_01_TEXT);
  writeFileIfMissing(path.join(proj, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(sb, proj, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(sb, proj, ['plan', 'approve', '--by', 'owner', '--note', 'walk'], 'maestro plan approve');
  runOk(sb, proj, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(sb, proj, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(sb, proj, ['phase', 'start', '01'], 'maestro phase start 01');
}

function readTask(sb, proj, taskId) {
  return JSON.parse(fs.readFileSync(path.join(proj, '.maestro', 'project', 'phases.json'), 'utf8')).tasks[taskId];
}

// Walk the sandbox project to one real reviewed task.
function prepareReviewedTask(sb, proj, taskId) {
  ensureMission(sb, proj);
  const base = JSON.parse(
    fs.readFileSync(path.join(fx.REPO_ROOT, 'tests', 'fixtures', 'contracts', 'valid.json'), 'utf8'),
  );
  const contractFile = writeJson(proj, `inputs/contract-${taskId}.json`, {
    ...base,
    task_id: taskId,
    verification: [NODE_OK],
  });
  runOk(sb, proj, ['task', 'add', '01', taskId, '--contract', contractFile], `task add ${taskId}`);
  runOk(sb, proj, ['delegate', '--contract', contractFile, '--tier', 'heavy'], `delegate ${taskId}`);
  const reportAbs = path.join(proj, '.maestro', 'evidence', '01', taskId, 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, `# Report ${taskId}\n\nThe implementer report.\n`);
  runOk(sb, proj, ['task', 'returned', taskId, '--report', reportAbs], `task returned ${taskId}`);
  runOk(sb, proj, ['review', 'diff', taskId], `review diff ${taskId}`);
  runOk(sb, proj, ['review', 'verify', taskId], `review verify ${taskId}`);
  const reviewFile = path.join(proj, 'inputs', `review-${taskId}.md`);
  fs.mkdirSync(path.dirname(reviewFile), { recursive: true });
  fs.writeFileSync(reviewFile, `# Independent review of ${taskId}\n\nVerdict: pass\n\nNo critical findings.\n`);
  runOk(
    sb,
    proj,
    ['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', reviewFile],
    `review independent ${taskId}`,
  );
  const task = readTask(sb, proj, taskId);
  return { taskId, contractRevision: task.contract.sha256 };
}

// Record and independently verify one project lesson against the reviewed task.
function seedVerified(sb, proj, task, key, { cause } = {}) {
  const obs = lessons.observation({
    eventId: `evt-${key}`,
    component: 'fsx',
    cause: cause || `The fsx component failed for case ${key}.`,
    correction: `Apply the fix for case ${key} in the fsx component.`,
    prevention: `Guard the fsx component against case ${key}.`,
    summary: `Failure observed in fsx for case ${key}.`,
    contractRevision: task.contractRevision,
    attempt: 1,
    evidence: [lessons.digest(`monitor:obs:${key}`)],
  });
  const obsFile = writeJson(proj, `inputs/observation-${key}.json`, obs);
  const created = learningOk(sb, proj, ['record', '--file', obsFile]).lesson;
  assert.match(created.id, /^PL-/, 'the seeded lesson has a PL- id');
  const proofRel = `evidence/proof-${key}.txt`;
  const proofText = `independent verification proof for ${key}\n`;
  fs.mkdirSync(path.join(proj, 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(proj, proofRel), proofText);
  const proofFile = writeJson(proj, `inputs/proof-${key}.json`, {
    eventId: `verify-${key}`,
    verdict: 'pass',
    taskId: task.taskId,
    contractRevision: task.contractRevision,
    attempt: 1,
    evidence: [{ path: proofRel, sha256: lessons.sha256(proofText) }],
  });
  const verified = learningOk(sb, proj, ['verify', created.id, '--file', proofFile]).lesson;
  assert.strictEqual(verified.status, 'confirmed', 'the seeded lesson is confirmed');
  return created.id;
}

// --- the tests ---------------------------------------------------------------

test('1. the default snapshot stays legacy maestro-monitor.v1 and the opt-in learning projection is empty without creating stores', () => {
  withMonitor('monitor-legacy', (sb) => {
    const proj = sb.project('p1');
    runOk(sb, proj, ['init'], 'maestro init');

    const legacy = readSnapshot(proj);
    assert.strictEqual(legacy.version, 'maestro-monitor.v1', 'the default snapshot keeps its v1 version');
    assert.strictEqual('learning' in legacy, false, 'the legacy snapshot has no learning key');

    const opted = readSnapshot(proj, { learning: true });
    assert.strictEqual(opted.version, 'maestro-monitor.v2', 'the opt-in uses the new maestro-monitor.v2 version');
    assert.ok(opted.learning && typeof opted.learning === 'object', 'the opt-in adds the learning projection');
    const learning = opted.learning;
    assert.strictEqual(learning.version, 'maestro-learning.monitor.v1', 'the learning projection is separately versioned');
    assert.ok(Array.isArray(learning.warnings), 'the projection carries bounded warnings');

    for (const scope of ['project', 'global']) {
      const part = learning[scope];
      assert.ok(part && typeof part === 'object', `${scope} section is present`);
      assert.strictEqual(part.available, true, `${scope}: a missing store is available and empty`);
      for (const key of ['total', 'candidate', 'confirmed', 'approved', 'deprecated', 'rejected']) {
        assert.strictEqual(part.lessons[key], 0, `${scope}.lessons.${key} starts at zero`);
      }
    }
    assert.strictEqual(learning.project.recurring, 0);
    assert.strictEqual(learning.project.exceptions, 0);
    assert.strictEqual(learning.project.architectureSuggestions, 0);
    assert.deepStrictEqual(learning.project.proposals, { pending: 0, deferred: 0 }, 'no proposals are counted');
    assert.deepStrictEqual(learning.project.recent, [], 'no recent lesson ids');
    assert.deepStrictEqual(learning.global.technologies, [], 'no global technologies');

    const mission = learning.mission;
    assert.ok(mission && typeof mission === 'object', 'the current mission section is present');
    assert.strictEqual(mission.available, true);
    for (const key of [
      'retrieved', 'included', 'applicable', 'applied', 'ignored', 'violated',
      'repeatedViolations', 'contradictions',
    ]) {
      assert.strictEqual(mission[key], 0, `mission.${key} starts at zero`);
    }

    assert.strictEqual(fs.existsSync(path.join(proj, '.maestro', 'learning')), false, 'the opt-in read creates no project store');
    assert.strictEqual(fs.existsSync(path.join(sb.home, 'learning')), false, 'the opt-in read creates no global store');

    const cli = sb.run(['monitor', '--json'], { cwd: proj, json: true });
    assert.strictEqual(cli.status, 0, `maestro monitor --json exits 0 (stderr: ${cli.stderr})`);
    assert.strictEqual(cli.json.version, 'maestro-monitor.v1', 'CLI default JSON stays v1');
    assert.strictEqual('learning' in cli.json, false, 'CLI default JSON exposes no learning projection');

    const help = sb.run(['monitor', '--help'], { cwd: proj });
    assert.strictEqual(help.status, 0, `maestro monitor --help exits 0 (stderr: ${help.stderr})`);
    assert.match(help.stdout, /learning/i, 'monitor --help documents the Learning view');
    assert.match(help.stdout, /\b8\b/, 'monitor --help documents the key of the Learning view');
  });
});

test('2. project and global counts are separated and bounded, mission outcomes stay separate, and reads expose no prose or evidence', () => {
  withMonitor('monitor-model', (sb) => {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    const proj = sb.project('model-project');
    runOk(sb, proj, ['init'], 'maestro init');

    const titleCanary = 'MONITOR-TITLE-CANARY-2a9';
    const descriptionCanary = 'MONITOR-DESCRIPTION-CANARY-1f7';
    const statuses = ['confirmed', 'candidate', 'rejected', 'approved', 'deprecated'];
    const projectRecords = [];
    for (let i = 0; i < 30; i += 1) {
      projectRecords.push(
        lessonRecord(i, {
          status: statuses[i % statuses.length],
          title: i === 0 ? `Retry busy file rename EPERM ${titleCanary}` : `Retry busy file rename EPERM lesson ${i}`,
          description:
            i === 0
              ? `Retry a busy file rename EPERM failure in the fsx component. ${descriptionCanary}`
              : `Retry a busy file rename EPERM failure in the fsx component for lesson ${i}.`,
        }),
      );
    }
    const projectIds = appendRecords(store, sb, proj, 'project', projectRecords);
    const globalRecords = [];
    const techs = ['node', 'python', 'dotnet'];
    for (let i = 0; i < 9; i += 1) {
      globalRecords.push(
        lessonRecord(100 + i, {
          status: i < 6 ? 'approved' : 'deprecated',
          technologies: [techs[i % 3]],
          title: `Global guidance for retry rename EPERM lesson ${i}`,
        }),
      );
    }
    appendRecords(store, sb, proj, 'global', globalRecords);

    const evidence = loadModule('lib/core/learning-evidence.js', 'learning-evidence.js');
    const handle = store.open({ scope: 'project', projectRoot: proj, home: sb.home });
    try {
      for (const action of ['retrieved', 'included', 'applied']) {
        const res = evidence.outcome(handle, {
          eventId: `monitor-outcome-${action}`,
          lessonId: projectIds[0],
          action,
        });
        assert.strictEqual(res.accepted, true, `seeding the ${action} outcome is accepted: ${JSON.stringify(res)}`);
      }
    } finally {
      handle.close();
    }

    const projectDir = path.join(proj, '.maestro', 'learning');
    const globalDir = path.join(sb.home, 'learning');
    const before = [fingerprint(projectDir), fingerprint(globalDir)];

    const snap = readSnapshot(proj, { learning: true });
    const learning = snap.learning;
    assert.strictEqual(snap.version, 'maestro-monitor.v2', 'the opt-in snapshot uses the v2 version');
    assert.strictEqual(learning.version, 'maestro-learning.monitor.v1');
    assert.strictEqual(learning.project.available, true);
    assert.strictEqual(learning.project.lessons.total, 30, 'project total counts only project lessons');
    for (const status of statuses) {
      assert.strictEqual(learning.project.lessons[status], 6, `project ${status} count`);
    }
    assert.ok(Array.isArray(learning.project.recent), 'recent ids are a bounded array');
    assert.ok(learning.project.recent.length <= 5, `recent ids stay bounded (got ${learning.project.recent.length})`);
    assert.ok(learning.project.recent.length >= 1, 'recent ids are present');
    for (const entry of learning.project.recent) {
      assert.ok(typeof entry.id === 'string' && /^PL-/.test(entry.id), 'a recent entry carries a safe project id');
      assert.ok(typeof entry.status === 'string' && entry.status.length > 0, 'a recent entry carries its status');
      for (const key of Object.keys(entry)) {
        assert.ok(['id', 'scope', 'status', 'category'].includes(key), `a recent entry carries no prose field (${key})`);
      }
    }
    assert.ok(
      learning.project.recent.some((entry) => entry.id === projectIds[projectIds.length - 1]),
      'the newest lesson id is among the recent entries',
    );

    assert.strictEqual(learning.global.available, true);
    assert.strictEqual(learning.global.lessons.total, 9, 'global total counts only global lessons');
    assert.strictEqual(learning.global.lessons.approved, 6, 'global approved count');
    assert.strictEqual(learning.global.lessons.deprecated, 3, 'global deprecated count');
    assert.ok(Array.isArray(learning.global.technologies) && learning.global.technologies.length >= 3, 'technology distribution is listed');
    for (const [name, count] of [['node', 3], ['python', 3], ['dotnet', 3]]) {
      const entry = learning.global.technologies.find((item) => item.name === name);
      assert.ok(entry, `technology ${name} is counted`);
      assert.strictEqual(entry.count, count, `technology ${name} has ${count} global lessons`);
    }

    assert.strictEqual(snap.learning.mission.available, true);
    assert.ok(learning.mission.retrieved >= 1, 'mission retrieved outcome is counted');
    assert.ok(learning.mission.included >= 1, 'mission included outcome is counted');
    assert.ok(learning.mission.applied >= 1, 'mission applied outcome is counted');
    assert.strictEqual(learning.project.lessons.total, 30, 'mission outcomes never change lesson totals');

    const serialized = JSON.stringify(learning);
    assert.ok(Buffer.byteLength(serialized, 'utf8') <= 8192, `the learning projection stays within 8 KiB (got ${Buffer.byteLength(serialized, 'utf8')})`);
    assert.ok(!serialized.includes(titleCanary), 'lesson title prose is never published');
    assert.ok(!serialized.includes(descriptionCanary), 'lesson description prose is never published');
    assert.ok(!serialized.includes(lessons.digest('monitor:record:0').sha256), 'evidence digests are never published');
    assert.ok(!serialized.includes(proj), 'no absolute project path is published in the learning projection');
    assert.ok(!serialized.includes(path.basename(proj)), 'no project name is published in the learning projection');
    assert.deepStrictEqual(
      [fingerprint(projectDir), fingerprint(globalDir)],
      before,
      'monitor reads never write either store',
    );
  });
});

test('3. a damaged store is an explicit unavailable state without repair, while the other store and another project stay usable', () => {
  withMonitor('monitor-damaged', (sb) => {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    const projA = sb.project('project-a');
    const projB = sb.project('project-b');
    runOk(sb, projA, ['init'], 'maestro init A');
    runOk(sb, projB, ['init'], 'maestro init B');
    appendRecords(store, sb, projA, 'project', [lessonRecord(0)]);
    appendRecords(store, sb, projB, 'project', [lessonRecord(1)]);
    appendRecords(store, sb, projA, 'global', [lessonRecord(2, { status: 'approved' })]);

    const projectADir = path.join(projA, '.maestro', 'learning');
    const projectBDir = path.join(projB, '.maestro', 'learning');
    const globalDir = path.join(sb.home, 'learning');

    corruptStore(projectADir);
    const beforeA = [fingerprint(projectADir), fingerprint(globalDir)];
    const snapA = readSnapshot(projA, { learning: true });
    assert.strictEqual(snapA.version, 'maestro-monitor.v2', 'a damaged store keeps the v2 opt-in snapshot shape');
    assert.strictEqual(snapA.learning.project.available, false, 'a damaged project store reports available:false');
    assert.strictEqual(snapA.learning.global.available, true, 'the undamaged global store stays available');
    assert.strictEqual(snapA.learning.global.lessons.total, 1, 'the undamaged global store still reports its count');
    assert.ok(
      snapA.learning.warnings.some((w) => typeof w === 'string' && /project|store|journal|damaged|corrupt|unreadable|problem/i.test(w)),
      'a warning explains the unavailable project store',
    );
    assert.deepStrictEqual(
      [fingerprint(projectADir), fingerprint(globalDir)],
      beforeA,
      'a monitor read never repairs, rewrites or writes a damaged store',
    );

    // Another project stays usable, and a damaged global store is unavailable
    // without breaking the project store.
    const snapBHealthy = readSnapshot(projB, { learning: true });
    assert.strictEqual(snapBHealthy.learning.project.available, true, 'project B is usable');
    assert.strictEqual(snapBHealthy.learning.project.lessons.total, 1, 'project B counts its own lesson');
    assert.strictEqual(snapBHealthy.learning.global.lessons.total, 1, 'project B sees the global store');

    corruptStore(globalDir);
    const beforeGlobal = [fingerprint(projectBDir), fingerprint(globalDir)];
    const snapB = readSnapshot(projB, { learning: true });
    assert.strictEqual(snapB.learning.project.available, true, 'a damaged global store leaves the project store usable');
    assert.strictEqual(snapB.learning.project.lessons.total, 1);
    assert.strictEqual(snapB.learning.global.available, false, 'a damaged global store reports available:false');
    assert.ok(snapB.learning.warnings.length > 0, 'the global damage is reported as a warning');
    assert.deepStrictEqual(
      [fingerprint(projectBDir), fingerprint(globalDir)],
      beforeGlobal,
      'a damaged global store is never rewritten by the monitor',
    );

    const cli = sb.run(['monitor', '--json'], { cwd: projB, json: true });
    assert.strictEqual(cli.status, 0, `the legacy monitor command stays usable (stderr: ${cli.stderr})`);
    assert.strictEqual(cli.json.version, 'maestro-monitor.v1', 'the legacy JSON stays v1');
  });
});

test('4. the terminal Learning view shows the three headings, refreshes on r, fits a narrow screen and never exposes prose or writes', async () => {
  await withMonitorAsync('monitor-tui-learning', async (sb) => {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    const evidence = loadModule('lib/core/learning-evidence.js', 'learning-evidence.js');
    const proj = sb.project('tui-project');
    runOk(sb, proj, ['init'], 'maestro init');
    const titleCanary = 'TUI-TITLE-CANARY-3b4';
    const descriptionCanary = 'TUI-DESCRIPTION-CANARY-8e2';
    const [lessonId] = appendRecords(store, sb, proj, 'project', [
      lessonRecord(0, {
        status: 'confirmed',
        title: `Retry busy file rename EPERM ${titleCanary}`,
        description: `Retry a busy rename EPERM failure. ${descriptionCanary}`,
      }),
    ]);
    appendRecords(store, sb, proj, 'global', [
      lessonRecord(1, { status: 'approved', title: 'Retry busy file rename EPERM global guidance' }),
    ]);
    const handle = store.open({ scope: 'project', projectRoot: proj, home: sb.home });
    try {
      evidence.outcome(handle, { eventId: 'tui-outcome-applied', lessonId, action: 'applied' });
    } finally {
      handle.close();
    }

    const projectDir = path.join(proj, '.maestro', 'learning');
    const globalDir = path.join(sb.home, 'learning');
    const beforeRead = [fingerprint(projectDir), fingerprint(globalDir)];

    const tui = startTui(proj, { columns: 120, rows: 40 });
    try {
      tui.input.send('8');
      await settle();
      tui.sync();
      const screen = tui.text();
      assert.match(screen, /PROJECT LEARNING/, 'the Learning view shows the PROJECT LEARNING heading');
      assert.match(screen, /GLOBAL LEARNING/, 'the Learning view shows the GLOBAL LEARNING heading');
      assert.match(screen, /CURRENT MISSION/, 'the Learning view shows the CURRENT MISSION heading');
      assert.ok(screen.includes(lessonId), 'a safe recent lesson id is shown');
      assert.ok(!screen.includes(titleCanary), 'lesson title prose never reaches the terminal');
      assert.ok(!screen.includes(descriptionCanary), 'lesson description prose never reaches the terminal');
      assert.deepStrictEqual(
        [fingerprint(projectDir), fingerprint(globalDir)],
        beforeRead,
        'the terminal Learning view is read-only',
      );

      const [secondId] = appendRecords(store, sb, proj, 'project', [
        lessonRecord(2, { status: 'candidate', title: 'Second candidate lesson for TUI refresh' }),
      ]);
      const beforeRefresh = [fingerprint(projectDir), fingerprint(globalDir)];
      tui.input.send('r');
      await settle();
      tui.sync();
      const refreshed = tui.text();
      assert.notStrictEqual(refreshed, screen, 'the Learning view refreshes after a store change');
      assert.ok(refreshed.includes(secondId), 'the newly added lesson id appears after refresh');
      assert.deepStrictEqual(
        [fingerprint(projectDir), fingerprint(globalDir)],
        beforeRefresh,
        'refreshing the terminal view writes nothing',
      );

      tui.input.send('?');
      await settle();
      tui.sync();
      assert.match(tui.text(), /learning/i, 'the Help view names the Learning view');
    } finally {
      tui.stop();
    }

    const narrow = startTui(proj, { columns: 48, rows: 12 });
    try {
      narrow.input.send('8');
      await settle();
      narrow.sync();
      const text = narrow.text();
      assert.match(text, /LEARNING/i, 'the narrow terminal still shows the Learning view');
      for (const line of text.split('\n')) {
        assert.ok(line.length <= 48, `the narrow Learning view line fits 48 columns (${line.length})`);
      }
    } finally {
      narrow.stop();
    }
  });
});

test('5. the web snapshot stays legacy by default; the opt-in Learning view refreshes on either store change and never writes or leaks prose', async () => {
  await withMonitorAsync('monitor-web-learning', async (sb) => {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    const proj = sb.project('web-project');
    runOk(sb, proj, ['init'], 'maestro init');
    const privateCanary = 'WEB-PRIVATE-CANARY-4c8';
    appendRecords(store, sb, proj, 'project', [
      lessonRecord(0, {
        status: 'approved',
        title: `Retry busy file rename EPERM ${privateCanary}`,
        description: `Retry a busy rename EPERM failure. ${privateCanary}`,
      }),
    ]);
    appendRecords(store, sb, proj, 'global', [lessonRecord(1, { status: 'approved' })]);

    const projectDir = path.join(proj, '.maestro', 'learning');
    const globalDir = path.join(sb.home, 'learning');
    const before = [fingerprint(projectDir), fingerprint(globalDir)];
    let server = null;
    try {
      server = await startWebServer(sb, proj);

      const legacy = await httpGet(server.port, '/api/snapshot');
      assert.strictEqual(legacy.status, 200, 'GET /api/snapshot returns 200');
      const legacySnap = JSON.parse(legacy.body);
      assert.strictEqual(legacySnap.version, 'maestro-monitor.v1', 'the default snapshot stays v1');
      assert.strictEqual('learning' in legacySnap, false, 'the default /api/snapshot stays legacy v1');

      const first = await httpGet(server.port, '/api/snapshot?learning=1');
      assert.strictEqual(first.status, 200, 'GET /api/snapshot?learning=1 returns 200');
      assert.match(String(first.headers['content-type']), /application\/json/i, 'the opt-in snapshot is JSON');
      const snap1 = JSON.parse(first.body);
      assert.strictEqual(snap1.version, 'maestro-monitor.v2', 'the opt-in snapshot uses the v2 version');
      assert.strictEqual(snap1.learning.version, 'maestro-learning.monitor.v1', 'the learning projection is versioned');
      assert.strictEqual(snap1.learning.project.lessons.total, 1, 'the project count is published');
      assert.strictEqual(snap1.learning.global.lessons.total, 1, 'the global count is published');
      assert.ok(!first.body.includes(privateCanary), 'lesson prose never reaches the web API');

      const js = await httpGet(server.port, '/app.js');
      assert.strictEqual(js.status, 200, 'GET /app.js returns 200');
      assert.match(js.body, /learning/i, 'the served client script includes the Learning view');
      assert.ok(js.body.includes('learning=1'), 'the interactive client requests the opt-in snapshot');

      const root = await httpGet(server.port, '/');
      assert.strictEqual(root.status, 200, 'GET / returns 200');
      const csp = String(root.headers['content-security-policy'] || '');
      assert.ok(csp.includes("default-src 'none'"), `the strict CSP is preserved (${csp})`);

      assert.deepStrictEqual(
        [fingerprint(projectDir), fingerprint(globalDir)],
        before,
        'web monitor reads never write either store',
      );

      appendRecords(store, sb, proj, 'project', [lessonRecord(2, { status: 'confirmed' })]);
      const second = JSON.parse((await httpGet(server.port, '/api/snapshot?learning=1')).body);
      assert.strictEqual(second.learning.project.lessons.total, 2, 'a project store change refreshes the web snapshot without restart');

      appendRecords(store, sb, proj, 'global', [lessonRecord(3, { status: 'approved' })]);
      const third = JSON.parse((await httpGet(server.port, '/api/snapshot?learning=1')).body);
      assert.strictEqual(third.learning.global.lessons.total, 2, 'a global store change refreshes the web snapshot without restart');

      assert.strictEqual(
        (await httpGet(server.port, '/api/snapshot?learning=1', { method: 'POST' })).status,
        405,
        'the learning snapshot endpoint stays read-only (POST 405)',
      );

      corruptStore(globalDir);
      const beforeDamaged = [fingerprint(projectDir), fingerprint(globalDir)];
      const damaged = await httpGet(server.port, '/api/snapshot?learning=1');
      assert.strictEqual(damaged.status, 200, 'a damaged store still returns a readable snapshot');
      const snapD = JSON.parse(damaged.body);
      assert.strictEqual(snapD.learning.global.available, false, 'the damaged global store is explicitly unavailable');
      assert.strictEqual(snapD.learning.project.available, true, 'the project store stays available');
      assert.strictEqual(snapD.learning.project.lessons.total, 2, 'the project count is still reported');
      assert.deepStrictEqual(
        [fingerprint(projectDir), fingerprint(globalDir)],
        beforeDamaged,
        'a web snapshot read never repairs or writes a damaged store',
      );
    } finally {
      if (server) await server.close();
    }
  });
});

test('6. project-local pending and deferred proposals are counted safely, refresh after an owner decision and stay separate per project', async () => {
  await withMonitorAsync('monitor-proposals', async (sb) => {
    const proj = sb.project('proposal-project');
    const task = prepareReviewedTask(sb, proj, 't1');
    const privateCanary = 'PROPOSAL-PRIVATE-CANARY-6e1';
    const l1 = seedVerified(sb, proj, task, 'p1', {
      cause: `Another process held the target file open. ${privateCanary}`,
    });
    const l2 = seedVerified(sb, proj, task, 'p2', {
      cause: 'The stale lock was never released after the first process exited.',
    });
    const d1 = learningOk(sb, proj, ['promote', l1, '--global']).proposal;
    const d2 = learningOk(sb, proj, ['promote', l2, '--global']).proposal;
    assert.strictEqual(d1.state, 'pending', 'the first promoted proposal is pending');
    assert.strictEqual(d2.state, 'pending', 'the second promoted proposal is pending');
    learningOk(sb, proj, ['defer', d2.id]);

    const projectDir = path.join(proj, '.maestro', 'learning');
    const globalDir = path.join(sb.home, 'learning');
    const beforeRead = [fingerprint(projectDir), fingerprint(globalDir)];
    const snap = readSnapshot(proj, { learning: true }).learning;
    assert.strictEqual(snap.project.proposals.pending, 1, 'one pending proposal is counted');
    assert.strictEqual(snap.project.proposals.deferred, 1, 'one deferred proposal is counted');
    assert.strictEqual(snap.global.lessons.total, 0, 'pending proposals publish no global lesson');
    const serialized = JSON.stringify(snap);
    assert.ok(!serialized.includes(privateCanary), 'proposal and lesson prose are never published');
    assert.ok(!serialized.includes(proj), 'the project path is never published');
    assert.deepStrictEqual(
      [fingerprint(projectDir), fingerprint(globalDir)],
      beforeRead,
      'the proposal read is read-only',
    );

    // A sibling project sees none of this project's proposals or lessons.
    const projB = sb.project('other-project');
    runOk(sb, projB, ['init'], 'maestro init B');
    const other = readSnapshot(projB, { learning: true }).learning;
    assert.strictEqual(other.project.proposals.pending, 0, 'another project counts no pending proposal from this project');
    assert.strictEqual(other.project.proposals.deferred, 0, 'another project counts no deferred proposal from this project');
    assert.strictEqual(other.project.lessons.total, 0, 'another project sees no project lesson from this project');

    const tui = startTui(proj, { columns: 120, rows: 40 });
    let server = null;
    try {
      tui.input.send('8');
      await settle();
      tui.sync();
      const beforeDecision = tui.text();
      assert.match(beforeDecision, /PROJECT LEARNING/, 'the terminal Learning view is open');
      assert.ok(!beforeDecision.includes(privateCanary), 'the terminal view never shows proposal prose');

      server = await startWebServer(sb, proj);
      const webBefore = JSON.parse((await httpGet(server.port, '/api/snapshot?learning=1')).body).learning;
      assert.strictEqual(webBefore.project.proposals.pending, 1, 'the web view counts the pending proposal');
      assert.strictEqual(webBefore.project.proposals.deferred, 1, 'the web view counts the deferred proposal');
      assert.strictEqual(webBefore.global.lessons.total, 0, 'the web view shows no global lesson before approval');

      const approved = learningOk(sb, proj, ['approve', d1.id, '--digest', d1.digest]);
      assert.strictEqual(approved.lesson.scope, 'global', 'the explicit owner approval publishes the global lesson');

      const webAfter = JSON.parse((await httpGet(server.port, '/api/snapshot?learning=1')).body).learning;
      assert.strictEqual(webAfter.project.proposals.pending, 0, 'the pending count drops after the owner decision');
      assert.strictEqual(webAfter.project.proposals.deferred, 1, 'the deferred proposal stays counted');
      assert.strictEqual(webAfter.global.lessons.total, 1, 'the global count rises after the owner decision');
      assert.strictEqual(webAfter.global.lessons.approved, 1, 'the published global lesson is approved');
      assert.ok(!JSON.stringify(webAfter).includes(privateCanary), 'the web view exposes no published lesson prose');

      tui.input.send('r');
      await settle();
      tui.sync();
      const afterDecision = tui.text();
      assert.notStrictEqual(afterDecision, beforeDecision, 'the terminal Learning view refreshes after the owner decision');
      assert.ok(!afterDecision.includes(privateCanary), 'the terminal view exposes no proposal or lesson prose after refresh');
    } finally {
      if (server) await server.close();
      tui.stop();
    }
  });
});
