'use strict';

// Acceptance tests for PHASE-08 (decision D-008), rewritten in phase 11
// (D-011: the owner's released 0.7.3 semantics win): `maestro task recontract
// <task-id> --contract <file> --by owner --note <text>` replaces the
// registered contract of a task that is open, returned, reviewed or rework,
// only while the mission is executing with the task's phase in_progress. The
// old contract is kept as contract.rev-<n>.json, every review record is
// cleared, the status does not change, and one history event carries both
// sha256 values, the changed fields and the owner's note.
//
// Channels as in tests/acceptance/p03-integrity.test.js: the CLI is spawned
// with runCli (tests/helpers.js) in a temp project with a temp MAESTRO_HOME.
// Gate refusals are exit 3 with the code word on stderr; usage errors exit 2.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const projectDir = (root) => path.join(root, '.maestro', 'project');
const taskEvidenceDir = (root) => path.join(root, '.maestro', 'evidence', '01', 't1');
const revisionFile = (root, n) => path.join(taskEvidenceDir(root), `contract.rev-${n}.json`);
const readPhases = (root) => JSON.parse(fs.readFileSync(path.join(projectDir(root), 'phases.json'), 'utf8'));
const phasesText = (root) => fs.readFileSync(path.join(projectDir(root), 'phases.json'), 'utf8');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const jsonlLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '') : []);

