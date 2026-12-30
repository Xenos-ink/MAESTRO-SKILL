'use strict';

// Phase 13 (final-audit fixes) — the regression tests for the two findings
// that changed behaviour:
//
//   F-04: on a host whose session markers are not verified (codex, zcode,
//         antigravity, unknown) the guard refuses the agent's own `maestro -d`
//         and `maestro delegation native` itself, because the CLI would not
//         refuse them there. Under ADR-009 (terminal-only -d), when the owner
//         has already enabled CLI delegation from their terminal, a redundant
//         `-d` writes nothing and stays allowed while `delegation native` is
//         still denied OWNER_ESCAPE.
//   F-05: `maestro testplan check` must refuse a scenario whose last field is
//         empty: a trailing `---`, a heading or another field is not a value.
//   N2:   the same rule must not refuse a legitimate value: a paragraph after
//         a blank line is the value of the field above it, and a `#` comment
//         or a `---` line inside a fenced code block belongs to the value.
//
// Channels: a temp project with a temp MAESTRO_HOME (tests/helpers.js); the
// owner terminal setting is enabled via lib/commands/session.js.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const guard = require('../hooks/core/guard.js');
const session = require('../lib/commands/session.js');

const CONVERSATION = 'conv-f04';

// A temp project with `maestro init` run.
function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => {
    const res = runCli(['init'], { cwd: root, env });
    assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
    return fn(root, env);
  });
}

const guardCall = (root, command, sessionId = CONVERSATION) => ({
  hook_event_name: 'PreToolUse',
  session_id: sessionId,
  cwd: root,
  tool_name: 'Bash',
  tool_input: { command },
});

const DELEGATE = 'maestro -d delegate --contract .maestro/notes/c.json --tier heavy';

for (const host of ['codex', 'zcode', 'antigravity', 'unknown-host']) {
  test(`F-04: on ${host} a redundant -d under the owner setting is allowed and delegation native stays denied`, () => {
    inProject((root) => {
      session.enableOwner(root);
      const redundant = guard.evaluate(guardCall(root, DELEGATE), root, {}, { host });
      assert.strictEqual(redundant.decision, 'allow', 'redundant -d writes nothing while owner setting is on');

      const disable = guard.evaluate(guardCall(root, 'maestro delegation native'), root, {}, { host });
      assert.strictEqual(disable.decision, 'deny', 'the agent still may not turn -d off');
      assert.strictEqual(disable.code, 'OWNER_ESCAPE', `the refusal must name OWNER_ESCAPE, got ${disable.code}`);
      assert.match(disable.reason, /ask the owner/, `the owner is the one who runs it: ${disable.reason}`);
    });
  });
}

test('F-04: without the owner setting the refusal still asks the owner', () => {
  inProject((root) => {
    const v = guard.evaluate(guardCall(root, DELEGATE), root, {}, { host: 'codex' });
    assert.strictEqual(v.decision, 'deny');
    assert.strictEqual(v.code, 'OWNER_ESCAPE');
    assert.match(v.reason, /ask the owner/, `the owner is the one who runs it: ${v.reason}`);
  });
});

test('F-04: the command without -d is allowed, and the owner setting applies across sessions', () => {
  inProject((root) => {
    session.enableOwner(root);
    const allowed = guard.evaluate(
      guardCall(root, 'maestro delegate --contract .maestro/notes/c.json --tier heavy'),
      root,
      {},
      { host: 'codex' },
    );
    assert.strictEqual(allowed.decision, 'allow', `the guard must allow it (${allowed.code || ''})`);

    // ADR-009: the owner terminal setting applies across every session, so a
    // redundant -d in another session writes nothing and stays allowed too.
    const other = guard.evaluate(guardCall(root, DELEGATE, 'conv-other'), root, {}, { host: 'codex' });
    assert.strictEqual(other.decision, 'allow', `owner setting covers other sessions (${other.code || ''})`);
  });
});

// The plan of one scenario whose last field (`Status`) has no value.
function planWithTail(tail) {
  return [
    '## S-001 A scenario',
    '',
    '**ID:** S-001',
    '**Category:** Automated',
    '**Path / entry point:** `src/auth.js:12` login()',
    '**Preconditions:** user alice exists',
    '**Test data:** alice / correct-horse',
    '**Steps:**',
    '1. Call login("alice", "correct-horse").',
    '**Expected result:** Returns { ok: true }.',
    '**Evidence:** `node --test tests/auth.test.js`',
    '**Status:**',
    ...tail,
    '',
  ].join('\n');
}

