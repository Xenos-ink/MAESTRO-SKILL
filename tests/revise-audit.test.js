'use strict';

// Field report (LogicPayroll run 2, 2026-11-27): the agent asked the owner to
// `Rename-Item .maestro .maestro-run2` and `maestro init` again, twice,
// because MAESTRO had no way back from a frozen plan, and the audit could not
// get clean on a D365 project.
//
// Contract:
//   1. `maestro plan revise --by owner --note "<owner words>"` reopens a
//      frozen plan from plan_frozen or executing: it archives PLAN.md, every
//      PHASE-NN.md and the freeze hashes under .maestro/archive/plans/rev-<n>/,
//      moves the state to planning with plan "draft" (no freeze hashes), and
//      sets every phase that is not accepted back to pending. Without
//      --by owner and a non-empty --note it is a usage error (exit 2). From
//      any other state, or while a CLI run is in flight
//      (.maestro/session/active-runs.json not empty), it refuses with exit 3
//      (ILLEGAL_TRANSITION / RUN_IN_FLIGHT). `maestro state transition
//      planning` from executing stays refused: only plan revise does it.
//   2. `maestro phase revise <id> --file <PHASE.md>` replaces a registered,
//      pending phase while the plan is not approved or frozen; afterwards the
//      normal path (questions, approve, freeze, executing, phase start) works.
//   3. Audit: a git-ignored file listed in .maestro/project/audit-ignore (build
//      output such as bin/ or XppMetadata/) is not reported; a tracked file is
//      reported even when audit-ignore lists it (product edits stay visible).
//   4. A CLI run that ends in any status other than completed still records
//      the files it changed (a changes.jsonl line with its actor and
//      ok: false), so `maestro audit verify` does not report them.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');
const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');

