'use strict';

// p3t3 (review finding R2-1 of p3t2): `maestro phase start` and `maestro phase
// close` each save phases.json twice. A crash after the first save left the
// phase at tests_defined / under_review and a retry was refused
// ILLEGAL_TRANSITION. The retry now continues from there, through every gate
// of the normal path. Crash injection: the CRASH_PRELOAD pattern of
// tests/acceptance/p03-integrity.test.js; the walk: tests/phases.test.js.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const validContractPath = path.resolve(__dirname, 'fixtures', 'contracts', 'valid.json');
const ACCEPTANCE = 'acceptance/phase-01.test.js';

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
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- None known.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Demo.',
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
  `- ${ACCEPTANCE}`,
  '',
  '## Verification commands',
  `- node ${ACCEPTANCE}`,
  '',
  '## Atomic tasks',
  '- t1: make the acceptance test pass',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

// The CRASH_PRELOAD of tests/acceptance/p03-integrity.test.js: the CRASH_AT-th
// write, append or rename onto a file whose basename is CRASH_FILE exits 99
// before it happens.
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

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function runCrashing(root, env, args, file, at) {
  const preload = path.join(root, '.maestro', 'notes', 'crash-preload.js');
  writeFile(preload, CRASH_PRELOAD);
  return spawnSync(process.execPath, ['-r', preload, BIN, ...args], {
    cwd: root,
    env: { ...env, P03_CRASH_FILE: file, P03_CRASH_AT: String(at) },
    encoding: 'utf8',
  });
}

const phaseStatus = (root) => JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases.json'), 'utf8')).phases['01'].status;

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

// The acceptance test is the one product file; a subagent post_tool_use line
// attributes it so the audit gate of `phase close` is clean.
function emitSubagentWrite(root, env, relPath) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-phase-retry',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, relPath), content: 'x\n' },
    agent_id: 'impl-01',
  };
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'post_tool_use'], {
    cwd: root,
    env: { ...process.env, ...env },
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `post_tool_use hook must succeed: ${res.stderr}`);
}

