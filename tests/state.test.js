'use strict';

// P2 acceptance tests — state machine and hash-chained history.
// Written test-first: the implementation (lib/core/*, lib/commands/*) does not
// exist yet, so these fail only because of the missing implementation.
//
// Fixed contract under test (master mission §6.2–§6.4):
//   Commands:   `maestro init`, `maestro status`, `maestro state show`,
//               `maestro state transition <to> --reason <text>` — reached only
//               through runCli(), never through internal function names.
//   State file: <root>/.maestro/project/state.json with exactly the fields
//               {state, plan, history_head}, plus previous_state while (and
//               only while) suspended. plan is 'draft' until the plan commands
//               of a later phase change it.
//   History:    <root>/.maestro/project/history.jsonl — one JSON line per
//               transition {seq, ts, from, to, actor, reason, prev_sha, sha},
//               hash-chained: each line's prev_sha is the previous line's sha,
//               and state.json.history_head equals the last sha. The state
//               file's `state` must equal the last line's `to`. Every command
//               checks this first; on a mismatch it exits 3 TAMPER_DETECTED.
//   Exit codes: 0 ok; 2 usage error (including `init` refused in the home
//               directory — simulated by pointing HOME and USERPROFILE at the
//               cwd); 3 gate refusal with the code word on stderr:
//               ILLEGAL_TRANSITION for a refused transition (an edge that is
//               not in the table, or a failed gate), TAMPER_DETECTED for a
//               state/history mismatch.
//   Gate in P2: initialized→goal_defined requires a non-empty
//               .maestro/project/GOAL.md (the tests create it). The remaining
//               §6.3 gates are registered by later phases and count as pass.
//
// Legal transitions (§6.3): initialized→goal_defined→analyzing→planning→
// questions_open→discussing→plan_approved→plan_frozen→executing→final_audit→
// reporting→archived, with back edges questions_open→planning,
// discussing→questions_open, plan_approved→planning, final_audit→executing,
// plus any non-terminal→suspended. archived is terminal. Resuming from
// suspended returns to the recorded previous_state.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const statePath = (proj) => path.join(proj, '.maestro', 'project', 'state.json');
const historyPath = (proj) => path.join(proj, '.maestro', 'project', 'history.jsonl');
const goalPath = (proj) => path.join(proj, '.maestro', 'project', 'GOAL.md');

function readState(proj) {
  return JSON.parse(fs.readFileSync(statePath(proj), 'utf8'));
}

function writeState(proj, obj) {
  fs.writeFileSync(statePath(proj), `${JSON.stringify(obj, null, 2)}\n`);
}

