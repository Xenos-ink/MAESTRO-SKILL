'use strict';

// P29 — `maestro mission shelve|resume|list` (tests/mission-shelf.test.js).
// Contract:
//   1. shelve and resume are the owner's act: inside an agent session they
//      refuse OWNER_TERMINAL_REQUIRED (exit 3) and nothing changes.
//      `mission list` is allowed anywhere.
//   2. shelve puts the whole .maestro/ aside (.maestro/shelves/<name>/) with
//      a manifest, keeps the owner's audit-ignore and starts a fresh mission
//      (the initial state); the guard denies any write under
//      .maestro/shelves/.
//   3. resume brings a shelved mission back exactly as it was (state, phases,
//      history) and discards a fresh mission nobody touched.
//   4. What the outgoing mission attributed is carried over into the restored
//      mission, so `maestro audit verify` stays clean.
//   5. A hand-edited shelf is refused (TAMPER_DETECTED) and nothing changes.
//   6. RUN_IN_FLIGHT, SHELF_EXISTS and SHELF_NOT_FOUND refuse with exit 3; a
//      bad shelf name is a usage error (exit 2).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const shelf = require('../lib/core/shelf.js');

const PLAN_TEXT = [
  '# PLAN', '', '## Objective', 'Ship the demo.', '', '## Assumptions', '- Node >= 18.', '',
  '## Non-goals', '- None.', '', '## Architecture', '- One module.', '', '## Phases index',
  '- 01: demo phase (PHASE-01.md)', '', '## Risks', '- None.', '', '## Verification strategy',
  '- node --test', '',
].join('\n');
const PHASE_TEXT = [
  '# PHASE-01 — Demo phase', '', '## Objective', 'Demo.', '', '## Scope', '- src/util.js', '',
  '## Out of scope', '- everything else', '', '## Owned files', '- src/util.js', '',
  '## Acceptance tests', '- acceptance/phase-01.test.js', '', '## Verification commands',
  '- node acceptance/phase-01.test.js', '', '## Atomic tasks', '- t1: code', '',
  '## Evidence', '- .maestro/evidence/01/', '',
].join('\n');

function ok(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')}: ${res.stdout}${res.stderr}`);
  return res;
}
function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const readState = (root) => JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'));
const phaseStatus = (root, id) =>
  JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases.json'), 'utf8')).phases[id].status;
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

// The project walks to executing with phase 01 in_progress. `maestro init` is
// idempotent, so the same walk works on the fresh mission a shelve leaves.
function walkToExecuting(root, env) {
  const project = path.join(root, '.maestro', 'project');
  ok(root, env, ['init']);
  put(path.join(project, 'GOAL.md'), [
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
  for (const to of ['goal_defined', 'analyzing', 'planning']) ok(root, env, ['state', 'transition', to, '--reason', 'walk']);
  put(path.join(project, 'PLAN.md'), PLAN_TEXT);
  put(path.join(project, 'QUESTIONS.md'), '# QUESTIONS\n\nNo open questions.\n');
  ok(root, env, ['plan', 'submit']);
  ok(root, env, ['questions', 'check']);
  ok(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk']);
  ok(root, env, ['state', 'transition', 'discussing', '--reason', 'walk']);
  put(path.join(root, 'PHASE-01.md'), PHASE_TEXT);
  put(path.join(root, 'acceptance', 'phase-01.test.js'), "'use strict';\n");
  ok(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md']);
  ok(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  ok(root, env, ['plan', 'freeze']);
  ok(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  ok(root, env, ['phase', 'start', '01']);
  // The phase draft and the acceptance test are product files: the owner
  // attributes them, so the mission's audit is clean.
  ok(root, env, ['audit', 'attribute', 'PHASE-01.md', '--by', 'owner', '--note', 'the phase draft']);
  ok(root, env, ['audit', 'attribute', 'acceptance/phase-01.test.js', '--by', 'owner', '--note', 'the test of phase 01']);
}

test('1. shelve and resume refuse inside an agent session; mission list is allowed', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    const session = { ...env, CLAUDECODE: '1' };
    const before = fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8');

    const shelve = runCli(['mission', 'shelve', 'A', '--by', 'owner', '--note', 'other work'], { cwd: root, env: session });
    assert.strictEqual(shelve.status, 3, `an agent session is refused: ${shelve.stdout}${shelve.stderr}`);
    assert.match(shelve.stderr, /OWNER_TERMINAL_REQUIRED/);
    assert.strictEqual(
      fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'),
      before,
      'nothing changed',
    );
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'shelves')), 'no shelf was created');

    const resume = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'other work'], { cwd: root, env: session });
    assert.strictEqual(resume.status, 3, `${resume.stdout}${resume.stderr}`);
    assert.match(resume.stderr, /OWNER_TERMINAL_REQUIRED/);

    const list = runCli(['mission', 'list'], { cwd: root, env: session });
    assert.strictEqual(list.status, 0, `${list.stdout}${list.stderr}`);
    assert.match(list.stdout, /no shelved missions/);
  });
});

