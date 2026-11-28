'use strict';

// P4 — Delegation contract validator (written before the code).
//
// CLI contract under test (master mission §6.5 CONTRACT.md, §6.6 tiers,
// §6.10 Karpathy checks, §7/P4):
//
//   maestro contract check <file> --tier light|specialized|heavy
//
//   <file> is a JSON document with EXACTLY these nine keys (order free), plus
//   the optional metadata key "implementer":
//
//     1 task_id             string
//     2 objective           string
//     3 context             string
//     4 scope               ARRAY of allowed file globs
//     5 constraints         string (Karpathy simplicity + surgical rules)
//     6 assumptions         string, non-empty; the value "none — reason" is
//                           allowed (Karpathy: assumptions stated explicitly)
//     7 verification        ARRAY of runnable commands
//     8 expected_output     string
//     9 completion_criteria ARRAY; must contain a runnable command
//
//   Exit codes: 0 valid; 3 gate refusal with CONTRACT_INVALID on stderr and a
//   message naming the violated field (the exact key name, e.g. "task_id").
//
//   Tier rules enforced by `contract check` (document validation only):
//     - light       : field 4 may list no product files to write — a
//                     non-empty scope is refused with CONTRACT_INVALID naming
//                     "scope"; an empty scope passes.
//     - specialized : any scope passes.
//     - heavy       : any scope passes. (The plan-approved/executing gate is
//                     a delegation-time rule owned by `maestro delegate` in
//                     P7; `contract check` is stateless and never reads
//                     mission state.)
//
//   Positive controls exist on purpose: without them a validator that rejects
//   every document would make the 9 missing-field cases pass vacuously.
//
// The 9 missing-field cases are generated from the single valid fixture
// tests/fixtures/contracts/valid.json by deleting one key at a time; mutated
// copies are written into a temp project, never into the repo.
//
// RED state: `maestro contract` is not implemented yet, so every test below
// fails with exit 2 (unknown command) until P4 lands.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const NINE_FIELDS = [
  'task_id',
  'objective',
  'context',
  'scope',
  'constraints',
  'assumptions',
  'verification',
  'expected_output',
  'completion_criteria',
];

const validFixturePath = path.resolve(__dirname, 'fixtures', 'contracts', 'valid.json');

function readValidFixture() {
  return JSON.parse(fs.readFileSync(validFixturePath, 'utf8'));
}

function checkContract(contract, tier) {
  const cwd = mkProject();
  const file = path.join(cwd, 'contract.json');
  fs.writeFileSync(file, `${JSON.stringify(contract, null, 2)}\n`);
  return withHome((home, env) => runCli(['contract', 'check', file, '--tier', tier], { cwd, env }));
}

function assertContractInvalid(res, field) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes('CONTRACT_INVALID'), `stderr names CONTRACT_INVALID: ${res.stderr}`);
  if (field) {
    assert.ok(res.stderr.includes(field), `stderr names the field "${field}": ${res.stderr}`);
  }
}

// --- the 9 missing-field cases, generated from one valid fixture -------------

for (const field of NINE_FIELDS) {
  test(`contract check exits 3 naming the field when "${field}" is missing`, () => {
    const contract = readValidFixture();
    delete contract[field];
    assertContractInvalid(checkContract(contract, 'specialized'), field);
  });
}

// --- tier rules (§6.6) --------------------------------------------------------

test('light tier with product write scope rejected', () => {
  // The valid fixture writes src/util.js, a product file — refused for light.
  assertContractInvalid(checkContract(readValidFixture(), 'light'), 'scope');
});

test('light tier accepts a contract with no product write scope', () => {
  const light = { ...readValidFixture(), scope: [] };
  const res = checkContract(light, 'light');
  assert.strictEqual(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
});

test('valid fixture passes contract check for specialized and heavy tiers', () => {
  for (const tier of ['specialized', 'heavy']) {
    const res = checkContract(readValidFixture(), tier);
    assert.strictEqual(res.status, 0, `${tier} exit 0 (stderr: ${res.stderr})`);
  }
});

// --- Karpathy checks (§6.10) ---------------------------------------------------

test('empty Assumptions rejected', () => {
  const contract = { ...readValidFixture(), assumptions: '' };
  assertContractInvalid(checkContract(contract, 'specialized'), 'assumptions');
});

test('flutter and dart commands pass runnable checks without backticks', () => {
  const contract = {
    ...readValidFixture(),
    verification: ['flutter analyze', 'dart test'],
    completion_criteria: ['flutter test exits 0'],
  };
  assert.strictEqual(checkContract(contract, 'heavy').status, 0);
});

test('evidence.runCommands unwraps a command wrapped in backticks', () => {
  const evidence = require('../lib/core/evidence.js');
  const cwd = mkProject();
  const out = evidence.runCommands(cwd, ['`node -e "process.exit(0)"`']);
  assert.strictEqual(out.overall, 0, out.text);
  assert.strictEqual(out.results[0].code, 0);
});
