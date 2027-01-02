'use strict';

// S-015 — the core gates keep their documented refusal code words:
// PHASE_INVALID, PHASE_EXISTS, PLAN_MISSING and TASK_EXISTS
// (references/cli.md, references/state-machine.md). Temp projects only.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const phases = require('../lib/core/phases.js');
const plan = require('../lib/core/plan.js');

const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');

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

// Valid PHASE-01 markdown; objective: false omits the required ## Objective
// section, note changes the bytes so a second file conflicts with the first.
function phaseText({ objective = true, note = 'valid' } = {}) {
  const lines = ['# PHASE-01 — Demo phase', ''];
  if (objective) lines.push('## Objective', 'Prove the phase lifecycle end to end.', '');
  lines.push(
    '## Scope',
    `- ${note}`,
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
  );
  return lines.join('\n');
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

function assertGateError(fn, expected) {
  let err;
  try {
    fn();
  } catch (caught) {
    err = caught;
  }
  assert.ok(err, `expected a gate error ${expected}`);
  assert.strictEqual(err.code, 'GATE', `expected a gate error, got: ${err.stack}`);
  assert.strictEqual(err.gate, expected, `expected gate ${expected}, got ${err.gate}: ${err.message}`);
  assert.ok(typeof err.message === 'string' && err.message.trim() !== '', 'the gate error message is non-empty');
  return err;
}

function assertCliRefusal(res, expected) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  const prefix = `${expected}: `;
  assert.ok(res.stderr.startsWith(prefix), `stderr must be prefixed with ${JSON.stringify(prefix)}: ${JSON.stringify(res.stderr)}`);
  assert.ok(res.stderr.slice(prefix.length).trim() !== '', 'the refusal message is non-empty');
}

test('S-015: phase new refuses an invalid phase file with PHASE_INVALID', () => {
  const root = mkProject();
  withHome((home, env) => {
    runOk(root, env, ['init'], 'maestro init');
    const invalid = path.join(root, '.maestro', 'notes', 'PHASE-invalid.md');
    writeFileIfMissing(invalid, phaseText({ objective: false }));
    assertGateError(() => phases.newPhase(root, '01', invalid), 'PHASE_INVALID');
    const res = runCli(['phase', 'new', '01', '--file', invalid], { cwd: root, env });
    assertCliRefusal(res, 'PHASE_INVALID');
  });
});

test('S-015: phase new refuses an already registered phase id with PHASE_EXISTS', () => {
  const root = mkProject();
  withHome((home, env) => {
    runOk(root, env, ['init'], 'maestro init');
    const valid = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
    writeFileIfMissing(valid, phaseText());
    phases.newPhase(root, '01', valid);
    const conflicting = path.join(root, '.maestro', 'notes', 'PHASE-01-conflict.md');
    writeFileIfMissing(conflicting, phaseText({ note: 'conflicting phase file' }));
    assertGateError(() => phases.newPhase(root, '01', conflicting), 'PHASE_EXISTS');
    const res = runCli(['phase', 'new', '01', '--file', conflicting], { cwd: root, env });
    assertCliRefusal(res, 'PHASE_EXISTS');
  });
});

test('S-015: plan submit refuses a project with no PLAN.md with PLAN_MISSING', () => {
  const root = mkProject();
  withHome((home, env) => {
    runOk(root, env, ['init'], 'maestro init');
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'project', 'PLAN.md')), 'no PLAN.md exists');
    assertGateError(() => plan.submit(root), 'PLAN_MISSING');
    const res = runCli(['plan', 'submit'], { cwd: root, env });
    assertCliRefusal(res, 'PLAN_MISSING');
  });
});

// Walk a fresh temp project to state=executing with phase 01 in_progress and
// task t1 registered, using only the CLI.
function walkToTaskAdded(root, env) {
  runOk(root, env, ['init'], 'maestro init');
  const projectDir = path.join(root, '.maestro', 'project');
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
  writeFileIfMissing(phaseMd, phaseText());
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'maestro task add 01 t1');
}

test('S-015: task add refuses an already registered task id with TASK_EXISTS', { timeout: 120000 }, () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToTaskAdded(root, env);
    assertGateError(() => phases.addTask(root, '01', 't1', VALID_CONTRACT), 'TASK_EXISTS');
    const res = runCli(['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], { cwd: root, env });
    assertCliRefusal(res, 'TASK_EXISTS');
  });
});
