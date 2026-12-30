'use strict';

// PHASE-01 t2 — acceptance tests for PHASE-03 (state and integrity
// hardening), findings A1-03, A1-04, A1-06, A1-09 and A1-11 of
// .maestro/session/analysis/a1-gaps.md. Written test-first: each test fails
// on the current code for the gap it names and passes once phase 03 lands.
//
// Channels: the CLI is spawned as in tests/state.test.js and
// tests/phases.test.js (runCli from tests/helpers.js, temp project, temp
// MAESTRO_HOME); the guard is reached through the real hook entry as in
// tests/acceptance/p02-guard.test.js. A gate refusal is exit 3 with the code
// word on stderr. Where the audit fixes no refusal code (A1-03), the test
// asserts exit 3 and an unchanged state instead of a code name.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const projectDir = (root) => path.join(root, '.maestro', 'project');
const statePath = (root) => path.join(projectDir(root), 'state.json');
const historyPath = (root) => path.join(projectDir(root), 'history.jsonl');
const readState = (root) => JSON.parse(fs.readFileSync(statePath(root), 'utf8'));

// GOAL.md and the phase file are in the phase-04 shape (GOAL sections, a
// runnable SC-01, `## Goal criteria` citing it; see p04-doctrine.test.js), so
// the walks keep passing once GOAL.md becomes a hard gate.
const GOAL_TEXT = [
  '# GOAL — demo',
  '',
  '## Request',
  'Write the demo util module.',
  '',
  '## Intent',
  '- Literal ask: write src/util.js.',
  '- Underlying need: the phase 01 test passes.',
  '',
  '## End result',
  'src/util.js exists and its test passes.',
  '',
  '## Problem',
  'There is no util module.',
  '',
  '## What exists now',
  'An empty repository.',
  '',
  '## Constraints',
  '- Node >= 18; no new dependencies.',
  '',
  '## Must not be touched',
  '- package.json',
  '',
  '## Success criteria',
  '- SC-01: `node -e "process.exit(0)"` exits 0',
  '',
].join('\n');
const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';
const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the demo.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing.',
  '',
  '## Architecture',
  '- One CLI over lib/ modules.',
  '',
  '## Phases index',
  '- PHASE-01 — Demo phase — SC-01 — depends on none — acceptance/phase-01.test.js',
  '',
  '## Risks',
  '- None known.',
  '',
  '## Verification strategy',
  '- node --test',
  '',
].join('\n');
const ACCEPTANCE_TEST_TEXT = "'use strict';\nrequire('node:assert').ok(true);\n";

