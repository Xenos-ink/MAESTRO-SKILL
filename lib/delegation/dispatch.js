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
// accepted limitation, out_of_scope paths). Any status other than completed,
// or a missing result.json (INTERRUPTED), exits 1 and prints status, exit
// code, the last <=10 stderr lines and the run path. Success moves the task
// to returned and appends an audit line actor cli:<key>:<run-id> whose paths
// are the files new, modified or deleted between a content snapshot (path ->
// sha256 of the tracked and untracked files, without .maestro/ and .git/)
// taken just before the relay spawn and one taken just after it. A touched
// path outside the contract scope, and any path a --mode read-only run
// touches, are named `out_of_scope` in dispatch.json and PRINTED as
// `OUT_OF_SCOPE: <paths>` (owner-attributed paths and .maestro/ are never
// flagged). The same paths are recorded on the task record (phases.json,
// `out_of_scope`), so a later run that does not touch them cannot clear the
// gate, and a run that touches them again flags them again (D-002). The
// relay's touchedFiles (raw `git status` lines) is kept in result.json as a
// review aid only.
// Time bound (F-015): every run has one. Without --timeout the relay gets a
// default bound of 60 minutes (the relays' own watchdog is off by default for
// every engine but kimi) and the spawn itself is killed a few seconds after
// that bound, so a stalled engine cannot block `maestro delegate` until the
// host kills it: the run's evidence (dispatch.json, the delegate audit line,
// the active-run cleanup) is always written and the command exits 1 with the
// status. An explicit --timeout wins over the default.
// Executor identity: each run gets a random token (128 bits, hex). Only its
// sha256 is added to .maestro/session/active-runs.json (token_sha256) before
// the spawn; the token itself reaches the relay child only through its
// environment (MAESTRO_EXECUTOR_TOKEN). The record is removed in a finally
// block whatever the relay outcome. The token is never printed nor written.
// The active-run record and dispatch.json also carry the model of the run and
// the host the delegation came from, each only when it is truly known, so the
// project monitor can name the live run.
// Relay root (Track S D3): the vendored delegates/ by default, verified
// against delegates/UPSTREAM.json before any spawn (RELAY_UNVERIFIED) — the
// relay itself and every vendored file it imports at runtime. An
// override MAESTRO_RELAY_ROOT inside the project is refused
// (RELAY_ROOT_INSIDE_PROJECT); one outside it is honored, verified against its
// own UPSTREAM.json when it has one, recorded as relay_root_override in
// dispatch.json and in the delegate audit line, and PRINTED in the delegate
// output (Track S2: `RELAY ROOT OVERRIDE: <path>`). Success records the
// task's `returned` {via: 'cli', actor, run} (phases.markReturned).

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const evidence = require('../core/evidence.js');
const paths = require('../core/paths.js');
const { writeJson, readConfig } = require('../core/fsx.js');
const { gateError, runtimeError, usageError } = require('../core/history.js');
const phases = require('../core/phases.js');
const { MATRIX, NONE, HEADLESS_COMMAND, assertSupported, parseModelSpec } = require('./capabilities.js');
const { verifyVendoredClosure } = require('./discover.js');

const MAX_LINES = 20;
const TAIL_LINES = 10;
const VENDORED_ROOT = path.join(__dirname, '..', '..', 'delegates');
// F-015: the default time bound of a run (60 minutes) and the margin the
// spawn itself gets over the relay's bound.
const DEFAULT_TIMEOUT = '3600s';
const DEFAULT_TIMEOUT_MS = 3_600_000;
const SPAWN_MARGIN_MS = 5_000;
// Node's timer ceiling: a spawn bound above it overflows.
const MAX_TIMER_MS = 2_147_483_647;

function relayRoot() {
  return process.env.MAESTRO_RELAY_ROOT ? path.resolve(process.env.MAESTRO_RELAY_ROOT) : VENDORED_ROOT;
}

