'use strict';

// task p4t4 — regression tests for review findings M1 and M2 of task p4t2:
//   1. `maestro task rework` records the round's rework evidence in the SAME
//      phases.json save as the move to rework (A1-09, one commit per command).
//      A crash at any write point leaves either the old state (reviewed) or the
//      rework with its evidence; it never leaves `rework` without evidence.
//   2. A rework brief cites the evidence only while the registered contract is
//      the one the round reviewed. `task recontract` changes the contract
//      sha256, so the next brief cites no stale review/verify/diff.
//   3. A normal rework still cites the evidence.
//
// Crash injection: the CRASH_PRELOAD pattern of tests/phase-retry.test.js (the
// CRASH_AT-th write, append or rename onto a file whose basename is CRASH_FILE
// exits 99 before it happens).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');
const TASK_DIR = '.maestro/evidence/01/t1';
const REVIEW_MD = `${TASK_DIR}/review.md`;
const VERIFY_LOG = `${TASK_DIR}/verify.log`;
const DIFF_PATCH = `${TASK_DIR}/diff.patch`;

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

const ACCEPTANCE_TEST_TEXT = "'use strict';\nrequire('node:assert').ok(true);\n";

// The CRASH_PRELOAD of tests/phase-retry.test.js.
const CRASH_PRELOAD = `
const fs = require('node:fs');
const path = require('node:path');
const target = process.env.REWORK_CRASH_FILE;
let left = Number(process.env.REWORK_CRASH_AT);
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

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `${what || `maestro ${args.join(' ')}`} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

function runCrashing(root, env, args, file, at) {
  const preload = path.join(root, '.maestro', 'notes', 'crash-preload.js');
  writeFile(preload, CRASH_PRELOAD);
  return spawnSync(process.execPath, ['-r', preload, BIN, ...args], {
    cwd: root,
    env: { ...env, REWORK_CRASH_FILE: file, REWORK_CRASH_AT: String(at) },
    encoding: 'utf8',
  });
}

const readPhases = (root) => JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases.json'), 'utf8'));
const readBrief = (root) => fs.readFileSync(path.join(root, TASK_DIR, 'brief.md'), 'utf8');

