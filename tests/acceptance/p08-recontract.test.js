'use strict';

// PHASE-07 p7t1 — acceptance tests for PHASE-08 (decision D-008):
// `maestro task recontract <task-id> --contract <file> --by owner --note <text>`
// corrects the registered contract of a task that is not accepted, only while
// the mission is in state planning (an owner plan revision). Written
// test-first: each test fails on the current code (no recontract subcommand)
// and passes once phase 08 lands.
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
const supersededDir = (root) => path.join(taskEvidenceDir(root), 'superseded', '1');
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
const REVIEW_RECORDS = ['brief.md', 'diff.patch', 'verify.log', 'review.md', 'report.md', 'summary.md'];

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

// t1 delegated (native), returned and fully reviewed: brief.md, report.md,
// diff.patch, verify.log and review.md exist, plus a summary.md written by
// the implementer next to the report. With accept, t1 ends accepted.
function reviewTask(root, env, oldFile, { accept = false } = {}) {
  runOk(root, env, ['delegate', '--contract', oldFile, '--tier', 'heavy']);
  const report = path.join(taskEvidenceDir(root), 'report.md');
  writeFile(report, '# Report t1\n\nThe implementer report.\n');
  writeFile(path.join(taskEvidenceDir(root), 'summary.md'), 'Summary of t1.\n');
  runOk(root, env, ['task', 'returned', 't1', '--report', report]);
  const reviewReport = path.join(root, '.maestro', 'notes', 'review-t1.md');
  writeFile(reviewReport, '# Independent review of t1\n\nNo critical findings.\n');
  runOk(root, env, ['review', 'diff', 't1']);
  runOk(root, env, ['review', 'verify', 't1']);
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport]);
  if (accept) runOk(root, env, ['task', 'accept', 't1']);
}

function revisePlan(root, env) {
  runOk(root, env, ['plan', 'revise', '--by', 'owner', '--note', 'revise to recontract t1']);
}

const recontractArgs = (file, extra = ['--by', 'owner', '--note', NOTE]) => ['task', 'recontract', 't1', '--contract', file, ...extra];

const decisionsPath = (root) => path.join(projectDir(root), 'decisions.jsonl');
const registeredContract = (root) => path.join(root, readPhases(root).tasks.t1.contract.path);

