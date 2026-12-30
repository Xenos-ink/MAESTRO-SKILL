'use strict';

// P4 — Review gate (written before the code).
//
// CLI contract under test (master mission §6.3 task states, §7/P4):
//
//   maestro review diff <task-id>
//       Runs `git diff` itself in the project root, stores the output as
//       .maestro/evidence/<phase>/<task>/diff.patch and its sha256. An empty
//       working tree yields an empty diff.patch — the stored artifact is what
//       the accept gate checks.
//   maestro review verify <task-id>
//       Runs every command of contract field 7 (verification) itself, with the
//       system shell and cwd = project root, and stores .maestro/evidence/
//       <phase>/<task>/verify.log. Verify-log format: one line
//       `exit <code> <command>` per executed command, then a final line
//       `exit <overall>` (0 only when every command exited 0).
//       Exit codes: 0 when every command passed; 1 when any command failed
//       (runtime failure — the log still records the non-zero exits; a
//       failure is never swallowed).
//   maestro review independent <task-id> --reviewer <id> --report <file>
//       Records the independent review. --report must point to an existing
//       file; its content is stored as review.md. A reviewer equal to the
//       contract's optional "implementer" metadata is refused: exit 3,
//       REVIEWER_NOT_INDEPENDENT.
//   maestro task accept <task-id>
//       Refuses (exit 3, REVIEW_INCOMPLETE, naming the missing artifact:
//       diff / verify / independent) unless all three artifacts exist;
//       refuses (exit 3, VERIFY_FAILED) when verify.log records a non-zero
//       exit.
//   maestro task add <NN> <task-id> --contract <file>   (see tests/phases.test.js)
//
// Each test walks a fresh temp project to state=executing with phase 01
// started (same walk as tests/phases.test.js, in the landed P2/P3 order:
// `plan approve` performs discussing->plan_approved itself, `plan freeze`
// performs plan_approved->plan_frozen itself, and `maestro phase new` runs
// BEFORE `plan freeze` so the phase file's sha256 is recorded — every step
// asserted exit 0 so a missing command fails the walk clearly).
// The valid contract fixture declares implementer "kimi"; the independent
// reviewer in the walk is "reviewer-z".
//
// RED state: the P4 commands are not implemented yet, so each test fails
// inside the walk at the P4-owned `maestro phase new 01` ("unknown command
// \"phase\""); the P2/P3 steps before it already pass.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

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

const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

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

