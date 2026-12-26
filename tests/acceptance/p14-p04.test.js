'use strict';

// PHASE-01 p01t2 — acceptance tests for findings F-007 and F-008 (PHASE-04):
//   F-007  shelf.verify refuses a symlink or junction placed inside a shelf
//          mission/, `maestro mission resume` exits 3 with TAMPER_DETECTED
//          and moves nothing, and a hand-edited shelf file is still refused;
//   F-008  after `maestro init` in a fresh git repo, .maestro/review/ and
//          .maestro/test/ (and .maestro/project/, .maestro/audit/, per D-002)
//          are git-ignored, .maestro/setup/manifest.json stays addable and no
//          .gitignore is written.
//
// Written before the fixes: the F-007 link test and the F-008 test fail on the
// current tree; the F-007 content-tamper test pins the existing refusal.
// Every top-level test name starts with its finding id so a fix task can
// select its own tests with `node --test --test-name-pattern`.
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
const shelf = require('../../lib/core/shelf.js');

const STAMP = '20260101-0000';

/* ==========================================================================
   CLI FIXTURE HELPERS (F-007, F-008)
   ========================================================================== */

function ok(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')}: ${res.stdout}${res.stderr}`);
  return res;
}

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function gitRun(root, args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

// Removes a junction or symlink itself; it never walks through the link.
function removeLink(link) {
  try {
    fs.unlinkSync(link);
  } catch (err) {
    try {
      fs.rmdirSync(link);
    } catch (err2) {
      // already gone
    }
  }
}

/* ==========================================================================
   F-007 — a link inside a shelf mission is refused by verify and by resume
   ========================================================================== */

test('F-007 a junction in the shelf mission fails shelf.verify and mission resume refuses with TAMPER_DETECTED and nothing moved', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);

    const mission = path.join(root, '.maestro', 'shelves', 'A', 'mission');
    assert.strictEqual(shelf.verify(root, 'A').ok, true, 'the clean shelf verifies');

    const target = path.join(root, 'link-target');
    fs.mkdirSync(target);
    const link = path.join(mission, 'linkdir');
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    const movedLink = path.join(root, '.maestro', 'linkdir');
    try {
      const verify = shelf.verify(root, 'A');
      assert.strictEqual(
        verify.ok,
        false,
        `a shelf holding an unrecorded link does not verify (got ${JSON.stringify(verify)})`,
      );
      assert.ok(
        typeof verify.reason === 'string' && verify.reason.length > 0,
        'the verify refusal states a reason',
      );

      const statePath = path.join(root, '.maestro', 'project', 'state.json');
      const stateBefore = fs.readFileSync(statePath, 'utf8');
      const resume = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: root, env });
      assert.strictEqual(resume.status, 3, `mission resume is refused: ${resume.stdout}${resume.stderr}`);
      assert.match(resume.stderr, /TAMPER_DETECTED/, 'the refusal carries TAMPER_DETECTED');
      assert.strictEqual(fs.readFileSync(statePath, 'utf8'), stateBefore, 'the current mission is untouched');
      assert.ok(
        fs.existsSync(path.join(root, '.maestro', 'shelves', 'A', 'manifest.json')),
        'the shelf is still there',
      );
      assert.ok(fs.existsSync(link), 'the link is still inside the shelf mission');
      assert.ok(!fs.existsSync(movedLink), 'the link was not moved into .maestro/');
    } finally {
      removeLink(link);
      removeLink(movedLink);
    }
  });
});

test('F-007 a hand-edited shelf file is still refused with TAMPER_DETECTED and nothing moved', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);

    const shelved = path.join(root, '.maestro', 'shelves', 'A', 'mission', 'project', 'state.json');
    const original = fs.readFileSync(shelved, 'utf8');
    fs.writeFileSync(shelved, `${original}\n`); // one byte more

    const statePath = path.join(root, '.maestro', 'project', 'state.json');
    const before = fs.readFileSync(statePath, 'utf8');
    const resume = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: root, env });
    assert.strictEqual(resume.status, 3, `mission resume is refused: ${resume.stdout}${resume.stderr}`);
    assert.match(resume.stderr, /TAMPER_DETECTED/, 'the refusal carries TAMPER_DETECTED');
    assert.strictEqual(fs.readFileSync(statePath, 'utf8'), before, 'the current mission is untouched');
    assert.ok(
      fs.existsSync(path.join(root, '.maestro', 'shelves', 'A', 'manifest.json')),
      'the shelf is still there',
    );
  });
});

/* ==========================================================================
   F-008 — private skill folders are git-ignored by init; setup stays shared
   ========================================================================== */

test('F-008 review, test, project and audit outputs are git-ignored after init while .maestro/setup/ stays addable', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);

    put(path.join(root, '.maestro', 'review', STAMP, 'INDEX.md'), '# Review findings\n');
    put(path.join(root, '.maestro', 'test', STAMP, 'TEST-PLAN.md'), '# TEST-PLAN\n');
    put(path.join(root, '.maestro', 'setup', 'manifest.json'), '{}\n');
    put(path.join(root, '.maestro', 'audit', 'changes.jsonl'), '');

    const ignored = [
      `.maestro/review/${STAMP}/INDEX.md`,
      `.maestro/test/${STAMP}/TEST-PLAN.md`,
      '.maestro/project/state.json',
      '.maestro/audit/changes.jsonl',
    ];
    for (const rel of ignored) {
      const check = gitRun(root, ['check-ignore', rel]);
      assert.strictEqual(
        check.status,
        0,
        `${rel} is git-ignored (git check-ignore exited ${check.status}: ${check.stderr})`,
      );
    }
    const setup = gitRun(root, ['check-ignore', '.maestro/setup/manifest.json']);
    assert.strictEqual(
      setup.status,
      1,
      `.maestro/setup/manifest.json is not ignored (git check-ignore exited ${setup.status})`,
    );

    const add = gitRun(root, ['add', '-n', '.maestro']);
    assert.strictEqual(add.status, 0, `git add -n .maestro succeeds: ${add.stderr}`);
    assert.ok(
      add.stdout.includes('.maestro/setup/manifest.json'),
      `.maestro/setup/ stays addable (git add -n printed: ${add.stdout})`,
    );
    for (const rel of ignored) {
      assert.ok(
        !add.stdout.includes(rel),
        `${rel} is not staged by git add -n (git add -n printed: ${add.stdout})`,
      );
    }

    const addAll = gitRun(root, ['add', '-n', '.']);
    assert.ok(!addAll.stdout.includes('.maestro/review/'), `git add -n . stages nothing under .maestro/review/ (got ${addAll.stdout})`);
    assert.ok(!addAll.stdout.includes('.maestro/test/'), `git add -n . stages nothing under .maestro/test/ (got ${addAll.stdout})`);
    assert.ok(
      addAll.stdout.includes('.maestro/setup/manifest.json'),
      `git add -n . stages .maestro/setup/manifest.json (got ${addAll.stdout})`,
    );

    assert.ok(!fs.existsSync(path.join(root, '.gitignore')), 'maestro init writes no .gitignore');
  });
});