// A contract for t1 derived from the valid fixture; `verification` is the
// failing command the reviewed round recorded.
function failingContract(root) {
  const doc = { ...JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')), verification: ['node -e "process.exit(1)"'] };
  const file = path.join(root, '.maestro', 'notes', 'contract-failing.json');
  writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// init -> ... -> executing with phase 01 in_progress.
function walkToPhaseStarted(root, env) {
  runOk(root, env, ['init']);
  writeFile(path.join(root, '.maestro', 'project', 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  writeFile(path.join(root, '.maestro', 'project', 'PLAN.md'), PLAN_TEXT);
  writeFile(path.join(root, '.maestro', 'project', 'QUESTIONS.md'), '# QUESTIONS\n\nNo open questions.\n');
  const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
  writeFile(phaseMd, PHASE_TEXT);
  writeFile(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
  runOk(root, env, ['plan', 'submit']);
  for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  runOk(root, env, ['phase', 'start', '01']);
}

// t1 registered, delegated, returned, reviewed with a FAILING verify.log so
// the rework evidence cites review.md, verify.log and diff.patch.
function walkToReviewed(root, env) {
  walkToPhaseStarted(root, env);
  const contractFile = failingContract(root);
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile]);
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy']);
  const report = path.join(root, TASK_DIR, 'report.md');
  writeFile(report, '# Report t1\n\nThe implementer report.\n');
  runOk(root, env, ['task', 'returned', 't1', '--report', report]);
  runOk(root, env, ['review', 'diff', 't1']);
  const verify = runCli(['review', 'verify', 't1'], { cwd: root, env });
  assert.strictEqual(verify.status, 3, `the failing verification must exit 3 (stderr: ${verify.stderr})`);
  const review = path.join(root, '.maestro', 'notes', 'review-t1.md');
  writeFile(review, '# Independent review of t1\n\nNo critical findings.\n');
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', review]);
  assert.strictEqual(readPhases(root).tasks.t1.status, 'reviewed', 'fixture: t1 is reviewed');
  return contractFile;
}

// The evidence record pinned to the contract the round reviewed.
function assertReworkEvidence(root) {
  const task = readPhases(root).tasks.t1;
  assert.strictEqual(task.status, 'rework');
  const evidence = task.rework_evidence;
  assert.ok(evidence, 'the rework saved its evidence with the status change');
  assert.strictEqual(evidence.review, REVIEW_MD);
  assert.strictEqual(evidence.verify, VERIFY_LOG);
  assert.strictEqual(evidence.verify_overall, 1);
  assert.strictEqual(evidence.diff, DIFF_PATCH);
  assert.strictEqual(evidence.contract, task.contract.sha256, 'the evidence is pinned to the reviewed contract');
  return evidence;
}

function assertBriefCites(root) {
  const brief = readBrief(root);
  for (const rel of [REVIEW_MD, VERIFY_LOG, DIFF_PATCH]) {
    assert.ok(brief.includes(rel), `the rework brief must cite ${rel}:\n${brief}`);
  }
}

// Crash points of phases.save(): staging phases.json.next, the history append,
// the state.json commit (rename is its commit point) and the final phases.json
// rename. Crashing before the phases.json rename is rolled forward on the next
// command; every earlier point leaves the old state.
const POINTS = [
  ['phases.json.next', 1],
  ['history.jsonl', 1],
  ['state.json', 1],
  ['phases.json', 1],
];

for (const [file, at] of POINTS) {
  test(`rework: a crash at write ${at} onto ${file} leaves reviewed or rework with its evidence, never rework without it`, () => {
    inProject((root, env) => {
      const contractFile = walkToReviewed(root, env);
      const crashed = runCrashing(root, env, ['task', 'rework', 't1', '--reason', 'verification fails'], file, at);
      assert.strictEqual(crashed.status, 99, `the crash must fire (exit ${crashed.status}); stderr: ${crashed.stderr}`);

      // The status command recovers the interrupted write and must stay clean.
      runOk(root, env, ['status']);
      let task = readPhases(root).tasks.t1;
      assert.ok(['reviewed', 'rework'].includes(task.status), `after the crash the task is reviewed or rework, not ${task.status}`);
      if (task.status === 'reviewed') {
        assert.ok(!task.rework_evidence, 'an interrupted rework leaves no half-written evidence');
        runOk(root, env, ['task', 'rework', 't1', '--reason', 'verification fails'], 'the retry of task rework');
      }

      assertReworkEvidence(root);
      runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy']);
      assertBriefCites(root);
      runOk(root, env, ['status']);
    });
  });
}

test('a normal rework still cites this round\'s review.md, failed verify.log and diff.patch', () => {
  inProject((root, env) => {
    const contractFile = walkToReviewed(root, env);
    runOk(root, env, ['task', 'rework', 't1', '--reason', 'verification fails']);
    assertReworkEvidence(root);
    runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy']);
    assertBriefCites(root);
  });
});

test('after rework then recontract the next brief cites no stale evidence', () => {
  inProject((root, env) => {
    walkToReviewed(root, env);
    runOk(root, env, ['task', 'rework', 't1', '--reason', 'verification fails']);
    assertReworkEvidence(root);

    // The owner replaces the contract whose verification command cannot pass.
    const doc = { ...JSON.parse(fs.readFileSync(failingContract(root), 'utf8')), verification: ['node -e "process.exit(0)"'] };
    const fixed = path.join(root, '.maestro', 'notes', 'contract-fixed.json');
    writeFile(fixed, `${JSON.stringify(doc, null, 2)}\n`);
    runOk(root, env, ['task', 'recontract', 't1', '--contract', fixed, '--by', 'owner', '--note', 'the verification command was wrong']);

    runOk(root, env, ['delegate', '--contract', fixed, '--tier', 'heavy']);
    const brief = readBrief(root);
    for (const rel of [REVIEW_MD, VERIFY_LOG, DIFF_PATCH]) {
      assert.ok(!brief.includes(rel), `the brief must not cite stale ${rel} after a recontract:\n${brief}`);
    }
    assert.ok(/contract was replaced since the rework/i.test(brief), `the brief says the contract was replaced:\n${brief}`);
  });
});
