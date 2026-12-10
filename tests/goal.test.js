'use strict';

// P3/P4 — unit tests of lib/core/goal.js, the validator behind
// `maestro goal check`. The acceptance walks live in
// tests/acceptance/p04-doctrine.test.js; these pin the review findings the
// walk does not reach: accepted phases still count their citations (F1), a
// manual criterion never counts as runnable (F2), duplicate SC ids are
// refused (F3), indented sub-bullets belong to the criterion above (F4) and
// one item may cite several SC ids (F5).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const goal = require('../lib/core/goal.js');

const tempDirs = [];
process.on('exit', () => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A locked temp dir must not crash the test process at exit.
    }
  }
});

function goalText(criteria) {
  return [
    '# GOAL — demo',
    '',
    '## Request',
    'Write the demo util module.',
    '',
    '## Intent',
    '- Literal ask: write src/util.js.',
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
    ...criteria,
    '',
  ].join('\n');
}

function project(criteria) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-goal-'));
  tempDirs.push(root);
  const dir = path.join(root, '.maestro', 'project');
  fs.mkdirSync(path.join(dir, 'phases'), { recursive: true });
  return { root, dir };
}

// Writes phases.json and the given PHASE-NN.md files under <root>/.maestro/project.
function register(root, phases, files) {
  fs.writeFileSync(path.join(root, '.maestro', 'project', 'phases.json'), JSON.stringify({ phases, tasks: {} }));
  for (const [id, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, '.maestro', 'project', 'phases', `PHASE-${id}.md`), text);
  }
}

function gateOf(fn) {
  try {
    fn();
  } catch (err) {
    assert.strictEqual(err.code, 'GATE', `expected a gate error, got: ${err.stack}`);
    return err;
  }
  assert.fail('expected a gate error');
}

const RUNNABLE = '- SC-01: `node -e "process.exit(0)"` exits 0';

test('F1: an accepted phase still counts the criteria it served beside a pending phase', () => {
  const { root } = project([RUNNABLE, '- SC-02: `node -e "process.exit(0)"` still exits 0']);
  register(
    root,
    { '01': { status: 'accepted' }, '02': { status: 'pending' } },
    {
      '01': '# PHASE-01\n\n## Goal criteria\n- SC-01\n',
      '02': '# PHASE-02\n\n## Goal criteria\n- SC-02\n',
    },
  );
  assert.doesNotThrow(() => goal.trace(root, [{ id: 'SC-01' }, { id: 'SC-02' }]));
});

test('F1: an accepted phase without a file or ## Goal criteria is not refused', () => {
  const { root } = project([RUNNABLE]);
  // Phase 01 was accepted before the section existed; phase 02 covers SC-01.
  register(
    root,
    { '01': { status: 'accepted' }, '02': { status: 'pending' } },
    {
      '01': '# PHASE-01\n\n## Scope\n- src/util.js\n',
      '02': '# PHASE-02\n\n## Goal criteria\n- SC-01\n',
    },
  );
  assert.doesNotThrow(() => goal.trace(root, [{ id: 'SC-01' }]));
});

test('F1: an accepted phase citing an unknown SC id is not refused', () => {
  const { root } = project([RUNNABLE]);
  register(
    root,
    { '01': { status: 'accepted' }, '02': { status: 'pending' } },
    {
      '01': '# PHASE-01\n\n## Goal criteria\n- SC-09\n',
      '02': '# PHASE-02\n\n## Goal criteria\n- SC-01\n',
    },
  );
  assert.doesNotThrow(() => goal.trace(root, [{ id: 'SC-01' }]));
});

test('F1: a criterion cited by no registered phase is still GOAL_UNTRACED', () => {
  const { root } = project([RUNNABLE]);
  register(root, { '01': { status: 'accepted' }, '02': { status: 'pending' } }, {
    '02': '# PHASE-02\n\n## Goal criteria\n- SC-02\n',
  });
  const err = gateOf(() => goal.trace(root, [{ id: 'SC-01' }]));
  assert.strictEqual(err.gate, 'GOAL_UNTRACED');
  assert.match(err.message, /SC-01/);
});

test('F2: a backticked "(manual)" criterion never counts as runnable', () => {
  const err = gateOf(() => goal.validate(goalText(['- SC-01: (manual) the owner reads `README.md`']), 'GOAL.md'));
  assert.strictEqual(err.gate, 'GOAL_INVALID');
  assert.match(err.message, /runnable/);
});

test('F3: a duplicated SC id is refused GOAL_INVALID', () => {
  const err = gateOf(() => goal.validate(goalText([RUNNABLE, '- SC-01: `node -e "process.exit(0)"` again']), 'GOAL.md'));
  assert.strictEqual(err.gate, 'GOAL_INVALID');
  assert.match(err.message, /SC-01 is duplicated/);
});

test('F4: an indented sub-bullet under a criterion is not a criterion', () => {
  assert.doesNotThrow(() => goal.validate(goalText([RUNNABLE, '  - note: also runs on CI']), 'GOAL.md'));
});

test('F5: one Goal criteria item may cite several SC ids', () => {
  const refs = goal.phaseCitations('# PHASE-01\n\n## Goal criteria\n- SC-01, SC-02\n');
  assert.deepStrictEqual(refs, ['SC-01', 'SC-02']);
});
