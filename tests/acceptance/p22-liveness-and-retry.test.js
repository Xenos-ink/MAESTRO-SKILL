'use strict';

// Acceptance tests for PHASE-03 — Execution liveness, run cleanup, and CLI
// retry recovery (decisions D-001 / ADR-011, D-002).
//
// Written test-first before PHASE-03 implementation (TDD per references/phases.md):
//   1. Dispatch stores `pid` and `expires_at` in .maestro/session/active-runs.json.
//   2. A stale record (dead PID or expired `expires_at`) is automatically pruned
//      under lock so `maestro plan revise` and `maestro mission shelve` succeed
//      instead of failing with RUN_IN_FLIGHT; a live record (alive PID +
//      unexpired `expires_at`) still blocks `plan revise`, `mission shelve`,
//      and `delegated` `task rework` / `task recontract` with RUN_IN_FLIGHT.
//   3. `maestro run cleanup` removes stale entries and reports count, while
//      leaving live entries intact (never deleting live runs).
//   4. `maestro monitor --json` surfaces stale runs read-only without
//      modifying active-runs.json on disk.
//   5. After a failed or timed-out CLI run (task stays `delegated` and no live
//      run exists), `maestro task rework <id> --reason ...` and `maestro task
//      recontract <id> --contract <file> --by owner --note ...` both succeed;
//      while a live run for that task exists, both refuse RUN_IN_FLIGHT.
//   6. `maestro delegate --retry-note "..."` and `--retry-note-file <path>`
//      append retry context (previous failure/touched files + note) into
//      brief.md.
//   7. `maestro delegate --resume` reads `sessionId` (and `threadId` for codex)
//      from the task's previous run result.json and forwards `--session <id>`
//      to the relay.
//   8. Bare numeric `--timeout 1800` normalizes to `1800s` passed to the relay,
//      and `maestro delegate --help` documents the duration/seconds format.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const BASIC_FIXTURE = path.join(__dirname, '..', 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, '..', 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, '..', 'fixtures', 'fake-relay');

const GOAL_TEXT = [
  '# GOAL — Phase 03 liveness and retry demo',
  '## Request', 'Prove active-run liveness, run cleanup, and CLI retry recovery.',
  '## Intent', '- Literal ask: exercise PHASE-03 CLI contracts.',
  '## End result', 'All PHASE-03 checks pass.',
  '## Problem', 'Crashed runs stall missions and failed CLI runs cannot recover cleanly.',
  '## What exists now', 'A repository with active-runs.json and five vendored relays.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Exercise liveness checks, cleanup, rework/recontract, retry notes, resume, and numeric timeout.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No changes under delegates/.',
  '',
  '## Architecture',
  '- One CLI (bin/maestro.js) over lib/ modules; state under .maestro/.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- Stale PID handling across platforms.',
  '',
  '## Verification strategy',
  '- node --test tests/acceptance/p22-liveness-and-retry.test.js',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const ACCEPTANCE_TEST_TEXT = [
  "'use strict';",
  "const assert = require('node:assert');",
  'assert.ok(true);',
  '',
].join('\n');

function phaseFileText(id = '01') {
  return [
    `# PHASE-${id} — Demo phase`,
    '',
    '## Objective',
    'Prove liveness and retry lifecycle.',
    '',
    '## Goal criteria',
    '- SC-01',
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
    `- acceptance/phase-${id}.test.js`,
    '',
    '## Verification commands',
    `- node acceptance/phase-${id}.test.js`,
    '',
    '## Atomic tasks',
    '- t1: exercise liveness and retry',
    '',
    '## Evidence',
    `- .maestro/evidence/${id}/`,
    '',
  ].join('\n');
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(
    res.status,
    0,
    `${what || `maestro ${args.join(' ')}`} must exit 0 (got ${res.status})\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
  );
  return res;
}

function assertGateRefusal(res, code, label) {
  assert.strictEqual(
    res.status,
    3,
    `${label}: expected exit 3 (got ${res.status})\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
  );
  assert.ok(
    res.stderr.includes(code),
    `${label}: expected stderr to include ${code}, got: ${res.stderr}`,
  );
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function getDeadPid() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const res = spawnSync(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const pid = res.pid;
    if (Number.isInteger(pid) && pid > 0 && !isPidAlive(pid)) return pid;
  }
  throw new Error('Could not obtain a dead PID for liveness test');
}

function withSleeper(fn) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    assert.ok(Number.isInteger(child.pid) && child.pid > 0, 'sleeper child process must have a PID');
    assert.ok(isPidAlive(child.pid), 'sleeper child process must be alive during test');
    return fn(child.pid);
  } finally {
    try {
      child.kill('SIGKILL');
    } catch {
      // already exited
    }
  }
}

