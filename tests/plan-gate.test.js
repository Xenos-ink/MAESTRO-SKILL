'use strict';

// P3 — plan approval and freeze gates (master mission §6.3, phase P3 "Tests
// first"). Written before the implementation; every test must fail until the
// plan commands and their gate predicates exist.
//
// Lifecycle slice under test (§6.3):
//   planning       → questions_open  gate: PLAN.md exists and QUESTIONS.md passes
//                                      questions check
//   questions_open → discussing      no gate
//   discussing     → plan_approved   gate: 0 open questions; performed by
//                                      `plan approve --by owner --note "<owner words>"`
//   plan_approved  → plan_frozen     performed by `plan freeze`; freeze records the
//                                      sha256 of PLAN.md and every PHASE-NN.md
//   plan_frozen    → executing       gate: at least one phase with acceptance tests
// The `plan` field in state.json takes draft | approved | frozen (§6.3).
//
// CLI contract under test (exit 0 ok · 1 runtime failure · 2 usage · 3 gate
// refusal with the gate code word on stderr):
//
//   maestro plan submit
//       Exit 0 requires .maestro/project/PLAN.md to exist and QUESTIONS.md to
//       pass questions check; otherwise exit 3. Assumption (design silent):
//       whether submit itself performs the planning→questions_open transition
//       is not pinned — the tests assert exit codes only.
//   maestro plan approve --by owner --note "<owner words>"
//       Performs discussing→plan_approved. With any open question: exit 3
//       QUESTIONS_OPEN, no history line appended, state unchanged.
//   maestro plan freeze
//       Performs plan_approved→plan_frozen and records sha256(PLAN.md) in
//       .maestro/project/state.json (the source-of-truth rule keeps runtime
//       state in state.json; the field name is the implementer's choice).
//       Freeze without an approved plan (state discussing, plan draft):
//       exit 3 PLAN_NOT_APPROVED — the phase's code-word list assigns
//       PLAN_NOT_APPROVED to this refusal.
//   maestro state transition executing --reason <r>
//       From plan_frozen with no phases: exit 3 NO_PHASES, no history line.
//
// Lifecycle walk (P2 commands): maestro init, write .maestro/project/GOAL.md,
// then maestro state transition goal_defined|analyzing|planning|questions_open|
// discussing --reason x. QUESTIONS.md is created with `questions add --file`
// and the valid fixture tests/fixtures/questions/two-open-questions.md.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify the P3 plan gates.',
  '## Intent', '- Literal ask: verify plan gates.',
  '## End result', 'The plan gates work.',
  '## Problem', 'Plan gates are unverified.',
  '## What exists now', 'A repository with plan commands.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');
const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Verify the P3 plan gates end to end.',
  '',
  '## Assumptions',
  'Node >= 18; no external dependencies.',
  '',
  '## Non-goals',
  'No live agent runs; no network access.',
  '',
  '## Architecture',
  'maestro CLI over .maestro/ project state.',
  '',
  '## Phases index',
  'P3 — memory, questions, plan gates.',
  '',
  '## Risks',
  'Gate wording may drift from the mission.',
  '',
  '## Verification strategy',
  'node --test tests/memory.test.js tests/questions.test.js tests/plan-gate.test.js',
  '',
].join('\n');

function projectDir(root) {
  return path.join(root, '.maestro', 'project');
}

function statePath(root) {
  return path.join(projectDir(root), 'state.json');
}

function planMdPath(root) {
  return path.join(projectDir(root), 'PLAN.md');
}