// GOAL.md and the phase file in the phase-04 shape (copied from
// p03-integrity.test.js): GOAL sections, a runnable SC-01, `## Goal criteria`.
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
const PHASE_TEXT = [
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
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- t1: make the acceptance test pass',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

const NOTE = 'owner fixes the wrong objective of t1';
const NEW_OBJECTIVE = { objective: 'The corrected objective of t1.' };

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function statusOk(root, env) {
  runOk(root, env, ['status']);
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

// A contract file for t1 derived from the valid fixture; `patch` overrides
// keys (a key set to undefined is removed).
function contractFile(root, name, patch = {}) {
  const doc = { ...JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')), task_id: 't1', ...patch };
  for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
  const file = path.join(root, '.maestro', 'notes', `${name}.json`);
  writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// init -> ... -> executing with phase 01 in_progress (the p03 walk).
function walkToPhaseStarted(root, env) {
  runOk(root, env, ['init']);
  writeFile(path.join(projectDir(root), 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  writeFile(path.join(projectDir(root), 'PLAN.md'), PLAN_TEXT);
  writeFile(path.join(projectDir(root), 'QUESTIONS.md'), QUESTIONS_TEXT);
  const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
  writeFile(phaseMd, PHASE_TEXT);
  writeFile(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
  reapprove(root, env);
}

// planning -> discussing -> approved -> frozen -> executing, phase 01 started.
function reapprove(root, env) {
  runOk(root, env, ['plan', 'submit']);
  for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  runOk(root, env, ['phase', 'start', '01']);
}

// Task t1 registered with the old contract; returns its file.
function addTask(root, env) {
  const oldFile = contractFile(root, 'contract-old');
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', oldFile]);
  return oldFile;
}

// t1 delegated (native) and returned; with review, also diff, verify and
// independent review recorded (status reviewed); with accept, accepted.
const reviewReport = (root) => path.join(root, '.maestro', 'notes', 'review-t1.md');
function returnTask(root, env) {
  const report = path.join(taskEvidenceDir(root), 'report.md');
  writeFile(report, '# Report t1\n\nThe implementer report.\n');
  runOk(root, env, ['task', 'returned', 't1', '--report', report]);
}
function reviewAll(root, env) {
  writeFile(reviewReport(root), '# Independent review of t1\n\nNo critical findings.\n');
  runOk(root, env, ['review', 'diff', 't1']);
  runOk(root, env, ['review', 'verify', 't1']);
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport(root)]);
}
function reviewTask(root, env, oldFile) {
  runOk(root, env, ['delegate', '--contract', oldFile, '--tier', 'heavy']);
  returnTask(root, env);
  reviewAll(root, env);
}

const recontractArgs = (file, extra = ['--by', 'owner', '--note', NOTE]) => ['task', 'recontract', 't1', '--contract', file, ...extra];

const registeredContract = (root) => path.join(root, readPhases(root).tasks.t1.contract.path);

// A refusal changes nothing: phases.json and the registered contract.json
// keep their bytes, and no contract.rev-<n>.json is written.
function expectRefused(root, env, args, code) {
  const before = phasesText(root);
  const contractSha = sha256(registeredContract(root));
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 3, `maestro ${args.join(' ')} must exit 3 (got ${res.status}); stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes(code), `refusal must name ${code}; stderr: ${res.stderr}`);
  assert.strictEqual(phasesText(root), before, `the ${code} refusal must not change phases.json`);
  assert.strictEqual(sha256(registeredContract(root)), contractSha, `the ${code} refusal must not change the registered contract.json`);
  assert.ok(!fs.existsSync(revisionFile(root, 1)), `the ${code} refusal must not write contract.rev-1.json`);
  statusOk(root, env);
}

test('PHASE-08: recontract needs state executing with the task phase in_progress (PLAN_NOT_APPROVED), e.g. not in planning after a plan revision', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env);
    const newFile = contractFile(root, 'contract-new', NEW_OBJECTIVE);
    runOk(root, env, ['plan', 'revise', '--by', 'owner', '--note', 'revise the plan']);
    expectRefused(root, env, recontractArgs(newFile), 'PLAN_NOT_APPROVED');
    // Back to executing with phase 01 in_progress, the same command passes.
    reapprove(root, env);
    runOk(root, env, recontractArgs(newFile));
    statusOk(root, env);
  });
});

test('PHASE-08: recontract of a delegated task with a live run is refused RUN_IN_FLIGHT; an accepted task is refused ILLEGAL_TRANSITION', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const oldFile = addTask(root, env);
    const newFile = contractFile(root, 'contract-new', NEW_OBJECTIVE);
    runOk(root, env, ['delegate', '--contract', oldFile, '--tier', 'heavy']);
    const activeRunsFile = path.join(root, '.maestro', 'session', 'active-runs.json');
    writeFile(activeRunsFile, `${JSON.stringify([{
      token_sha256: '0'.repeat(64),
      run_id: 'run-live-1',
      engine: 'codex',
      task_id: 't1',
      phase: '01',
      started_at: new Date().toISOString(),
      pid: process.pid,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }], null, 2)}\n`);
    expectRefused(root, env, recontractArgs(newFile), 'RUN_IN_FLIGHT');
    fs.unlinkSync(activeRunsFile);
    returnTask(root, env);
    reviewAll(root, env);
    runOk(root, env, ['task', 'accept', 't1']);
    expectRefused(root, env, recontractArgs(newFile), 'ILLEGAL_TRANSITION');
  });
});

test('PHASE-08: recontract without --by owner or with an empty --note is a usage error (exit 2); the full form is accepted', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env);
    const newFile = contractFile(root, 'contract-new', NEW_OBJECTIVE);
    const bad = [
      ['--note', NOTE],
      ['--by', 'agent', '--note', NOTE],
      ['--by', 'owner'],
      ['--by', 'owner', '--note', ''],
      ['--by', 'owner', '--note', '   '],
    ];
    for (const extra of bad) {
      const before = phasesText(root);
      const res = runCli(recontractArgs(newFile, extra), { cwd: root, env });
      assert.strictEqual(res.status, 2, `recontract with ${JSON.stringify(extra)} must exit 2 (got ${res.status}); stderr: ${res.stderr}`);
      assert.strictEqual(phasesText(root), before, `the usage error ${JSON.stringify(extra)} must not change phases.json`);
    }
    // Control: the exit 2 above comes from the missing owner/note, not from
    // an unknown command.
    runOk(root, env, recontractArgs(newFile));
    statusOk(root, env);
  });
});

test('PHASE-08: an invalid contract, a changed task_id or implementer, a widened scope or an identical contract is refused CONTRACT_INVALID', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const oldFile = addTask(root, env);
    const refusedPatches = [
      { objective: undefined },
      { task_id: 't2' },
      { ...NEW_OBJECTIVE, implementer: 'reviewer-z' },
      { ...NEW_OBJECTIVE, scope: ['src/util.js', 'src/other.js'] },
    ];
    refusedPatches.forEach((patch, i) => expectRefused(root, env, recontractArgs(contractFile(root, `contract-bad-${i}`, patch)), 'CONTRACT_INVALID'));
    expectRefused(root, env, recontractArgs(oldFile), 'CONTRACT_INVALID');
    // Control: a valid contract for t1 is accepted in the same state.
    runOk(root, env, recontractArgs(contractFile(root, 'contract-new', NEW_OBJECTIVE)));
  });
});

test('PHASE-08: a successful recontract keeps the old contract as contract.rev-<n>.json, clears every review record, keeps the status and logs both sha256 and the owner note', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const oldFile = addTask(root, env);
    reviewTask(root, env, oldFile);
    const before = readPhases(root).tasks.t1;
    assert.strictEqual(before.status, 'reviewed', 'fixture: t1 is reviewed');
    assert.ok(['diff', 'verify', 'independent'].every((k) => before.review && before.review[k]), 'fixture: t1 has all review records');

    const oldSha = sha256(oldFile);
    const newFile = contractFile(root, 'contract-new', NEW_OBJECTIVE);
    const newSha = sha256(newFile);
    assert.notStrictEqual(oldSha, newSha, 'fixture: the new contract differs from the old one');

    const res = runOk(root, env, recontractArgs(newFile));
    assert.match(res.stdout, /revision 1/);
    assert.match(res.stdout, /changed: objective/);
    statusOk(root, env);

    assert.ok(fs.existsSync(revisionFile(root, 1)), 'the old contract is kept as contract.rev-1.json');
    assert.strictEqual(sha256(revisionFile(root, 1)), oldSha, 'contract.rev-1.json is the old contract');
    const task = readPhases(root).tasks.t1;
    assert.strictEqual(task.status, 'reviewed', 'the status does not change');
    assert.strictEqual(task.contract_revision, 1);
    assert.strictEqual(task.contract.sha256, newSha, 'the registered contract is the new one');
    assert.strictEqual(sha256(registeredContract(root)), newSha, 'the file at contract.path is the new contract');
    assert.deepStrictEqual(task.review, {}, 'every review record is cleared');
    assert.deepStrictEqual(task.returned, before.returned, 'the returned record of the delegation stays');

    const events = jsonlLines(path.join(projectDir(root), 'history.jsonl')).map((l) => JSON.parse(l));
    const ev = events.reverse().find((e) => e.type === 'TASK_STATUS' && e.data && e.data.task === 't1' && e.data.review_cleared);
    assert.ok(ev, 'a TASK_STATUS history event records the recontract');
    assert.strictEqual(ev.data.from, 'reviewed');
    assert.strictEqual(ev.data.to, 'reviewed');
    assert.ok(ev.data.reason.includes(NOTE), `the event carries the owner note; reason: ${ev.data.reason}`);
    assert.deepStrictEqual(ev.data.changed_fields, ['objective']);
    assert.strictEqual(ev.data.contract_before.sha256, oldSha);
    assert.strictEqual(ev.data.contract_before.archived, readPhases(root).tasks.t1.contract.path.replace(/contract\.json$/, 'contract.rev-1.json'));
    assert.strictEqual(ev.data.contract_after.sha256, newSha);

    // The review runs again against the new contract before accept.
    const accept = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assert.strictEqual(accept.status, 3, `task accept right after the recontract must exit 3 (got ${accept.status}); stderr: ${accept.stderr}`);
    assert.ok(accept.stderr.includes('REVIEW_INCOMPLETE'), `task accept must name REVIEW_INCOMPLETE; stderr: ${accept.stderr}`);
    reviewAll(root, env);
    runOk(root, env, ['task', 'accept', 't1']);
    statusOk(root, env);
  });
});

test('PHASE-08: a second recontract archives revision 2; delegate then takes only the registered contract', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const oldFile = addTask(root, env);
    const first = contractFile(root, 'contract-first', NEW_OBJECTIVE);
    runOk(root, env, recontractArgs(first));
    const second = contractFile(root, 'contract-second', { objective: 'The second corrected objective of t1.' });
    runOk(root, env, recontractArgs(second));
    assert.strictEqual(sha256(revisionFile(root, 1)), sha256(oldFile), 'contract.rev-1.json is the original contract');
    assert.strictEqual(sha256(revisionFile(root, 2)), sha256(first), 'contract.rev-2.json is the first replacement');
    const task = readPhases(root).tasks.t1;
    assert.strictEqual(task.status, 'open', 'an open task stays open');
    assert.strictEqual(task.contract_revision, 2);

    const old = runCli(['delegate', '--contract', oldFile, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(old.status, 3, `delegate with a replaced contract must exit 3 (got ${old.status}); stderr: ${old.stderr}`);
    assert.ok(old.stderr.includes('CONTRACT_INVALID'), `delegate with a replaced contract must name CONTRACT_INVALID; stderr: ${old.stderr}`);
    runOk(root, env, ['delegate', '--contract', second, '--tier', 'heavy']);
    statusOk(root, env);
  });
});