const activeRunsPath = (root) => path.join(root, '.maestro', 'session', 'active-runs.json');
const runDirOf = (root, taskId = 't1', phaseId = '01') => path.join(root, '.maestro', 'evidence', phaseId, taskId, 'run');
const briefPathOf = (root, taskId = 't1', phaseId = '01') => path.join(root, '.maestro', 'evidence', phaseId, taskId, 'brief.md');
const readPhases = (root) => JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases.json'), 'utf8'));
const readActiveRuns = (root) => {
  const file = activeRunsPath(root);
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8').trim();
  return raw === '' ? [] : JSON.parse(raw);
};

function futureIso(ms = 3_600_000) {
  return new Date(Date.now() + ms).toISOString();
}

function pastIso(ms = 3_600_000) {
  return new Date(Date.now() - ms).toISOString();
}

function makeRunRecord(overrides = {}) {
  return {
    token_sha256: sha256Hex(`tok-${overrides.run_id || 'r1'}`),
    run_id: 'r1',
    engine: 'kimi',
    task_id: 't1',
    phase: '01',
    started_at: new Date().toISOString(),
    ...overrides,
  };
}

function writeActiveRuns(root, runs) {
  writeFile(activeRunsPath(root), `${JSON.stringify(runs, null, 2)}\n`);
}

function layFixtureRelay(relayRoot, key, fakeName) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(FAKE_RELAY_DIR, `${fakeName}.mjs`), dest);
  return dest;
}

function layCustomRelay(relayRoot, key, source) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, source);
  return dest;
}

function makeContext({ relayFor = {} } = {}) {
  const root = mkProject();
  return withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-fixture');
    for (const [key, fake] of Object.entries(relayFor)) layFixtureRelay(relayRoot, key, fake);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    return {
      root,
      home,
      relayRoot,
      env,
      run(args, extraEnv) {
        return runCli(args, { cwd: root, env: { ...env, ...extraEnv } });
      },
    };
  });
}

