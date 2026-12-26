'use strict';

// PHASE-03 montests — acceptance tests for `maestro monitor` (feature 0.9.5).
// Written test-first: every test fails today because the FEATURE does not
// exist (no lib/monitor/, no `maestro monitor` command) and passes once the
// monitor lands. The failures are feature failures, never fixture or syntax
// failures: this file builds its own temporary projects and the module
// contract below is the one .maestro/session/briefs/monitor-spec.md fixes.
//
// Contract under test (names and shapes from monitor-spec.md; prose wording,
// colors and styling are NOT pinned):
//
//   CLI        `maestro monitor` in a project (or a nested directory) opens
//              the TUI when stdin and stdout are TTYs and otherwise prints
//              ONE readable text snapshot. `monitor --once` is the plain
//              summary, `monitor --json` is ONE JSON object without ANSI.
//              `monitor --help` describes usage and keys (exit 0).
//              `--interval <ms>` is an integer in 250..10000, `--no-mouse` is
//              accepted. A usage error exits 2. Outside a project the command
//              exits nonzero with a helpful message and creates no file.
//
//   Snapshot   lib/monitor/snapshot.js exports readSnapshot(root)
//              (synchronous). The object carries at least:
//              root (absolute), state (string),
//              plan {path (contains .maestro/project/PLAN.md), status},
//              host (string|null), delegation (string),
//              phases[], tasks[{id,phase,status,objective?}],
//              agents[{id,engine,taskId,status,model?}],
//              activity[{actor,tool,paths?}], files[{path,actor}], warnings[].
//              Untrusted data is sanitized (no ESC/BEL/CSI/OSC/bidi), a
//              credential is masked, a path outside the project is refused,
//              and a corrupt or torn input file yields a partial view plus a
//              warning. The executor token hash is never exposed.
//
//   TUI        lib/monitor/tui.js exports startMonitor({input, output, read,
//              interval, mouse}). The first frame is synchronous, the stable
//              control labels are Overview, Agents, Activity, Files, Plan,
//              Tasks (Help), the number keys switch the views, a mouse click
//              on a visible control switches the view, r refreshes, a resize
//              re-lays out, and quitting restores the terminal (raw mode off,
//              SGR mouse reporting off, cursor shown, alternate screen left)
//              and stops the refresh timer. Ctrl-C (the raw byte 0x03) must
//              restore the same terminal state.
//
// Isolation (tests/fixtures/README.md): temporary projects and a temporary
// MAESTRO_HOME only (helpers.js withHome/runCli) — never the real home, never
// a real agent CLI, no network, and nothing is written into this repository.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runCli, withHome } = require('../helpers.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// --- markers used by the fixtures --------------------------------------------