function historyLines(proj) {
  return fs
    .readFileSync(historyPath(proj), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function writeGoal(proj) {
  fs.writeFileSync(goalPath(proj), '# Goal\n\nShip the thing.\n');
}

function transition(proj, env, to, reason) {
  return runCli(['state', 'transition', to, '--reason', reason], { cwd: proj, env });
}

// The exact field set of state.json (previous_state only while suspended).
function assertStateShape(proj, expectedState, previousState) {
  const state = readState(proj);
  const keys = Object.keys(state).sort();
  if (previousState !== undefined) {
    assert.deepStrictEqual(keys, ['history_head', 'plan', 'previous_state', 'state']);
    assert.strictEqual(state.previous_state, previousState);
  } else {
    assert.deepStrictEqual(keys, ['history_head', 'plan', 'state']);
  }
  assert.strictEqual(state.state, expectedState);
  assert.strictEqual(state.plan, 'draft');
  return state;
}

// Every leg of the §6.3 table — the main path plus all four back edges — in
// one walkable order, so each legal edge gets a history line of its own.
const FULL_WALK = [
  ['initialized', 'goal_defined'],
  ['goal_defined', 'analyzing'],
  ['analyzing', 'planning'],
  ['planning', 'questions_open'],
  ['questions_open', 'planning'],
  ['planning', 'questions_open'],
  ['questions_open', 'discussing'],
  ['discussing', 'questions_open'],
  ['questions_open', 'discussing'],
  ['discussing', 'plan_approved'],
  ['plan_approved', 'planning'],
  ['planning', 'questions_open'],
  ['questions_open', 'discussing'],
  ['discussing', 'plan_approved'],
  ['plan_approved', 'plan_frozen'],
  ['plan_frozen', 'executing'],
  ['executing', 'final_audit'],
  ['final_audit', 'executing'],
  ['executing', 'final_audit'],
  ['final_audit', 'reporting'],
  ['reporting', 'archived'],
];

// The main path from goal_defined onward (used to reach archived).
const MAIN_PATH = [
  ['goal_defined', 'analyzing'],
  ['analyzing', 'planning'],
  ['planning', 'questions_open'],
  ['questions_open', 'discussing'],
  ['discussing', 'plan_approved'],
  ['plan_approved', 'plan_frozen'],
  ['plan_frozen', 'executing'],
  ['executing', 'final_audit'],
  ['final_audit', 'reporting'],
  ['reporting', 'archived'],
];

test('each legal transition appends exactly one history line', () => {
  withHome((home, env) => {
    const proj = mkProject();

    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    assertStateShape(proj, 'initialized');
    writeGoal(proj);

    let count = historyLines(proj).length;
    for (const [from, to] of FULL_WALK) {
      assert.strictEqual(
        readState(proj).state,
        from,
        `expected state ${from} before transitioning to ${to}`,
      );
      const res = transition(proj, env, to, `move to ${to}`);
      assert.strictEqual(res.status, 0, `${from}→${to} refused: ${res.stderr}`);

      const lines = historyLines(proj);
      assert.strictEqual(lines.length, count + 1, `${from}→${to} must append exactly one line`);
      const line = lines[lines.length - 1];
      assert.strictEqual(line.from, from, `${from}→${to}: history from`);
      assert.strictEqual(line.to, to, `${from}→${to}: history to`);
      assert.strictEqual(line.reason, `move to ${to}`, `${from}→${to}: reason round-trips`);
      assert.ok(typeof line.actor === 'string' && line.actor.length > 0, 'actor is a non-empty string');
      assert.ok(Number.isInteger(line.seq), 'seq is an integer');
      for (const field of ['seq', 'ts', 'from', 'to', 'actor', 'reason', 'prev_sha', 'sha']) {
        assert.notStrictEqual(line[field], undefined, `history line has field ${field}`);
        assert.notStrictEqual(line[field], null, `history line has field ${field}`);
      }

      const state = assertStateShape(proj, to);
      assert.strictEqual(state.history_head, line.sha, 'history_head equals the appended sha');
      count = lines.length;
    }

    // The whole file is one intact chain, whatever init itself logged.
    const lines = historyLines(proj);
    for (let i = 1; i < lines.length; i++) {
      assert.strictEqual(lines[i].prev_sha, lines[i - 1].sha, `chain intact at history line ${i + 1}`);
      assert.strictEqual(lines[i].seq, lines[i - 1].seq + 1, `seq increments at history line ${i + 1}`);
    }
    assert.strictEqual(readState(proj).history_head, lines[lines.length - 1].sha);
    assert.strictEqual(readState(proj).state, 'archived');
  });
});

test('illegal transition exits 3 and leaves history line count unchanged', () => {
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);

    const refuse = (to, reason, label) => {
      const before = historyLines(proj).length;
      const res = transition(proj, env, to, reason);
      assert.strictEqual(res.status, 3, `${label}: expected exit 3, got ${res.status}: ${res.stderr}`);
      assert.ok(
        res.stderr.includes('ILLEGAL_TRANSITION'),
        `${label}: stderr must name ILLEGAL_TRANSITION, got: ${res.stderr}`,
      );
      assert.strictEqual(historyLines(proj).length, before, `${label}: history untouched`);
    };

    // Skipping ahead is not an edge of the §6.3 table.
    refuse('analyzing', 'skip ahead', 'initialized→analyzing');
    assert.strictEqual(readState(proj).state, 'initialized');

    // The initialized→goal_defined gate: no GOAL.md, no transition.
    refuse('goal_defined', 'no goal yet', 'gate: GOAL.md missing');
    writeGoal(proj);
    assert.strictEqual(transition(proj, env, 'goal_defined', 'goal written').status, 0);

    // No backwards edge back to initialized.
    refuse('initialized', 'go back', 'goal_defined→initialized');
    assert.strictEqual(readState(proj).state, 'goal_defined');

    // Walk the main path to the terminal state.
    for (const [, to] of MAIN_PATH) {
      assert.strictEqual(transition(proj, env, to, `move to ${to}`).status, 0);
    }
    assert.strictEqual(readState(proj).state, 'archived');

    // archived is terminal: no exits at all, not even to suspended.
    refuse('suspended', 'pause after archive', 'archived→suspended');
    refuse('reporting', 'reopen the report', 'archived→reporting');
    assert.strictEqual(readState(proj).state, 'archived');
  });
});

