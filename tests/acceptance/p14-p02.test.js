'use strict';

// PHASE-01 p01t1 — acceptance tests for findings F-001, F-017 and F-002
// (PHASE-02):
//   F-001  .maestro/setup, .maestro/review and .maestro/test are project-level:
//          they survive mission shelve/resume and the strict policy stays active;
//   F-017  a fresh mission holding only .maestro/setup is discarded on resume
//          (no auto-<stamp> shelf); a drafted GOAL.md is still shelved;
//   F-002  the web client classifies MAESTRO's real phase and task statuses.
//
// Written before the fixes: F-001, F-017 and F-002 fail on the current tree.
// Every top-level test name starts with its finding id so a fix task can select
// its own tests with `node --test --test-name-pattern`.
//
// The CLI tests run only in temp dirs (os.tmpdir) through tests/helpers.js
// (mkProject/withHome/runCli, owner env without session markers); they never
// touch this repository.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');
const { baseSnapshot, cloneSnapshot, bootMonitor } = require('./p14-harness.js');

/* ==========================================================================
   CLI FIXTURE HELPERS (F-001, F-017)
   ========================================================================== */

const STAMP = '20260101-0000';

function ok(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')}: ${res.stdout}${res.stderr}`);
  return res;
}

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function git(root, args) {
  const res = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout;
}

function addProjectFolders(root) {
  put(path.join(root, '.maestro', 'review', STAMP, 'FIX-REQUEST.md'), '# Fix request\n\n- F-001\n');
  put(path.join(root, '.maestro', 'test', STAMP, 'TEST-PLAN.md'), '# TEST-PLAN\n\n- F-001\n');
}

function shelvesOf(root) {
  const dir = path.join(root, '.maestro', 'shelves');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

/* ==========================================================================
   F-001 — project-level folders across shelve/resume
   ========================================================================== */

test('F-001 shelve keeps the setup, review and test project folders and the strict policy', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['setup', 'init', '--mode', 'greenfield']);
    const strict = ok(root, env, ['setup', 'policy', 'strict']);
    assert.match(strict.stdout, /setup policy is strict/);
    addProjectFolders(root);

    // The documented mode: the architecture setup is committed to Git.
    git(root, ['add', '.maestro/setup']);
    git(root, ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test', 'commit', '-m', 'architecture setup']);

    const shelve = ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);
    assert.match(shelve.stdout, /shelved A/);

    for (const rel of [
      '.maestro/setup/manifest.json',
      '.maestro/setup/policy.json',
      '.maestro/setup/01-system-architecture.md',
      `.maestro/review/${STAMP}/FIX-REQUEST.md`,
      `.maestro/test/${STAMP}/TEST-PLAN.md`,
    ]) {
      assert.ok(fs.existsSync(path.join(root, ...rel.split('/'))), `${rel} stays in the project after shelve`);
    }

    const policy = ok(root, env, ['setup', 'policy', 'show']);
    assert.match(policy.stdout, /setup policy is strict/, 'the strict policy stays in force after shelve');

    const shelfMission = path.join(root, '.maestro', 'shelves', 'A', 'mission');
    for (const folder of ['setup', 'review', 'test']) {
      assert.ok(!fs.existsSync(path.join(shelfMission, folder)), `the shelf A/mission holds no ${folder} folder`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'shelves', 'A', 'manifest.json'), 'utf8'));
    const recorded = Object.keys(manifest.files || {});
    assert.ok(recorded.includes('project/state.json'), 'the shelf manifest records the mission state');
    const carried = recorded.filter((file) => /^(setup|review|test)\//.test(file));
    assert.deepStrictEqual(carried, [], 'the shelf manifest records no setup, review or test file');

    const status = git(root, ['status', '--porcelain']);
    const deleted = status.split(/\r?\n/).filter(
      (line) => line.length > 3 && (line[0] === 'D' || line[1] === 'D') && line.slice(3).startsWith('.maestro/setup/'),
    );
    assert.deepStrictEqual(deleted, [], `git status shows no deleted .maestro/setup file\n${status}`);
  });
});

test('F-001 resume into a touched fresh mission leaves no setup, review or test in the auto shelf', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['setup', 'init', '--mode', 'greenfield']);
    ok(root, env, ['setup', 'policy', 'strict']);
    addProjectFolders(root);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);

    // The fresh mission ran the companion skills while A was shelved: it holds
    // its own copies of setup, review and test, and the owner drafted a goal.
    ok(root, env, ['setup', 'init', '--mode', 'greenfield', '--force']);
    ok(root, env, ['setup', 'policy', 'strict']);
    addProjectFolders(root);
    put(path.join(root, '.maestro', 'project', 'GOAL.md'), '# Goal\n\n## Request\n\nA drafted goal.\n');

    const resume = ok(root, env, ['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job']);
    assert.match(resume.stdout, /the current mission became auto-/, 'the touched fresh mission is shelved, not discarded');

    const auto = shelvesOf(root).filter((name) => name.startsWith('auto-'));
    assert.strictEqual(auto.length, 1, `exactly one auto shelf holds the touched fresh mission (got ${auto.join(', ') || 'none'})`);
    const autoMission = path.join(root, '.maestro', 'shelves', auto[0], 'mission');
    for (const folder of ['setup', 'review', 'test']) {
      assert.ok(!fs.existsSync(path.join(autoMission, folder)), `the auto shelf mission holds no ${folder} folder`);
    }
    assert.ok(fs.existsSync(path.join(autoMission, 'project', 'GOAL.md')), 'the drafted goal is kept in the auto shelf');
    assert.ok(
      fs.existsSync(path.join(root, '.maestro', 'setup', 'manifest.json')),
      '.maestro/setup is still in the project after the resume',
    );
    const policy = ok(root, env, ['setup', 'policy', 'show']);
    assert.match(policy.stdout, /setup policy is strict/, 'the strict policy is still in force after the resume');
  });
});