test('2. shelve puts the whole mission aside and starts a fresh one', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    put(path.join(root, 'src', 'a.js'), 'export const a = 1;\n');
    ok(root, env, ['audit', 'attribute', 'src/a.js', '--by', 'owner', '--note', 'my own change']);
    put(path.join(root, '.maestro', 'project', 'audit-ignore'), 'node_modules/\nbin/\n');

    const res = ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);
    assert.match(res.stdout, /shelved A \(state executing\)/);
    assert.match(res.stdout, /fresh mission initialized/);

    const status = ok(root, env, ['status']);
    assert.match(status.stdout, /state: initialized/);
    assert.match(status.stdout, /shelved: 1 \(maestro mission list\)/);

    // The owner's audit-ignore comes back; everything else is new.
    assert.ok(fs.existsSync(path.join(root, '.maestro', 'project', 'audit-ignore')), 'audit-ignore is kept');
    assert.strictEqual(
      fs.readFileSync(path.join(root, '.maestro', 'project', 'audit-ignore'), 'utf8'),
      'node_modules/\nbin/\n',
    );
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'project', 'PLAN.md')), 'the plan is not in the fresh mission');
    const session = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'session', 'current.json'), 'utf8'));
    assert.strictEqual(session.delegation, 'native', 'the fresh session record starts as native');

    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'shelves', 'A', 'manifest.json'), 'utf8'));
    assert.strictEqual(manifest.schema, 'maestro-shelf.v1');
    assert.strictEqual(manifest.name, 'A');
    assert.strictEqual(manifest.state, 'executing');
    assert.strictEqual(manifest.note, 'switching to another job');
    assert.strictEqual(manifest.goal_first_line, '# Goal', 'the first line of GOAL.md');
    assert.ok(manifest.files['project/state.json'], 'the manifest records every file of the mission');
    assert.ok(manifest.files['project/history.jsonl']);
    assert.ok(fs.existsSync(path.join(root, '.maestro', 'shelves', 'A', 'mission', 'project', 'PLAN.md')), 'the plan is in the shelf');

    const list = ok(root, env, ['mission', 'list']);
    assert.match(list.stdout, /^A \| executing \| .* \| # Goal \| switching to another job$/m);

    // The guard denies any write under .maestro/shelves/.
    const guard = require('../hooks/core/guard.js');
    const verdict = guard.evaluate(
      {
        hook_event_name: 'PreToolUse',
        session_id: 's',
        cwd: root,
        tool_name: 'Write',
        tool_input: { file_path: path.join(root, '.maestro', 'shelves', 'A', 'manifest.json'), content: 'x' },
      },
      root,
      {},
    );
    assert.strictEqual(verdict.decision, 'deny', 'a write under .maestro/shelves/ is denied');
    assert.strictEqual(verdict.code, 'CLI_ONLY_FILE');
  });
});

test('3. resume brings the mission back and discards a fresh one nobody touched', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    put(path.join(root, 'src', 'a.js'), 'export const a = 1;\n');
    ok(root, env, ['audit', 'attribute', 'src/a.js', '--by', 'owner', '--note', 'my own change']);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);

    // Work in the fresh mission: a product file nobody attributed.
    put(path.join(root, 'src', 'other.js'), 'export const other = 1;\n');

    const res = ok(root, env, ['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job']);
    assert.match(res.stdout, /resumed A \(state executing/);
    assert.match(res.stdout, /the fresh mission was discarded/);

    const status = ok(root, env, ['status']);
    assert.match(status.stdout, /state: executing/);
    assert.strictEqual(phaseStatus(root, '01'), 'in_progress');
    assert.ok(fs.existsSync(path.join(root, '.maestro', 'project', 'PLAN.md')), 'the plan is back');
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'shelves', 'A')), 'the shelf is gone');

    const history = fs.readFileSync(path.join(root, '.maestro', 'project', 'history.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const resumed = history.filter((line) => line.type === 'MISSION_RESUMED');
    assert.strictEqual(resumed.length, 1, 'the restored history holds one MISSION_RESUMED event');
    assert.strictEqual(resumed[0].actor, 'owner');
    assert.strictEqual(resumed[0].data.name, 'A');
    assert.strictEqual(resumed[0].data.note, 'back to the first job');
    assert.strictEqual(resumed[0].data.shelved_as, null, 'the discarded mission was not shelved');
  });
});

