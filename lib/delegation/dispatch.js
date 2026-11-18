'use strict';

// P7 — CLI delegation tier (master mission §6.6; pattern of the vendored
// delegates' dispatch.mjs). Engine = --cli or default_cli from
// <MAESTRO_HOME>/config.json, limited to the five vendored engines of MATRIX.
// The relay <relayRoot>/skills/<key>-delegate/scripts/relay.mjs (relayRoot =
// MAESTRO_RELAY_ROOT or this package's delegates/) is spawned as a direct Node
// child with NO shell:
//   process.execPath relay --brief <brief> --cd <root> --out-dir <run>
//                    [--timeout <t>] [--read-only]
// Evidence in <task evidence dir>/run/: stdout.txt (the relay's complete
// stdout), stderr.txt (the relay writes the implementer's; when it leaves none
// the relay process's stderr is kept), result.json (the relay's), and
// dispatch.json (run id, engine, argv, git HEAD before/after, exit code,
// accepted limitation). Any status other than completed, or a missing
// result.json (INTERRUPTED), exits 1 and prints status, exit code, the last
// <=10 stderr lines and the run path. Success moves the task to returned and
// appends an audit line actor cli:<key>:<run-id> whose paths are the files
// new, modified or deleted between a content snapshot (path -> sha256 of the
// tracked and untracked files, without .maestro/ and .git/) taken just before
// the relay spawn and one taken just after it. The relay's touchedFiles
// (raw `git status` lines) is kept in result.json as a review aid only.
// Executor identity: each run gets a random token (128 bits, hex). It is added
// to .maestro/session/active-runs.json before the spawn, handed to the relay
// child only through its environment (MAESTRO_EXECUTOR_TOKEN), and removed in
// a finally block whatever the relay outcome. It is never printed nor written
// to the brief or the run evidence.

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const wizard = require('../cli/wizard.js');
const audit = require('../core/audit.js');
const evidence = require('../core/evidence.js');
const { writeJson } = require('../core/fsx.js');
const { gateError } = require('../core/history.js');
const phases = require('../core/phases.js');
const { MATRIX, assertSupported } = require('./capabilities.js');

const MAX_LINES = 20;
const TAIL_LINES = 10;

function relayRoot() {
  return process.env.MAESTRO_RELAY_ROOT
    ? path.resolve(process.env.MAESTRO_RELAY_ROOT)
    : path.join(__dirname, '..', '..', 'delegates');
}

const relayPath = (key) => path.join(relayRoot(), 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');

// Checks that need no file writes: engine, read-only class, relay presence.
// Returns {key, relay, readOnlyArgs, limitation}.
function prepare({ cli, mode, acceptLimitation }) {
  let key = cli;
  if (key === undefined) {
    const cfg = wizard.readConfig();
    key = cfg && cfg.default_cli;
    if (!key || key === wizard.NONE) {
      const err = new Error(`maestro delegate: no default CLI configured; pass --cli <key> or run "${wizard.HEADLESS_COMMAND}"`);
      err.code = 'USAGE';
      throw err;
    }
  }
  assertSupported(key);
  const cell = MATRIX[key];
  let readOnlyArgs = [];
  let limitation = null;
  if (mode === 'read-only') {
    if (cell.readOnly === 'none') {
      if (!acceptLimitation) {
        throw gateError(
          'READ_ONLY_UNSUPPORTED',
          `engine ${key} has no CLI-enforced read-only mode (class none); pass --accept-limitation to run it without one`,
        );
      }
      limitation = `engine ${key} has read-only class none; dispatched without a read-only flag (--accept-limitation)`;
    } else {
      readOnlyArgs = [cell.readOnlyFlag];
    }
  }
  const relay = relayPath(key);
  if (!fs.existsSync(relay)) throw new Error(`relay for engine ${key} not found at ${relay}`);
  return { key, relay, readOnlyArgs, limitation };
}

function gitHead(root) {
  const res = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, encoding: 'utf8', shell: false });
  return res.status === 0 ? res.stdout.trim() : null;
}

const skipped = (rel) => /^(\.maestro|\.git)(\/|$)/.test(rel);

// Project-relative paths (forward slashes) of the tracked and untracked
// files; a directory walk when the root is not a git work tree.
function listFiles(root) {
  const res = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!res.error && res.status === 0) return res.stdout.split('\0').filter((rel) => rel !== '');
  const out = [];
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (skipped(child)) continue;
      if (ent.isDirectory()) walk(child);
      else if (ent.isFile()) out.push(child);
    }
  };
  walk('');
  return out;
}

