'use strict';

// P3 — QUESTIONS.md parser/validator (master mission §6.5, phase P3 "Tests
// first"). Written before the implementation; every test must fail until the
// questions commands exist.
//
// QUESTIONS.md block format (§6.5) — one block per question, blocks delimited
// by their "## Q-NN <title>" heading:
//
//   ## Q-01 <title>
//   **Why:** <reason>
//   ### A
//   Pros: <pro>
//   Cons: <con>
//   ### B
//   Pros: <pro>
//   Cons: <con>
//   ### C
//   Pros: <pro>
//   Cons: <con>
//   **Custom:** <free-text slot>
//   **Status:** open|resolved
//   **Answer:**
//
// CLI contract under test (exit 0 ok · 1 runtime failure · 2 usage · 3 gate
// refusal with the gate code word on stderr):
//
//   maestro questions add --file <md>
//       Validates every block and appends the open questions to
//       .maestro/project/QUESTIONS.md. A block missing its Why, any of the
//       three options, a Pros or Cons line, or the Custom slot refuses with
//       exit 3 QUESTION_INVALID and stderr names the missing part (Why /
//       option A|B|C / Pros / Cons / Custom). One fixture per case lives in
//       tests/fixtures/questions/. A question whose normalized title+body
//       hash matches an already resolved question refuses with exit 3
//       QUESTION_ALREADY_RESOLVED and stderr cites the decision id recorded
//       for it in decisions.jsonl. Validation is assumed state-independent:
//       the rejection tests run right after `maestro init`.
//   maestro questions check
//       Exit 0 iff .maestro/project/QUESTIONS.md parses and every block is
//       well-formed; otherwise exit 3 QUESTION_INVALID.
//   maestro questions answer <Q-NN> --choice A|B|C|custom [--text <t>]
//       Marks the question resolved (its Status line reads resolved in
//       QUESTIONS.md) and appends {id, question_id, decision, rationale, ts}
//       to .maestro/project/decisions.jsonl (§6.4). For --choice custom the
//       --text is recorded with the decision.
//
// Lifecycle walk (P2 commands): maestro init, then maestro state transition
// <to> --reason x. The planning→questions_open gate (§6.3) needs PLAN.md and
// a QUESTIONS.md that passes questions check, so the walk writes a PLAN.md
// and runs `questions add` with the valid fixture first.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const FIXTURES = path.resolve(__dirname, 'fixtures', 'questions');
const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify the P3 questions format.',
  '## Intent', '- Literal ask: verify the questions format.',
  '## End result', 'The questions format works.',
  '## Problem', 'The questions format is unverified.',
  '## What exists now', 'A repository with question commands.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');
const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Verify the P3 questions lifecycle.',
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

function fixturePath(name) {
  return path.join(FIXTURES, name);
}

function projectDir(root) {
  return path.join(root, '.maestro', 'project');
}

function questionsMdPath(root) {
  return path.join(projectDir(root), 'QUESTIONS.md');
}

function decisionsPath(root) {
  return path.join(projectDir(root), 'decisions.jsonl');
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

// Copies the fixture into the temp project (house rule: fixtures are copied,
// never referenced in place) and returns the copy's path.
function addQuestions(root, env, fixtureName) {
  const local = path.join(root, 'questions-in.md');
  fs.copyFileSync(fixturePath(fixtureName), local);
  runOk(root, env, ['questions', 'add', '--file', local], `questions add ${fixtureName}`);
  return local;
}

function writePlan(root) {
  const plan = path.join(projectDir(root), 'PLAN.md');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, PLAN_TEXT);
}

// initialized → … → questions_open (PLAN.md + valid QUESTIONS.md in place).
function walkToQuestionsOpen(root, env) {
  initProject(root, env);
  for (const to of ['goal_defined', 'analyzing', 'planning']) transitionTo(root, env, to);
  writePlan(root);
  addQuestions(root, env, 'two-open-questions.md');
  transitionTo(root, env, 'questions_open');
}