test('4. the attribution of the outgoing mission is carried over', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    put(path.join(root, 'src', 'a.js'), 'export const a = 1;\n');
    ok(root, env, ['audit', 'attribute', 'src/a.js', '--by', 'owner', '--note', 'my own change']);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);

    // The second mission: another phase, another attributed file.
    walkToExecuting(root, env);
    put(path.join(root, 'src', 'b.js'), 'export const b = 2;\n');
    ok(root, env, ['audit', 'attribute', 'src/b.js', '--by', 'owner', '--note', 'my own change']);
    // The second mission attributes its own file; the files of the first
    // mission are untracked in git and belong to the first mission.
    const second = runCli(['audit', 'verify'], { cwd: root, env });
    assert.ok(!/src\/b\.js/.test(second.stdout), `src/b.js is attributed in the second mission: ${second.stdout}`);

    const res = ok(root, env, ['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job', '--shelve-as', 'B']);
    assert.match(res.stdout, /resumed A \(state executing/);
    assert.match(res.stdout, /the current mission became B/);
    assert.match(res.stdout, /1 path\(s\) carried over/);

    assert.strictEqual(readState(root).state, 'executing');
    assert.strictEqual(phaseStatus(root, '01'), 'in_progress');
    const verify = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(verify.status, 0, `the restored mission is clean: ${verify.stdout}${verify.stderr}`);
    assert.ok(!/src\/b\.js/.test(verify.stdout), `src/b.js is carried over: ${verify.stdout}`);

    const list = ok(root, env, ['mission', 'list']);
    assert.match(list.stdout, /^B \| executing \|/m);

    // And back again: the second mission keeps its own state.
    const back = ok(root, env, ['mission', 'resume', 'B', '--by', 'owner', '--note', 'back to the second job', '--shelve-as', 'A']);
    assert.match(back.stdout, /resumed B \(state executing/);
    assert.match(back.stdout, /the current mission became A/);
    assert.strictEqual(readState(root).state, 'executing');
    assert.strictEqual(phaseStatus(root, '01'), 'in_progress');
    const list2 = ok(root, env, ['mission', 'list']);
    assert.match(list2.stdout, /^A \| executing \|/m);
    assert.ok(!/^B \|/m.test(list2.stdout), 'the shelf B is gone');
  });
});

test('5. a hand-edited shelf is refused and nothing changes', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job']);
    const shelved = path.join(root, '.maestro', 'shelves', 'A', 'mission', 'project', 'state.json');
    const original = fs.readFileSync(shelved, 'utf8');
    fs.writeFileSync(shelved, `${original}\n`); // one byte more

    const before = fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8');
    const res = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: root, env });
    assert.strictEqual(res.status, 3, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /TAMPER_DETECTED/);
    assert.strictEqual(
      fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'),
      before,
      'the current mission is untouched',
    );
    assert.ok(fs.existsSync(path.join(root, '.maestro', 'shelves', 'A')), 'the shelf is still there');

    // An extra file in the shelf is refused as well.
    fs.writeFileSync(shelved, original);
    put(path.join(root, '.maestro', 'shelves', 'A', 'mission', 'project', 'extra.json'), '{}\n');
    const extra = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: root, env });
    assert.strictEqual(extra.status, 3, `${extra.stdout}${extra.stderr}`);
    assert.match(extra.stderr, /TAMPER_DETECTED/);
  });
});