function readState(root) {
  const file = statePath(root);
  assert.ok(fs.existsSync(file), `.maestro/project/state.json must exist after init (P2) — missing ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// True when the value needle appears anywhere inside the parsed state.json
// (the §6.3 field names are pinned; exact JSON key names are the implementer's
// choice, so the tests match values).
function jsonHasValue(value, needle) {
  if (value === needle) return true;
  if (Array.isArray(value)) return value.some((item) => jsonHasValue(item, needle));
  if (value && typeof value === 'object') return Object.values(value).some((item) => jsonHasValue(item, needle));
  return false;
}

function historyCount(root) {
  const file = path.join(projectDir(root), 'history.jsonl');
  assert.ok(fs.existsSync(file), `.maestro/project/history.jsonl must exist after init (P2) — missing ${file}`);
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '').length;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readJsonl(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function runOk(root, env, args, what) {
  const r = runCli(args, { cwd: root, env });
  assert.strictEqual(r.status, 0, `${what} must exit 0 — stderr: ${r.stderr.trim() || '(empty)'}`);
  return r;
}

function initProject(root, env) {
  runOk(root, env, ['init'], 'maestro init (P2)');
  const goal = path.join(projectDir(root), 'GOAL.md');
  fs.mkdirSync(path.dirname(goal), { recursive: true });
  fs.writeFileSync(goal, GOAL_TEXT);
}

function transitionTo(root, env, to) {
  const r = runCli(['state', 'transition', to, '--reason', 'p3 test walk'], { cwd: root, env });
  assert.strictEqual(r.status, 0, `state transition ${to} (P2) must exit 0 — stderr: ${r.stderr.trim() || '(empty)'}`);
}

function writePlan(root) {
  fs.mkdirSync(projectDir(root), { recursive: true });
  fs.writeFileSync(planMdPath(root), PLAN_TEXT);
}

// Copies the fixture into the temp project (house rule: fixtures are copied,
// never referenced in place) and returns the copy's path.
function addQuestions(root, env, fixtureName) {
  const local = path.join(root, 'questions-in.md');
  fs.copyFileSync(path.resolve(__dirname, 'fixtures', 'questions', fixtureName), local);
  runOk(root, env, ['questions', 'add', '--file', local], `questions add ${fixtureName}`);
  return local;
}

// initialized → … → discussing. With answerAll, every fixture question is
// answered so the plan approval gate sees 0 open questions.
function walkToDiscussing(root, env, { answerAll = false } = {}) {
  initProject(root, env);
  for (const to of ['goal_defined', 'analyzing', 'planning']) transitionTo(root, env, to);
  writePlan(root);
  addQuestions(root, env, 'two-open-questions.md');
  transitionTo(root, env, 'questions_open');
  transitionTo(root, env, 'discussing');
  if (answerAll) {
    runOk(root, env, ['questions', 'answer', 'Q-01', '--choice', 'A'], 'questions answer Q-01');
    runOk(root, env, ['questions', 'answer', 'Q-02', '--choice', 'A'], 'questions answer Q-02');
  }
}

test('plan approve with an open question exits 3', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToDiscussing(root, env);
    const before = historyCount(root);

    const r = runCli(['plan', 'approve', '--by', 'owner', '--note', 'Approving after discussion'], { cwd: root, env });

    assert.strictEqual(r.status, 3, `plan approve must refuse with exit 3 — stderr: ${r.stderr.trim() || '(empty)'}`);
    assert.ok(r.stderr.includes('QUESTIONS_OPEN'), `stderr names QUESTIONS_OPEN — stderr: ${r.stderr.trim()}`);
    assert.strictEqual(historyCount(root), before, 'a refused approval appends no history line');
    assert.ok(jsonHasValue(readState(root), 'discussing'), 'the mission stays in discussing');
  });
});

test('approve then freeze records PLAN sha', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToDiscussing(root, env, { answerAll: true });
    const before = historyCount(root);

    const approved = runCli(['plan', 'approve', '--by', 'owner', '--note', 'Owner words: approved as written'], { cwd: root, env });
    assert.strictEqual(approved.status, 0, `plan approve must exit 0 — stderr: ${approved.stderr.trim() || '(empty)'}`);
    assert.strictEqual(historyCount(root), before + 1, 'approve appends exactly one history line (§6.3)');
    assert.ok(jsonHasValue(readState(root), 'plan_approved'), 'the mission state is plan_approved');
    assert.ok(jsonHasValue(readState(root), 'approved'), 'the plan field reads approved (§6.3)');

    const frozen = runCli(['plan', 'freeze'], { cwd: root, env });
    assert.strictEqual(frozen.status, 0, `plan freeze must exit 0 — stderr: ${frozen.stderr.trim() || '(empty)'}`);
    assert.strictEqual(historyCount(root), before + 2, 'freeze appends exactly one history line (§6.3)');
    assert.ok(jsonHasValue(readState(root), 'plan_frozen'), 'the mission state is plan_frozen');
    assert.ok(jsonHasValue(readState(root), 'frozen'), 'the plan field reads frozen (§6.3)');

    const planSha = sha256File(planMdPath(root));
    const stateText = fs.readFileSync(statePath(root), 'utf8');
    assert.ok(stateText.includes(planSha), `freeze records sha256(PLAN.md) ${planSha} in state.json`);
  });
});

test('transition plan_frozen→executing without phases exits 3', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToDiscussing(root, env, { answerAll: true });
    runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'Approved'], 'plan approve');
    runOk(root, env, ['plan', 'freeze'], 'plan freeze');
    const before = historyCount(root);

    const r = runCli(['state', 'transition', 'executing', '--reason', 'start executing'], { cwd: root, env });

    assert.strictEqual(r.status, 3, `the transition must refuse with exit 3 — stderr: ${r.stderr.trim() || '(empty)'}`);
    assert.ok(r.stderr.includes('NO_PHASES'), `stderr names NO_PHASES — stderr: ${r.stderr.trim()}`);
    assert.strictEqual(historyCount(root), before, 'a refused transition appends no history line');
    assert.ok(jsonHasValue(readState(root), 'plan_frozen'), 'the mission stays plan_frozen');
  });
});

test('plan freeze without approve exits 3 PLAN_NOT_APPROVED', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToDiscussing(root, env, { answerAll: true });
    const before = historyCount(root);

    const r = runCli(['plan', 'freeze'], { cwd: root, env });

    assert.strictEqual(r.status, 3, `plan freeze must refuse with exit 3 — stderr: ${r.stderr.trim() || '(empty)'}`);
    assert.ok(r.stderr.includes('PLAN_NOT_APPROVED'), `stderr names PLAN_NOT_APPROVED — stderr: ${r.stderr.trim()}`);
    assert.strictEqual(historyCount(root), before, 'a refused freeze appends no history line');
    assert.ok(jsonHasValue(readState(root), 'discussing'), 'the mission stays in discussing');
  });
});

test('plan submit accepts a plan with PLAN.md and valid questions', () => {
  const root = mkProject();
  withHome((home, env) => {
    initProject(root, env);
    for (const to of ['goal_defined', 'analyzing', 'planning']) transitionTo(root, env, to);
    writePlan(root);
    addQuestions(root, env, 'two-open-questions.md');

    const r = runCli(['plan', 'submit'], { cwd: root, env });

    assert.strictEqual(r.status, 0, `plan submit must exit 0 — stderr: ${r.stderr.trim() || '(empty)'}`);
  });
});

test('plan submit without PLAN.md exits 3', () => {
  const root = mkProject();
  withHome((home, env) => {
    initProject(root, env);
    for (const to of ['goal_defined', 'analyzing', 'planning']) transitionTo(root, env, to);

    const r = runCli(['plan', 'submit'], { cwd: root, env });

    assert.strictEqual(r.status, 3, `plan submit must refuse without PLAN.md with exit 3 — stderr: ${r.stderr.trim() || '(empty)'}`);
    assert.ok(r.stderr.trim().length > 0, 'the refusal prints a reason on stderr');
  });
});