// Content snapshot of the working tree: Map path -> sha256, without .maestro/
// and .git/. A listed path that cannot be read (deleted tracked file,
// submodule directory) is left out.
function snapshot(root) {
  const snap = new Map();
  for (const rel of listFiles(root)) {
    if (skipped(rel) || snap.has(rel)) continue;
    try {
      snap.set(rel, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex'));
    } catch {
      // unreadable: absent from the snapshot
    }
  }
  return snap;
}

// Paths new, modified or deleted between two snapshots, sorted.
function changedPaths(before, after) {
  const changed = new Set();
  for (const [rel, sha] of after) if (before.get(rel) !== sha) changed.add(rel);
  for (const rel of before.keys()) if (!after.has(rel)) changed.add(rel);
  return [...changed].sort();
}

function runId() {
  return `${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`;
}

function readResult(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function lastLines(text, n) {
  return String(text).split(/\r?\n/).filter((l) => l.trim() !== '').slice(-n);
}

// Spawns the relay for the task and reports. Returns the exit code (0 or 1).
function dispatch(root, task, { brief, plan, timeout }) {
  const taskDir = evidence.taskDir(root, task.phase, task.id);
  const run = path.join(taskDir, 'run');
  const id = runId();
  const actor = `cli:${plan.key}:${id}`;
  // A previous run's evidence is kept, never overwritten or mixed in.
  if (fs.existsSync(run)) fs.renameSync(run, path.join(taskDir, `run-${id}-previous`));
  fs.mkdirSync(run, { recursive: true });

  const args = [plan.relay, '--brief', brief, '--cd', root, '--out-dir', run];
  if (timeout !== undefined) args.push('--timeout', timeout);
  args.push(...plan.readOnlyArgs);

  const headBefore = gitHead(root);
  const stdoutFile = path.join(run, 'stdout.txt');
  const outFd = fs.openSync(stdoutFile, 'w');
  const token = crypto.randomBytes(16).toString('hex');
  const before = snapshot(root);
  let res;
  let touched;
  try {
    audit.addActiveRun(root, {
      token,
      run_id: id,
      engine: plan.key,
      task_id: task.id,
      phase: task.phase,
      started_at: new Date().toISOString(),
    });
    res = spawnSync(process.execPath, args, {
      cwd: root,
      env: { ...process.env, MAESTRO_EXECUTOR_TOKEN: token },
      shell: false,
      stdio: ['ignore', outFd, 'pipe'],
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    touched = changedPaths(before, snapshot(root));
  } finally {
    fs.closeSync(outFd);
    audit.removeActiveRun(root, token);
  }
  const headAfter = gitHead(root);
  const procStderr = res.stderr || (res.error ? `${res.error.message}\n` : '');
  const stderrFile = path.join(run, 'stderr.txt');
  if (!fs.existsSync(stderrFile) || fs.statSync(stderrFile).size === 0) fs.writeFileSync(stderrFile, procStderr);

  const result = readResult(path.join(run, 'result.json'));
  const status = result ? String(result.status) : 'INTERRUPTED';
  const exitCode = result && result.exitCode !== undefined ? result.exitCode : res.status;
  writeJson(path.join(run, 'dispatch.json'), {
    schema: 'maestro-dispatch.v1',
    run_id: id,
    actor,
    engine: plan.key,
    argv: [process.execPath, ...args],
    head_before: headBefore,
    head_after: headAfter,
    relay_exit: res.status,
    signal: res.signal || null,
    status,
    limitation: plan.limitation,
    ts: new Date().toISOString(),
  });

  const runRel = evidence.rel(root, run);
  if (status !== 'completed') {
    let tail = result && result.stderrTail;
    if (typeof tail === 'string') tail = lastLines(tail, TAIL_LINES);
    if (!Array.isArray(tail) || tail.length === 0) tail = lastLines(fs.readFileSync(stderrFile, 'utf8'), TAIL_LINES);
    const lines = [
      `maestro: delegation of task ${task.id} to ${actor} ${status === 'INTERRUPTED' ? 'INTERRUPTED (the relay left no result.json)' : `ended with status ${status}`}`,
      `status: ${status}`,
      `exit code: ${exitCode === null || exitCode === undefined ? 'none' : exitCode}${res.signal ? ` (signal ${res.signal})` : ''}`,
      'stderr tail:',
      ...tail.slice(-TAIL_LINES).map((l) => `  ${l}`),
      `run: ${runRel}/`,
      `task ${task.id} stays delegated; inspect the run, fix the brief or the engine, then delegate again`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return 1;
  }

  const store = phases.load(root);
  phases.setTaskStatus(root, store, task.id, 'returned', `${actor} completed`);
  audit.appendChange(root, {
    tool: 'delegate',
    paths: touched,
    actor,
    ok: true,
  });
  const lines = [
    `maestro: task ${task.id} (phase ${task.phase}) completed by ${actor}`,
    `evidence: ${evidence.rel(root, taskDir)}/`,
    `run: ${runRel}/ (result.json, stdout.txt, stderr.txt, dispatch.json)`,
    `touched files: ${touched.length}`,
    `git HEAD: ${headBefore || '(none)'} -> ${headAfter || '(none)'}`,
  ];
  if (plan.limitation) lines.push(`LIMITATION: ${plan.limitation}`);
  lines.push(
    `task ${task.id}: returned`,
    `next: maestro review diff ${task.id}, maestro review verify ${task.id}, then an independent review`,
  );
  process.stdout.write(`${lines.slice(0, MAX_LINES).join('\n')}\n`);
  return 0;
}

module.exports = { relayRoot, relayPath, prepare, dispatch };