const PLAN_TEXT = [
  '# PLAN', '', '## Objective', 'Ship the demo.', '', '## Assumptions', '- Node >= 18.', '',
  '## Non-goals', '- None.', '', '## Architecture', '- One module.', '', '## Phases index',
  '- 01: demo phase (PHASE-01.md)', '', '## Risks', '- None.', '', '## Verification strategy',
  '- node --test', '',
].join('\n');
const phaseText = (verify) =>
  [
    '# PHASE-01 — Demo phase', '', '## Objective', 'Demo.', '', '## Goal criteria', '- SC-01', '', '## Scope', '- src/util.js', '',
    '## Out of scope', '- everything else', '', '## Owned files', '- src/util.js', '',
    '## Acceptance tests', '- acceptance/phase-01.test.js', '', '## Verification commands', `- ${verify}`, '',
    '## Atomic tasks', '- t1: code', '', '## Evidence', '- .maestro/evidence/01/', '',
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

function toApproved(root, env) {
  ok(root, env, ['plan', 'submit']);
  ok(root, env, ['questions', 'check']);
  ok(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk']);
  ok(root, env, ['state', 'transition', 'discussing', '--reason', 'walk']);
}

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
  toApproved(root, env);
  put(path.join(root, 'PHASE-01.md'), phaseText('node acceptance/phase-01.test.js'));
  put(path.join(root, 'acceptance', 'phase-01.test.js'), "'use strict';\n");
  ok(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md']);
  ok(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  ok(root, env, ['plan', 'freeze']);
  ok(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  ok(root, env, ['phase', 'start', '01']);
}

test('1-2. plan revise reopens a frozen plan, archives it, and the normal path works again', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    const frozenPlan = fs.readFileSync(path.join(root, '.maestro', 'project', 'PLAN.md'), 'utf8');

    const manual = runCli(['state', 'transition', 'planning', '--reason', 'x'], { cwd: root, env });
    assert.strictEqual(manual.status, 3, `a manual executing -> planning is refused: ${manual.stdout}${manual.stderr}`);

    const bare = runCli(['plan', 'revise'], { cwd: root, env });
    assert.strictEqual(bare.status, 2, 'plan revise needs --by owner and --note');

    const runs = path.join(root, '.maestro', 'session', 'active-runs.json');
    put(runs, JSON.stringify([{ token_sha256: 'a'.repeat(64), run_id: 'r1', engine: 'kimi', task_id: 't1', phase: '01' }]));
    const busy = runCli(['plan', 'revise', '--by', 'owner', '--note', 'add phase 00'], { cwd: root, env });
    assert.strictEqual(busy.status, 3, busy.stderr);
    assert.match(busy.stderr, /RUN_IN_FLIGHT/);
    fs.writeFileSync(runs, '[]');

    ok(root, env, ['plan', 'revise', '--by', 'owner', '--note', 'add phase 00 to fix the 13 old tests']);
    const st = readState(root);
    assert.strictEqual(st.state, 'planning');
    assert.strictEqual(st.plan, 'draft');
    assert.ok(!st.frozen, 'the freeze hashes are gone');
    const rev = path.join(root, '.maestro', 'archive', 'plans', 'rev-1');
    assert.strictEqual(fs.readFileSync(path.join(rev, 'PLAN.md'), 'utf8'), frozenPlan, 'the frozen PLAN.md is archived');
    assert.ok(fs.existsSync(path.join(rev, 'phases', 'PHASE-01.md')), 'the frozen phase files are archived');
    assert.ok(fs.existsSync(path.join(rev, 'frozen.json')), 'the freeze hashes are archived');
    assert.strictEqual(phaseStatus(root, '01'), 'pending');

    const again = runCli(['plan', 'revise', '--by', 'owner', '--note', 'twice'], { cwd: root, env });
    assert.strictEqual(again.status, 3, 'revise from planning is refused');

    put(path.join(root, 'PHASE-01b.md'), phaseText('node acceptance/phase-01.test.js && node -e "process.exit(0)"'));
    ok(root, env, ['phase', 'revise', '01', '--file', 'PHASE-01b.md']);
    assert.match(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases', 'PHASE-01.md'), 'utf8'), /process\.exit\(0\)/);

    toApproved(root, env);
    ok(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'revised plan approved']);
    ok(root, env, ['plan', 'freeze']);
    ok(root, env, ['state', 'transition', 'executing', '--reason', 'resume']);
    ok(root, env, ['phase', 'start', '01']);
    assert.strictEqual(phaseStatus(root, '01'), 'in_progress');
  });
});

test('3. audit-ignore hides git-ignored build output but never a tracked file', () => {
  withHome((home, env) => {
    const root = mkProject();
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    put(path.join(root, '.gitignore'), 'bin/\nXppMetadata/\n');
    put(path.join(root, 'src', 'tracked.js'), 'a\n');
    git('add', '.');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
    ok(root, env, ['init']);
    put(path.join(root, '.maestro', 'project', 'audit-ignore'), 'node_modules/\nbin/\nXppMetadata/\nsrc/tracked.js\n');
    const { gitChangedPaths } = require('../lib/core/audit.js');
    const baseline = { head: git('rev-parse', 'HEAD').stdout.trim(), ts: new Date(Date.now() - 60000).toISOString() };
    put(path.join(root, 'bin', 'out.dll'), 'x');
    put(path.join(root, 'XppMetadata', 'a.xml'), 'x');
    put(path.join(root, 'build', 'other.log'), 'x');
    put(path.join(root, 'src', 'tracked.js'), 'b\n');
    const changed = gitChangedPaths(root, baseline);
    assert.ok(!changed.includes('bin/out.dll'), `bin/ is ignored: ${changed}`);
    assert.ok(!changed.includes('XppMetadata/a.xml'), `XppMetadata/ is ignored: ${changed}`);
    assert.ok(changed.includes('src/tracked.js'), `a tracked edit stays visible: ${changed}`);
    assert.ok(changed.includes('build/other.log'), `an untracked file not in audit-ignore stays visible: ${changed}`);
  });
});

test('4. a timed-out CLI run still records the files it changed', () => {
  const root = mkProject();
  withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-fixture');
    const dest = path.join(relayRoot, 'skills', 'kimi-delegate', 'scripts', 'relay.mjs');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(FAKE_RELAY_DIR, 'timeout-write.mjs'), dest);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    ok(root, env, ['config', 'wizard', '--answer', 'default-cli=kimi']);
    walkToExecuting(root, env);
    const contract = path.join(root, 'c1.json');
    fs.copyFileSync(VALID_CONTRACT, contract);
    ok(root, env, ['task', 'add', '01', 't1', '--contract', contract]);
    const res = runCli(['-d', 'delegate', '--contract', contract, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(res.status, 1, `a timed-out run exits 1: ${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /timeout/);
    const lines = fs.readFileSync(path.join(root, '.maestro', 'audit', 'changes.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const rec = lines.find((l) => Array.isArray(l.paths) && l.paths.includes('src/partial.js'));
    assert.ok(rec, `changes.jsonl records src/partial.js: ${JSON.stringify(lines)}`);
    assert.match(rec.actor, /^cli:kimi:/);
    assert.strictEqual(rec.ok, false);
    const audit = runCli(['audit', 'verify'], { cwd: root, env });
    assert.ok(!/UNATTRIBUTED src\/partial\.js/.test(audit.stdout + audit.stderr), `audit verify: ${audit.stdout}${audit.stderr}`);
  });
});