// The walk of tests/phases.test.js: state executing, phase 01 pending.
function walkToExecuting(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init']);
  writeFile(path.join(projectDir, 'GOAL.md'), [
    '# Goal',
    '## Request', 'Ship the demo.',
    '## Intent', '- Literal ask: ship the demo.',
    '## End result', 'The demo works.',
    '## Problem', 'The demo does not work yet.',
    '## What exists now', 'A repository with no demo.',
    '## Constraints', '- Node >= 18; no new dependencies.',
    '## Must not be touched', '- package.json',
    '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  ].join('\n'));
  for (const to of ['goal_defined', 'analyzing', 'planning']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  writeFile(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFile(path.join(projectDir, 'QUESTIONS.md'), '# QUESTIONS\n\nNo open questions.\n');
  runOk(root, env, ['plan', 'submit']);
  runOk(root, env, ['questions', 'check']);
  for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
  writeFile(phaseMd, PHASE_TEXT);
  writeFile(path.join(root, ACCEPTANCE), "'use strict';\nrequire('node:assert').ok(true);\n");
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  emitSubagentWrite(root, env, ACCEPTANCE);
}

// Phase 01 started, t1 delegated, returned, reviewed and accepted, evidence
// recorded: phase 01 evidence_collected.
function walkToEvidence(root, env) {
  walkToExecuting(root, env);
  runOk(root, env, ['phase', 'start', '01']);
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', validContractPath]);
  runOk(root, env, ['delegate', '--contract', validContractPath, '--tier', 'heavy']);
  const report = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
  writeFile(report, '# Report t1\n\nDone.\n');
  runOk(root, env, ['task', 'returned', 't1', '--report', report]);
  const review = path.join(root, '.maestro', 'notes', 'review-t1.md');
  writeFile(review, '# Independent review of t1\n\nNo critical findings.\n');
  runOk(root, env, ['review', 'diff', 't1']);
  runOk(root, env, ['review', 'verify', 't1']);
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', review]);
  runOk(root, env, ['task', 'accept', 't1']);
  const verifyLog = path.join(root, '.maestro', 'notes', 'verify.log');
  writeFile(verifyLog, 'exit 0 node -e "process.exit(0)"\nexit 0\n');
  const phaseReport = path.join(root, '.maestro', 'notes', 'PHASE-REPORT-01.md');
  writeFile(phaseReport, '# PHASE-REPORT 01\n\nAll tasks accepted.\n');
  runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport]);
}

// Crash so that the first save is committed and the second is not: the
// phases.json rename of the first save (rolled forward on the next load), the
// history append of the second save (write 3 onto history.jsonl in both
// commands, measured), or the state.json commit of the second save (rolled
// back). Each test asserts the phase is left at the intermediate status.
const POINTS = [
  ['phases.json', 1],
  ['history.jsonl', 3],
  ['state.json', 2],
];

for (const [file, at] of POINTS) {
  test(`phase start: a crash at write ${at} onto ${file} leaves tests_defined; status exits 0 and the retry reaches in_progress`, () => {
    inProject((root, env) => {
      walkToExecuting(root, env);
      const crashed = runCrashing(root, env, ['phase', 'start', '01'], file, at);
      assert.strictEqual(crashed.status, 99, `the crash must fire (exit ${crashed.status}); stderr: ${crashed.stderr}`);
      runOk(root, env, ['status']);
      assert.strictEqual(phaseStatus(root), 'tests_defined');
      runOk(root, env, ['phase', 'start', '01']);
      assert.strictEqual(phaseStatus(root), 'in_progress');
      runOk(root, env, ['status']);
    });
  });

  test(`phase close: a crash at write ${at} onto ${file} leaves under_review; status exits 0 and the retry reaches accepted`, () => {
    inProject((root, env) => {
      walkToEvidence(root, env);
      const crashed = runCrashing(root, env, ['phase', 'close', '01'], file, at);
      assert.strictEqual(crashed.status, 99, `the crash must fire (exit ${crashed.status}); stderr: ${crashed.stderr}`);
      runOk(root, env, ['status']);
      assert.strictEqual(phaseStatus(root), 'under_review');
      runOk(root, env, ['phase', 'close', '01']);
      assert.strictEqual(phaseStatus(root), 'accepted');
      runOk(root, env, ['status']);
    });
  });
}

// The retry runs the gates of the normal path: a gate that fails refuses it.
test('phase start retry from tests_defined still refuses TESTS_MISSING when the acceptance test is gone', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    assert.strictEqual(runCrashing(root, env, ['phase', 'start', '01'], 'phases.json', 1).status, 99);
    fs.rmSync(path.join(root, ACCEPTANCE));
    const res = runCli(['phase', 'start', '01'], { cwd: root, env });
    assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
    assert.ok(res.stderr.includes('TESTS_MISSING'), res.stderr);
    assert.strictEqual(phaseStatus(root), 'tests_defined');
  });
});

test('phase close retry from under_review still refuses TESTS_CHANGED when an acceptance test changed', () => {
  inProject((root, env) => {
    walkToEvidence(root, env);
    assert.strictEqual(runCrashing(root, env, ['phase', 'close', '01'], 'phases.json', 1).status, 99);
    fs.appendFileSync(path.join(root, ACCEPTANCE), '// changed\n');
    const res = runCli(['phase', 'close', '01'], { cwd: root, env });
    assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
    assert.ok(res.stderr.includes('TESTS_CHANGED'), res.stderr);
    assert.strictEqual(phaseStatus(root), 'under_review');
  });
});

test('control: an uninterrupted phase start and phase close still move pending -> in_progress and evidence_collected -> accepted', () => {
  inProject((root, env) => {
    walkToEvidence(root, env);
    assert.strictEqual(phaseStatus(root), 'evidence_collected');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(phaseStatus(root), 'accepted');
    const moves = fs
      .readFileSync(path.join(root, '.maestro', 'project', 'history.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('PHASE_STATUS'))
      .map((l) => JSON.parse(l))
      .map((e) => `${(e.data || e).from}->${(e.data || e).to}`);
    for (const move of ['pending->tests_defined', 'tests_defined->in_progress', 'evidence_collected->under_review', 'under_review->accepted']) {
      assert.strictEqual(moves.filter((m) => m === move).length, 1, `exactly one ${move} event (got ${moves.join(', ')})`);
    }
    const again = runCli(['phase', 'close', '01'], { cwd: root, env });
    assert.strictEqual(again.status, 3, 'closing an accepted phase is still refused');
  });
});