// A refusal changes nothing: phases.json, the registered contract.json and
// decisions.jsonl keep their bytes / line count, and nothing is superseded.
function expectRefused(root, env, args, code) {
  const before = phasesText(root);
  const contractSha = sha256(registeredContract(root));
  const decisions = jsonlLines(decisionsPath(root)).length;
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 3, `maestro ${args.join(' ')} must exit 3 (got ${res.status}); stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes(code), `refusal must name ${code}; stderr: ${res.stderr}`);
  assert.strictEqual(phasesText(root), before, `the ${code} refusal must not change phases.json`);
  assert.strictEqual(sha256(registeredContract(root)), contractSha, `the ${code} refusal must not change the registered contract.json`);
  assert.strictEqual(jsonlLines(decisionsPath(root)).length, decisions, `the ${code} refusal must not add a decisions.jsonl line`);
  assert.ok(!fs.existsSync(path.join(taskEvidenceDir(root), 'superseded')), `the ${code} refusal must supersede nothing`);
  statusOk(root, env);
}

test('PHASE-08: recontract outside state planning (executing, discussing, plan_approved) is refused PLAN_NOT_REVISED', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env);
    const newFile = contractFile(root, 'contract-new', { objective: 'The corrected objective of t1.' });
    expectRefused(root, env, recontractArgs(newFile), 'PLAN_NOT_REVISED');
    // After a plan revision the plan moves on out of planning again.
    revisePlan(root, env);
    runOk(root, env, ['plan', 'submit']);
    for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
    expectRefused(root, env, recontractArgs(newFile), 'PLAN_NOT_REVISED');
    runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
    expectRefused(root, env, recontractArgs(newFile), 'PLAN_NOT_REVISED');
  });
});

test('PHASE-08: recontract of an accepted task is refused TASK_ACCEPTED', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const oldFile = addTask(root, env);
    reviewTask(root, env, oldFile, { accept: true });
    revisePlan(root, env);
    const newFile = contractFile(root, 'contract-new', { objective: 'The corrected objective of t1.' });
    expectRefused(root, env, recontractArgs(newFile), 'TASK_ACCEPTED');
  });
});

test('PHASE-08: recontract without --by owner or with an empty --note is a usage error (exit 2); the full form is accepted', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env);
    revisePlan(root, env);
    const newFile = contractFile(root, 'contract-new', { objective: 'The corrected objective of t1.' });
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

test('PHASE-08: a recontract with an invalid contract or a changed task_id is refused CONTRACT_INVALID', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env);
    revisePlan(root, env);
    const invalid = contractFile(root, 'contract-invalid', { objective: undefined });
    expectRefused(root, env, recontractArgs(invalid), 'CONTRACT_INVALID');
    const renamed = contractFile(root, 'contract-renamed', { task_id: 't2' });
    expectRefused(root, env, recontractArgs(renamed), 'CONTRACT_INVALID');
    // Control: a valid contract for t1 is accepted in the same state.
    runOk(root, env, recontractArgs(contractFile(root, 'contract-new', { objective: 'The corrected objective of t1.' })));
  });
});

test('PHASE-08: a successful recontract supersedes the old contract and review records, reopens the task and records both sha256 and the note; delegate then takes only the new contract', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const oldFile = addTask(root, env);
    reviewTask(root, env, oldFile);
    statusOk(root, env);
    revisePlan(root, env);
    statusOk(root, env);

    const oldSha = sha256(oldFile);
    const newFile = contractFile(root, 'contract-new', { objective: 'The corrected objective of t1.' });
    const newSha = sha256(newFile);
    assert.notStrictEqual(oldSha, newSha, 'fixture: the new contract differs from the old one');
    const recordShas = {};
    for (const name of REVIEW_RECORDS) {
      const file = path.join(taskEvidenceDir(root), name);
      assert.ok(fs.existsSync(file), `fixture: ${name} exists before the recontract`);
      recordShas[name] = sha256(file);
    }

    runOk(root, env, recontractArgs(newFile));
    statusOk(root, env);

    const superseded = supersededDir(root);
    const movedContract = path.join(superseded, 'contract.json');
    assert.ok(fs.existsSync(movedContract), 'the old contract.json is moved under superseded/1/');
    assert.strictEqual(sha256(movedContract), oldSha, 'superseded/1/contract.json is the old contract');
    for (const name of REVIEW_RECORDS) {
      const moved = path.join(superseded, name);
      assert.ok(fs.existsSync(moved), `${name} is moved under superseded/1/`);
      assert.strictEqual(sha256(moved), recordShas[name], `superseded/1/${name} keeps its bytes`);
      assert.ok(!fs.existsSync(path.join(taskEvidenceDir(root), name)), `${name} no longer sits in the task evidence dir`);
    }

    const task = readPhases(root).tasks.t1;
    assert.strictEqual(task.status, 'open', 'the task returns to open');
    assert.strictEqual(task.contract.sha256, newSha, 'the registered contract is the new one');
    assert.ok(fs.existsSync(registeredContract(root)), `the registered contract.path ${task.contract.path} exists`);
    assert.strictEqual(sha256(registeredContract(root)), newSha, 'the file at contract.path is the new contract');
    assert.strictEqual(Object.keys(task.review || {}).length, 0, 'the moved review records are no longer registered');
    assert.strictEqual(task.returned, undefined, 'the old delegation no longer counts: no returned record');

    const mentions = (line) => line.includes(oldSha) && line.includes(newSha) && line.includes(NOTE);
    assert.ok(
      jsonlLines(path.join(projectDir(root), 'decisions.jsonl')).some(mentions),
      'a decisions.jsonl line names the old and new sha256 and the owner note',
    );
    assert.ok(
      jsonlLines(path.join(projectDir(root), 'history.jsonl')).some(mentions),
      'a history event names the old and new sha256 and the owner note',
    );

    reapprove(root, env);
    statusOk(root, env);
    // Reviewed again without a new delegation, the task cannot be accepted.
    runOk(root, env, ['review', 'diff', 't1']);
    runOk(root, env, ['review', 'verify', 't1']);
    runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', path.join(root, '.maestro', 'notes', 'review-t1.md')]);
    const accept = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assert.strictEqual(accept.status, 3, `task accept before a new delegation must exit 3 (got ${accept.status}); stderr: ${accept.stderr}`);
    assert.ok(accept.stderr.includes('NOT_DELEGATED'), `task accept before a new delegation must name NOT_DELEGATED; stderr: ${accept.stderr}`);
    statusOk(root, env);
    runOk(root, env, ['delegate', '--contract', newFile, '--tier', 'heavy']);
    statusOk(root, env);
    const old = runCli(['delegate', '--contract', oldFile, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(old.status, 3, `delegate with the old contract must exit 3 (got ${old.status}); stderr: ${old.stderr}`);
    assert.ok(old.stderr.includes('CONTRACT_INVALID'), `delegate with the old contract must name CONTRACT_INVALID; stderr: ${old.stderr}`);
    statusOk(root, env);
  });
});