function phaseFileText(acceptancePath) {
  return [
    '# PHASE-01 — Demo phase',
    '',
    '## Objective',
    'Demo.',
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
    `- ${acceptancePath}`,
    '',
    '## Verification commands',
    `- node ${acceptancePath}`,
    '',
    '## Atomic tasks',
    '- t1: make the acceptance test pass',
    '',
    '## Evidence',
    '- .maestro/evidence/01/',
    '',
  ].join('\n');
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

// init -> ... -> discussing, with PLAN.md, QUESTIONS.md and the phase 01
// source file (.maestro/notes/PHASE-01.md) on disk. With registerPhase, phase
// 01 is registered and the plan submitted while planning (the phase-04 order:
// the phase cites SC-01 before `plan submit` checks the trace).
function walkToDiscussing(root, env, registerPhase = false) {
  runOk(root, env, ['init']);
  writeFile(path.join(projectDir(root), 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  writeFile(path.join(projectDir(root), 'PLAN.md'), PLAN_TEXT);
  writeFile(path.join(projectDir(root), 'QUESTIONS.md'), QUESTIONS_TEXT);
  const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
  writeFile(phaseMd, phaseFileText('acceptance/phase-01.test.js'));
  writeFile(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  if (registerPhase) {
    runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
    runOk(root, env, ['plan', 'submit']);
  }
  for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  return phaseMd;
}

// ... -> executing with phase 01 in_progress (the walk of tests/phases.test.js).
function walkToPhaseStarted(root, env) {
  walkToDiscussing(root, env, true);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  runOk(root, env, ['phase', 'start', '01']);
}

// --- A1-03 -------------------------------------------------------------------

test('A1-03: an edited previous_state cannot make a resume from suspended jump to an unrecorded state', () => {
  inProject((root, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['state', 'transition', 'suspended', '--reason', 'x']);
    const tampered = { ...readState(root), previous_state: 'executing' };
    fs.writeFileSync(statePath(root), `${JSON.stringify(tampered, null, 2)}\n`);

    const res = runCli(['state', 'transition', 'executing', '--reason', 'resume'], { cwd: root, env });
    assert.strictEqual(res.status, 3, `resume to an unrecorded state must be refused with exit 3 (got ${res.status}); stdout: ${res.stdout}`);
    assert.strictEqual(readState(root).state, 'suspended', 'the refused resume must leave the state suspended');
  });
});

test('A1-03 control: an untampered suspend/resume returns to the recorded state', () => {
  inProject((root, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['state', 'transition', 'suspended', '--reason', 'x']);
    runOk(root, env, ['state', 'transition', 'initialized', '--reason', 'resume']);
    assert.strictEqual(readState(root).state, 'initialized');
    runOk(root, env, ['status']);
  });
});

// --- A1-04 -------------------------------------------------------------------

// One child process: wait for the shared start time, then append `count`
// history events through lib/core/history.js (the audit's repro).
const APPENDER = `
const history = require(process.argv[1]);
const [root, startAt, count] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
while (Date.now() < startAt) {}
for (let i = 0; i < count; i++) history.appendEvent('RACE', { pid: process.pid, i }, { root });
`;

function runAppender(root, env, startAt, count) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', APPENDER, path.join(repoRoot, 'lib', 'core', 'history.js'), root, String(startAt), String(count)], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

test('A1-04: parallel processes appending history leave a valid chain (no TAMPER_DETECTED afterwards)', async () => {
  const root = mkProject();
  await withHome(async (home, env) => {
    runOk(root, env, ['init']);
    const initialCount = fs.readFileSync(historyPath(root), 'utf8').split('\n').filter((l) => l.trim() !== '').length;
    const N = 6;
    const PER = 5;
    const startAt = Date.now() + 2000;
    const results = await Promise.all(Array.from({ length: N }, () => runAppender(root, env, startAt, PER)));

    const failed = results.filter((r) => r.status !== 0);
    const firstErrors = failed.map((r) => (/^\w*Error.*$/m.exec(r.stderr) || [r.stderr.trim()])[0]);
    assert.strictEqual(failed.length, 0, `every concurrent append must succeed; ${failed.length}/${N} failed: ${firstErrors.join(' | ')}`);
    const status = runCli(['status'], { cwd: root, env });
    assert.strictEqual(status.status, 0, `maestro status after the race must exit 0 (got ${status.status}); stderr: ${status.stderr}`);
    const lines = fs.readFileSync(historyPath(root), 'utf8').split('\n').filter((l) => l.trim() !== '');
    assert.strictEqual(lines.length, initialCount + N * PER, 'history must hold the initial lines plus every appended event');
  });
});

// --- A1-06 -------------------------------------------------------------------

function runHook(payload, { cwd, env }) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'pre_tool_use'], {
    cwd,
    env,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  const out = res.stdout.trim();
  const parsed = out.startsWith('{') ? JSON.parse(out) : null;
  return parsed && parsed.decision === 'block' ? parsed : null;
}

function writePayload(root, file, agentId) {
  const payload = {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-p03-integrity',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: file, content: '{}\n' },
  };
  if (agentId) payload.agent_id = agentId;
  return payload;
}

function expectCliOnly(denied, label) {
  assert.ok(denied, `${label}: expected deny CLI_ONLY_FILE, got allow`);
  assert.ok(String(denied.reason).includes('CLI_ONLY_FILE'), `${label}: deny must name CLI_ONLY_FILE (reason: ${denied.reason})`);
}

test('A1-06: UNC admin-share aliases of .maestro/project/state.json are classified CLI-only', { skip: process.platform !== 'win32' && 'Windows-only path forms' }, () => {
  inProject((root, env) => {
    runOk(root, env, ['init']);
    const real = fs.realpathSync.native(root);
    const drive = real[0];
    const tail = `${real.slice(3)}\\.maestro\\project\\state.json`;
    const escapeEnv = { ...env, MAESTRO_ALLOW_MAIN_WRITE: '1' };
    const plainEnv = { ...env };
    delete plainEnv.MAESTRO_ALLOW_MAIN_WRITE;

    // Control: the local spelling is CLI-only even with the owner escape.
    expectCliOnly(runHook(writePayload(root, statePath(root)), { cwd: root, env: escapeEnv }), 'A1-06 control local path');

    const aliases = [
      `\\\\localhost\\${drive}$\\${tail}`,
      `\\\\127.0.0.1\\${drive}$\\${tail}`,
      `\\\\?\\UNC\\localhost\\${drive}$\\${tail}`,
    ];
    for (const alias of aliases) {
      expectCliOnly(runHook(writePayload(root, alias), { cwd: root, env: escapeEnv }), `A1-06 main + escape ${alias}`);
    }
    expectCliOnly(runHook(writePayload(root, aliases[0], 'impl-01'), { cwd: root, env: plainEnv }), `A1-06 subagent ${aliases[0]}`);
  });
});

// --- A1-09 -------------------------------------------------------------------

// Preload for a CLI child: the CRASH_AT-th write, append or rename onto a file
// whose basename is CRASH_FILE kills the process (exit 99) before it happens.
// Limitation: process.exit still runs process.on('exit') handlers, which a
// real kill does not, so recovery must not live in an exit handler.
const CRASH_PRELOAD = `
const fs = require('node:fs');
const path = require('node:path');
const target = process.env.P03_CRASH_FILE;
let left = Number(process.env.P03_CRASH_AT);
function hit(file) {
  if (typeof file === 'string' && path.basename(file).toLowerCase() === target && --left === 0) process.exit(99);
}
const rename = fs.renameSync;
fs.renameSync = function (from, to) { hit(to); return rename.apply(this, arguments); };
const write = fs.writeFileSync;
fs.writeFileSync = function (file) { hit(file); return write.apply(this, arguments); };
const append = fs.appendFileSync;
fs.appendFileSync = function (file) { hit(file); return append.apply(this, arguments); };
`;

function runCrashing(root, env, args, file, at) {
  const preload = path.join(root, '.maestro', 'notes', 'crash-preload.js');
  writeFile(preload, CRASH_PRELOAD);
  const res = spawnSync(process.execPath, ['-r', preload, BIN, ...args], {
    cwd: root,
    env: { ...env, P03_CRASH_FILE: file, P03_CRASH_AT: String(at) },
    encoding: 'utf8',
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function phaseRegistered(root, id) {
  const file = path.join(projectDir(root), 'phases.json');
  return fs.existsSync(file) && Boolean((JSON.parse(fs.readFileSync(file, 'utf8')).phases || {})[id]);
}

// Each write point of `phase new` (history append, state.json, phases.json),
// in a fresh project. A point whose crash never fires (the command exits 0
// because a fix has fewer writes) is skipped; the phases.json point must fire.
const PHASES_SAVE_POINTS = [
  ['history.jsonl', 1, false],
  ['state.json', 1, false],
  ['phases.json', 1, true],
];
for (const [file, at, required] of PHASES_SAVE_POINTS) {
  test(`A1-09: a crash at write ${at} onto ${file} in phase new (phase-file copy + phases.save) leaves a project that loads and can still register the phase`, (t) => {
    inProject((root, env) => {
      runOk(root, env, ['init']);
      const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
      writeFile(phaseMd, phaseFileText('acceptance/phase-01.test.js'));

      const crashed = runCrashing(root, env, ['phase', 'new', '01', '--file', phaseMd], file, at);
      if (crashed.status === 0 && !required) {
        t.skip(`phase new no longer writes ${file} (write ${at})`);
        return;
      }
      assert.strictEqual(crashed.status, 99, `the simulated crash must hit write ${at} onto ${file} (got exit ${crashed.status}); stderr: ${crashed.stderr}`);

      const status = runCli(['status'], { cwd: root, env });
      assert.strictEqual(status.status, 0, `maestro status after the crash must exit 0 (rolled back or forward; got ${status.status}); stderr: ${status.stderr}`);
      if (!phaseRegistered(root, '01')) runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
      runOk(root, env, ['status']);
    });
  });
}

// Each write point of `plan approve` (history append, the transition's
// state.json write, the second state.json write).
for (const [file, at] of [['history.jsonl', 1], ['state.json', 1], ['state.json', 2]]) {
  test(`A1-09: a crash at write ${at} onto ${file} in plan approve leaves a project that loads and can still be approved`, () => {
    inProject((root, env) => {
      walkToDiscussing(root, env, true);
      const approve = ['plan', 'approve', '--by', 'owner', '--note', 'owner words'];

      const crashed = runCrashing(root, env, approve, file, at);
      assert.ok([0, 99].includes(crashed.status), `plan approve: exit ${crashed.status}; stderr: ${crashed.stderr}`);

      const after = readState(root);
      assert.ok(
        !(after.state === 'plan_approved' && after.plan === 'draft'),
        `a crash after the transition must not leave state plan_approved with plan draft (state ${after.state}, plan ${after.plan})`,
      );
      const status = runCli(['status'], { cwd: root, env });
      assert.strictEqual(status.status, 0, `maestro status after the crash must exit 0 (rolled back or forward; got ${status.status}); stderr: ${status.stderr}`);
      if (readState(root).state !== 'plan_approved') runOk(root, env, approve);
      const final = readState(root);
      assert.strictEqual(final.state, 'plan_approved', 'the plan must end approved');
      assert.strictEqual(final.plan, 'approved', 'the plan field must end approved');
      runOk(root, env, ['status']);
    });
  });
}

// --- A1-11 -------------------------------------------------------------------

function caseInsensitiveFs(dir) {
  const probe = path.join(dir, 'p03-Case-Probe');
  fs.writeFileSync(probe, '');
  try {
    return fs.existsSync(path.join(dir, 'P03-CASE-PROBE'));
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

function contractFor(root, taskId) {
  const file = path.join(root, '.maestro', 'notes', `contract-${taskId}-${taskId === taskId.toLowerCase() ? 'lower' : 'upper'}.json`);
  const doc = { ...JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')), task_id: taskId };
  writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

test('A1-11: a task id differing only in case from an existing one is refused TASK_ID_CONFLICT', (t) => {
  inProject((root, env) => {
    if (!caseInsensitiveFs(root)) {
      t.skip('the temp filesystem is case-sensitive');
      return;
    }
    walkToPhaseStarted(root, env);
    runOk(root, env, ['task', 'add', '01', 'T1', '--contract', contractFor(root, 'T1')]);
    const before = fs.readFileSync(path.join(projectDir(root), 'phases.json'), 'utf8');

    const res = runCli(['task', 'add', '01', 't1', '--contract', contractFor(root, 't1')], { cwd: root, env });
    assert.strictEqual(res.status, 3, `task add t1 after T1 must exit 3 (got ${res.status}); stdout: ${res.stdout}`);
    assert.ok(/TASK_ID_CONFLICT/.test(res.stderr), `refusal must name TASK_ID_CONFLICT; stderr: ${res.stderr}`);
    assert.strictEqual(fs.readFileSync(path.join(projectDir(root), 'phases.json'), 'utf8'), before, 'the refusal must not change phases.json');
  });
});