/* ==========================================================================
   F-017 — a fresh mission holding only .maestro/setup is discarded
   ========================================================================== */

test('F-017 a fresh mission holding only .maestro/setup is discarded on resume with no auto shelf', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);

    // The fresh mission ran the setup skill: only .maestro/setup appeared, the
    // state is still initialized and the history is genesis-only.
    ok(root, env, ['setup', 'init', '--mode', 'greenfield']);

    const resume = ok(root, env, ['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job']);
    assert.match(resume.stdout, /the fresh mission was discarded/, 'the fresh mission holding only setup is discarded');
    const auto = shelvesOf(root).filter((name) => name.startsWith('auto-'));
    assert.deepStrictEqual(auto, [], `no auto-<stamp> shelf is left behind (got ${auto.join(', ') || 'none'})`);
  });
});

test('F-017 a fresh mission with a drafted GOAL.md is still shelved on resume', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);
    put(path.join(root, '.maestro', 'project', 'GOAL.md'), '# Goal\n\n## Request\n\nA drafted goal.\n');

    const resume = ok(root, env, ['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job']);
    assert.match(resume.stdout, /the current mission became auto-/, 'a fresh mission with a drafted goal is shelved, not discarded');
    const auto = shelvesOf(root).filter((name) => name.startsWith('auto-'));
    assert.strictEqual(auto.length, 1, `the drafted mission is kept in one auto shelf (got ${auto.join(', ') || 'none'})`);
    assert.ok(
      fs.existsSync(path.join(root, '.maestro', 'shelves', auto[0], 'mission', 'project', 'GOAL.md')),
      'the drafted goal is kept in the auto shelf',
    );
  });
});

/* ==========================================================================
   F-002 — real phase and task statuses in the web client (DOM)
   ========================================================================== */

function phase(id, status, title) {
  return {
    id,
    title: title || `Phase ${id}`,
    status,
    file: `.maestro/project/phases/PHASE-${id}.md`,
    objective: 'Fixture phase.',
    scope: [],
    outOfScope: [],
    verification: [],
    acceptanceTests: [],
    ownedFiles: [],
    atomicTasks: [],
    evidence: [],
  };
}

function task(id, phaseId, status) {
  return {
    id,
    phase: phaseId,
    status,
    implementer: 'kimi',
    objective: `Fixture task ${id}`,
    context: 'Fixture task',
    scope: ['src/app.js'],
    constraints: [],
    assumptions: [],
    verification: [],
    expectedOutput: 'code',
    completionCriteria: [],
    outOfScope: [],
  };
}

function fixture(phases, tasks) {
  const snap = cloneSnapshot(baseSnapshot());
  snap.phases = phases;
  snap.tasks = tasks;
  return snap;
}

test('F-002 an accepted phase with an accepted task renders the done class, a 100% meter and the DONE counts', async () => {
  const harness = await bootMonitor(fixture([phase('01', 'accepted', 'Delivery')], [task('t1', '01', 'accepted')]));
  const doc = harness.document;

  const seg = doc.querySelector('.phase-seg[data-phase-id="01"]');
  assert.ok(seg, 'the accepted phase is shown in the phase strip');
  const stateEl = seg.querySelector('.seg-state');
  assert.ok(stateEl, 'the phase segment shows its state');
  assert.ok(stateEl.classList.contains('status-done'), `an accepted phase is classed done (got ${stateEl.className})`);
  assert.match(stateEl.textContent, /ACCEPTED/, 'the accepted phase keeps its own label');
  assert.ok(seg.querySelector('[data-meter="100"]'), 'the accepted phase meter is at 100%');
  const meta = seg.querySelector('.seg-meta').textContent;
  assert.match(meta, /1\/1 done/, `the accepted task counts as done (got ${meta})`);
  assert.match(meta, /0 active/, `no task counts as active (got ${meta})`);

  const donePills = doc.querySelectorAll('.phase-totals .total-pill.done').map((el) => el.textContent.replace(/\s+/g, ' ').trim());
  assert.ok(donePills.includes('PHASES 1 DONE'), `the PHASES DONE count includes the accepted phase (got ${JSON.stringify(donePills)})`);
  assert.ok(donePills.includes('DONE 1'), `the DONE task count includes the accepted task (got ${JSON.stringify(donePills)})`);

  harness.keydown('6', { target: doc.body });
  const badge = doc.querySelector('[data-row-id="t1"] .status-badge');
  assert.ok(badge, 'the accepted task is listed in the Tasks view');
  assert.ok(badge.classList.contains('ts-done'), `the accepted task badge is classed done (got ${badge.className})`);
  assert.match(badge.textContent, /ACCEPTED/, 'the accepted task keeps its own label');
});