test('a question missing Why / option C / Cons / Custom is rejected naming the missing part', async (t) => {
  const cases = [
    ['missing-why.md', 'Why'],
    ['missing-option-c.md', 'option C'],
    ['missing-pros.md', 'Pros'],
    ['missing-cons.md', 'Cons'],
    ['missing-custom.md', 'Custom'],
  ];
  for (const [name, missing] of cases) {
    await t.test(`fixture ${name} is rejected naming "${missing}"`, () => {
      const root = mkProject();
      withHome((home, env) => {
        initProject(root, env);
        const local = path.join(root, name);
        fs.copyFileSync(fixturePath(name), local);

        const r = runCli(['questions', 'add', '--file', local], { cwd: root, env });

        assert.strictEqual(r.status, 3, `questions add must refuse with exit 3 — stderr: ${r.stderr.trim() || '(empty)'}`);
        assert.ok(r.stderr.includes('QUESTION_INVALID'), `stderr names QUESTION_INVALID — stderr: ${r.stderr.trim()}`);
        assert.ok(
          r.stderr.toLowerCase().includes(missing.toLowerCase()),
          `stderr names the missing part "${missing}" — stderr: ${r.stderr.trim()}`,
        );
      });
    });
  }
});

test('answering writes decisions.jsonl', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToQuestionsOpen(root, env);

    runOk(root, env, ['questions', 'answer', 'Q-01', '--choice', 'A'], 'questions answer Q-01');

    const line = readJsonl(decisionsPath(root)).find((entry) => entry.question_id === 'Q-01');
    assert.ok(line, 'a decisions.jsonl line references Q-01');
    assert.ok(typeof line.id === 'string' && line.id.length > 0, 'the line carries a decision id');
    assert.ok(/\bA\b/.test(JSON.stringify(line.decision)), `the decision records choice A — ${JSON.stringify(line.decision)}`);
    assert.ok(line.ts !== undefined && line.ts !== null && line.ts !== '', 'the line carries a timestamp');

    const questions = fs.readFileSync(questionsMdPath(root), 'utf8');
    assert.ok(/resolved/i.test(questions), 'QUESTIONS.md marks the answered question resolved (§6.5 Status)');

    const text = 'Use option A, but keep one file per scope';
    runOk(root, env, ['questions', 'answer', 'Q-02', '--choice', 'custom', '--text', text], 'questions answer Q-02 --choice custom');
    const customLine = readJsonl(decisionsPath(root)).find((entry) => entry.question_id === 'Q-02');
    assert.ok(customLine, 'a decisions.jsonl line references Q-02');
    assert.ok(JSON.stringify(customLine).includes(text), 'the custom answer text is recorded');
  });
});

test('re-adding a resolved question exits 3 QUESTION_ALREADY_RESOLVED', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToQuestionsOpen(root, env);
    runOk(root, env, ['questions', 'answer', 'Q-01', '--choice', 'A'], 'questions answer Q-01');

    const decision = readJsonl(decisionsPath(root)).find((entry) => entry.question_id === 'Q-01');
    assert.ok(decision && typeof decision.id === 'string' && decision.id.length > 0, 'the decision id for Q-01 exists');

    const local = path.join(root, 'questions-in.md');
    const r = runCli(['questions', 'add', '--file', local], { cwd: root, env });

    assert.strictEqual(r.status, 3, `questions add must refuse with exit 3 — stderr: ${r.stderr.trim() || '(empty)'}`);
    assert.ok(r.stderr.includes('QUESTION_ALREADY_RESOLVED'), `stderr names QUESTION_ALREADY_RESOLVED — stderr: ${r.stderr.trim()}`);
    assert.ok(r.stderr.includes(decision.id), `stderr cites the decision id ${decision.id} — stderr: ${r.stderr.trim()}`);
  });
});

test('questions check passes on a valid QUESTIONS.md and rejects an invalid one', () => {
  const root = mkProject();
  withHome((home, env) => {
    initProject(root, env);
    const questions = questionsMdPath(root);
    fs.mkdirSync(path.dirname(questions), { recursive: true });

    fs.copyFileSync(fixturePath('two-open-questions.md'), questions);
    const ok = runCli(['questions', 'check'], { cwd: root, env });
    assert.strictEqual(ok.status, 0, `check must accept the valid fixture — stderr: ${ok.stderr.trim() || '(empty)'}`);

    fs.copyFileSync(fixturePath('missing-custom.md'), questions);
    const bad = runCli(['questions', 'check'], { cwd: root, env });
    assert.strictEqual(bad.status, 3, `check must refuse an invalid QUESTIONS.md with exit 3 — stderr: ${bad.stderr.trim()}`);
    assert.ok(bad.stderr.includes('QUESTION_INVALID'), `stderr names QUESTION_INVALID — stderr: ${bad.stderr.trim()}`);
  });
});
