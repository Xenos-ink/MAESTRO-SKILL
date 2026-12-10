'use strict';

// P2 acceptance tests — state machine and hash-chained history.
// Written test-first; updated after P3 landed its gates so that every
// CLI-level walk uses only edges whose gates this test can satisfy with P2
// means (master mission §6.2–§6.4).
//
// Fixed contract under test:
//   Commands:   `maestro init`, `maestro status`, `maestro state show`,
//               `maestro state transition <to> --reason <text>` — reached only
//               through runCli(), never through internal function names.
//   State file: <root>/.maestro/project/state.json must contain the fields
//               {state, plan, history_head}, plus previous_state while (and
//               only while) suspended. Later phases may add further fields
//               (e.g. the plan hashes recorded by `maestro plan freeze`), so
//               the tests assert presence of the core fields, not an exact
//               key set. plan is 'draft' until the plan commands of a later
//               phase change it.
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
//   Table:      lib/core/state.js must export TRANSITIONS as the plain §6.3
//               mission-state table {from: [to, ...]}, compared as sets per
//               key. suspended is reachable from every non-archived state and
//               is handled separately — asserted with one CLI check, not a
//               table row.
//   Gates:      initialized→goal_defined requires a non-empty
//               .maestro/project/GOAL.md (the tests create it). The other
//               §6.3 gates belong to later phases (planning→questions_open
//               needs PLAN.md and a valid QUESTIONS.md; discussing→
//               plan_approved and plan_approved→plan_frozen are performed by
//               `maestro plan approve` / `maestro plan freeze`; plan_frozen→
//               executing needs a phase), so the CLI-level walk tests use
//               only P2-satisfiable edges and exercise suspend/resume around
//               planning instead of crossing later-phase gates.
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
  fs.writeFileSync(goalPath(proj), [
    '# Goal',
    '## Request', 'Ship the thing.',
    '## Intent', '- Literal ask: ship the thing.',
    '## End result', 'The thing works.',
    '## Problem', 'The thing does not work yet.',
    '## What exists now', 'A repository with no thing.',
    '## Constraints', '- Node >= 18; no new dependencies.',
    '## Must not be touched', '- package.json',
    '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  ].join('\n'));
}

function transition(proj, env, to, reason) {
  return runCli(['state', 'transition', to, '--reason', reason], { cwd: proj, env });
}

// state.json must carry the core fields — previous_state only while
// suspended. Later phases may add more fields (e.g. the plan freeze hashes),
// so presence is asserted, never an exact key set.
function assertStateShape(proj, expectedState, previousState) {
  const state = readState(proj);
  for (const field of ['state', 'plan', 'history_head']) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(state, field),
      `state.json must contain the field ${field}`,
    );
  }
  if (previousState !== undefined) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(state, 'previous_state'),
      'state.json records previous_state while suspended',
    );
    assert.strictEqual(state.previous_state, previousState);
  } else {
    assert.ok(
      !Object.prototype.hasOwnProperty.call(state, 'previous_state'),
      'previous_state appears only while suspended',
    );
  }
  assert.strictEqual(state.state, expectedState);
  assert.strictEqual(state.plan, 'draft');
  return state;
}

// Edges whose gates this walk can satisfy with P2 means: only
// initialized→goal_defined carries a gate the test prepares for (GOAL.md),
// and suspension/resume works from any non-archived state. The later §6.3
// edges carry later-phase gates (planning→questions_open needs PLAN.md and a
// valid QUESTIONS.md; discussing→plan_approved and plan_approved→plan_frozen
// are performed by `maestro plan approve` / `maestro plan freeze`;
// plan_frozen→executing needs a phase), so the walk stops at planning.
const P2_WALK = [
  ['initialized', 'goal_defined'],
  ['goal_defined', 'analyzing'],
  ['analyzing', 'planning'],
  ['planning', 'suspended'],
  ['suspended', 'planning'],
];

// The §6.3 mission-state table, verbatim from the master mission. `suspended`
// is not a row: it is reachable from every non-archived state and is asserted
// with one CLI check in the table test.
const SECTION_63_TABLE = {
  initialized: ['goal_defined'],
  goal_defined: ['analyzing'],
  analyzing: ['planning'],
  planning: ['questions_open'],
  questions_open: ['discussing', 'planning'],
  discussing: ['questions_open', 'plan_approved'],
  plan_approved: ['plan_frozen', 'planning'],
  plan_frozen: ['executing', 'planning'], // planning: only via maestro plan revise (0.5.0)
  executing: ['final_audit', 'planning'], // planning: only via maestro plan revise (0.5.0)
  final_audit: ['reporting', 'executing'],
  reporting: ['archived'],
  archived: [],
};

test('each legal transition appends exactly one history line', () => {
  withHome((home, env) => {
    const proj = mkProject();

    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    assertStateShape(proj, 'initialized');
    writeGoal(proj);

    let count = historyLines(proj).length;
    for (const [from, to] of P2_WALK) {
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

      const state = assertStateShape(proj, to, to === 'suspended' ? from : undefined);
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
    assert.strictEqual(readState(proj).state, 'planning');
  });
});

test('transition table equals the section 6.3 table', () => {
  // Required lazily so a missing module or export fails this test alone.
  const { TRANSITIONS } = require('../lib/core/state.js');

  assert.ok(TRANSITIONS && typeof TRANSITIONS === 'object', 'lib/core/state.js exports a TRANSITIONS object');
  assert.deepStrictEqual(
    Object.keys(TRANSITIONS).sort(),
    Object.keys(SECTION_63_TABLE).sort(),
    'TRANSITIONS has exactly the section 6.3 mission states as keys',
  );
  for (const [from, expectedTo] of Object.entries(SECTION_63_TABLE)) {
    assert.deepStrictEqual(
      [...(TRANSITIONS[from] || [])].sort(),
      [...expectedTo].sort(),
      `TRANSITIONS[${from}] equals the section 6.3 targets as a set`,
    );
  }

  // suspended is reachable from every non-archived state (§6.3) — handled
  // outside the table, asserted with one CLI check.
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    const res = transition(proj, env, 'suspended', 'pause right after init');
    assert.strictEqual(res.status, 0, `suspended must be reachable from a non-archived state: ${res.stderr}`);
    assert.strictEqual(readState(proj).state, 'suspended');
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

    // Only non-edges from here: the remaining §6.3 edges carry later-phase
    // gates (plan approve/freeze, phases), so refusals there depend on those
    // phases and are not asserted at the P2 level.
    refuse('executing', 'skip to executing', 'goal_defined→executing');
    refuse('initialized', 'go back', 'goal_defined→initialized');
    assert.strictEqual(readState(proj).state, 'goal_defined');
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