const MARKERS = {
  objective: 'TASK-OBJECTIVE-MARKER',
  plan: 'PLAN-VIEW-MARKER',
  secret: 'ghp_0123456789abcdefghijklmnopqrstuvwxyz',
  rawMessage: 'RAW-ASSISTANT-MESSAGE-MARKER',
  rawArgument: 'UNSHOWN-TOOL-ARGUMENT-MARKER',
  control: 'CONTROL-MARKER',
  outside: 'OUTSIDE-CONTENT-MARKER',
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-monitor-${label}-`));
  tempDirs.push(dir);
  return dir;
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function sha256File(file) {
  return sha256Text(fs.readFileSync(file));
}

// --- the monitor modules (absent until the feature lands) ---------------------

function monitorModule(file) {
  const abs = path.join(REPO_ROOT, 'lib', 'monitor', file);
  try {
    return require(abs);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes(abs)) {
      const missing = new Error(
        `the maestro monitor feature is not implemented yet: lib/monitor/${file} does not exist`,
      );
      missing.code = 'MONITOR_NOT_IMPLEMENTED';
      throw missing;
    }
    throw err;
  }
}

function monitorModules() {
  const snapshot = monitorModule('snapshot.js');
  const tui = monitorModule('tui.js');
  assert.strictEqual(typeof snapshot.readSnapshot, 'function', 'lib/monitor/snapshot.js exports readSnapshot(root)');
  assert.strictEqual(typeof tui.startMonitor, 'function', 'lib/monitor/tui.js exports startMonitor(options)');
  return { readSnapshot: snapshot.readSnapshot, startMonitor: tui.startMonitor };
}

// --- the CLI ----------------------------------------------------------------

function monitorCli(args, cwd) {
  return withHome((home, env) => runCli(['monitor', ...args], { cwd, env }));
}

// `maestro monitor --json`: one JSON object, no ANSI.
function monitorJson(cwd, args = []) {
  const res = monitorCli(['--json', ...args], cwd);
  assert.strictEqual(res.status, 0, `maestro monitor --json exits 0 (stderr: ${res.stderr})`);
  assert.ok(!res.stdout.includes('\x1b'), 'the --json output carries no ANSI');
  return { snap: JSON.parse(res.stdout), raw: res.stdout };
}

// --- the fixture project -----------------------------------------------------

// One history line of the chain the CLI writes: sha = sha256(JSON of the
// line's other fields, prev_sha included) — the documented history format.
function chainLine(prev, fields) {
  const line = { seq: prev ? prev.seq + 1 : 1, ts: '2026-12-01T00:00:00.000Z', ...fields };
  line.prev_sha = prev ? prev.sha : null;
  line.sha = sha256Text(JSON.stringify({ ...line }));
  return line;
}

// A real MAESTRO project in a temp dir: state.json, a hash-chained
// history.jsonl, phases.json (with the contract sha), the plan, the session
// record, the delegation setting, an active run, audit lines and a run
// directory with Kimi-shaped tool calls.
function buildFixture(options = {}) {
  const root = tempDir('project');
  const write = (rel, content) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
  };
  const writeJson = (rel, obj) => write(rel, `${JSON.stringify(obj, null, 2)}\n`);

  const objective =
    options.objective !== undefined
      ? options.objective
      : `${MARKERS.objective} freeze the monitor acceptance coverage (deploy token ${MARKERS.secret})`;

  // a product file the audit attributes
  write('src/app.js', 'export const app = true;\n');
  const appSha = sha256File(path.join(root, 'src/app.js'));

  // the registered contract of the task
  const contractText = `${JSON.stringify(
    {
      task_id: 'montests',
      objective,
      context: 'A temporary fixture project for the maestro monitor acceptance tests.',
      scope: ['tests/acceptance/monitor.test.js'],
      constraints: [`Never show the credential ${MARKERS.secret} in a displayed string.`],
      assumptions: ['none - the fixture is synthetic and disposable.'],
      verification: ['node --check tests/acceptance/monitor.test.js'],
      expected_output: 'A focused acceptance test file and the phase evidence report.',
      completion_criteria: ['node --test tests/acceptance/monitor.test.js'],
    },
    null,
    2,
  )}\n`;
  const contractRel = '.maestro/evidence/03/montests/contract.json';
  if (options.corruptContract) {
    write(contractRel, '{ this file is not valid json');
  } else {
    write(contractRel, contractText);
  }
  const contractSha = sha256Text(contractText);

  write(
    '.maestro/evidence/03/montests/brief.md',
    `# Task montests\n\n${objective}\n\nVerification: \`node --check tests/acceptance/monitor.test.js\`\n`,
  );

  // the plan and the goal
  write(
    '.maestro/project/PLAN.md',
    `# Plan\n\n${MARKERS.plan} - the monitor acceptance coverage is frozen before the implementation.\n\n## Phases\n- Phase 03: write the monitor acceptance tests.\n`,
  );
  write('.maestro/project/GOAL.md', `# Goal\n\nGive the owner a live view of the MAESTRO mission.\n`);
  write(
    '.maestro/project/phases/PHASE-03.md',
    [
      '# PHASE-03',
      '',
      '## Objective',
      'Freeze the monitor acceptance coverage.',
      '',
      '## Scope',
      '- tests/acceptance/monitor.test.js',
      '',
      '## Out of scope',
      '- everything else',
      '',
      '## Owned files',
      '- tests/acceptance/monitor.test.js',
      '',
      '## Acceptance tests',
      '- tests/router.test.js',
      '',
      '## Verification commands',
      '- node --check tests/acceptance/monitor.test.js',
      '',
      '## Atomic tasks',
      '- montests',
      '',
      '## Evidence',
      '- .maestro/evidence/03/',
      '',
    ].join('\n'),
  );

  // phases.json: the phase, the task and the contract it registered
  const phasesText = `${JSON.stringify(
    {
      phases: {
        '03': {
          status: 'in_progress',
          file: '.maestro/project/phases/PHASE-03.md',
          tests: { 'tests/acceptance/monitor.test.js': sha256File(__filename) },
          evidence: {},
        },
      },
      tasks: {
        montests: {
          phase: '03',
          status: 'in_progress',
          implementer: 'kimi',
          contract: { path: contractRel, sha256: contractSha },
          review: {},
        },
      },
    },
    null,
    2,
  )}\n`;
  write('.maestro/project/phases.json', phasesText);
  const phasesSha = sha256Text(phasesText);

  // the owner's persistent delegation setting (its bytes are hashed by the
  // chained DELEGATION_ENABLED event, exactly like the CLI writes it)
  const delegationText = `${JSON.stringify(
    { delegation: 'cli', set_by: 'owner-terminal', ts: '2026-12-01T00:00:00.000Z' },
    null,
    2,
  )}\n`;
  write('.maestro/project/delegation.json', delegationText);
  const settingSha = sha256Text(delegationText);

  // the history chain: init -> executing, the owner's delegation enable, then
  // the phase write that recorded the phases.json sha256 (what
  // verifyIntegrity checks).
  const lines = [];
  lines.push(chainLine(null, { from: null, to: 'initialized', actor: 'cli', reason: 'maestro init' }));
  lines.push(chainLine(lines[0], { from: 'initialized', to: 'executing', actor: 'cli', reason: 'mission executing' }));
  lines.push(
    chainLine(lines[1], {
      type: 'DELEGATION_ENABLED',
      data: { delegation: 'cli', set_by: 'owner-terminal', ts: '2026-12-01T00:00:00.000Z', setting_sha256: settingSha },
      actor: 'owner-terminal',
    }),
  );
  lines.push(
    chainLine(lines[2], {
      type: 'PHASE_STATUS',
      data: { phase: '03', from: 'tests_defined', to: 'in_progress', reason: 'phase started', phases_sha256: phasesSha },
      actor: 'cli',
    }),
  );
  write('.maestro/project/history.jsonl', `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);

  writeJson('.maestro/project/state.json', {
    state: 'executing',
    plan: 'frozen',
    audit_baseline: { head: null, ts: '2026-12-01T00:00:00.000Z', snapshot_sha256: null },
    history_head: lines[3].sha,
    history_seq: lines[3].seq,
    phases_sha256: phasesSha,
  });

  // the session record and the live run
  writeJson('.maestro/session/current.json', {
    delegation: 'cli',
    hooks: true,
    host: 'kimi',
    session_id: 'fixture-session-0001',
    set_by: 'owner-terminal',
    started_at: '2026-12-01T00:00:00.000Z',
    ts: '2026-12-01T00:00:00.000Z',
    closed: false,
  });
  const tokenSha = sha256Text('fixture-executor-token');
  writeJson('.maestro/session/active-runs.json', [
    {
      token_sha256: tokenSha,
      run_id: '20261201T000000000Z-4242',
      engine: 'codex',
      task_id: 'montests',
      phase: '03',
      started_at: '2026-12-01T00:00:00.000Z',
    },
  ]);

  // the audit trail: one recorded native edit, plus the refused paths
  const auditLines = [
    {
      ts: '2026-12-01T00:00:01.000Z',
      tool: 'Write',
      paths: ['src/app.js'],
      actor: 'subagent:agent-7',
      ok: true,
      sha256: { 'src/app.js': appSha },
    },
  ];
  if (options.escapePaths) {
    auditLines.push(
      {
        ts: '2026-12-01T00:00:02.000Z',
        tool: 'Write',
        paths: ['../../outside/escape.txt'],
        actor: 'subagent:agent-9',
        ok: true,
        sha256: {},
      },
      {
        ts: '2026-12-01T00:00:02.500Z',
        tool: 'Write',
        paths: [path.join(os.tmpdir(), 'outside-secret.txt')],
        actor: 'subagent:agent-9',
        ok: true,
        sha256: {},
      },
    );
  }
  write('.maestro/audit/changes.jsonl', `${auditLines.map((l) => JSON.stringify(l)).join('\n')}\n`);

  // the finished run of the task: a dispatch record and Kimi-shaped events
  writeJson('.maestro/evidence/03/montests/run/dispatch.json', {
    schema: 'maestro-dispatch.v1',
    run_id: '20261201T010101010Z-7777',
    actor: 'cli:kimi:20261201T010101010Z-7777',
    engine: 'kimi',
    model: 'kimi-k2',
    relay_exit: 0,
    signal: null,
    status: 'completed',
    ts: '2026-12-01T01:01:01.000Z',
  });
  const eventLines = [
    { role: 'meta', type: 'system.version', version: '2.10.1' },
    {
      role: 'assistant',
      content: MARKERS.rawMessage,
      tool_calls: [
        {
          type: 'function',
          id: 'call_0001',
          function: {
            name: 'Write',
            arguments: JSON.stringify({ file_path: 'src/never-written.js', content: MARKERS.rawArgument }),
          },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_0001', content: 'written' },
  ];
  if (options.tornEvents) {
    // a truncated last line: half a JSON object
    eventLines.push({ role: 'assistant', content: 'a torn line', tool_calls: [{ type: 'function', function: { name: 'Wri' } }] });
  }
  const eventsText = `${eventLines.map((l) => JSON.stringify(l)).join('\n')}\n`;
  write(
    '.maestro/evidence/03/montests/run/events.jsonl',
    options.tornEvents ? `${eventsText.slice(0, -40)}` : eventsText,
  );

  return { root, tokenSha, contractRel };
}

// Appends one audit line (the refresh test changes the fixture at runtime).
function appendAudit(root, line) {
  fs.appendFileSync(path.join(root, '.maestro', 'audit', 'changes.jsonl'), `${JSON.stringify(line)}\n`);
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

// --- the injected TTY --------------------------------------------------------

class FakeInput extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
    super();
    this.isTTY = true;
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

// A small terminal model: enough of ANSI to know what is ON SCREEN, so the
// mouse test can click the visible coordinates of a control.
class Screen {
  constructor(columns, rows) {
    this.cols = columns;
    this.rows = rows;
    this.grid = Array.from({ length: rows }, () => new Array(columns).fill(' '));
    this.r = 0;
    this.c = 0;
    this.pending = false;
    this.saved = { r: 0, c: 0 };
  }

  resize(columns, rows) {
    const grid = Array.from({ length: rows }, () => new Array(columns).fill(' '));
    for (let r = 0; r < Math.min(rows, this.rows); r++) {
      for (let c = 0; c < Math.min(columns, this.cols); c++) grid[r][c] = this.grid[r][c];
    }
    this.cols = columns;
    this.rows = rows;
    this.grid = grid;
    this.r = Math.min(this.r, rows - 1);
    this.c = Math.min(this.c, columns - 1);
  }

  newline() {
    this.r += 1;
    this.c = 0;
    this.pending = false;
    if (this.r >= this.rows) this.r = this.rows - 1;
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
        this.newline();
        continue;
      }
      if (ch === '\r') {
        this.c = 0;
        this.pending = false;
        continue;
      }
      if (ch === '\b') {
        this.c = Math.max(0, this.c - 1);
        continue;
      }
      if (ch === '\t') {
        this.c = Math.min(this.cols - 1, (Math.floor(this.c / 8) + 1) * 8);
        continue;
      }
      if (ch < ' ' || ch === '\x7f') continue;
      if (this.pending) this.newline();
      if (this.r < 0 || this.r >= this.rows || this.c < 0 || this.c >= this.cols) continue;
      this.grid[this.r][this.c] = ch;
      if (this.c >= this.cols - 1) this.pending = true;
      else this.c += 1;
    }
  }

  apply(seq) {
    if (seq.kind === 'osc' || seq.kind === 'charset') return;
    if (seq.kind === 'esc') {
      if (seq.params === '7') this.saved = { r: this.r, c: this.c };
      else if (seq.params === '8') {
        this.r = this.saved.r;
        this.c = this.saved.c;
      }
      return;
    }
    const body = seq.params.startsWith('?') ? seq.params.slice(1) : seq.params;
    const nums = body.split(';').map((v) => (v === '' ? 0 : Number.parseInt(v, 10) || 0));
    const n = (i, dflt) => (Number.isNaN(nums[i]) ? dflt : nums[i]);
    const clampRow = (v) => Math.max(0, Math.min(this.rows - 1, v));
    const clampCol = (v) => Math.max(0, Math.min(this.cols - 1, v));
    switch (seq.final) {
      case 'H':
      case 'f':
        this.r = clampRow(n(0, 1) - 1);
        this.c = clampCol(n(1, 1) - 1);
        this.pending = false;
        break;
      case 'A':
        this.r = clampRow(this.r - Math.max(1, n(0, 1)));
        break;
      case 'B':
        this.r = clampRow(this.r + Math.max(1, n(0, 1)));
        break;
      case 'C':
        this.c = clampCol(this.c + Math.max(1, n(0, 1)));
        break;
      case 'D':
        this.c = clampCol(this.c - Math.max(1, n(0, 1)));
        break;
      case 'G':
        this.c = clampCol(n(0, 1) - 1);
        break;
      case 'd':
        this.r = clampRow(n(0, 1) - 1);
        break;
      case 'J':
        this.eraseDisplay(nums[0] || 0);
        break;
      case 'K':
        this.eraseLine(nums[0] || 0);
        break;
      case 's':
        this.saved = { r: this.r, c: this.c };
        break;
      case 'u':
        this.r = this.saved.r;
        this.c = this.saved.c;
        break;
      default:
        break; // SGR, private modes, unknown sequences
    }
  }

  eraseDisplay(mode) {
    if (mode === 2) {
      this.grid = Array.from({ length: this.rows }, () => new Array(this.cols).fill(' '));
      return;
    }
    if (mode === 0) {
      for (let c = this.c; c < this.cols; c++) this.grid[this.r][c] = ' ';
      for (let r = this.r + 1; r < this.rows; r++) this.grid[r] = new Array(this.cols).fill(' ');
      return;
    }
    for (let r = 0; r < this.r; r++) this.grid[r] = new Array(this.cols).fill(' ');
    for (let c = 0; c <= this.c; c++) this.grid[this.r][c] = ' ';
  }

  eraseLine(mode) {
    if (mode === 2) {
      this.grid[this.r] = new Array(this.cols).fill(' ');
      return;
    }
    if (mode === 0) {
      for (let c = this.c; c < this.cols; c++) this.grid[this.r][c] = ' ';
      return;
    }
    for (let c = 0; c <= this.c; c++) this.grid[this.r][c] = ' ';
  }

  line(index) {
    return this.grid[index].join('').replace(/\s+$/, '');
  }

  text() {
    return this.grid.map((_, index) => this.line(index)).join('\n');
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
    while (j < text.length && text[j] !== '\x07' && !(text[j] === '\x1b' && text[j + 1] === '\\')) j += 1;
    return { next: text[j] === '\x07' ? j + 1 : j + 2, kind: 'osc', params: '', final: '' };
  }
  if (next === '(' || next === ')' || next === '*' || next === '+') {
    return { next: start + 3, kind: 'charset', params: '', final: '' };
  }
  return { next: start + 2, kind: 'esc', params: next || '', final: '' };
}

const NAV_LABELS = ['Overview', 'Agents', 'Activity', 'Files', 'Plan', 'Tasks', 'Help'];

// The screen coordinates of a visible control (the row that holds the most
// navigation labels wins, so a word repeated in the body does not win).
function navHit(screen, label) {
  let best = null;
  for (let r = 0; r < screen.grid.length; r++) {
    const line = screen.line(r);
    const idx = line.indexOf(label);
    if (idx < 0) continue;
    const count = NAV_LABELS.filter((name) => line.includes(name)).length;
    if (!best || count > best.count) best = { row: r + 1, col: idx + 1, count };
  }
  return best;
}

// Starts the TUI on injected streams and mirrors the output into a screen.
function startTui(fixture, options = {}) {
  const { readSnapshot, startMonitor } = monitorModules();
  const columns = options.columns || 100;
  const rows = options.rows || 30;
  const input = new FakeInput({ columns, rows });
  const output = new FakeOutput({ columns, rows });
  let screen = new Screen(columns, rows);
  let fed = 0;
  const stop = startMonitor({
    input,
    output,
    read: () => readSnapshot(fixture.root),
    interval: options.interval === undefined ? 5000 : options.interval,
    mouse: options.mouse === undefined ? true : options.mouse,
  });
  const sync = () => {
    const text = output.text;
    screen.feed(text.slice(fed));
    fed = text.length;
  };
  const resize = (cols, rws) => {
    const before = output.text.length;
    output.resize(cols, rws);
    const after = output.text.length;
    screen = new Screen(cols, rws);
    screen.feed(output.text.slice(before, after));
    fed = after;
  };
  sync();
  return { input, output, stop, sync, resize, screen: () => screen };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every path the snapshot exposes as data (never the warning texts).
function exposedPaths(snap) {
  const out = [];
  if (Array.isArray(snap.files)) {
    for (const file of snap.files) if (file && typeof file.path === 'string') out.push(file.path);
  }
  if (Array.isArray(snap.activity)) {
    for (const event of snap.activity) {
      if (!event || !Array.isArray(event.paths)) continue;
      for (const p of event.paths) if (typeof p === 'string') out.push(p);
    }
  }
  return out;
}

// Every string of the snapshot, for the control-character check.
function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out);
  return out;
}

// The terminal state the monitor left behind: the LAST cursor sequence and
// the LAST alternate-screen sequence it wrote (the last one wins, so a
// teardown that restores the terminal is not cancelled by an earlier setup
// sequence).
function terminalState(text) {
  const lastOf = (patterns) => {
    let best = null;
    let at = -1;
    for (const pattern of patterns) {
      const index = text.lastIndexOf(pattern);
      if (index > at) {
        at = index;
        best = pattern;
      }
    }
    return best;
  };
  return {
    cursor: lastOf(['\x1b[?25h', '\x1b[?25l']),
    alternateScreen: lastOf(['\x1b[?1049h', '\x1b[?1049l', '\x1b[?47h', '\x1b[?47l']),
  };
}

// --- the CLI surface ---------------------------------------------------------

test('maestro monitor --json prints one JSON object with the documented schema', () => {
  const fx = buildFixture();
  const { snap, raw } = monitorJson(fx.root);

  assert.ok(snap && typeof snap === 'object' && !Array.isArray(snap), 'one JSON object');
  assert.ok(
    !path.isAbsolute(String(snap.root)) && path.resolve(fx.root, String(snap.root)) === path.resolve(fx.root),
    `root is relative to the project root (${snap.root})`,
  );
  assert.strictEqual(typeof snap.state, 'string');
  assert.ok(snap.plan && typeof snap.plan === 'object', 'plan is an object');
  const planPath = String(snap.plan.path).split(path.sep).join('/');
  assert.ok(planPath.includes('.maestro/project/PLAN.md'), `plan.path names the plan (${snap.plan.path})`);
  assert.strictEqual(typeof snap.plan.status, 'string');
  assert.ok(typeof snap.host === 'string' || snap.host === null, 'host is a string or null');
  assert.strictEqual(typeof snap.delegation, 'string');
  for (const key of ['phases', 'tasks', 'agents', 'activity', 'files', 'warnings']) {
    assert.ok(Array.isArray(snap[key]), `${key} is an array`);
  }
  assert.ok(raw.trim().startsWith('{'), 'the output is a JSON object');
});

test('the snapshot reports the mission state, the phase, the task contract and the active run', () => {
  const fx = buildFixture();
  const { snap, raw } = monitorJson(fx.root);

  assert.strictEqual(snap.state, 'executing');
  assert.match(String(snap.delegation), /cli/i);
  assert.ok(JSON.stringify(snap.phases).includes('03'), 'the phase is listed');
  assert.ok(JSON.stringify(snap.phases).includes('in_progress'), 'the phase status is listed');

  const task = snap.tasks.find((t) => t && t.id === 'montests');
  assert.ok(task, 'the task is listed');
  assert.strictEqual(task.phase, '03');
  assert.strictEqual(task.status, 'in_progress');
  assert.ok(String(task.objective).includes(MARKERS.objective), `the contract objective is shown (${task.objective})`);

  const agent = snap.agents.find((a) => a && a.engine === 'codex' && a.taskId === 'montests');
  assert.ok(agent, 'the active run is listed as an agent');
  assert.strictEqual(typeof agent.id, 'string');
  assert.strictEqual(typeof agent.status, 'string');
  assert.ok(!raw.includes(fx.tokenSha), 'the executor token hash is never exposed');
});

test('a recorded native edit is attributed to its actor', () => {
  const fx = buildFixture();
  const { snap } = monitorJson(fx.root);

  const file = snap.files.find((f) => f && f.path === 'src/app.js');
  assert.ok(file, 'the recorded file is listed');
  assert.strictEqual(file.actor, 'subagent:agent-7');

  const event = snap.activity.find((a) => a && a.actor === 'subagent:agent-7');
  assert.ok(event, 'the audit event is listed as activity');
  assert.match(String(event.tool), /write/i);
  assert.ok(event.paths.includes('src/app.js'), 'the recorded path is shown');
});

test('a Kimi tool call is shown as a safe label, never as raw arguments', () => {
  const fx = buildFixture();
  const { snap, raw } = monitorJson(fx.root);

  assert.ok(!raw.includes(MARKERS.rawMessage), 'a raw assistant message is never displayed');
  assert.ok(!raw.includes(MARKERS.rawArgument), 'a raw tool argument is never displayed');

  const entry = snap.activity.find((a) => a && Array.isArray(a.paths) && a.paths.includes('src/never-written.js'));
  assert.ok(entry, 'the intended file of the tool call is listed as activity');
  assert.match(String(entry.tool), /write/i);
});

test('an intended file that was never recorded is not presented as a recorded file', () => {
  const fx = buildFixture();
  const { snap } = monitorJson(fx.root);

  const file = snap.files.find((f) => f && f.path === 'src/never-written.js');
  assert.strictEqual(file, undefined, 'only recorded edits are listed as files');
});

test('a credential in the directive is masked, not dropped', () => {
  const fx = buildFixture();
  const { raw } = monitorJson(fx.root);

  assert.ok(raw.includes(MARKERS.objective), 'the directive itself is displayed');
  assert.ok(!raw.includes(MARKERS.secret), 'the credential is never displayed');
});

test('control sequences in the data are sanitized', () => {
  const fx = buildFixture({
    objective: `${MARKERS.control} \x1b[31mred\x1b[0m \x07 \x1b]0;title\x07 \u202ereversed\u202c`,
  });
  const { snap } = monitorJson(fx.root);

  const dirty = collectStrings(snap).filter((text) => /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u009b\u202a-\u202e\u2066-\u2069]/.test(text));
  assert.deepStrictEqual(dirty, [], 'no untrusted control character reaches the snapshot');
  assert.ok(collectStrings(snap).some((text) => text.includes(MARKERS.control)), 'the data itself is still shown');
});

test('a corrupt input file yields a partial view and a warning', () => {
  const fx = buildFixture({ corruptContract: true });
  const { snap } = monitorJson(fx.root);

  assert.ok(snap.tasks.some((t) => t && t.id === 'montests'), 'the task is still listed');
  assert.ok(snap.warnings.length > 0, 'the corrupt file is reported as a warning');
  assert.ok(snap.warnings.every((w) => typeof w === 'string' && w.length > 0), 'every warning is a text');
});

test('a torn JSONL line yields a partial view and a warning', () => {
  const fx = buildFixture({ tornEvents: true });
  const { snap } = monitorJson(fx.root);

  assert.ok(snap.warnings.length > 0, 'the torn line is reported as a warning');
  const entry = snap.activity.find((a) => a && Array.isArray(a.paths) && a.paths.includes('src/never-written.js'));
  assert.ok(entry, 'the complete lines are still shown');
});

test('a path outside the project is refused', () => {
  const fx = buildFixture({ escapePaths: true });
  const { snap } = monitorJson(fx.root);

  const paths = exposedPaths(snap);
  for (const p of paths) {
    assert.ok(!path.isAbsolute(p), `no absolute path is exposed (${p})`);
    assert.ok(!p.split(/[\\/]/).includes('..'), `no traversal path is exposed (${p})`);
  }
  assert.ok(!paths.includes('../../outside/escape.txt'), 'the traversal path is not exposed');
  assert.ok(snap.warnings.length > 0, 'the refused path is reported');
});

test('a symlink pointing outside the project is never read', (t) => {
  const fx = buildFixture();
  const outside = tempDir('outside');
  fs.writeFileSync(path.join(outside, 'secret.txt'), `${MARKERS.outside}\n`);
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(fx.root, 'src', 'linked.js'), 'file');
  } catch (err) {
    t.skip(`this platform does not allow creating symlinks (${err.code || err.message})`);
    return;
  }
  appendAudit(fx.root, {
    ts: '2026-12-01T00:00:03.000Z',
    tool: 'Write',
    paths: ['src/linked.js'],
    actor: 'subagent:agent-9',
    ok: true,
    sha256: {},
  });

  const { raw } = monitorJson(fx.root);
  assert.ok(!raw.includes(MARKERS.outside), 'the content of a file outside the project is never displayed');
});

test('the monitor resolves the project root from a nested directory', () => {
  const fx = buildFixture();
  const nested = path.join(fx.root, 'src', 'deep', 'nested');
  fs.mkdirSync(nested, { recursive: true });

  const { snap } = monitorJson(nested);
  assert.ok(
    !path.isAbsolute(String(snap.root)) && path.resolve(fx.root, String(snap.root)) === path.resolve(fx.root),
    `the root is relative and denotes the project root (${snap.root})`,
  );
});

test('maestro monitor --once prints a plain summary', () => {
  const fx = buildFixture();
  const res = monitorCli(['--once'], fx.root);

  assert.strictEqual(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
  assert.ok(res.stdout.trim() !== '', 'the summary is not empty');
  assert.match(res.stdout, /executing/i, 'the summary names the mission state');
});

test('maestro monitor without a terminal prints a readable snapshot', () => {
  const fx = buildFixture();
  const res = monitorCli([], fx.root);

  assert.strictEqual(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
  assert.ok(res.stdout.trim() !== '', 'the snapshot is not empty');
  assert.match(res.stdout, /executing/i, 'the snapshot names the mission state');
});

test('maestro monitor --help describes the usage, the keys and the sources', () => {
  const fx = buildFixture();
  const res = monitorCli(['--help'], fx.root);

  assert.strictEqual(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
  assert.match(res.stdout, /monitor/i);
  assert.match(res.stdout, /--json|--once|--interval/i, 'the help names the flags');
  assert.match(res.stdout, /quit|refresh/i, 'the help names the keys');
});

test('maestro monitor --no-mouse is accepted', () => {
  const fx = buildFixture();
  const res = monitorCli(['--no-mouse', '--once'], fx.root);

  assert.strictEqual(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
  assert.ok(res.stdout.trim() !== '', 'the summary is not empty');
});

test('an invalid monitor argument is a usage error (exit 2)', () => {
  const fx = buildFixture();
  const cases = [
    { args: ['--interval', '100'], named: /interval|100/ },
    { args: ['--interval', '20000'], named: /interval|20000/ },
    { args: ['--interval', 'abc'], named: /interval|abc/ },
    { args: ['--bogus'], named: /bogus/ },
  ];
  for (const { args, named } of cases) {
    const res = monitorCli(args, fx.root);
    assert.strictEqual(res.status, 2, `usage error for "monitor ${args.join(' ')}" (stderr: ${res.stderr})`);
    assert.ok(
      !/unknown command/i.test(res.stderr),
      `the monitor command exists and refused the argument (stderr: ${res.stderr})`,
    );
    assert.match(res.stderr, named, `the message names the offending argument (stderr: ${res.stderr})`);
  }
});

test('maestro monitor outside a project fails and creates no file', () => {
  const dir = tempDir('noproject');
  const res = monitorCli(['--once'], dir);

  assert.notStrictEqual(res.status, 0, `a project is required (stdout: ${res.stdout}, stderr: ${res.stderr})`);
  assert.match(`${res.stdout}${res.stderr}`, /project|init/i, 'the message says what is missing');
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'no file was created');
});

test('the monitor command writes nothing into the project', () => {
  const fx = buildFixture();
  const before = manifest(fx.root);

  const json = monitorCli(['--json'], fx.root);
  assert.strictEqual(json.status, 0, `the monitor runs (stderr: ${json.stderr})`);
  const once = monitorCli(['--once'], fx.root);
  assert.strictEqual(once.status, 0, `the monitor runs (stderr: ${once.stderr})`);

  const after = manifest(fx.root);
  assert.deepStrictEqual(manifestDiff(before, after), [], 'the project tree is unchanged');
});

// --- the TUI -----------------------------------------------------------------

test('the TUI draws its first frame synchronously with the control labels', () => {
  const fx = buildFixture();
  const tui = startTui(fx);

  assert.ok(tui.output.chunks.length > 0, 'the first frame is written before startMonitor returns');
  const screen = tui.screen().text();
  for (const label of ['Overview', 'Agents', 'Activity', 'Files', 'Plan', 'Tasks']) {
    assert.ok(screen.includes(label), `the ${label} control is on screen`);
  }
  assert.ok(tui.output.text.includes('\x1b[?1000h'), 'SGR mouse tracking is enabled');
  assert.ok(tui.output.text.includes('\x1b[?1006h'), 'the SGR mouse encoding is enabled');
  assert.ok(tui.input.rawModeCalls.includes(true), 'raw mode is enabled');

  tui.stop();
});

test('the TUI can start without mouse reporting', () => {
  const fx = buildFixture();
  const tui = startTui(fx, { mouse: false });

  assert.ok(!tui.output.text.includes('\x1b[?1000h'), 'no mouse tracking is enabled');
  assert.ok(!tui.output.text.includes('\x1b[?1006h'), 'no SGR mouse encoding is enabled');

  tui.stop();
});

test('a number key switches the view to the task objective', async () => {
  const fx = buildFixture();
  const tui = startTui(fx);
  const before = tui.screen().text();

  tui.input.send('6');
  await settle();
  tui.sync();

  const after = tui.screen().text();
  assert.notStrictEqual(after, before, 'the view changed');
  assert.ok(after.includes(MARKERS.objective), 'the tasks view shows the task objective');

  tui.stop();
});

test('Tab cycles the views', async () => {
  const fx = buildFixture();
  const tui = startTui(fx);
  const before = tui.screen().text();

  tui.input.send('\t');
  await settle();
  tui.sync();

  assert.notStrictEqual(tui.screen().text(), before, 'the view changed');
  tui.stop();
});

test('? opens the help', async () => {
  const fx = buildFixture();
  const tui = startTui(fx);
  const before = tui.screen().text();

  tui.input.send('?');
  await settle();
  tui.sync();

  const after = tui.screen().text();
  assert.notStrictEqual(after, before, 'the view changed');
  assert.match(after, /help/i, 'the help is on screen');

  tui.stop();
});

test('a mouse click on the visible Plan control switches to the plan view', async () => {
  const fx = buildFixture();
  const tui = startTui(fx);
  const before = tui.screen().text();

  const hit = navHit(tui.screen(), 'Plan');
  assert.ok(hit, 'the Plan control is visible');
  tui.input.send(`\x1b[<0;${hit.col};${hit.row}`);
  tui.input.send(`\x1b[<0;${hit.col};${hit.row}M`);
  await settle();
  tui.sync();

  const after = tui.screen().text();
  assert.notStrictEqual(after, before, 'the click changed the view');
  assert.ok(after.includes(MARKERS.plan), 'the plan view shows the plan text');

  tui.stop();
});

test('r refreshes the changed fixture', async () => {
  const fx = buildFixture();
  const tui = startTui(fx);

  tui.input.send('4');
  await settle();
  tui.sync();
  assert.ok(tui.screen().text().includes('app.js'), 'the files view lists the recorded file');

  appendAudit(fx.root, {
    ts: '2026-12-01T00:00:04.000Z',
    tool: 'Edit',
    paths: ['src/second.js'],
    actor: 'subagent:agent-8',
    ok: true,
    sha256: {},
  });

  tui.input.send('r');
  await settle();
  tui.sync();
  assert.ok(tui.screen().text().includes('second.js'), 'the refreshed view shows the new file');

  tui.stop();
});

test('a resize re-lays out and the hit boxes follow the new layout', async () => {
  const fx = buildFixture();
  const tui = startTui(fx);
  const before = tui.screen().text();

  tui.resize(80, 24);
  await settle();
  tui.sync();

  assert.notStrictEqual(tui.screen().text(), before, 'the monitor redraws for the new size');

  const hit = navHit(tui.screen(), 'Tasks');
  assert.ok(hit, 'the Tasks control is visible after the resize');
  tui.input.send(`\x1b[<0;${hit.col};${hit.row}M`);
  await settle();
  tui.sync();
  assert.ok(tui.screen().text().includes(MARKERS.objective), 'the click at the new coordinates opened the tasks view');

  tui.stop();
});

test('q quits: the terminal is restored and the refresh timer stops', async () => {
  const fx = buildFixture();
  const tui = startTui(fx, { interval: 250 });

  tui.input.send('q');
  await settle();
  tui.sync();

  assert.ok(tui.output.text.includes('\x1b[?1000l'), 'mouse reporting is disabled');
  assert.ok(tui.output.text.includes('\x1b[?1006l'), 'the SGR mouse encoding is disabled');
  assert.strictEqual(tui.input.rawMode, false, 'raw mode is restored');

  const chunks = tui.output.chunks.length;
  await sleep(800);
  assert.strictEqual(tui.output.chunks.length, chunks, 'the refresh timer is stopped');

  assert.doesNotThrow(() => tui.stop(), 'the stop function is idempotent');
  assert.doesNotThrow(() => tui.stop(), 'the stop function is idempotent');
});

test('Ctrl-C stops the monitor and restores the terminal', async () => {
  const fx = buildFixture();
  const tui = startTui(fx, { interval: 250 });

  try {
    // In raw mode the terminal delivers Ctrl-C as the byte 0x03 and the OS
    // never turns it into a signal, so the monitor itself must handle the
    // byte. Registering a SIGINT handler is not a substitute: the assertions
    // below run BEFORE any manual stop() and prove the teardown came from
    // the byte.
    tui.input.send('\x03');
    await settle();
    tui.sync();

    assert.strictEqual(tui.input.rawMode, false, 'raw mode is restored by Ctrl-C');
    assert.ok(tui.output.text.includes('\x1b[?1000l'), 'mouse reporting is disabled by Ctrl-C');
    assert.ok(tui.output.text.includes('\x1b[?1006l'), 'the SGR mouse encoding is disabled by Ctrl-C');

    const state = terminalState(tui.output.text);
    assert.strictEqual(
      state.cursor,
      '\x1b[?25h',
      `the cursor is shown again after Ctrl-C (last cursor sequence: ${state.cursor})`,
    );
    assert.ok(
      state.alternateScreen === '\x1b[?1049l' || state.alternateScreen === '\x1b[?47l',
      `the alternate screen is left after Ctrl-C (last alternate-screen sequence: ${state.alternateScreen})`,
    );

    const chunks = tui.output.chunks.length;
    await sleep(800);
    assert.strictEqual(tui.output.chunks.length, chunks, 'the refresh timer is stopped by Ctrl-C');
  } finally {
    // Manual cleanup only: every assertion above already ran.
    try {
      tui.stop();
    } catch {
      // The teardown assertions are the contract; a cleanup error must not
      // hide them.
    }
  }
});

test('the TUI writes nothing into the project', async () => {
  const fx = buildFixture();
  const before = manifest(fx.root);
  const tui = startTui(fx);

  tui.input.send('2');
  await settle();
  tui.sync();
  tui.input.send('r');
  await settle();
  tui.sync();
  tui.input.send('\x1b[<0;10;5M');
  await settle();
  tui.sync();
  tui.stop();

  const after = manifest(fx.root);
  assert.deepStrictEqual(manifestDiff(before, after), [], 'the project tree is unchanged');
});

// The fixture builder and the terminal model are exported so a later phase
// (or a scratch check) can reuse them without copying the fixture shape.
module.exports = { buildFixture, Screen, navHit };