const TAILS = {
  'a horizontal rule': ['---', '', '### Notes', '', 'The status was forgotten.'],
  'a heading': ['### Notes', '', 'The status was forgotten.'],
  'another field': ['**Notes:** the status was forgotten.'],
};

for (const [label, tail] of Object.entries(TAILS)) {
  test(`F-05: testplan check refuses an empty last field followed by ${label}`, () => {
    const cwd = mkProject();
    const file = path.join(cwd, 'TEST-PLAN.md');
    fs.writeFileSync(file, planWithTail(tail));
    const res = withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
    assert.strictEqual(res.status, 3, `exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
    assert.match(res.stderr, /TESTPLAN_INVALID/, `the refusal names TESTPLAN_INVALID: ${res.stderr}`);
    assert.match(res.stderr, /Status/, `the refusal names the empty field: ${res.stderr}`);
    assert.match(res.stderr, /S-001/, `the refusal names the scenario: ${res.stderr}`);
  });
}

test('F-05: a filled last field with the same tail is accepted', () => {
  const cwd = mkProject();
  const file = path.join(cwd, 'TEST-PLAN.md');
  fs.writeFileSync(file, planWithTail(['pending', '', '---', '', '### Notes', '', 'A note.']));
  const res = withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

// A continuation line under the label is the field's value: the rule stops the
// value at a rule or a heading, not at the first line of a multi-line value.
test('F-05: a value that continues on the next line is still a value', () => {
  const cwd = mkProject();
  const file = path.join(cwd, 'TEST-PLAN.md');
  fs.writeFileSync(file, planWithTail(['pending', 'for the next run']));
  const res = withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

// ---------------------------------------------------------------------------
// N2: the parser must not refuse a legitimate paragraph value.
//
// A value may be written as a paragraph (the label line, a blank line, then
// the value) and a `#` comment or a `---` line inside a fenced code block
// belongs to the value. An empty field is still refused when a horizontal
// rule, a heading or another field follows it.
// ---------------------------------------------------------------------------

const testplan = require('../lib/core/testplan.js');

// A scenario whose `Expected result` is a paragraph: the label line, a blank
// line, then the value.
function planWithParagraph() {
  return [
    '## S-001 A scenario',
    '',
    '**ID:** S-001',
    '**Category:** Automated',
    '**Path / entry point:** `src/auth.js:12` login()',
    '**Preconditions:** user alice exists',
    '**Test data:** alice / correct-horse',
    '**Steps:**',
    '1. Call login("alice", "correct-horse").',
    '**Expected result:**',
    '',
    'Returns { ok: true } and sets the cookie sid.',
    '',
    '**Evidence:** `node --test tests/auth.test.js`',
    '**Status:** pending',
    '',
  ].join('\n');
}

test('N2: an expected result written as a paragraph is a value, not a refusal', () => {
  const cwd = mkProject();
  const file = path.join(cwd, 'TEST-PLAN.md');
  fs.writeFileSync(file, planWithParagraph());
  const res = withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const parsed = testplan.blocks(planWithParagraph())[0];
  assert.strictEqual(
    parsed.fields['Expected result'],
    'Returns { ok: true } and sets the cookie sid.',
    'the paragraph is the value of the field',
  );
});

test('N2: a paragraph value in the last field is a value too', () => {
  const cwd = mkProject();
  const file = path.join(cwd, 'TEST-PLAN.md');
  fs.writeFileSync(file, planWithTail(['', 'pending']));
  const res = withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

test('N2: a # comment and a --- line inside a fenced code block belong to the value', () => {
  const text = [
    '## S-001 A scenario',
    '',
    '**ID:** S-001',
    '**Category:** Automated',
    '**Path / entry point:** `src/auth.js:12` login()',
    '**Preconditions:** user alice exists',
    '**Test data:** alice / correct-horse',
    '**Steps:**',
    '1. Call login("alice", "correct-horse").',
    '**Expected result:**',
    '```bash',
    '# the session cookie is set',
    '---',
    'curl -s -c sid.txt http://localhost/login',
    '```',
    '**Evidence:** `node --test tests/auth.test.js`',
    '**Status:** pending',
    '',
  ].join('\n');
  const parsed = testplan.blocks(text)[0];
  assert.match(
    parsed.fields['Expected result'],
    /curl -s -c sid\.txt/,
    `the lines inside the fence belong to the value: ${parsed.fields['Expected result']}`,
  );
  assert.match(
    parsed.fields['Expected result'],
    /# the session cookie is set/,
    `the comment inside the fence belongs to the value: ${parsed.fields['Expected result']}`,
  );
  assert.strictEqual(parsed.fields.Evidence, '`node --test tests/auth.test.js`', 'the field after the fence is read');
});
