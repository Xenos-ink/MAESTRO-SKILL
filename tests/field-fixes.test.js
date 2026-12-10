'use strict';

// Field report (LogicPayroll, 2026-11-29 / 2026-11-30), contract:
//   1. phases.json: a store saved after another maestro command changed the
//      file is refused (CONCURRENT_UPDATE, nothing written), never a silent
//      overwrite. (phase evidence / review verify reload after their long run:
//      tests/review.test.js.)
//   2. A CLI run whose relay reports an engine preflight failure ("...
//      preflight ... not dispatched") with nothing changed is retried once;
//      the first attempt's output is kept as run-<id>-preflight.
//   3. `maestro audit attribute <path>... --run <id> --by owner --note "..."`
//      records a path for a past CLI run (found by its dispatch.json); an
//      unknown run is RUN_NOT_FOUND, a path the main agent wrote is MAIN_WRITE.
//   4. Guard: a $NAME from a literal assignment in the same command line is
//      expanded; a write inside the system temp directory and outside the
//      project is scratch, not product code. Ambiguous or later assignments
//      are not expanded, so those writes stay denied.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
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
const PHASE_TEXT = [
  '# PHASE-01 — Demo phase', '', '## Objective', 'Demo.', '', '## Scope', '- src/util.js', '',
  '## Out of scope', '- everything else', '', '## Owned files', '- src/util.js', '',
  '## Acceptance tests', '- acceptance/phase-01.test.js', '', '## Verification commands',
  '- node acceptance/phase-01.test.js', '', '## Atomic tasks', '- t1: code', '', '## Evidence',
  '- .maestro/evidence/01/', '',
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
}

test('1. a stale phases.json store is refused, never saved over a newer file', () => {
  const root = mkProject();
  withHome((home, env) => {
    ok(root, env, ['init']);
    const phases = require('../lib/core/phases.js');
    const a = phases.load(root);
    const b = phases.load(root);
    a.phases.x = { status: 'pending' };
    phases.save(root, a, 'TEST_EVENT', { n: 1 });
    a.phases.y = { status: 'pending' };
    phases.save(root, a, 'TEST_EVENT', { n: 2 }); // the same command saving twice is fine
    b.phases.z = { status: 'pending' };
    assert.throws(() => phases.save(root, b, 'TEST_EVENT', { n: 3 }), (err) => err.gate === 'CONCURRENT_UPDATE');
    const onDisk = phases.load(root);
    assert.deepStrictEqual(Object.keys(onDisk.phases).sort(), ['x', 'y'], 'the stale save wrote nothing');
  });
});