function walkToPhaseStarted(root, env) {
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
  // P4 command; runs BEFORE plan freeze so freeze hashes the phase file (§6.3).
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  // `plan approve` performs discussing -> plan_approved itself; `plan freeze`
  // performs plan_approved -> plan_frozen itself. Raw `state transition` calls
  // for those two edges are refused on purpose and never issued here.
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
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

function reviewTask(root, env, taskId, { diff = true, verify = true, independent = true } = {}) {
  const reportFile = path.join(root, `review-${taskId}.md`);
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

function assertGateRefusal(res, code, detail) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr names ${code}: ${res.stderr}`);
  if (detail) {
    assert.ok(res.stderr.includes(detail), `stderr names "${detail}": ${res.stderr}`);
  }
}

// --- accept requires all three review artifacts ------------------------------

test('task accept without review diff exits 3 REVIEW_INCOMPLETE naming diff', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    reviewTask(root, env, 't1', { diff: false });
    const res = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assertGateRefusal(res, 'REVIEW_INCOMPLETE', 'diff');
  });
});

test('task accept without review verify exits 3 REVIEW_INCOMPLETE naming verify', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    reviewTask(root, env, 't1', { verify: false });
    const res = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assertGateRefusal(res, 'REVIEW_INCOMPLETE', 'verify');
  });
});

test('task accept without review independent exits 3 REVIEW_INCOMPLETE naming independent', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    runOk(root, env, ['effort', 'max'], 'maestro effort max');
    addTask(root, env, 't1');
    reviewTask(root, env, 't1', { independent: false });
    const res = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assertGateRefusal(res, 'REVIEW_INCOMPLETE', 'independent');
  });
});

// --- a failing verification command ------------------------------------------

test('verify with a failing command records exit≠0 and blocks accept', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const failing = JSON.parse(fs.readFileSync(validContractPath, 'utf8'));
    failing.verification = ['node -e "process.exit(1)"'];
    const contractFile = path.join(root, 'contract-t1.json');
    fs.writeFileSync(contractFile, `${JSON.stringify(failing, null, 2)}\n`);
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add t1');

    const res = runCli(['review', 'verify', 't1'], { cwd: root, env });
    assert.strictEqual(res.status, 3, `verify exits 3 on a failing command (stderr: ${res.stderr})`);
    assert.ok(res.stderr.length > 0, 'the failure is reported on stderr, never swallowed');

    const verifyLog = path.join(root, '.maestro', 'evidence', '01', 't1', 'verify.log');
    assert.ok(fs.existsSync(verifyLog), `verify.log recorded at ${verifyLog}`);
    const log = fs.readFileSync(verifyLog, 'utf8');
    assert.ok(log.includes('process.exit(1)'), `verify.log records the failing command: ${log}`);
    const lastLine = log.trimEnd().split('\n').pop();
    assert.strictEqual(lastLine, 'exit 1', `verify.log ends with the overall exit code: ${log}`);

    reviewTask(root, env, 't1', { verify: false });
    const acc = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assertGateRefusal(acc, 'VERIFY_FAILED');
  });
});

// --- reviewer independence -----------------------------------------------------

test('reviewer equal to implementer rejected', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1'); // fixture contract declares implementer "kimi"
    delegateAndReturn(root, env, 't1'); // N11: only a delegated task can be accepted
    reviewTask(root, env, 't1', { independent: false });
    const reportFile = path.join(root, 'review-t1.md');

    const bad = runCli(
      ['review', 'independent', 't1', '--reviewer', 'kimi', '--report', reportFile],
      { cwd: root, env },
    );
    assertGateRefusal(bad, 'REVIEWER_NOT_INDEPENDENT');

    const good = runCli(
      ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reportFile],
      { cwd: root, env },
    );
    assert.strictEqual(good.status, 0, `a different reviewer passes (stderr: ${good.stderr})`);
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
  });
});

test('re-delegating after task rework includes rework reason and review.md path in brief.md', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    delegateAndReturn(root, env, 't1');
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'rework', 't1', '--reason', 'fix missing edge case'], 'maestro task rework t1');
    runOk(root, env, ['delegate', '--contract', validContractPath, '--tier', 'heavy'], 're-delegate t1');
    const brief = fs.readFileSync(path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md'), 'utf8');
    assert.ok(brief.includes('## Rework Instructions'), `expected Rework Instructions in brief:\n${brief}`);
    assert.ok(brief.includes('fix missing edge case'), `expected rework reason in brief:\n${brief}`);
    assert.ok(brief.includes('.maestro/evidence/01/t1/review.md'), `expected review.md path in brief:\n${brief}`);
  });
});

// Field report 2026-11-29: `phase evidence` ran ~20 min and then saved its
// stale copy of phases.json, silently dropping a `task add` made meanwhile.
test('phase evidence keeps a task added while its verification ran (no lost update)', () => {
  inProject((root, env) => {
    const acceptance = path.join(root, 'acceptance', 'phase-01.test.js');
    writeFileIfMissing(
      acceptance,
      [
        "'use strict';",
        "const { spawnSync } = require('node:child_process');",
        'if (process.env.SIDE_TASK_CONTRACT) {',
        "  const r = spawnSync(process.execPath, [process.env.SIDE_BIN, 'task', 'add', '01', 't2', '--contract', process.env.SIDE_TASK_CONTRACT], { stdio: 'inherit' });",
        '  process.exit(r.status);',
        '}',
        '',
      ].join('\n'),
    );
    const c2 = path.join(root, 'c2.json');
    fs.writeFileSync(c2, JSON.stringify({ ...JSON.parse(fs.readFileSync(validContractPath, 'utf8')), task_id: 't2' }));
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    delegateAndReturn(root, env, 't1');
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
    const vl = path.join(root, 'caller-verify.log');
    const rp = path.join(root, 'PHASE-REPORT.md');
    fs.writeFileSync(vl, 'exit 0\n');
    fs.writeFileSync(rp, '# Phase 01 report\n');
    const side = { ...env, SIDE_TASK_CONTRACT: c2, SIDE_BIN: path.resolve(__dirname, '..', 'bin', 'maestro.js') };
    runOk(root, side, ['phase', 'evidence', '01', '--verify-log', vl, '--report', rp], 'maestro phase evidence 01');
    const store = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases.json'), 'utf8'));
    assert.ok(store.tasks.t2, 'the task added during the evidence run is kept');
    assert.strictEqual(store.phases['01'].status, 'evidence_collected');
  });
});

// Field report 2026-11-30: a reviewed task legitimately extended an acceptance
// test; `phase evidence` then refused TESTS_CHANGED with no way forward.
test('phase retest re-hashes an acceptance test a reviewed task extended (owner only)', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    delegateAndReturn(root, env, 't1');
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
    fs.appendFileSync(path.join(root, 'acceptance', 'phase-01.test.js'), '// two new cases from t1\n');
    const vl = path.join(root, 'caller-verify.log');
    const rp = path.join(root, 'PHASE-REPORT.md');
    fs.writeFileSync(vl, 'exit 0\n');
    fs.writeFileSync(rp, '# Phase 01 report\n');
    const args = ['phase', 'evidence', '01', '--verify-log', vl, '--report', rp];
    assertGateRefusal(runCli(args, { cwd: root, env }), 'TESTS_CHANGED');
    assert.strictEqual(runCli(['phase', 'retest', '01'], { cwd: root, env }).status, 2, 'retest needs --by owner and --note');
    const res = runOk(root, env, ['phase', 'retest', '01', '--by', 'owner', '--note', 't1 added two cases'], 'maestro phase retest 01');
    assert.match(res.stdout, /changed: acceptance\/phase-01\.test\.js/);
    runOk(root, env, args, 'maestro phase evidence 01 after retest');
  });
});

test('the brief tells a subagent that cannot write files to reply with the full report', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    runOk(root, env, ['delegate', '--contract', validContractPath, '--tier', 'heavy'], 'maestro delegate t1');
    const brief = fs.readFileSync(path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md'), 'utf8');
    assert.match(brief, /reply with the full report instead; the orchestrator saves your reply verbatim/);
  });
});

// Field report 2026-11-30 (LogicPayroll phase 00): tasks of a later phase
// legitimately extended an acceptance test of a phase whose evidence was
// already recorded; `phase close` refused TESTS_CHANGED and retest accepted
// in_progress only.
test('phase retest also works on an evidence_collected phase and logs it', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');
    delegateAndReturn(root, env, 't1');
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
    const vl = path.join(root, 'caller-verify.log');
    const rp = path.join(root, 'PHASE-REPORT.md');
    fs.writeFileSync(vl, 'exit 0\n');
    fs.writeFileSync(rp, '# Phase 01 report\n');
    runOk(root, env, ['phase', 'evidence', '01', '--verify-log', vl, '--report', rp], 'maestro phase evidence 01');
    fs.appendFileSync(path.join(root, 'acceptance', 'phase-01.test.js'), '// cases added by a later phase\n');
    runOk(root, env, ['audit', 'attribute', 'acceptance/phase-01.test.js', 'PHASE-01.md', 'PHASE-REPORT.md', 'caller-verify.log', 'review-t1.md', '--by', 'owner', '--note', 'reviewed; test scaffolding'], 'audit attribute');
    assertGateRefusal(runCli(['phase', 'close', '01'], { cwd: root, env }), 'TESTS_CHANGED');
    runOk(root, env, ['phase', 'retest', '01', '--by', 'owner', '--note', 'p01t3 and p01t4 extended it'], 'maestro phase retest 01');
    const events = fs.readFileSync(path.join(root, '.maestro', 'project', 'history.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const ev = events.reverse().find((e) => e.data && /re-hashed by owner/.test(e.data.reason || ''));
    assert.ok(ev, 'the retest is in the history');
    assert.strictEqual(ev.data.from, 'evidence_collected');
    assert.strictEqual(ev.data.evidence_predates_retest, true);
    assert.match(ev.data.reason, /p01t3 and p01t4 extended it/);
    runOk(root, env, ['phase', 'close', '01'], 'maestro phase close 01 after retest');
  });
});

// Field report 2026-12-01 (LogicPayroll p02t2): a verification command written
// for bash ('...' quotes) failed on cmd.exe every time, so the task could
// never be accepted, and nothing could replace the registered contract.
test('task recontract replaces a stuck contract within limits and forces a fresh review', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const base = JSON.parse(fs.readFileSync(validContractPath, 'utf8'));
    const write = (name, doc) => {
      const f = path.join(root, name);
      fs.writeFileSync(f, JSON.stringify(doc, null, 2));
      return f;
    };
    const stuck = write('c-stuck.json', { ...base, verification: ['node -e "process.exit(1)"'] });
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', stuck], 'task add t1 (stuck contract)');
    runOk(root, env, ['delegate', '--contract', stuck, '--tier', 'heavy'], 'delegate t1');
    const reportAbs = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
    fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
    runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'task returned t1');
    runOk(root, env, ['review', 'diff', 't1'], 'review diff');
    assert.strictEqual(runCli(['review', 'verify', 't1'], { cwd: root, env }).status, 3, 'the stuck check fails');
    const reportFile = path.join(root, 'review-t1.md');
    fs.writeFileSync(reportFile, REVIEW_REPORT_TEXT);
    runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reportFile], 'review independent');
    assertGateRefusal(runCli(['task', 'accept', 't1'], { cwd: root, env }), 'VERIFY_FAILED');

    const fixed = write('c-fixed.json', { ...base, verification: ['node -e "process.exit(0)"'] });
    assert.strictEqual(runCli(['task', 'recontract', 't1', '--contract', fixed], { cwd: root, env }).status, 2, 'needs --by owner --note');
    const owner = ['--by', 'owner', '--note', 'the git diff check used bash quotes'];
    const wider = write('c-wider.json', { ...base, verification: ['node -e "process.exit(0)"'], scope: ['src/util.js', 'src/other.js'] });
    assertGateRefusal(runCli(['task', 'recontract', 't1', '--contract', wider, ...owner], { cwd: root, env }), 'CONTRACT_INVALID', 'never widens the scope');
    const otherImpl = write('c-impl.json', { ...base, verification: ['node -e "process.exit(0)"'], implementer: 'reviewer-z' });
    assertGateRefusal(runCli(['task', 'recontract', 't1', '--contract', otherImpl, ...owner], { cwd: root, env }), 'CONTRACT_INVALID', 'keeps the implementer');
    assertGateRefusal(runCli(['task', 'recontract', 't1', '--contract', stuck, ...owner], { cwd: root, env }), 'CONTRACT_INVALID', 'identical');

    const res = runOk(root, env, ['task', 'recontract', 't1', '--contract', fixed, ...owner], 'task recontract t1');
    assert.match(res.stdout, /changed: verification/);
    const dir = path.join(root, '.maestro', 'evidence', '01', 't1');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'contract.rev-1.json'), 'utf8'), fs.readFileSync(stuck, 'utf8'), 'the old contract is kept');
    assertGateRefusal(runCli(['task', 'accept', 't1'], { cwd: root, env }), 'REVIEW_INCOMPLETE');
    runOk(root, env, ['review', 'diff', 't1'], 'review diff again');
    runOk(root, env, ['review', 'verify', 't1'], 'review verify with the new contract');
    runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reportFile], 'review independent again');
    runOk(root, env, ['task', 'accept', 't1'], 'task accept t1');
    assertGateRefusal(runCli(['task', 'recontract', 't1', '--contract', fixed, ...owner], { cwd: root, env }), 'ILLEGAL_TRANSITION');
  });
});

test('single-quoted verification commands are refused at registration on Windows', () => {
  const contract = require('../lib/core/contract.js');
  assert.strictEqual(contract.cmdSingleQuoted("git diff --name-only -- 'src/*.js'"), true);
  assert.strictEqual(contract.cmdSingleQuoted("bash -c 'npm test'"), true);
  assert.strictEqual(contract.cmdSingleQuoted('node -e "console.log(\'x\')"'), false, 'inside double quotes');
  assert.strictEqual(contract.cmdSingleQuoted("powershell -Command 'Get-ChildItem'"), false, 'PowerShell parses its own quotes');
  assert.strictEqual(contract.cmdSingleQuoted('git diff --quiet -- "src/a b.js"'), false);
  assert.strictEqual(contract.cmdSingleQuoted("echo don't"), false, 'an apostrophe is not a quoted argument');
  const doc = { verification: ["git diff --exit-code -- 'src/util.js'"] };
  assert.throws(() => contract.assertShellPortable(doc, 'win32'), (err) => err.gate === 'CONTRACT_INVALID' && /double quotes/.test(err.message));
  assert.doesNotThrow(() => contract.assertShellPortable(doc, 'linux'));
  if (process.platform === 'win32') {
    inProject((root, env) => {
      walkToPhaseStarted(root, env);
      const f = path.join(root, 'c-quotes.json');
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(validContractPath, 'utf8')), ...doc }));
      assertGateRefusal(runCli(['task', 'add', '01', 't1', '--contract', f], { cwd: root, env }), 'CONTRACT_INVALID', 'double quotes');
    });
  }
});
