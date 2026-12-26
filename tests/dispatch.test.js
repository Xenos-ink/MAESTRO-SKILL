'use strict';

// P7 — CLI delegation dispatch: acceptance tests for lib/commands/delegate.js
// and lib/delegation/{tiers,dispatch}.js
// (master mission §6.2, §6.4, §6.6, §7/P7; engine matrix
// lib/delegation/capabilities.js).
//
// CLI contract the implementation must meet:
//
//   maestro delegate --contract <file> --tier light|specialized|heavy
//                     [--mode write|read-only] [--cli <key>] [--accept-limitation]
//
//   Exit codes: 0 ok · 1 runtime/implementer failure · 2 usage · 3 gate refusal
//   (gate refusals print the code word on stderr).
//
//   Delegation enablement — BOTH forms must route to the CLI relay:
//     a) `-d` before the command word on the same invocation (the P1 parser
//        collects it into ctx.flags.delegate): `maestro -d delegate ...`;
//     b) a session flag recorded by bare `maestro -d` (no command) in
//        <root>/.maestro/session/current.json as { delegation: "cli", ... };
//        bare `maestro` without -d records delegation "native". A later
//        `maestro delegate ...` without -d then routes through the relay.
//        (Tested in tests/tiers.test.js.)
//
//   Engines: exactly the five vendored keys — claude, codex, kimi, opencode,
//   zcode. Any other --cli value exits 2 and stderr names UNSUPPORTED_ENGINE.
//   With --cli absent the engine is default_cli from <MAESTRO_HOME>/config.json.
//
//   Relay resolution: env MAESTRO_RELAY_ROOT (tests) replaces the repo's
//   delegates/ directory — the relay for engine <key> is
//   <MAESTRO_RELAY_ROOT>/skills/<key>-delegate/scripts/relay.mjs. The relay is
//   spawned as a direct Node child with NO shell:
//     process.execPath [relay, '--brief', <brief>, '--cd', <project root>,
//                       '--out-dir', <run dir>, '--timeout', <t>, ...readOnly]
//   readOnly is the engine's MATRIX cell readOnlyFlag ('--read-only'), appended
//   only when --mode read-only was requested; kimi has readOnly class "none"
//   and flag null.
//
//   Read-only refusal: --mode read-only for an engine whose class is "none"
//   exits 3 with READ_ONLY_UNSUPPORTED on stderr, unless --accept-limitation
//   is given (the run then proceeds, without the flag).
//
//   Relay contract (delegates/skills/kimi-delegate/references/dispatch-and-poll.md):
//   the relay writes <out-dir>/result.json — schema "delegate-relay.result.v1",
//   status completed | failed | timeout | aborted | <cli>_unavailable, plus
//   exitCode, touchedFiles and stderrTail (the last stderr lines on a failed
//   run). Dispatch behaviour:
//     - status completed -> exit 0; stdout is a bounded summary of at most 20
//       non-empty lines and contains the evidence path; the relay's COMPLETE
//       stdout is preserved in <run>/stdout.txt (every line, unbounded).
//     - any other status -> exit 1; the failure is never swallowed: stdout
//       names the status word, prints the stderrTail lines and the run dir
//       path (project-relative, forward slashes, like lib/core/evidence.js).
//     - the relay died without result.json -> exit 1; the word INTERRUPTED is
//       printed (stdout or stderr).
//
//   Evidence layout (§6.4; lib/core/evidence.js): .maestro/evidence/<phase>/<task>/
//   with brief.md (written by maestro from the contract) and run/ holding
//   result.json, stdout.txt, stderr.txt. <task> is the contract's field 1
//   task_id, looked up in the task registry (maestro task add); <phase> is
//   that task's phase. A refused dispatch creates no run/ directory anywhere.
//
//   Plan gate (§6.6 + Commander decision 2026-11-17): the heavy tier — and any
//   tier whose scope writes product files — needs plan ∈ {approved, frozen},
//   the mission state executing AND the task's phase in_progress (the same
//   rule hooks/core/guard.js applies to subagent writes, and the order of the
//   approved lifecycle: select phase objective, create atomic tasks, then
//   delegate); otherwise exit 3 PLAN_NOT_APPROVED — before any relay is
//   spawned and before any run dir is created. The tests walk each project far
//   enough that the gate under test is the only one that can fire, so the
//   refusal order never matters.
//
//   Contracts: variants of tests/fixtures/contracts/valid.json (same nine
//   fields, task_id "t1"). The read-only and engine-refusal variants omit the
//   optional "implementer" metadata so the engine can only come from
//   --cli/default_cli — that pins config.json as the source.
//
//   Fake relays (tests/fixtures/fake-relay/*.mjs) honour exactly the relay CLI
//   (--brief/--cd/--out-dir/--timeout/--read-only). Each test copies the fake
//   it needs to <MAESTRO_HOME>/relay-fixture/skills/<key>-delegate/scripts/
//   relay.mjs and points MAESTRO_RELAY_ROOT there — no real agent CLI is ever
//   run. The relay root must live OUTSIDE the project: dispatch refuses an
//   override inside it (RELAY_ROOT_INSIDE_PROJECT, exit 3), so the fixture
//   goes into the withHome temp home (outside the project, cleaned up with it).
//
// Current state: the P7 implementation and the security hardening are landed
// (lib/commands/delegate.js, lib/delegation/{tiers,dispatch}.js, lib/core/
// phases.js): `task add` needs state executing AND the phase in_progress (M2),
// and MAESTRO_RELAY_ROOT inside the project is refused (D3). The walks below
// order `phase start` before `task add`, and the test that faces the plan
// gate with a non-executing mission moves the mission to suspended AFTER
// registering the task — with M2, a task cannot exist in state planning any
// more, so suspended is the closest reachable non-executing state.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');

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