const relayPath = (key) => path.join(relayRoot(), 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');

// Refuses an override relay root inside the project; returns the override
// path (or null for the vendored root).
function checkRelayRoot(root) {
  if (!process.env.MAESTRO_RELAY_ROOT) return null;
  const relRoot = relayRoot();
  const rel = path.relative(audit.canonical(root), audit.canonical(relRoot));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    throw gateError(
      'RELAY_ROOT_INSIDE_PROJECT',
      `MAESTRO_RELAY_ROOT ${relRoot} lies inside the project ${root}; a relay root the project can write is never honored`,
    );
  }
  return relRoot;
}

// Verifies the relay bytes against <relay root>/UPSTREAM.json {files: {rel:
// sha256}}, and the bytes of every vendored file the relay imports at
// runtime. Mandatory for the vendored root; an override root without a
// manifest is not verified. The hash check itself is the one verifier of the
// delegation layer (verifyVendored, reached through verifyVendoredClosure),
// which the discovery spawn uses too.
function verifyRelay(relay, override) {
  const relRoot = relayRoot();
  if (override && !fs.existsSync(path.join(relRoot, 'UPSTREAM.json'))) return;
  const relName = path.relative(relRoot, relay).split(path.sep).join('/');
  try {
    verifyVendoredClosure(relRoot, relName);
  } catch (err) {
    throw gateError('RELAY_UNVERIFIED', err.message);
  }
}

function resolveModel(cfg, key, cell, { model, variant }) {
  const saved = cfg && cfg.models && typeof cfg.models === 'object' ? cfg.models[key] : null;
  const savedModel = saved && typeof saved.model === 'string' ? saved.model : null;
  const savedVariant = saved && typeof saved.variant === 'string' ? saved.variant : null;

  if (model !== undefined || variant !== undefined) {
    if (!cell.supportsModel) throw usageError(`maestro delegate: engine "${key}" does not support --model`);
    if (variant !== undefined && !cell.supportsVariant) {
      throw usageError(`maestro delegate: engine "${key}" does not support --variant`);
    }
    if (model !== undefined) return parseModelSpec(model, variant, cell.supportsVariant);
    if (!savedModel) {
      throw usageError(`maestro delegate: --variant requires --model or a configured model for "${key}"`);
    }
    const parsed = parseModelSpec(savedModel, variant, cell.supportsVariant);
    return parsed;
  }

  if (savedModel) return { model: savedModel, variant: cell.supportsVariant ? savedVariant : null };
  if (cell.requiresModel) {
    throw usageError(
      `maestro delegate: engine "${key}" requires a model; pass --model <provider/model[#variant]> or run "maestro config model ${key} <provider/model[#variant]>"`,
    );
  }
  return { model: null, variant: null };
}

