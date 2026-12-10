'use strict';

// P4 — Phase lifecycle with the evidence gate (written before the code).
//
// CLI contract under test (master mission §6.3 phase states, §6.5 PHASE-NN.md,
// §7/P4):
//
//   maestro phase new <NN> --file <PHASE.md>     register the phase (copies the
//                                                given PHASE markdown into
//                                                .maestro/project/phases/PHASE-<NN>.md)
//   maestro phase start <NN>                     pending -> in_progress; refuses
//                                                (exit 3, TESTS_MISSING) unless
//                                                every acceptance-test path named
//                                                in PHASE-<NN>.md exists on disk;
//                                                records their sha256
//   maestro phase evidence <NN> --verify-log <f> --report <f>
//                                                record the phase evidence:
//                                                in_progress -> evidence_collected
//   maestro phase close <NN>                     evidence_collected -> under_review
//                                                -> accepted; refuses (exit 3,
//                                                EVIDENCE_MISSING) unless every
//                                                task of the phase is accepted AND
//                                                a phase evidence record exists
//   maestro task add <NN> <task-id> --contract <file>
//   maestro task accept <task-id>                see tests/review.test.js
//
// PHASE-NN.md format (§6.5; the parser is owned by this phase): markdown with
// `##` sections Objective, Scope, Out of scope, Owned files, Acceptance tests,
// Verification commands, Atomic tasks, Evidence. Acceptance-test and
// verification paths appear as markdown list items under their heading, one
// path per item, relative to the project root, backticks optional. The landed
// P3 gate (lib/core/gates-plan.js) already parses "## Acceptance tests" the
// same way.
//
// Verify-log format (produced by `maestro review verify`, accepted by
// `maestro phase evidence --verify-log`): for each executed command one line
// `exit <code> <command>`, then a final line `exit <overall>` where overall is
// 0 only when every command exited 0. `phase evidence` accepts the log only
// when its final line is exactly `exit 0` (otherwise exit 3 VERIFY_FAILED).
//
// Lifecycle walk used by every test here (and by review/evidence tests): a
// small per-file helper walks the landed P2/P3 commands in their exact order —
// `maestro init`, `maestro state transition <to> --reason walk` for
// goal_defined/analyzing/planning/questions_open/discussing/executing, plus
// `maestro plan submit` and `maestro questions check`. In the landed design
// (lib/core/gates-plan.js) `maestro plan approve --by owner --note owner
// words` PERFORMS discussing->plan_approved itself and `maestro plan freeze`
// PERFORMS plan_approved->plan_frozen itself; raw `state transition` calls for
// those two edges are refused on purpose (in-process authorization only), so
// the walk never issues them. The walk registers the phase with
// `maestro phase new 01 --file PHASE-01.md` (a P4 command) while still in
// discussing and BEFORE `plan freeze`, because freeze records the sha256 of
// PLAN.md and of every .maestro/project/phases/PHASE-NN.md (§6.3); the
// plan_frozen->executing gate then requires one such file whose
// "## Acceptance tests" section lists a test (NO_PHASES otherwise). A
// QUESTIONS.md with zero question blocks is valid (the parser ignores text
// before the first `## Q-` heading) and leaves 0 open questions, so the
// approval gate passes. The walk asserts exit 0 at every step, so a missing
// command fails the walk with a message naming the command; with P2/P3
// landed, the first failing step is the P4-owned `maestro phase new`.
//
// Gate split (matches lib/core/gates-plan.js): the plan_frozen -> executing
// gate requires a phase that DECLARES acceptance tests; the existence check
// on those files belongs to `phase start` (TESTS_MISSING).
//
// File arguments (--file, --contract, --verify-log, --report) may be absolute
// or relative to the CLI working directory.
//
// RED state: the P4 commands are not implemented yet, so each test fails
// inside the walk at the P4-owned `maestro phase new 01` ("unknown command
// \"phase\""); the P2/P3 steps before it already pass.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const validContractPath = path.resolve(__dirname, 'fixtures', 'contracts', 'valid.json');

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

const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report, written at the evidence path the brief named.\n';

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

const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nAll tasks accepted; verification passed.\n';

const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';

function phaseFileText(acceptancePath) {
  return [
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

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

// One subagent post_tool_use attribution line for <root>/<relPath> through the
// real hook entry (hardening round 2): the audit gate of `phase close` accepts
// only subagent/cli attribution, and an actor-main line is a MAIN_WRITE (N13),
// so the walk's one product file — the acceptance test — is attributed by a
// subagent while the phase work is open.
function emitSubagentWrite(root, env, relPath) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-phases-1',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, relPath), content: 'x\n' },
    agent_id: 'impl-01',
  };
  const res = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', 'claude-code', '--event', 'post_tool_use'],
    { cwd: root, env: { ...process.env, ...env }, input: JSON.stringify(payload), encoding: 'utf8' },
  );
  assert.strictEqual(res.status, 0, `post_tool_use hook must succeed: ${res.stderr}`);
}