// Only attachments for `maestro phase evidence` (the CLI runs the phase
// file's verification commands itself); the caller's log must merely exist
// and the report must be non-empty.
const CALLER_VERIFY_LOG = 'exit 0 node acceptance/phase-01.test.js\n';
const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nDelegation gate phase report.\n';
// The native-route implementer report and the independent review report (the
// lifecycle a task rides before `phase evidence` can record anything).
const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report, written at the evidence path the brief named.\n';
const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

function phaseFileText(acceptancePath, id = '01') {
  return [
    `# PHASE-${id} — Demo phase`,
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
    `- ${acceptancePath}`,
    '',
    '## Verification commands',
    `- node ${acceptancePath}`,
    '',
    '## Atomic tasks',
    '- t1: make the acceptance test pass',
    '',
    '## Evidence',
    `- .maestro/evidence/${id}/`,
    '',
  ].join('\n');
}

// --- small helpers -------------------------------------------------------------

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `walk: ${what} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function assertGateRefusal(res, code) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr names ${code}: ${res.stderr}`);
}

// True when hay names relPath in any form: relative with forward slashes, the
// platform separator form, or absolute (as lib/core/evidence.js rel() prints
// forward slashes regardless of platform).
function mentionsPath(hay, root, relPath) {
  return (
    hay.includes(relPath) ||
    hay.includes(relPath.split('/').join(path.sep)) ||
    hay.includes(path.resolve(root, relPath))
  );
}

function hasDirNamed(base, rel, name) {
  const dir = path.join(base, rel);
  if (!fs.existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === name) return true;
      stack.push(path.join(current, entry.name));
    }
  }
  return false;
}

function hasFileNamed(base, rel, name) {
  const dir = path.join(base, rel);
  if (!fs.existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        if (entry.name === name) return true;
        continue;
      }
      stack.push(path.join(current, entry.name));
    }
  }
  return false;
}

// Variant of tests/fixtures/contracts/valid.json written into the project;
// patch overrides fields, omitImplementer drops the optional metadata.
function writeContract(root, name, patch = {}, { omitImplementer = false } = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  if (omitImplementer) delete doc.implementer;
  Object.assign(doc, patch);
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// Copies a fake relay to <relayRoot>/skills/<key>-delegate/scripts/relay.mjs.
// relayRoot must be OUTSIDE the project (RELAY_ROOT_INSIDE_PROJECT).
function layRelay(relayRoot, key, fake) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(FAKE_RELAY_DIR, `${fake}.mjs`), dest);
  return relayRoot;
}