test('F-002 an under_review phase with a delegated task counts the task active and shows the review and running classes', async () => {
  const harness = await bootMonitor(fixture([phase('01', 'under_review', 'Review')], [task('t1', '01', 'delegated')]));
  const doc = harness.document;

  const seg = doc.querySelector('.phase-seg[data-phase-id="01"]');
  assert.ok(seg, 'the under_review phase is shown in the phase strip');
  const stateEl = seg.querySelector('.seg-state');
  assert.ok(stateEl, 'the phase segment shows its state');
  assert.ok(stateEl.classList.contains('status-review'), `an under_review phase shows the review class (got ${stateEl.className})`);
  assert.match(stateEl.textContent, /UNDER_REVIEW/, 'the under_review phase keeps its own label');
  const meta = seg.querySelector('.seg-meta').textContent;
  assert.match(meta, /1 active/, `the delegated task counts as active (got ${meta})`);
  assert.match(meta, /0\/1 done/, `the delegated task is not done (got ${meta})`);

  harness.keydown('6', { target: doc.body });
  const badge = doc.querySelector('[data-row-id="t1"] .status-badge');
  assert.ok(badge, 'the delegated task is listed in the Tasks view');
  assert.ok(badge.classList.contains('ts-running'), `a delegated task shows the running class (got ${badge.className})`);
  assert.match(badge.textContent, /DELEGATED/, 'the delegated task keeps its own label');
});

test('F-002 returned and reviewed tasks show the review class and count as active', async () => {
  const harness = await bootMonitor(fixture(
    [phase('01', 'in_progress', 'Build')],
    [task('t1', '01', 'returned'), task('t2', '01', 'reviewed')],
  ));
  const doc = harness.document;

  const meta = doc.querySelector('.phase-seg[data-phase-id="01"] .seg-meta').textContent;
  assert.match(meta, /2 active/, `returned and reviewed tasks count as active (got ${meta})`);

  harness.keydown('6', { target: doc.body });
  for (const [id, label] of [['t1', 'RETURNED'], ['t2', 'REVIEWED']]) {
    const badge = doc.querySelector(`[data-row-id="${id}"] .status-badge`);
    assert.ok(badge, `task ${id} is listed in the Tasks view`);
    assert.ok(badge.classList.contains('ts-review'), `task ${id} shows the review class (got ${badge.className})`);
    assert.match(badge.textContent, new RegExp(label), `task ${id} keeps its own label (got ${badge.textContent})`);
  }
});

test('F-002 unknown phase and task statuses keep their own label and a neutral class', async () => {
  const harness = await bootMonitor(fixture([phase('01', 'mystery', 'Unknown')], [task('t1', '01', 'mystery')]));
  const doc = harness.document;

  const stateEl = doc.querySelector('.phase-seg[data-phase-id="01"] .seg-state');
  assert.ok(stateEl, 'the unknown phase is shown in the phase strip');
  assert.ok(stateEl.classList.contains('status-queued'), `an unknown phase status gets the neutral queued class (got ${stateEl.className})`);
  assert.match(stateEl.textContent, /MYSTERY/, 'an unknown phase status keeps its own label');

  harness.keydown('6', { target: doc.body });
  const badge = doc.querySelector('[data-row-id="t1"] .status-badge');
  assert.ok(badge, 'the unknown task is listed in the Tasks view');
  assert.ok(badge.classList.contains('ts-unknown'), `an unknown task status gets the neutral unknown class (got ${badge.className})`);
  assert.match(badge.textContent, /MYSTERY/, 'an unknown task status keeps its own label');
});

test('F-002 legacy status tokens keep their old buckets', async () => {
  const harness = await bootMonitor(fixture(
    [phase('01', 'completed', 'Done'), phase('02', 'in_progress', 'Building'), phase('03', 'pending', 'Next')],
    [task('t1', '02', 'running')],
  ));
  const doc = harness.document;

  for (const [id, klass] of [['01', 'status-done'], ['02', 'status-active'], ['03', 'status-queued']]) {
    const stateEl = doc.querySelector(`.phase-seg[data-phase-id="${id}"] .seg-state`);
    assert.ok(stateEl, `phase ${id} is shown in the phase strip`);
    assert.ok(stateEl.classList.contains(klass), `phase ${id} keeps the ${klass} bucket (got ${stateEl.className})`);
  }

  harness.keydown('6', { target: doc.body });
  const badge = doc.querySelector('[data-row-id="t1"] .status-badge');
  assert.ok(badge, 'the running task is listed in the Tasks view');
  assert.ok(badge.classList.contains('ts-running'), `the legacy running task keeps the running class (got ${badge.className})`);
});
