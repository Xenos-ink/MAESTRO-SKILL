'use strict';

// P10 — `maestro testplan check <file>` regressions: the stateless validator
// refuses a missing field, a category outside Automated/UI/Manual and a
// non-specific expected result, and reads only a regular file.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const testplan = require('../lib/core/testplan.js');

const FIELDS = [
  'ID',
  'Category',
  'Path / entry point',
  'Preconditions',
  'Test data',
  'Steps',
  'Expected result',
  'Evidence',
  'Status',
];

function scenario({ omit, exact = true, ...values } = {}) {
  const v = {
    ID: 'S-001',
    Category: 'Automated',
    'Path / entry point': '`src/auth.js:12` login()',
    Preconditions: 'user alice exists',
    'Test data': 'alice / correct-horse',
    Steps: ['Call login("alice", "correct-horse").'],
    'Expected result': 'Returns { ok: true, user: "alice" } and writes nothing to errors.log.',
    Evidence: '`node --test tests/auth.test.js`',
    Status: 'pending',
    ...values,
  };
  const lines = [`## ${v.ID} A scenario`, ''];
  for (const field of FIELDS) {
    if (field === omit) continue;
    if (field === 'Steps') {
      lines.push('**Steps:**');
      v.Steps.forEach((step, i) => lines.push(`${i + 1}. ${step}`));
    } else if (field === 'Expected result' && exact) {
      lines.push(`**Expected result (exact):** ${v[field]}`);
    } else {
      lines.push(`**${field}:** ${v[field]}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function check(text) {
  const cwd = mkProject();
  const file = path.join(cwd, 'TEST-PLAN.md');
  fs.writeFileSync(file, text);
  return withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
}

function assertInvalid(res, extra) {
  assert.strictEqual(res.status, 3, `exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes('TESTPLAN_INVALID'), `stderr must carry TESTPLAN_INVALID: ${res.stderr}`);
  if (extra) assert.ok(res.stderr.includes(extra), `stderr must name "${extra}": ${res.stderr}`);
}

test('testplan check accepts a plan whose expected result label is `Expected result (exact)`', () => {
  const res = check(`# Test plan\n\n${scenario()}\n${scenario({ ID: 'S-002', Category: 'UI', exact: false })}\n`);
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

for (const vague of ['passes', 'success', 'as expected', 'n/a', 'ok.', 'Works fine']) {
  test(`testplan check refuses the non-specific expected result ${JSON.stringify(vague)}`, () => {
    const res = check(scenario({ 'Expected result': vague }));
    assertInvalid(res, 'Expected result');
  });
}

test('testplan check names a missing field and its scenario', () => {
  const res = check(scenario({ omit: 'Preconditions' }));
  assertInvalid(res, 'Preconditions');
  assert.ok(res.stderr.includes('S-001'), `stderr must name the scenario: ${res.stderr}`);
});

test('testplan check refuses a category outside Automated/UI/Manual', () => {
  const res = check(scenario({ Category: 'Integration' }));
  assertInvalid(res, 'Category');
});

test('testplan check refuses a plan with no scenario block', () => {
  const res = check('# Test plan\n\nNothing here.\n');
  assertInvalid(res, 'S-NNN');
});

test('testplan check refuses a symlinked plan file instead of following it', (t) => {
  const cwd = mkProject();
  const outside = path.join(cwd, 'outside-plan.md');
  fs.writeFileSync(outside, scenario());
  const link = path.join(cwd, 'TEST-PLAN.md');
  try {
    fs.symlinkSync(outside, link, 'file');
  } catch (err) {
    t.skip(`cannot create a file symlink here: ${err.code || err.message}`);
    return;
  }
  const res = withHome((home, env) => runCli(['testplan', 'check', link], { cwd, env }));
  assertInvalid(res, 'not a regular file');
});

test('testplan check without a file exits 2 (usage)', () => {
  const cwd = mkProject();
  const res = withHome((home, env) => runCli(['testplan', 'check'], { cwd, env }));
  assert.strictEqual(res.status, 2, `exit 2 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

// ---------------------------------------------------------------------------
// 10-p10t2 regressions: P2 (multi-line values), P4 (case/literal edges),
// P5 (duplicate heading, ID vs heading)
// ---------------------------------------------------------------------------

test('testplan check accepts an expected result that continues in a code block (P2)', () => {
  const text = scenario().replace(
    '**Expected result (exact):** Returns { ok: true, user: "alice" } and writes nothing to errors.log.\n',
    '**Expected result (exact):**\n```json\n{\n  "ok": true,\n  "user": "alice"\n}\n```\n',
  );
  const res = check(text);
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

test('testplan check accepts multi-line Preconditions and a bullet list (P2)', () => {
  const text = scenario().replace(
    '**Preconditions:** user alice exists\n',
    '**Preconditions:**\n- user alice exists\n- the server is running\n',
  );
  const res = check(text);
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

test('testplan check accepts Steps written as `1)` or inline after the label (P2)', () => {
  const paren = check(scenario().replace('1. Call login("alice", "correct-horse").', '1) Call login("alice", "correct-horse").'));
  assert.strictEqual(paren.status, 0, `1) steps must pass (stdout: ${paren.stdout} stderr: ${paren.stderr})`);
  const inline = check(
    scenario().replace(
      '**Steps:**\n1. Call login("alice", "correct-horse").\n',
      '**Steps:** 1. Call login("alice", "correct-horse").\n',
    ),
  );
  assert.strictEqual(inline.status, 0, `inline steps must pass (stdout: ${inline.stdout} stderr: ${inline.stderr})`);
});

test('testplan check accepts a category in any case (P4)', () => {
  const res = check(scenario({ Category: 'automated' }));
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

for (const literal of ['`true`', '`none`']) {
  test(`testplan check accepts the exact backticked literal ${literal} (P4)`, () => {
    const res = check(scenario({ 'Expected result': literal }));
    assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  });
}

test('testplan check refuses a duplicate S-NNN heading (P5)', () => {
  const res = check(`${scenario()}\n${scenario()}\n`);
  assertInvalid(res, 'duplicate');
});

test('testplan check refuses an ID that differs from its heading (P5)', () => {
  const res = check(scenario().replace('**ID:** S-001', '**ID:** S-002'));
  assertInvalid(res, 'match the heading');
});

// ---------------------------------------------------------------------------
// 13-p13t2 regressions (M1): a fence never crosses a scenario heading.
//
// The file is split at the `## S-NNN` headings before the fences are read, so
// a stray fence at the end of one scenario cannot swallow the next one and
// hide it from the check.
// ---------------------------------------------------------------------------

// S-001 is complete but ends with a stray fence; S-002 has an invalid
// category and misses four fields.
function planWithStrayFence() {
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
    '**Status:** pending',
    '```',
    '',
    '## S-002 A broken scenario',
    '',
    '**ID:** S-002',
    '**Category:** Bogus',
    '**Steps:**',
    '1. Call login("alice", "correct-horse").',
    '```bash',
    'curl -s -c sid.txt http://localhost/login',
    '```',
    '**Expected result:** Returns { ok: true }.',
    '**Status:** pending',
    '',
  ].join('\n');
}

test('testplan check refuses the scenario a stray fence would have hidden (M1)', () => {
  const res = check(planWithStrayFence());
  assertInvalid(res, 'S-002');
  assert.ok(res.stderr.includes('Category'), `the refusal names the invalid category: ${res.stderr}`);
  assert.ok(res.stderr.includes('Preconditions'), `the refusal names the missing field: ${res.stderr}`);
});

test('testplan check keeps the fence of the second scenario inside its value (M1)', () => {
  const parsed = testplan.blocks(planWithStrayFence());
  assert.strictEqual(parsed.length, 2, `two scenarios are read: ${parsed.length}`);
  assert.strictEqual(parsed[1].id, 'S-002');
  assert.match(
    parsed[1].fields.Steps,
    /curl -s -c sid\.txt/,
    `the fenced lines belong to the field above them: ${parsed[1].fields.Steps}`,
  );
});

test('testplan check reads a scenario heading inside a fenced block as a heading (M1)', () => {
  const parsed = testplan.blocks(
    [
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
      '```markdown',
      '## S-002 A scenario',
      '```',
      '**Evidence:** `node --test tests/auth.test.js`',
      '**Status:** pending',
      '',
    ].join('\n'),
  );
  assert.strictEqual(parsed.length, 2, `the split comes first: ${parsed.length}`);
  assert.strictEqual(parsed[1].id, 'S-002');
});

// ---------------------------------------------------------------------------
// 13-p13t3 regression (L1): a value made only of fence markers is empty.
//
// An empty `**Status:**` followed by a lone stray fence (read as text) or by
// an empty fenced block used to count as a filled field. A fence is not a
// value, so the scenario is refused.
// ---------------------------------------------------------------------------

function planWithFenceOnlyStatus(fence) {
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
    ...fence,
    '---',
    '',
  ].join('\n');
}

for (const [label, fence] of [
  ['a lone stray fence', ['```']],
  ['an empty fenced block', ['```', '```']],
]) {
  test(`testplan check refuses a Status whose value is ${label} (L1)`, () => {
    const res = check(planWithFenceOnlyStatus(fence));
    assertInvalid(res, 'Status');
  });
}

test('testplan check accepts a value whose fenced block carries content (L1)', () => {
  const text = planWithFenceOnlyStatus(['```text', 'pending', '```']);
  const res = check(text);
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