const runDir = (root) => path.join(root, '.maestro', 'evidence', '01', 't1', 'run');

// A fresh temp project with its own MAESTRO_HOME, the discovery fixture and a
// MAESTRO_RELAY_ROOT holding the requested fakes. The relay fixture lives in
// the temp home — outside the project, which dispatch requires (D3) — and is
// cleaned up with the home. ctx.run(args) runs the CLI inside that project
// with all three env vars set.
function context({ relayFor = {} } = {}) {
  const root = mkProject();
  return withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-fixture');
    for (const [key, fake] of Object.entries(relayFor)) layRelay(relayRoot, key, fake);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    return { root, home, env, run(args) { return runCli(args, { cwd: root, env }); } };
  });
}

function completeWizard(ctx, key) {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard --answer default-cli=${key}`);
}

// Lifecycle walks (the phases.test.js pattern; landed commands only). The
// walk leaves phase 01 in_progress — task add and CLI/heavy delegation
// require that (M2: task add needs the phase in_progress, delegation needs
// plan approved|frozen, state executing AND the phase in_progress).
function walkToExecuting(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  // The acceptance-test file is on disk (written above), so `phase start`
  // cannot hit TESTS_MISSING; after it, phase 01 is in_progress.
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function addTask(root, env, contractFile) {
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], `maestro task add 01 t1 (${contractFile})`);
}

// The no-phase-in_progress walk: a SECOND phase is registered before the
// freeze (a frozen plan admits no new phase), started — `task add` needs the
// phase in_progress (M2), so the tasks must live in a phase that is started —
// and then moved out of in_progress the lifecycle way: t1 is delegated, its
// report returned, reviewed and accepted, and only then is the phase evidence
// recorded (the NO_TASKS gate refuses it any earlier). PHASE-01 is never
// started, so the walk ends executing with NO phase in_progress while the
// open task t2 still lives in phase 02 (evidence_collected).
function walkToExecutingNoPhaseInProgress(root, env, { t1Contract, t2Contract }) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'PHASE-02.md'), phaseFileText('acceptance/phase-02.test.js', '02'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-02.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['phase', 'new', '02', '--file', 'PHASE-02.md'], 'maestro phase new 02');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '02'], 'maestro phase start 02');
  runOk(root, env, ['task', 'add', '02', 't1', '--contract', t1Contract], 'maestro task add 02 t1');
  runOk(root, env, ['task', 'add', '02', 't2', '--contract', t2Contract], 'maestro task add 02 t2');
  // t1 through the whole lifecycle (native route: no relay, no run dir), so
  // `phase evidence 02` records after an accepted task — the lifecycle order.
  runOk(root, env, ['delegate', '--contract', t1Contract, '--tier', 'heavy'], 'maestro delegate t1 (native)');
  const reportAbs = path.join(root, '.maestro', 'evidence', '02', 't1', 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
  const reviewReport = path.join(root, 'review-t1.md');
  writeFileIfMissing(reviewReport, REVIEW_REPORT_TEXT);
  runOk(root, env, ['review', 'diff', 't1'], 'maestro review diff t1');
  runOk(root, env, ['review', 'verify', 't1'], 'maestro review verify t1');
  runOk(
    root,
    env,
    ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport],
    'maestro review independent t1',
  );
  runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
  const verifyLog = path.join(root, 'verify.log');
  fs.writeFileSync(verifyLog, CALLER_VERIFY_LOG);
  const report = path.join(root, 'PHASE-REPORT-02.md');
  fs.writeFileSync(report, PHASE_REPORT_TEXT);
  runOk(
    root,
    env,
    ['phase', 'evidence', '02', '--verify-log', verifyLog, '--report', report],
    'maestro phase evidence 02',
  );
}

// --- the plan gate ----------------------------------------------------------------

// M2 makes a task impossible in state planning (task add needs state executing
// and the phase in_progress), so the closest reachable non-executing scene is:
// register the task while executing, then suspend the mission (every
// non-terminal state may go to suspended). The gate under test is unchanged —
// the plan gate refuses any mission that is not executing with an approved
// plan before the relay is spawned — and the name keeps the original intent.
test('heavy delegate in state suspended exits 3 PLAN_NOT_APPROVED and no run dir is created', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  addTask(ctx.root, ctx.env, writeContract(ctx.root, 'contract-heavy'));
  runOk(ctx.root, ctx.env, ['state', 'transition', 'suspended', '--reason', 'walk'], 'state -> suspended');
  const res = ctx.run(['-d', 'delegate', '--contract', path.join(ctx.root, 'contract-heavy.json'), '--tier', 'heavy']);
  assertGateRefusal(res, 'PLAN_NOT_APPROVED');
  assert.strictEqual(fs.existsSync(runDir(ctx.root)), false, 'no run dir is created for the refused dispatch');
  assert.ok(!hasDirNamed(ctx.root, '.maestro/evidence', 'run'), 'no run directory anywhere under .maestro/evidence');
  assert.ok(!hasFileNamed(ctx.root, '.maestro/evidence', 'argv.json'), 'the relay was never spawned');
});

// --- the phase-in_progress part of the plan gate -------------------------------------

// `task add` needs the phase in_progress (M2), so the delegated task lives in
// a SECOND phase: PHASE-02 is registered before the freeze and moved out of
// in_progress the lifecycle way (t1 accepted, evidence recorded — the only
// landed transition out of in_progress). With PHASE-01 never started, the
// mission is executing with NO phase in_progress, and the open task t2 sits
// in a phase that is no longer in_progress.
test('heavy delegate while executing but with no phase in_progress exits 3 PLAN_NOT_APPROVED and creates no run dir', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  const t1Contract = writeContract(ctx.root, 'contract-no-phase');
  const t2Contract = writeContract(ctx.root, 'contract-no-phase-t2', { task_id: 't2' });
  walkToExecutingNoPhaseInProgress(ctx.root, ctx.env, { t1Contract, t2Contract });
  const res = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy']);
  assertGateRefusal(res, 'PLAN_NOT_APPROVED');
  assert.strictEqual(
    fs.existsSync(path.join(ctx.root, '.maestro', 'evidence', '02', 't2', 'run')),
    false,
    'no run dir is created for the refused dispatch',
  );
  assert.ok(!hasDirNamed(ctx.root, '.maestro/evidence', 'run'), 'no run directory anywhere under .maestro/evidence');
  assert.ok(!hasFileNamed(ctx.root, '.maestro/evidence', 'argv.json'), 'the relay was never spawned');
});

// --- failure surfacing --------------------------------------------------------------

test('fake relay status failed exits 1: stdout names failed, the stderrTail and the run path', () => {
  const ctx = context({ relayFor: { kimi: 'failed' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-failed');
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(res.status, 1, `exit 1 for a failed relay run (stderr: ${res.stderr})`);
  assert.ok(res.stdout.includes('failed'), `stdout names the status failed: ${res.stdout}`);
  assert.ok(
    res.stdout.includes('simulated failure line 7'),
    `stdout carries the relay's stderrTail lines: ${res.stdout}`,
  );
  assert.ok(
    mentionsPath(res.stdout, ctx.root, '.maestro/evidence/01/t1/run'),
    `stdout names the run path: ${res.stdout}`,
  );
  const resultJson = JSON.parse(fs.readFileSync(path.join(runDir(ctx.root), 'result.json'), 'utf8'));
  assert.strictEqual(resultJson.schema, 'delegate-relay.result.v1');
  assert.strictEqual(resultJson.status, 'failed');
  assert.ok(fs.existsSync(path.join(runDir(ctx.root), 'stderr.txt')), 'run/stderr.txt is kept');
});