// Checks that need no file writes: relay root, engine, read-only class,
// model requirements, relay presence and integrity. Returns {key, relay,
// readOnlyArgs, model, variant, limitation, relayRootOverride}.
function prepare(root, { cli, mode, acceptLimitation, model, variant }) {
  const relayRootOverride = checkRelayRoot(root);
  const cfg = readConfig();
  let key = cli;
  if (key === undefined) {
    key = cfg && cfg.default_cli;
    if (!key || key === NONE) {
      throw usageError(`maestro delegate: no default CLI configured; pass --cli <key> or run "${HEADLESS_COMMAND}"`);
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
  const resolved = resolveModel(cfg, key, cell, { model, variant });
  const relay = relayPath(key);
  if (!fs.existsSync(relay)) throw runtimeError(`relay for engine ${key} not found at ${relay}`);
  verifyRelay(relay, relayRootOverride);
  return {
    key,
    relay,
    readOnlyArgs,
    model: resolved.model,
    variant: resolved.variant,
    limitation,
    relayRootOverride,
  };
}

function gitHead(root) {
  const res = spawnSync(paths.gitExecutable(), ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, encoding: 'utf8', shell: false });
  return res.status === 0 ? res.stdout.trim() : null;
}

const skipped = (rel) => /^(\.maestro|\.git)(\/|$)/.test(rel);

// Paths a run touched that its contract does not allow: outside field 4
// `scope`, or any path when the run was --mode read-only. A path whose
// current content is attributed to the owner (audit actor `owner`) is never
// flagged; .maestro/ and .git/ are absent from touched already.
function outOfScope(root, touched, scope, readOnly) {
  const owned = new Set();
  const candidate = new Set(touched);
  for (const line of audit.readChanges(root)) {
    if (line.actor !== 'owner' || !Array.isArray(line.paths) || !line.sha256) continue;
    for (const rel of line.paths) {
      if (!candidate.has(rel)) continue;
      const sha = line.sha256[rel];
      if (typeof sha === 'string' && sha === audit.contentSha(path.join(root, rel))) owned.add(rel);
    }
  }
  return touched.filter((rel) => !owned.has(rel) && (readOnly || !phases.inScope(rel, scope)));
}

// Project-relative paths (forward slashes) of the tracked and untracked
// files; a directory walk when the root is not a git work tree.
function listFiles(root) {
  const res = spawnSync(paths.gitExecutable(), ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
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

// The host of the session that delegated the run, when the session record
// names one (the session_start hook records it). The run's engine is the
// implementer; the host is the interactive host the delegation came from.
// Null when the session record does not know a host.
function sessionHost(root) {
  try {
    const file = path.join(paths.maestroDir(root), 'session', 'current.json');
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    const host = record && typeof record.host === 'string' ? record.host.trim() : '';
    return /^[A-Za-z0-9._-]{1,40}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

function readResult(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// A relay result saying the engine preflight failed and the engine was not
// dispatched (for example "kimi --version preflight timed out after 10000ms;
// Kimi was not dispatched").
function preflightNotDispatched(result) {
  return Boolean(result && typeof result.error === 'string' && /preflight\b.*\bnot dispatched/i.test(result.error));
}

function lastLines(text, n) {
  return String(text).split(/\r?\n/).filter((l) => l.trim() !== '').slice(-n);
}

// Normalizes bare positive integer seconds (e.g. "1800") to "<n>s".
// Zero or negative bare integers are rejected as usage errors.
function normalizeTimeout(timeout) {
  if (timeout === undefined) return DEFAULT_TIMEOUT;
  const raw = String(timeout).trim();
  if (/^-\d+$/.test(raw) || /^0+$/.test(raw)) {
    throw usageError(`maestro delegate: --timeout must be a positive duration or seconds (got "${raw}")`);
  }
  if (/^\d+$/.test(raw)) {
    const secs = Number(raw);
    if (!Number.isSafeInteger(secs) || secs <= 0) {
      throw usageError(`maestro delegate: --timeout must be a positive duration or seconds (got "${raw}")`);
    }
    return `${secs}s`;
  }
  return raw;
}

// The relays' --timeout format (h/m/s, like "30m" or "3600s") in
// milliseconds; null when the text is not a positive duration.
function durationMs(text) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(String(text));
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const seconds = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  if (seconds <= 0) return null;
  return seconds * 1000;
}

// Spawns the relay for the task and reports. Returns the exit code (0 or 1).
function dispatch(root, task, { brief, plan, timeout, scope = [], mode = 'write', resumeSessionId = null }) {
  const taskDir = evidence.taskDir(root, task.phase, task.id);
  const run = path.join(taskDir, 'run');
  const id = runId();
  const actor = `cli:${plan.key}:${id}`;
  // A previous run's evidence is kept, never overwritten or mixed in.
  if (fs.existsSync(run)) fs.renameSync(run, path.join(taskDir, `run-${id}-previous`));
  fs.mkdirSync(run, { recursive: true });

  // F-015: every run is bounded. Without --timeout the bound is 60 minutes;
  // an explicit --timeout wins. The relays' own watchdog is off by default
  // for every engine but kimi, so an unbounded run could block this command
  // until the host kills it, losing the run's evidence.
  const bound = normalizeTimeout(timeout);
  // A malformed --timeout still reaches the relay, which refuses it loudly;
  // the spawn bound then falls back to the default.
  const boundMs = durationMs(bound) || DEFAULT_TIMEOUT_MS;
  const args = [plan.relay, '--brief', brief, '--cd', root, '--out-dir', run, '--timeout', bound];
  if (resumeSessionId) args.push('--session', String(resumeSessionId));
  if (plan.model) args.push('--model', plan.model);
  if (plan.variant && MATRIX[plan.key].supportsVariant) args.push('--variant', plan.variant);
  args.push(...plan.readOnlyArgs);

  const headBefore = gitHead(root);
  const stdoutFile = path.join(run, 'stdout.txt');
  const token = crypto.randomBytes(16).toString('hex');
  const before = snapshot(root);
  const spawnRelay = () => {
    const outFd = fs.openSync(stdoutFile, 'w');
    try {
      const env = { ...process.env };
      const escapes = new Set(['MAESTRO_OWNER_TERMINAL', 'MAESTRO_HOOK_DISABLE', 'MAESTRO_ALLOW_MAIN_WRITE']);
      for (const key of Object.keys(env)) {
        if (escapes.has(process.platform === 'win32' ? key.toUpperCase() : key)) delete env[key];
      }
      return spawnSync(process.execPath, args, {
        cwd: root,
        env: {
          ...env,
          MAESTRO_EXECUTOR_TOKEN: token,
          ...(process.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {}),
        },
        shell: false,
        stdio: ['ignore', outFd, 'pipe'],
        encoding: 'utf8',
        // A little above the relay's bound: the relay's own watchdog gets the
        // chance to write result.json first, and a run that ignores it is
        // killed here so dispatch reaches its evidence and cleanup code.
        timeout: Math.min(boundMs + SPAWN_MARGIN_MS, MAX_TIMER_MS),
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
    } finally {
      fs.closeSync(outFd);
    }
  };
  let res;
  let touched;
  const host = sessionHost(root);
  try {
    const startedMs = Date.now();
    audit.addActiveRun(root, token, {
      run_id: id,
      engine: plan.key,
      task_id: task.id,
      phase: task.phase,
      started_at: new Date(startedMs).toISOString(),
      pid: process.pid,
      expires_at: new Date(startedMs + Math.min(boundMs + SPAWN_MARGIN_MS, MAX_TIMER_MS) + 60_000).toISOString(),
      // The model and the host of the run, when they are truly known: the
      // monitor shows them while the run is alive.
      ...(plan.model ? { model: plan.model } : {}),
      ...(host ? { host } : {}),
    });
    res = spawnRelay();
    touched = changedPaths(before, snapshot(root));
    // The relay's engine preflight (`<engine> --version`, a fixed short
    // bound) can time out on the first call after the machine was idle; the
    // engine never ran and nothing changed. Retry once; the first attempt's
    // output is kept beside the run.
    if (touched.length === 0 && preflightNotDispatched(readResult(path.join(run, 'result.json')))) {
      fs.renameSync(run, path.join(taskDir, `run-${id}-preflight`));
      fs.mkdirSync(run, { recursive: true });
      process.stderr.write(`maestro: the ${plan.key} preflight failed before dispatch (engine not run); retrying once\n`);
      res = spawnRelay();
      touched = changedPaths(before, snapshot(root));
    }
  } finally {
    audit.removeActiveRun(root, token);
  }
  const flagged = outOfScope(root, touched, scope, mode === 'read-only');
  const headAfter = gitHead(root);
  const procStderr = res.stderr || (res.error ? `${res.error.message}\n` : '');
  const stderrFile = path.join(run, 'stderr.txt');
  if (!fs.existsSync(stderrFile) || fs.statSync(stderrFile).size === 0) fs.writeFileSync(stderrFile, procStderr);

  const result = readResult(path.join(run, 'result.json'));
  // A run killed by our own bound leaves no result.json: it is a timeout, not
  // an interruption.
  const timedOut = Boolean(res.error && res.error.code === 'ETIMEDOUT');
  const status = result ? String(result.status) : timedOut ? 'timeout' : 'INTERRUPTED';
  const exitCode = result && result.exitCode !== undefined ? result.exitCode : res.status;
  writeJson(path.join(run, 'dispatch.json'), {
    schema: 'maestro-dispatch.v1',
    run_id: id,
    actor,
    engine: plan.key,
    ...(plan.model ? { model: plan.model } : {}),
    ...(plan.variant ? { variant: plan.variant } : {}),
    // The host the delegation came from, when the session record knows it.
    ...(host ? { host } : {}),
    argv: [process.execPath, ...args],
    head_before: headBefore,
    head_after: headAfter,
    relay_exit: res.status,
    signal: res.signal || null,
    status,
    limitation: plan.limitation,
    ...(plan.relayRootOverride ? { relay_root_override: plan.relayRootOverride } : {}),
    out_of_scope: flagged,
    ts: new Date().toISOString(),
  });

  // D-002: the flagged paths live on the task record (phases.json), not only
  // in this run's dispatch.json: a later run that does not touch them must
  // not clear the gate. Every run adds to the set, failed or completed, and
  // a run that flags a path again refreshes that entry's contract.
  if (flagged.length) {
    phases.recordOutOfScope(
      root,
      task.id,
      flagged.map((rel) => ({ path: rel, contract: task.contract ? task.contract.sha256 : null })),
    );
  }

  const runRel = evidence.rel(root, run);
  const overrideLine = plan.relayRootOverride
    ? [`RELAY ROOT OVERRIDE: ${plan.relayRootOverride} (MAESTRO_RELAY_ROOT, not the vendored delegates/; treat this run's evidence as a finding)`]
    : [];
  if (status !== 'completed') {
    // The run wrote these files whatever its outcome: attribute them to it.
    if (touched.length) {
      audit.appendChange(root, {
        tool: 'delegate',
        paths: touched,
        actor,
        ok: false,
        status,
        relayRootOverride: plan.relayRootOverride,
      });
    }
    let tail = result && result.stderrTail;
    if (typeof tail === 'string') tail = lastLines(tail, TAIL_LINES);
    if (!Array.isArray(tail) || tail.length === 0) tail = lastLines(fs.readFileSync(stderrFile, 'utf8'), TAIL_LINES);
    const lines = [
      `maestro: delegation of task ${task.id} to ${actor} ${status === 'INTERRUPTED' ? 'INTERRUPTED (the relay left no result.json)' : `ended with status ${status}`}`,
      `status: ${status}`,
      `exit code: ${exitCode === null || exitCode === undefined ? 'none' : exitCode}${res.signal ? ` (signal ${res.signal})` : ''}`,
      'stderr tail:',
      ...tail.slice(-TAIL_LINES).map((l) => `  ${l}`),
      ...(status === 'timeout' ? [
        `timeout: ${touched.length} file(s) changed. Check the diff and existing verification before any retry. Never restart blindly.`,
      ] : []),
      `run: ${runRel}/`,
      ...overrideLine,
      ...(flagged.length ? [`OUT_OF_SCOPE: ${flagged.join(', ')}`] : []),
      `task ${task.id} stays delegated; inspect the run, fix the brief or the engine, then delegate again`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return 1;
  }

  const store = phases.load(root);
  phases.markReturned(root, store, task.id, { via: 'cli', actor, run: runRel }, `${actor} completed`);
  audit.appendChange(root, {
    tool: 'delegate',
    paths: touched,
    actor,
    ok: true,
    relayRootOverride: plan.relayRootOverride,
  });
  const lines = [
    `maestro: task ${task.id} (phase ${task.phase}) completed by ${actor}`,
    `evidence: ${evidence.rel(root, taskDir)}/`,
    `run: ${runRel}/ (result.json, stdout.txt, stderr.txt, dispatch.json)`,
    `touched files: ${touched.length}`,
    ...(flagged.length ? [`OUT_OF_SCOPE: ${flagged.join(', ')}`] : []),
    `git HEAD: ${headBefore || '(none)'} -> ${headAfter || '(none)'}`,
    ...overrideLine,
  ];
  if (plan.limitation) lines.push(`LIMITATION: ${plan.limitation}`);
  lines.push(
    `task ${task.id}: returned`,
    `next: maestro review diff ${task.id}, maestro review verify ${task.id}, then an independent review`,
  );
  process.stdout.write(`${lines.slice(0, MAX_LINES).join('\n')}\n`);
  return 0;
}

module.exports = { relayRoot, relayPath, normalizeTimeout, prepare, dispatch };