function completeWizard(ctx, key = 'kimi') {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard ${key}`);
}

function writeContract(root, name, patch = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  Object.assign(doc, patch);
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

function walkToExecuting(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFile(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'p22 walk'], `state -> ${to}`);
  }
  writeFile(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFile(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'p22 walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'p22 walk'], 'state -> discussing');
  writeFile(path.join(root, 'PHASE-01.md'), phaseFileText('01'));
  writeFile(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner approved'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'p22 walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function addTask(root, env, contractFile, id = 't1', phaseId = '01') {
  runOk(root, env, ['task', 'add', phaseId, id, '--contract', contractFile], `maestro task add ${phaseId} ${id}`);
}

// --- (1) dispatch stores pid and expires_at in active-runs.json ---

test('1. dispatch records pid and expires_at in active-runs.json and cleans up afterwards', { timeout: 120000 }, () => {
  const ctx = makeContext({ relayFor: { kimi: 'env-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-liveness');
  addTask(ctx.root, ctx.env, contractFile);

  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--timeout', '120s']);
  assert.strictEqual(res.status, 0, `delegate must exit 0 (stdout: ${res.stdout}, stderr: ${res.stderr})`);

  const echoFile = path.join(runDirOf(ctx.root), 'executor-env.json');
  assert.ok(fs.existsSync(echoFile), 'env-echo relay must write executor-env.json');
  const echo = JSON.parse(fs.readFileSync(echoFile, 'utf8'));
  assert.ok(echo.active_runs_raw, 'active-runs.json must exist while relay is executing');

  const runs = JSON.parse(echo.active_runs_raw);
  assert.strictEqual(runs.length, 1, `expected 1 active run record, got ${runs.length}`);
  const record = runs[0];
  assert.strictEqual(record.token_sha256, sha256Hex(echo.token), 'record must store sha256 of executor token');
  assert.ok(
    Number.isInteger(record.pid) && record.pid > 0,
    `active-runs record must include a positive integer pid, got: ${JSON.stringify(record)}`,
  );
  assert.ok(
    typeof record.expires_at === 'string' && !Number.isNaN(Date.parse(record.expires_at)),
    `active-runs record must include an ISO-8601 expires_at, got: ${JSON.stringify(record)}`,
  );
  assert.ok(
    Date.parse(record.expires_at) > Date.parse(record.started_at),
    `expires_at (${record.expires_at}) must be later than started_at (${record.started_at})`,
  );
  assert.deepStrictEqual(readActiveRuns(ctx.root), [], 'active-runs.json must be cleared after dispatch finishes');
});

// --- (2) stale records pruned; live records still block ---

test('2a. stale active run (dead PID) is pruned so plan revise and mission shelve succeed', { timeout: 120000 }, () => {
  const ctx = makeContext();
  walkToExecuting(ctx.root, ctx.env);
  const deadPid = getDeadPid();

  writeActiveRuns(ctx.root, [makeRunRecord({ run_id: 'r-dead-revise', pid: deadPid, expires_at: futureIso() })]);
  const reviseRes = ctx.run(['plan', 'revise', '--by', 'owner', '--note', 'dead pid should prune']);
  assert.strictEqual(reviseRes.status, 0, `plan revise must succeed on dead PID (stderr: ${reviseRes.stderr})`);
  assert.strictEqual(readActiveRuns(ctx.root).length, 0, 'dead PID record must be pruned by plan revise');

  writeActiveRuns(ctx.root, [makeRunRecord({ run_id: 'r-dead-shelve', pid: deadPid, expires_at: futureIso() })]);
  const shelveRes = ctx.run(['mission', 'shelve', 'stale-ok', '--by', 'owner', '--note', 'dead pid should prune']);
  assert.strictEqual(shelveRes.status, 0, `mission shelve must succeed on dead PID (stderr: ${shelveRes.stderr})`);
});

test('2b. stale active run (expired expires_at with live PID) is pruned by plan revise', { timeout: 120000 }, () => {
  const ctx = makeContext();
  walkToExecuting(ctx.root, ctx.env);

  withSleeper((livePid) => {
    writeActiveRuns(ctx.root, [makeRunRecord({ run_id: 'r-expired', pid: livePid, expires_at: pastIso() })]);
    const reviseRes = ctx.run(['plan', 'revise', '--by', 'owner', '--note', 'expired run should prune']);
    assert.strictEqual(reviseRes.status, 0, `plan revise must succeed on expired record (stderr: ${reviseRes.stderr})`);
    assert.strictEqual(readActiveRuns(ctx.root).length, 0, 'expired record must be pruned');
  });
});

test('2c. live active run (alive PID + unexpired expires_at) still blocks plan revise and mission shelve with RUN_IN_FLIGHT', { timeout: 120000 }, () => {
  const ctx = makeContext();
  walkToExecuting(ctx.root, ctx.env);

  withSleeper((livePid) => {
    writeActiveRuns(ctx.root, [makeRunRecord({ run_id: 'r-live', pid: livePid, expires_at: futureIso() })]);

    const reviseRes = ctx.run(['plan', 'revise', '--by', 'owner', '--note', 'must refuse live run']);
    assertGateRefusal(reviseRes, 'RUN_IN_FLIGHT', 'plan revise with live run');

    const shelveRes = ctx.run(['mission', 'shelve', 'blocked', '--by', 'owner', '--note', 'must refuse live run']);
    assertGateRefusal(shelveRes, 'RUN_IN_FLIGHT', 'mission shelve with live run');

    const remaining = readActiveRuns(ctx.root);
    assert.strictEqual(remaining.length, 1, 'live run record must remain intact after refusals');
    assert.strictEqual(remaining[0].run_id, 'r-live');
  });
});

// --- (3) maestro run cleanup ---

test('3. maestro run cleanup removes stale entries, reports count, and keeps live entries intact', { timeout: 120000 }, () => {
  const ctx = makeContext();
  walkToExecuting(ctx.root, ctx.env);
  const deadPid = getDeadPid();

  withSleeper((livePid) => {
    writeActiveRuns(ctx.root, [
      makeRunRecord({ run_id: 'r-dead', pid: deadPid, expires_at: futureIso() }),
      makeRunRecord({ run_id: 'r-expired', pid: livePid, expires_at: pastIso() }),
      makeRunRecord({ run_id: 'r-live', pid: livePid, expires_at: futureIso() }),
    ]);

    const res = ctx.run(['run', 'cleanup']);
    assert.strictEqual(res.status, 0, `run cleanup must exit 0 (stdout: ${res.stdout}, stderr: ${res.stderr})`);
    assert.match(res.stdout, /\b2\b/, `run cleanup must report removed stale count (2): ${res.stdout}`);

    const remaining = readActiveRuns(ctx.root);
    assert.strictEqual(remaining.length, 1, `only live run must remain, got: ${JSON.stringify(remaining)}`);
    assert.strictEqual(remaining[0].run_id, 'r-live', 'live run must never be deleted by run cleanup');

    const second = ctx.run(['run', 'cleanup']);
    assert.strictEqual(second.status, 0, `second run cleanup must exit 0 (stderr: ${second.stderr})`);
    assert.match(second.stdout, /\b0\b|no stale/i, `second run cleanup must report 0 removed: ${second.stdout}`);
    const afterSecond = readActiveRuns(ctx.root);
    assert.strictEqual(afterSecond.length, 1, 'live run must survive repeated run cleanup');
    assert.strictEqual(afterSecond[0].run_id, 'r-live');
  });
});

// --- (4) maestro monitor --json is read-only and surfaces stale runs ---

test('4. maestro monitor --json surfaces stale runs read-only without mutating active-runs.json', { timeout: 120000 }, () => {
  const ctx = makeContext();
  walkToExecuting(ctx.root, ctx.env);
  const deadPid = getDeadPid();

  writeActiveRuns(ctx.root, [
    makeRunRecord({
      run_id: 'r-stale-mon',
      task_id: 't1',
      phase: '01',
      engine: 'kimi',
      pid: deadPid,
      expires_at: futureIso(),
      started_at: new Date().toISOString(),
    }),
  ]);
  const rawBefore = fs.readFileSync(activeRunsPath(ctx.root), 'utf8');

  const res = ctx.run(['monitor', '--json']);
  assert.strictEqual(res.status, 0, `monitor --json must exit 0 (stderr: ${res.stderr})`);
  const snap = JSON.parse(res.stdout);

  const rawAfter = fs.readFileSync(activeRunsPath(ctx.root), 'utf8');
  assert.strictEqual(rawAfter, rawBefore, 'monitor --json must never modify active-runs.json on disk');

  const staleAgent = Array.isArray(snap.agents)
    ? snap.agents.find((a) => a.id === 'r-stale-mon' || (typeof a.actor === 'string' && a.actor.includes('r-stale-mon')))
    : null;
  assert.ok(staleAgent, `monitor snapshot must include stale active run r-stale-mon: ${JSON.stringify(snap.agents)}`);
  assert.strictEqual(staleAgent.active, false, `stale run must not be marked active: ${JSON.stringify(staleAgent)}`);
  assert.ok(
    staleAgent.stale === true || staleAgent.status === 'stale',
    `stale run must be classified stale: ${JSON.stringify(staleAgent)}`,
  );
});

// --- (5) delegated task rework & recontract gated on live run ---

test('5. delegated task rework and recontract refuse RUN_IN_FLIGHT when live, and succeed once no live run exists', { timeout: 120000 }, () => {
  const ctx = makeContext({ relayFor: { kimi: 'failed' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);

  const t1Contract = writeContract(ctx.root, 'contract-t1', { task_id: 't1' });
  const t1ContractV2 = writeContract(ctx.root, 'contract-t1-v2', {
    task_id: 't1',
    constraints: 'Updated constraints after failed run; keep scope identical.',
  });
  addTask(ctx.root, ctx.env, t1Contract, 't1');
  const firstFail = ctx.run(['-d', 'delegate', '--contract', t1Contract, '--tier', 'heavy']);
  assert.strictEqual(firstFail.status, 1, 'failed relay must exit 1');
  assert.strictEqual(readPhases(ctx.root).tasks.t1.status, 'delegated', 'failed task stays delegated');

  // While a live run exists for t1, BOTH rework and recontract must refuse RUN_IN_FLIGHT.
  withSleeper((livePid) => {
    writeActiveRuns(ctx.root, [
      makeRunRecord({ run_id: 'r-live-t1', task_id: 't1', phase: '01', pid: livePid, expires_at: futureIso() }),
    ]);

    const blockedRework = ctx.run(['task', 'rework', 't1', '--reason', 'must block while live']);
    assertGateRefusal(blockedRework, 'RUN_IN_FLIGHT', 'task rework from delegated with live run');

    const blockedRecontract = ctx.run([
      'task', 'recontract', 't1', '--contract', t1ContractV2, '--by', 'owner', '--note', 'must block while live',
    ]);
    assertGateRefusal(blockedRecontract, 'RUN_IN_FLIGHT', 'task recontract from delegated with live run');
    assert.strictEqual(readPhases(ctx.root).tasks.t1.status, 'delegated', 'task t1 must remain delegated after refusals');
  });

  // With no live run, rework from delegated succeeds.
  writeActiveRuns(ctx.root, []);
  const okRework = ctx.run(['task', 'rework', 't1', '--reason', 'failed run recovered']);
  assert.strictEqual(okRework.status, 0, `task rework from delegated must succeed (stderr: ${okRework.stderr})`);
  assert.strictEqual(readPhases(ctx.root).tasks.t1.status, 'rework');

  // Second task t2 times out via timeout-write.mjs; with only a stale record, recontract succeeds.
  layFixtureRelay(ctx.relayRoot, 'kimi', 'timeout-write');
  const t2Contract = writeContract(ctx.root, 'contract-t2', { task_id: 't2' });
  const t2ContractV2 = writeContract(ctx.root, 'contract-t2-v2', {
    task_id: 't2',
    constraints: 'Updated constraints after timeout; keep scope identical.',
  });
  addTask(ctx.root, ctx.env, t2Contract, 't2');
  const timeoutRun = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy']);
  assert.strictEqual(timeoutRun.status, 1, 'timeout-write relay must exit 1');
  assert.strictEqual(readPhases(ctx.root).tasks.t2.status, 'delegated', 'timed-out task stays delegated');

  const deadPid = getDeadPid();
  writeActiveRuns(ctx.root, [
    makeRunRecord({ run_id: 'r-stale-t2', task_id: 't2', phase: '01', pid: deadPid, expires_at: futureIso() }),
  ]);
  const okRecontract = ctx.run([
    'task', 'recontract', 't2', '--contract', t2ContractV2, '--by', 'owner', '--note', 'update after timeout',
  ]);
  assert.strictEqual(okRecontract.status, 0, `task recontract from delegated must succeed (stderr: ${okRecontract.stderr})`);
  const t2After = readPhases(ctx.root).tasks.t2;
  assert.strictEqual(t2After.status, 'delegated', 'recontract keeps delegated status');
  assert.strictEqual(t2After.contract_revision, 1, 'recontract increments contract_revision');
  assert.ok(
    fs.existsSync(path.join(ctx.root, '.maestro', 'evidence', '01', 't2', 'contract.rev-1.json')),
    'previous contract must be archived as contract.rev-1.json',
  );
});

// --- (6) --retry-note and --retry-note-file ---

test('6. delegate --retry-note and --retry-note-file append retry context into brief.md', { timeout: 120000 }, () => {
  const ctx = makeContext();
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);

  const failRelaySource = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const flag = (n) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : null; };",
    "const cd = flag('--cd');",
    "const outDir = flag('--out-dir');",
    'fs.mkdirSync(outDir, { recursive: true });',
    "fs.mkdirSync(path.join(cd, 'src'), { recursive: true });",
    "fs.writeFileSync(path.join(cd, 'src', 'partial.js'), 'module.exports = 1;\\n');",
    "const tail = ['simulated retry failure detail'];",
    "fs.writeFileSync(path.join(outDir, 'stderr.txt'), tail.join('\\n') + '\\n');",
    "fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ schema: 'delegate-relay.result.v1', tool: 'fake', status: 'failed', exitCode: 1, signal: null, touchedFiles: ['src/partial.js'], stderrTail: tail }, null, 2) + '\\n');",
    'process.exit(1);',
    '',
  ].join('\n');

  // Task t1: --retry-note inline
  layCustomRelay(ctx.relayRoot, 'kimi', failRelaySource);
  const t1Contract = writeContract(ctx.root, 'contract-retry-1', { task_id: 't1' });
  addTask(ctx.root, ctx.env, t1Contract, 't1');
  const fail1 = ctx.run(['-d', 'delegate', '--contract', t1Contract, '--tier', 'heavy']);
  assert.strictEqual(fail1.status, 1);

  layFixtureRelay(ctx.relayRoot, 'kimi', 'argv-echo');
  const inlineNote = 'Inline retry note: fix the timeout path cleanly';
  const retry1 = ctx.run(['-d', 'delegate', '--contract', t1Contract, '--tier', 'heavy', '--retry-note', inlineNote]);
  assert.strictEqual(retry1.status, 0, `--retry-note dispatch must exit 0 (stderr: ${retry1.stderr})`);
  const brief1 = fs.readFileSync(briefPathOf(ctx.root, 't1'), 'utf8');
  assert.ok(brief1.includes(inlineNote), `brief.md must contain inline retry note:\n${brief1}`);
  assert.match(brief1, /retry/i, `brief.md must label retry context:\n${brief1}`);
  assert.match(brief1, /failed/i, `brief.md must include previous failure status:\n${brief1}`);
  assert.ok(brief1.includes('src/partial.js'), `brief.md must include touched file from previous run:\n${brief1}`);

  // Task t2: --retry-note-file
  layCustomRelay(ctx.relayRoot, 'kimi', failRelaySource);
  const t2Contract = writeContract(ctx.root, 'contract-retry-2', { task_id: 't2' });
  addTask(ctx.root, ctx.env, t2Contract, 't2');
  const fail2 = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy']);
  assert.strictEqual(fail2.status, 1);

  const noteFile = path.join(ctx.root, 'retry-note.md');
  const fileNote = 'File retry note: reuse existing src/partial.js helper';
  writeFile(noteFile, `${fileNote}\n`);

  layFixtureRelay(ctx.relayRoot, 'kimi', 'argv-echo');
  const retry2 = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy', '--retry-note-file', noteFile]);
  assert.strictEqual(retry2.status, 0, `--retry-note-file dispatch must exit 0 (stderr: ${retry2.stderr})`);
  const brief2 = fs.readFileSync(briefPathOf(ctx.root, 't2'), 'utf8');
  assert.ok(brief2.includes(fileNote), `brief.md must contain retry note from file:\n${brief2}`);
  assert.match(brief2, /failed/i, `brief.md must include previous failure status:\n${brief2}`);
  assert.ok(brief2.includes('src/partial.js'), `brief.md must include touched file from previous run:\n${brief2}`);
});

// --- (7) --resume forwards --session <id> from sessionId and codex threadId ---

test('7. delegate --resume reads sessionId (kimi) and threadId (codex) and forwards --session <id>', { timeout: 120000 }, () => {
  const ctx = makeContext();
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);

  const makeSessionFailRelay = (field, value) => [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const flag = (n) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : null; };",
    "const outDir = flag('--out-dir');",
    'fs.mkdirSync(outDir, { recursive: true });',
    "fs.writeFileSync(path.join(outDir, 'stderr.txt'), 'interrupted session\\n');",
    `fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ schema: 'delegate-relay.result.v1', tool: 'fake', status: 'failed', exitCode: 1, signal: null, touchedFiles: [], stderrTail: ['interrupted session'], ${field}: ${JSON.stringify(value)} }, null, 2) + '\\n');`,
    'process.exit(1);',
    '',
  ].join('\n');

  // Case A: kimi emits sessionId
  const kimiSession = 'sess-kimi-abc123';
  layCustomRelay(ctx.relayRoot, 'kimi', makeSessionFailRelay('sessionId', kimiSession));
  const t1Contract = writeContract(ctx.root, 'contract-resume-kimi', { task_id: 't1', implementer: 'kimi' });
  addTask(ctx.root, ctx.env, t1Contract, 't1');
  const firstKimi = ctx.run(['-d', 'delegate', '--contract', t1Contract, '--tier', 'heavy', '--cli', 'kimi']);
  assert.strictEqual(firstKimi.status, 1);

  layFixtureRelay(ctx.relayRoot, 'kimi', 'argv-echo');
  const resumeKimi = ctx.run(['-d', 'delegate', '--contract', t1Contract, '--tier', 'heavy', '--cli', 'kimi', '--resume']);
  assert.strictEqual(resumeKimi.status, 0, `--resume kimi must exit 0 (stderr: ${resumeKimi.stderr})`);
  const kimiArgv = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root, 't1'), 'argv.json'), 'utf8')).argv;
  const kimiSessionIdx = kimiArgv.indexOf('--session');
  assert.ok(kimiSessionIdx !== -1, `kimi relay must receive --session flag: ${JSON.stringify(kimiArgv)}`);
  assert.strictEqual(kimiArgv[kimiSessionIdx + 1], kimiSession, `kimi relay must receive ${kimiSession}`);

  // Case B: codex emits threadId
  const codexThread = 'thread-codex-xyz789';
  layCustomRelay(ctx.relayRoot, 'codex', makeSessionFailRelay('threadId', codexThread));
  const t2Contract = writeContract(ctx.root, 'contract-resume-codex', { task_id: 't2', implementer: 'codex' });
  addTask(ctx.root, ctx.env, t2Contract, 't2');
  const firstCodex = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy', '--cli', 'codex']);
  assert.strictEqual(firstCodex.status, 1);

  layFixtureRelay(ctx.relayRoot, 'codex', 'argv-echo');
  const resumeCodex = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy', '--cli', 'codex', '--resume']);
  assert.strictEqual(resumeCodex.status, 0, `--resume codex must exit 0 (stderr: ${resumeCodex.stderr})`);
  const codexArgv = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root, 't2'), 'argv.json'), 'utf8')).argv;
  const codexSessionIdx = codexArgv.indexOf('--session');
  assert.ok(codexSessionIdx !== -1, `codex relay must receive --session flag: ${JSON.stringify(codexArgv)}`);
  assert.strictEqual(codexArgv[codexSessionIdx + 1], codexThread, `codex relay must receive ${codexThread}`);
});

// --- (8) numeric --timeout normalization and --help ---

test('8. bare numeric --timeout 1800 normalizes to 1800s and --help documents the format', { timeout: 120000 }, () => {
  const ctx = makeContext({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-timeout');
  addTask(ctx.root, ctx.env, contractFile);

  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--timeout', '1800']);
  assert.strictEqual(res.status, 0, `delegate --timeout 1800 must exit 0 (stderr: ${res.stderr})`);
  const argv = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root), 'argv.json'), 'utf8')).argv;
  const timeoutIdx = argv.indexOf('--timeout');
  assert.ok(timeoutIdx !== -1, `relay must receive --timeout flag: ${JSON.stringify(argv)}`);
  assert.strictEqual(argv[timeoutIdx + 1], '1800s', `bare numeric --timeout 1800 must normalize to 1800s (got ${argv[timeoutIdx + 1]})`);

  const help = ctx.run(['delegate', '--help']);
  assert.strictEqual(help.status, 0, `delegate --help must exit 0 (stderr: ${help.stderr})`);
  const helpText = `${help.stdout}\n${help.stderr}`;
  assert.ok(helpText.includes('--timeout'), `delegate --help must mention --timeout:\n${helpText}`);
  assert.match(
    helpText,
    /second|duration|1800s|3600s|30m|h\/m\/s/i,
    `delegate --help must document duration/seconds format for --timeout:\n${helpText}`,
  );
});