test('editing state.json by hand → next command exits 3 TAMPER_DETECTED', () => {
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    writeGoal(proj);
    assert.strictEqual(transition(proj, env, 'goal_defined', 'goal written').status, 0);

    const pristineState = fs.readFileSync(statePath(proj), 'utf8');
    const pristineHistory = fs.readFileSync(historyPath(proj), 'utf8');
    const expectTamper = (args, label) => {
      const res = runCli(args, { cwd: proj, env });
      assert.strictEqual(res.status, 3, `${label}: expected exit 3, got ${res.status}: ${res.stderr}`);
      assert.ok(
        res.stderr.includes('TAMPER_DETECTED'),
        `${label}: stderr must name TAMPER_DETECTED, got: ${res.stderr}`,
      );
    };

    // (a) The state field disagrees with the last history line's `to`.
    const tampered = readState(proj);
    tampered.state = 'executing';
    writeState(proj, tampered);
    expectTamper(['status'], 'status after state edit');
    expectTamper(['state', 'show'], 'state show after state edit');
    // The tamper check runs before anything else: a hand-edited state file is
    // refused as TAMPER_DETECTED even when the requested edge would also be
    // an illegal transition.
    expectTamper(
      ['state', 'transition', 'analyzing', '--reason', 'sneak'],
      'transition after state edit',
    );
    fs.writeFileSync(statePath(proj), pristineState);

    // (b) history_head no longer matches the last history sha.
    const broken = readState(proj);
    broken.history_head = 'deadbeef';
    writeState(proj, broken);
    expectTamper(['status'], 'status after history_head edit');
    fs.writeFileSync(statePath(proj), pristineState);

    // (c) A deleted history line leaves history_head pointing at nothing.
    const kept = pristineHistory.split('\n').filter((line) => line.trim() !== '');
    fs.writeFileSync(historyPath(proj), `${kept.slice(0, -1).join('\n')}\n`);
    expectTamper(['status'], 'status after history line deletion');

    // With the files restored the checks pass again: they are content-based,
    // not a one-way taint flag.
    fs.writeFileSync(statePath(proj), pristineState);
    fs.writeFileSync(historyPath(proj), pristineHistory);
    assert.strictEqual(runCli(['status'], { cwd: proj, env }).status, 0);
  });
});

test('suspended resumes to the recorded previous state', () => {
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    writeGoal(proj);
    assert.strictEqual(transition(proj, env, 'goal_defined', 'goal written').status, 0);
    assert.strictEqual(transition(proj, env, 'analyzing', 'reading the repo').status, 0);

    // Suspend from a non-terminal state: reason recorded, previous_state kept.
    const res = transition(proj, env, 'suspended', 'owner asked to pause');
    assert.strictEqual(res.status, 0, `suspend refused: ${res.stderr}`);
    assertStateShape(proj, 'suspended', 'analyzing');
    const lines = historyLines(proj);
    assert.strictEqual(lines[lines.length - 1].from, 'analyzing');
    assert.strictEqual(lines[lines.length - 1].to, 'suspended');
    const count = lines.length;

    // From suspended, only the recorded previous_state may be resumed.
    const wrong = transition(proj, env, 'goal_defined', 'wrong resume target');
    assert.strictEqual(wrong.status, 3, `expected exit 3, got ${wrong.status}: ${wrong.stderr}`);
    assert.ok(
      wrong.stderr.includes('ILLEGAL_TRANSITION'),
      `stderr must name ILLEGAL_TRANSITION, got: ${wrong.stderr}`,
    );
    assert.strictEqual(historyLines(proj).length, count, 'history untouched by the refused resume');

    // Resuming returns to the recorded previous state and clears previous_state.
    const resumed = transition(proj, env, 'analyzing', 'resuming the mission');
    assert.strictEqual(resumed.status, 0, `resume refused: ${resumed.stderr}`);
    assertStateShape(proj, 'analyzing');
    const after = historyLines(proj);
    assert.strictEqual(after.length, count + 1, 'resume appends exactly one line');
    assert.strictEqual(after[after.length - 1].from, 'suspended');
    assert.strictEqual(after[after.length - 1].to, 'analyzing');
    assert.strictEqual(readState(proj).history_head, after[after.length - 1].sha);
  });
});