test('fake relay exits without result.json exits 1 INTERRUPTED', () => {
  const ctx = context({ relayFor: { kimi: 'crash' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-crash');
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(res.status, 1, `exit 1 when the relay leaves no result.json (stderr: ${res.stderr})`);
  const combined = `${res.stdout}\n${res.stderr}`;
  assert.ok(combined.includes('INTERRUPTED'), `the run is reported as INTERRUPTED: ${combined}`);
  assert.strictEqual(
    fs.existsSync(path.join(runDir(ctx.root), 'result.json')),
    false,
    'the crash left no result.json and dispatch invented none',
  );
});

// --- success: bounded summary, complete stdout.txt ----------------------------------

test('success stdout is at most 20 lines, contains the evidence path and run/stdout.txt holds every noise line', () => {
  const ctx = context({ relayFor: { kimi: 'ok' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-ok');
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(res.status, 0, `a completed relay run exits 0 (stderr: ${res.stderr})`);
  const lines = res.stdout.split(/\r?\n/).filter((line) => line.trim() !== '');
  assert.ok(lines.length <= 20, `success stdout stays within 20 lines (got ${lines.length}): ${res.stdout}`);
  assert.ok(
    mentionsPath(res.stdout, ctx.root, '.maestro/evidence/01/t1'),
    `stdout contains the evidence path: ${res.stdout}`,
  );
  const stdoutTxt = fs.readFileSync(path.join(runDir(ctx.root), 'stdout.txt'), 'utf8');
  const noise = stdoutTxt.split(/\r?\n/).filter((line) => line.includes('fake-relay noise line'));
  assert.ok(noise.length > 100, `run/stdout.txt keeps every noise line (got ${noise.length})`);
  assert.ok(
    fs.existsSync(path.join(ctx.root, '.maestro', 'evidence', '01', 't1', 'brief.md')),
    'brief.md is written from the contract',
  );
  const resultJson = JSON.parse(fs.readFileSync(path.join(runDir(ctx.root), 'result.json'), 'utf8'));
  assert.strictEqual(resultJson.status, 'completed');
});

// --- read-only mode -------------------------------------------------------------------

test('--mode read-only with kimi exits 3 READ_ONLY_UNSUPPORTED unless --accept-limitation', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-ro-kimi', {}, { omitImplementer: true });
  addTask(ctx.root, ctx.env, contractFile);
  const refused = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--mode', 'read-only']);
  assertGateRefusal(refused, 'READ_ONLY_UNSUPPORTED');
  assert.strictEqual(fs.existsSync(runDir(ctx.root)), false, 'the refusal spawns no relay (no run dir)');

  const accepted = ctx.run([
    '-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--mode', 'read-only', '--accept-limitation',
  ]);
  assert.strictEqual(accepted.status, 0, `--accept-limitation lets the run proceed (stderr: ${accepted.stderr})`);
  const echoed = JSON.parse(fs.readFileSync(path.join(runDir(ctx.root), 'argv.json'), 'utf8'));
  assert.ok(
    !echoed.argv.includes('--read-only'),
    `kimi (read-only class none) is dispatched without the flag: ${JSON.stringify(echoed.argv)}`,
  );
});

test('--mode read-only with claude passes --read-only to the relay; with --cli absent the default_cli from config.json is used', () => {
  const ctx = context({ relayFor: { claude: 'argv-echo' } });
  completeWizard(ctx, 'claude');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-ro-claude', {}, { omitImplementer: true });
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--mode', 'read-only']);
  assert.strictEqual(res.status, 0, `claude (cli-enforced) takes --mode read-only (stderr: ${res.stderr})`);
  const echoed = JSON.parse(fs.readFileSync(path.join(runDir(ctx.root), 'argv.json'), 'utf8'));
  assert.ok(echoed.argv.includes('--read-only'), `the relay receives --read-only: ${JSON.stringify(echoed.argv)}`);
  for (const flag of ['--brief', '--cd', '--out-dir']) {
    assert.ok(echoed.argv.includes(flag), `the relay is invoked with ${flag}: ${JSON.stringify(echoed.argv)}`);
  }
});

// --- engine boundary ---------------------------------------------------------------------

test('--cli grok is refused with exit 2 UNSUPPORTED_ENGINE', () => {
  const ctx = context();
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-grok', {}, { omitImplementer: true });
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--cli', 'grok']);
  assert.strictEqual(res.status, 2, `an engine outside the vendored set is a usage error (stderr: ${res.stderr})`);
  assert.ok(
    res.stderr.includes('UNSUPPORTED_ENGINE'),
    `stderr names the code word UNSUPPORTED_ENGINE: ${res.stderr}`,
  );
  assert.strictEqual(fs.existsSync(runDir(ctx.root)), false, 'nothing was dispatched');
});