test('2-3. a preflight failure is retried once; audit attribute records a past run', () => {
  const root = mkProject();
  withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-fixture');
    const dest = path.join(relayRoot, 'skills', 'kimi-delegate', 'scripts', 'relay.mjs');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(FAKE_RELAY_DIR, 'preflight-once.mjs'), dest);
    const env = {
      ...baseEnv,
      MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE,
      MAESTRO_RELAY_ROOT: relayRoot,
      FAKE_RELAY_COUNTER: path.join(home, 'relay-calls.txt'),
    };
    ok(root, env, ['config', 'wizard', '--answer', 'default-cli=kimi']);
    walkToExecuting(root, env);
    const contract = path.join(root, 'c1.json');
    fs.copyFileSync(VALID_CONTRACT, contract);
    ok(root, env, ['task', 'add', '01', 't1', '--contract', contract]);

    const res = runCli(['-d', 'delegate', '--contract', contract, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(res.status, 0, `the retry completes: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /preflight failed before dispatch .*retrying once/);
    assert.strictEqual(fs.readFileSync(env.FAKE_RELAY_COUNTER, 'utf8'), '2');
    const taskDir = path.join(root, '.maestro', 'evidence', '01', 't1');
    assert.ok(fs.readdirSync(taskDir).some((n) => /^run-.*-preflight$/.test(n)), 'the first attempt is kept');
    assert.ok(fs.existsSync(path.join(root, 'src', 'after-retry.js')));
    const dispatch = JSON.parse(fs.readFileSync(path.join(taskDir, 'run', 'dispatch.json'), 'utf8'));

    // A file a past run wrote but never recorded.
    put(path.join(root, 'src', 'orphan.js'), 'x\n');
    const before = runCli(['audit', 'verify'], { cwd: root, env });
    assert.match(before.stdout, /UNATTRIBUTED src\/orphan\.js/);

    const bare = runCli(['audit', 'attribute', 'src/orphan.js', '--run', dispatch.run_id], { cwd: root, env });
    assert.strictEqual(bare.status, 2, 'needs --by owner and --note');
    const unknown = runCli(['audit', 'attribute', 'src/orphan.js', '--run', 'nope', '--by', 'owner', '--note', 'x'], { cwd: root, env });
    assert.strictEqual(unknown.status, 3);
    assert.match(unknown.stderr, /RUN_NOT_FOUND/);

    ok(root, env, ['audit', 'attribute', 'src/orphan.js', '--run', dispatch.run_id, '--by', 'owner', '--note', 'written by the timed-out run']);
    const after = runCli(['audit', 'verify'], { cwd: root, env });
    assert.ok(!/src\/orphan\.js/.test(after.stdout), `attributed: ${after.stdout}`);

    // A path with a main-agent line is never reassigned.
    put(path.join(root, 'src', 'main.js'), 'm\n');
    fs.appendFileSync(
      path.join(root, '.maestro', 'audit', 'changes.jsonl'),
      `${JSON.stringify({ ts: new Date().toISOString(), tool: 'Write', paths: ['src/main.js'], actor: 'main', ok: true, sha256: {} })}\n`,
    );
    const main = runCli(['audit', 'attribute', 'src/main.js', '--run', dispatch.run_id, '--by', 'owner', '--note', 'x'], { cwd: root, env });
    assert.strictEqual(main.status, 3);
    assert.match(main.stderr, /MAIN_WRITE/);
  });
});

test('4. guard: literal shell variables are expanded and temp scratch writes are allowed', () => {
  const guard = require('../hooks/core/guard.js');
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);
    put(path.join(proj, '.maestro', 'session', 'current.json'), JSON.stringify({ delegation: 'cli', hooks: true }));
    let tmp = os.tmpdir().split(path.sep).join('/');
    if (process.platform === 'win32') tmp = tmp.replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`);
    const verdict = (command, agent) =>
      guard.evaluate(
        { hook_event_name: 'PreToolUse', session_id: 's', cwd: proj, tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_id: 'a1' } : {}) },
        proj,
        {},
      );
    const allowed = [
      [`F=src/a.xml; S=${tmp}/scr; mkdir -p $S; grep x f > $S/patchplus.xml; tr -d x < $F > $S/cur.xml`, true],
      [`S=${tmp}/scr; for t in a b; do awk 1 f > $S/$t.part; done`, true],
      [`S=${tmp}/scr; echo x > $S/out.txt`, false],
    ];
    for (const [command, agent] of allowed) {
      const v = verdict(command, agent);
      assert.strictEqual(v.decision, 'allow', `${command}: ${v.code} ${v.reason || ''}`);
    }
    const denied = [
      [`S=src; echo x > $S/a.js`, false],
      [`echo x > $S/a.js; S=${tmp}`, false],
      [`S=${tmp}; S=src; echo x > $S/a.js`, false],
      [`echo x > $S/a.js`, false],
      [`S=src; echo x > $S/a.js`, true],
    ];
    for (const [command, agent] of denied) assert.strictEqual(verdict(command, agent).decision, 'deny', command);
  });
});

test('5. audit attribute without --run records the file as the owner; a later edit shows again', () => {
  const root = mkProject();
  withHome((home, env) => {
    ok(root, env, ['init']);
    put(path.join(root, 'src', 'Numbering.xml'), '<a/>\n');
    assert.match(runCli(['audit', 'verify'], { cwd: root, env }).stdout, /UNATTRIBUTED src\/Numbering\.xml/);
    const res = ok(root, env, ['audit', 'attribute', 'src/Numbering.xml', '--by', 'owner', '--note', 'reviewed by me']);
    assert.match(res.stdout, /attributed to owner/);
    const clean = runCli(['audit', 'verify'], { cwd: root, env });
    assert.ok(!/Numbering/.test(clean.stdout), `attributed: ${clean.stdout}`);
    put(path.join(root, 'src', 'Numbering.xml'), '<a changed="by a later run"/>\n');
    const again = runCli(['audit', 'verify'], { cwd: root, env });
    assert.match(again.stdout, /UNATTRIBUTED src\/Numbering\.xml/, 'only the recorded content is covered');
  });
});