test('6. RUN_IN_FLIGHT, SHELF_EXISTS, SHELF_NOT_FOUND and a bad name', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);

    const runs = path.join(root, '.maestro', 'session', 'active-runs.json');
    put(runs, JSON.stringify([{ token_sha256: 'a'.repeat(64), run_id: 'r1', engine: 'kimi', task_id: 't1', phase: '01' }]));
    const busy = runCli(['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching'], { cwd: root, env });
    assert.strictEqual(busy.status, 3, `${busy.stdout}${busy.stderr}`);
    assert.match(busy.stderr, /RUN_IN_FLIGHT/);
    fs.writeFileSync(runs, '[]');

    const bad = runCli(['mission', 'shelve', 'not a name', '--by', 'owner', '--note', 'switching'], { cwd: root, env });
    assert.strictEqual(bad.status, 2, `a bad name is a usage error: ${bad.stdout}${bad.stderr}`);

    const missing = runCli(['mission', 'resume', 'nope', '--by', 'owner', '--note', 'switching'], { cwd: root, env });
    assert.strictEqual(missing.status, 3, `${missing.stdout}${missing.stderr}`);
    assert.match(missing.stderr, /SHELF_NOT_FOUND/);

    ok(root, env, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching']);
    const again = runCli(['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching'], { cwd: root, env });
    assert.strictEqual(again.status, 3, `${again.stdout}${again.stderr}`);
    assert.match(again.stderr, /SHELF_EXISTS/);

    const bare = runCli(['mission'], { cwd: root, env });
    assert.strictEqual(bare.status, 2, `${bare.stdout}${bare.stderr}`);
    const unknown = runCli(['mission', 'shelve2', 'A'], { cwd: root, env });
    assert.strictEqual(unknown.status, 2, `${unknown.stdout}${unknown.stderr}`);
  });
});

test('7. a symlink or junction inside the shelf mission is refused by verify, resume and moveIn', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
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
      assert.strictEqual(verify.ok, false, `a shelf holding a link does not verify: ${JSON.stringify(verify)}`);
      assert.match(verify.reason, /symlink, junction or special file/, 'the reason names the link');

      const before = fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8');
      const res = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: root, env });
      assert.strictEqual(res.status, 3, `${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /TAMPER_DETECTED/);
      assert.strictEqual(
        fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'),
        before,
        'the current mission is untouched',
      );
      assert.ok(fs.existsSync(link), 'the link stays in the shelf mission');
      assert.ok(!fs.existsSync(movedLink), 'the link was not moved into .maestro/');

      // moveIn refuses the shelf before any rename.
      let direct = null;
      try {
        shelf.moveIn(root, 'A');
      } catch (err) {
        direct = err;
      }
      assert.ok(direct, 'moveIn refuses a shelf holding a link');
      assert.strictEqual(direct.rollback, 'complete', 'nothing was moved');
      assert.match(direct.message, /symlink, junction or special file/, `moveIn names the link: ${direct.message}`);
      assert.ok(fs.existsSync(link), 'moveIn leaves the link in the shelf mission');
      assert.ok(!fs.existsSync(movedLink), 'moveIn did not move the link into .maestro/');
    } finally {
      removeLink(link);
      removeLink(movedLink);
    }
  });
});

test('review: the guard denies any shell command naming MAESTRO_OWNER_TERMINAL, and shelves/ is git-excluded', () => {
  const guard = require('../hooks/core/guard.js');
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    const commands = [
      'MAESTRO_OWNER_TERMINAL=1 maestro mission shelve a --by owner --note x',
      'export MAESTRO_OWNER_TERMINAL=1; maestro update',
      '$env:MAESTRO_OWNER_TERMINAL = "1"; maestro uninstall',
      'set MAESTRO_OWNER_TERMINAL=1 && maestro mission resume a --by owner --note x',
    ];
    for (const command of commands) {
      for (const agent of [false, true]) {
        const v = guard.evaluate(
          { hook_event_name: 'PreToolUse', session_id: 's', cwd: proj, tool_name: agent ? 'Bash' : 'PowerShell', tool_input: { command }, ...(agent ? { agent_id: 'a1' } : {}) },
          proj,
          {},
        );
        assert.strictEqual(v.decision, 'deny', command);
        assert.strictEqual(v.code, 'OWNER_ESCAPE', command);
      }
    }
    const exclude = path.join(proj, '.git', 'info', 'exclude');
    if (fs.existsSync(path.join(proj, '.git'))) {
      assert.match(fs.readFileSync(exclude, 'utf8'), /^\.maestro\/shelves\/$/m);
    }
  });
});