// Walk a fresh temp project to state=executing with phase 01 registered.
// opts.writeAcceptanceTest (default true) also puts the acceptance-test file
// on disk; set false to test the phase start gate.
// Round-2 walk shape (tests/integrity-hardening2.test.js [A4]): every
// NON-product artifact lives under .maestro/notes/ (audit verify excludes
// .maestro/), so the acceptance test is the only product file and is
// attributed by a subagent post_tool_use line — `phase close` runs
// `maestro audit verify` and refuses AUDIT_NOT_CLEAN on anything else.
function walkToExecuting(root, env, { writeAcceptanceTest = true } = {}) {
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
  const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
  writeFileIfMissing(phaseMd, phaseFileText('acceptance/phase-01.test.js'));
  if (writeAcceptanceTest) {
    writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  }
  // P4 command; runs BEFORE plan freeze so freeze hashes the phase file (§6.3).
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'maestro phase new 01');
  // `plan approve` performs discussing -> plan_approved itself; `plan freeze`
  // performs plan_approved -> plan_frozen itself. Raw `state transition` calls
  // for those two edges are refused on purpose and never issued here.
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  if (writeAcceptanceTest) {
    emitSubagentWrite(root, env, 'acceptance/phase-01.test.js');
  }
}

function walkToPhaseStarted(root, env) {
  walkToExecuting(root, env);
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function addTask(root, env, taskId = 't1') {
  runOk(root, env, ['task', 'add', '01', taskId, '--contract', validContractPath], `maestro task add ${taskId}`);
}

// Native delegation route (hardening round 2, N11): `maestro delegate` without
// -d writes the brief, the test writes the report at the evidence path the
// brief named (as the subagent would), then `maestro task returned` records
// the return — the only route through which `task accept` stays allowed.
function delegateAndReturn(root, env, taskId = 't1') {
  runOk(root, env, ['delegate', '--contract', validContractPath, '--tier', 'heavy'], `maestro delegate ${taskId} (native)`);
  const reportAbs = path.join(root, '.maestro', 'evidence', '01', taskId, 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', taskId, '--report', reportAbs], `maestro task returned ${taskId}`);
}

// Record the review artifacts for a task; each flag skips that artifact so the
// accept gate can be tested one artifact at a time. The report lives under
// .maestro/notes/ so it stays out of the audit verify set.
function reviewTask(root, env, taskId, { diff = true, verify = true, independent = true } = {}) {
  const reportFile = path.join(root, '.maestro', 'notes', `review-${taskId}.md`);
  writeFileIfMissing(reportFile, REVIEW_REPORT_TEXT);
  if (diff) runOk(root, env, ['review', 'diff', taskId], `maestro review diff ${taskId}`);
  if (verify) runOk(root, env, ['review', 'verify', taskId], `maestro review verify ${taskId}`);
  if (independent) {
    runOk(
      root,
      env,
      ['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', reportFile],
      `maestro review independent ${taskId}`,
    );
  }
}

function assertGateRefusal(res, code) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr names ${code}: ${res.stderr}`);
}

// --- phase start gate ----------------------------------------------------------

test('phase start without acceptance tests on disk exits 3 TESTS_MISSING', () => {
  inProject((root, env) => {
    walkToExecuting(root, env, { writeAcceptanceTest: false });
    const res = runCli(['phase', 'start', '01'], { cwd: root, env });
    assertGateRefusal(res, 'TESTS_MISSING');
  });
});

// --- phase close gate ------------------------------------------------------------

test('phase close with all tasks checked but no evidence exits 3 EVIDENCE_MISSING', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    delegateAndReturn(root, env, 't1'); // N11: only a delegated task can be accepted
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
    const res = runCli(['phase', 'close', '01'], { cwd: root, env });
    assertGateRefusal(res, 'EVIDENCE_MISSING');
  });
});

test('phase close with evidence passes', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    delegateAndReturn(root, env, 't1'); // N11: only a delegated task can be accepted
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
    const verifyLog = path.join(root, '.maestro', 'notes', 'verify.log');
    fs.writeFileSync(verifyLog, PASSING_VERIFY_LOG);
    const report = path.join(root, '.maestro', 'notes', 'PHASE-REPORT-01.md');
    fs.writeFileSync(report, PHASE_REPORT_TEXT);
    runOk(
      root,
      env,
      ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', report],
      'maestro phase evidence 01',
    );
    runOk(root, env, ['phase', 'close', '01'], 'maestro phase close 01');
  });
});
