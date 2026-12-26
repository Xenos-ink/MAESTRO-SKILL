'use strict';

// P2 acceptance tests — root resolution, init refusals and .git/info/exclude.
// Written test-first: the implementation (lib/core/*, lib/commands/*) does not
// exist yet, so these fail only because of the missing implementation.
//
// Fixed contract under test (master mission §6.2, §6.4):
//   Project root: the nearest ancestor directory that has `.maestro/`, else
//   the git toplevel, else the cwd. Commands run from any directory inside
//   the project act on that root's `.maestro/`.
//   `maestro init` is refused with exit 2 (usage error, reason on stderr) in
//   the user's home directory — simulated here by pointing HOME, USERPROFILE
//   and MAESTRO_HOME at the cwd. Nothing is created on refusal.
//   In a git repo, init records every private `.maestro` folder as
//   `.maestro/<dir>/` — `.maestro/{evidence,session,archive,host,shelves,
//   review,test,project,audit}/` (D-002) — in `.git/info/exclude`, never
//   `.gitignore`, leaving `.maestro/setup/` addable, and running init twice
//   leaves each line present exactly once.
//   Layout: state file .maestro/project/state.json {state, plan,
//   history_head, previous_state?}; history .maestro/project/history.jsonl;
//   the initialized→goal_defined gate needs a non-empty
//   .maestro/project/GOAL.md (§6.4 puts GOAL.md under .maestro/project/).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const { initialize } = require('../lib/commands/init.js');

const statePath = (proj) => path.join(proj, '.maestro', 'project', 'state.json');
const goalPath = (proj) => path.join(proj, '.maestro', 'project', 'GOAL.md');

function readState(proj) {
  return JSON.parse(fs.readFileSync(statePath(proj), 'utf8'));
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

test('root = nearest .maestro ancestor', () => {
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    writeGoal(proj);

    // From a nested directory with no .maestro of its own, commands act on
    // the nearest ancestor that has one — the project root.
    const deep = path.join(proj, 'docs', 'notes', 'more');
    fs.mkdirSync(deep, { recursive: true });
    const res = runCli(['state', 'transition', 'goal_defined', '--reason', 'from a nested dir'], {
      cwd: deep,
      env,
    });
    assert.strictEqual(res.status, 0, `transition from the nested dir failed: ${res.stderr}`);
    assert.strictEqual(readState(proj).state, 'goal_defined');
    assert.strictEqual(runCli(['status'], { cwd: deep, env }).status, 0);

    // A nested directory of an initialized project is not a new project:
    // init reports the existing project and creates no second .maestro/
    // (deviation 1).
    const sub = path.join(proj, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const nested = runCli(['init'], { cwd: sub, env });
    assert.strictEqual(nested.status, 0, `init in the nested dir failed: ${nested.stderr}`);
    const nestedOut = `${nested.stdout}${nested.stderr}`;
    assert.ok(
      !fs.existsSync(path.join(sub, '.maestro')),
      `init in the nested dir creates no second .maestro (it printed: ${nestedOut})`,
    );
    assert.ok(
      nestedOut.includes(proj),
      `init in the nested dir reports the existing project ${proj} (it printed: ${nestedOut})`,
    );

    // A nested directory with its own .maestro is its own root: it wins over
    // the outer project. init can no longer create one there, so the nested
    // .maestro is built through the core's initialize.
    initialize(sub);
    writeGoal(sub);
    const res2 = runCli(['state', 'transition', 'suspended', '--reason', 'subproject pauses'], {
      cwd: sub,
      env,
    });
    assert.strictEqual(res2.status, 0, `transition in the sub project failed: ${res2.stderr}`);
    assert.strictEqual(readState(sub).state, 'suspended');
    assert.strictEqual(readState(proj).state, 'goal_defined', 'the outer project is untouched');
  });
});

test('init in MAESTRO_HOME-as-home refused exit 2', () => {
  withHome((home, env) => {
    const fakeHome = mkProject(); // a temp dir standing in for the user's home
    const res = runCli(['init'], {
      cwd: fakeHome,
      env: { ...env, HOME: fakeHome, USERPROFILE: fakeHome, MAESTRO_HOME: fakeHome },
    });

    assert.strictEqual(
      res.status,
      2,
      `init in the home dir must exit 2, got ${res.status}: ${res.stderr}`,
    );
    assert.ok(res.stderr.trim().length > 0, 'the refusal prints a reason on stderr');
    assert.match(
      res.stderr,
      /home/i,
      `the refusal must name the home directory as the reason, got: ${res.stderr}`,
    );
    assert.doesNotMatch(
      res.stderr,
      /unknown command/i,
      `must not be the unknown-command usage error, got: ${res.stderr}`,
    );
    assert.ok(
      !fs.existsSync(path.join(fakeHome, '.maestro')),
      'init must not create .maestro in the home directory',
    );
  });
});

test('.git/info/exclude gets the lines once', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const excludePath = path.join(proj, '.git', 'info', 'exclude');
    const excludeLines = () =>
      fs
        .readFileSync(excludePath, 'utf8')
        .split('\n')
        .map((line) => line.trim());

    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0, 'running init twice still succeeds');

    const lines = excludeLines();
    for (const dir of ['evidence', 'session', 'archive', 'host', 'shelves', 'review', 'test', 'project', 'audit']) {
      const needle = `.maestro/${dir}/`;
      const hits = lines.filter((line) => line.includes(needle));
      assert.strictEqual(hits.length, 1, `${needle} listed exactly once, got ${JSON.stringify(hits)}`);
    }
    assert.ok(!fs.existsSync(path.join(proj, '.gitignore')), 'maestro never writes .gitignore');
  });
});

test('init git-excludes review, test, project and audit while .maestro/setup/ stays addable', () => {
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);

    const put = (rel, text) => {
      const file = path.join(proj, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    put('.maestro/review/20260101-0000/INDEX.md', '# Review findings\n');
    put('.maestro/test/20260101-0000/TEST-PLAN.md', '# TEST-PLAN\n');
    put('.maestro/setup/manifest.json', '{}\n');
    put('.maestro/audit/changes.jsonl', '');

    const ignored = [
      '.maestro/review/20260101-0000/INDEX.md',
      '.maestro/test/20260101-0000/TEST-PLAN.md',
      '.maestro/project/state.json',
      '.maestro/audit/changes.jsonl',
    ];
    for (const rel of ignored) {
      const res = spawnSync('git', ['check-ignore', rel], { cwd: proj, encoding: 'utf8' });
      assert.strictEqual(
        res.status,
        0,
        `${rel} is git-ignored (git check-ignore exited ${res.status}: ${res.stderr})`,
      );
    }
    const setup = spawnSync('git', ['check-ignore', '.maestro/setup/manifest.json'], { cwd: proj, encoding: 'utf8' });
    assert.strictEqual(
      setup.status,
      1,
      `.maestro/setup/manifest.json is not ignored (git check-ignore exited ${setup.status})`,
    );
  });
});
