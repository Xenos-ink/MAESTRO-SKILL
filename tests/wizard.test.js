'use strict';

// P6 — Discovery, capabilities and wizard: acceptance tests for
// lib/delegation/capabilities.js, lib/delegation/discover.js,
// lib/cli/wizard.js and lib/commands/config.js (written before the code).
//
// CLI contract the implementation must meet (mission §6.2, phase P6, and the
// owner's engine constraint):
//
//   Global config file  <MAESTRO_HOME>/config.json — a JSON object of exactly:
//     { wizard_completed : boolean,
//       default_cli      : string | null,
//       clis             : { <key>: { path: string, version: string | null } },
//       safety           : { <key>: readOnlyClass } }
//   clis records every DISCOVERED supported key, copying that entry's path and
//   version verbatim from the discovery data. safety cells come only from the
//   capability matrix (kimi "none"; claude, codex, opencode, zcode
//   "cli-enforced") and are never influenced by the user's choice of default
//   CLI.
//
//   Discovery source — env MAESTRO_DISCOVERED_FIXTURE: absolute path to a
//   delegate-discover.v1 JSON file of the shape printed by
//   delegates/skills/delegate-setup/scripts/discover.mjs:
//     { ok, version: "delegate-discover.v1",
//       discovered: [{ key, binary, version, path, ... }], missing: [...] }
//   Per-entry extra fields (skill, authenticated, supports, models, usage)
//   must be ignored. When the variable is set, the wizard reads ONLY the
//   fixture and never spawns the vendored discover.mjs, so tests never probe
//   real agent CLIs.
//
//   Engine boundary (owner constraint): the supported keys are exactly the
//   vendored delegates/skills/<key>-delegate directories — claude, codex,
//   kimi, opencode, zcode. A discovered key outside this set is never listed
//   by the wizard and is rejected as a default.
//
//   Commands (exit codes: 0 ok · 1 runtime failure · 2 usage · 3 gate refusal
//   with the gate code word on stderr):
//     maestro config wizard --json
//       exit 0; stdout is a single JSON document
//       { discovered: [keys], default_candidates: [keys] } — both arrays hold
//       exactly the discovered SUPPORTED keys (order is not asserted;
//       unsupported keys never appear in either). Writes nothing.
//     maestro config wizard --answer default-cli=<key>
//       exit 0; writes <MAESTRO_HOME>/config.json complete (all four fields).
//       Works standalone, without a prior --json, and completes the same
//       config. <key> outside the vendored set → exit 2, stderr contains
//       "UNSUPPORTED_ENGINE", and config.json stays unwritten/incomplete.
//     maestro config show
//       exit 0; stdout is a single JSON document deep-equal to
//       <MAESTRO_HOME>/config.json.
//     maestro config --reset-wizard
//       exit 0; wizard_completed becomes falsy so the wizard can run again
//       (the only way to run it a second time).
//     maestro   (bare, no command)
//       wizard incomplete, stdin not a TTY: the wizard cannot ask, so the run
//       fails with exit 1; stderr lists exactly the discovered supported keys
//       and contains the completion command "config wizard --json";
//       config.json is not written or stays incomplete.
//       wizard_completed set: no prompt at all, exit 0 with the status
//       output, config.json unchanged.
//
// Every CLI run below goes through runCli() with a temp project cwd, a temp
// MAESTRO_HOME, MAESTRO_DISCOVERED_FIXTURE pointing at a fixture in
// tests/fixtures/, and empty stdin (input: "") — never the real home
// directory, a real agent CLI, or the network. The wizard needs no mission
// lifecycle state, so no state-walking helper is used in this file.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const UNSUPPORTED_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-unsupported.json');

// A fresh temp project + temp MAESTRO_HOME bound to one discovery fixture.
// ctx.run(args) executes the CLI inside that same project and home.
function project(fixturePath) {
  const cwd = mkProject();
  return withHome((home, env) => ({
    home,
    configPath: path.join(home, 'config.json'),
    run(args) {
      return runCli(args, {
        cwd,
        env: { ...env, MAESTRO_DISCOVERED_FIXTURE: fixturePath },
        input: '',
      });
    },
  }));
}

// Read <MAESTRO_HOME>/config.json, or null when the file does not exist yet.
function readConfig(ctx) {
  try {
    return JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  } catch {
    return null;
  }
}

function sorted(values) {
  return [...values].sort();
}

// --- first and second run ----------------------------------------------------

test('first run (fixture: claude, kimi, zcode) prompts once and lists exactly the discovered keys, never codex/opencode', () => {
  const ctx = project(BASIC_FIXTURE);
  const res = ctx.run([]);
  assert.strictEqual(
    res.status,
    1,
    `bare maestro without a completed wizard exits 1 (stderr: ${res.stderr})`,
  );
  for (const key of ['claude', 'kimi', 'zcode']) {
    assert.ok(res.stderr.includes(key), `the prompt names the discovered key ${key}: ${res.stderr}`);
  }
  assert.ok(!/codex|opencode/.test(res.stderr), `the prompt never names undiscovered engines: ${res.stderr}`);
  assert.ok(
    res.stderr.includes('config wizard --json'),
    `the prompt names the headless completion command: ${res.stderr}`,
  );
  const cfg = readConfig(ctx);
  assert.ok(!cfg || cfg.wizard_completed !== true, 'the unanswered prompt does not complete the wizard');
});

test('the second run produces no prompt (stdin closed and the run still succeeds)', () => {
  const ctx = project(BASIC_FIXTURE);
  const done = ctx.run(['config', 'wizard', '--answer', 'default-cli=claude']);
  assert.strictEqual(done.status, 0, `the wizard completion exits 0 (stderr: ${done.stderr})`);
  const before = fs.readFileSync(ctx.configPath, 'utf8');

  const res = ctx.run([]);
  assert.strictEqual(res.status, 0, `the second bare run exits 0 (stderr: ${res.stderr})`);
  assert.ok(
    !res.stdout.includes('config wizard --json') && !res.stderr.includes('config wizard --json'),
    'the completed wizard never prompts again',
  );

  const after = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.strictEqual(after.wizard_completed, true);
  assert.strictEqual(after.default_cli, 'claude');
  assert.deepStrictEqual(after, JSON.parse(before), 'the second run leaves config.json unchanged');
});

// --- safety is a matrix property, not a user choice ---------------------------

test("safety.kimi == 'none' and safety.zcode == 'cli-enforced' whatever default_cli is chosen", () => {
  const ctx = project(BASIC_FIXTURE);
  const kimi = ctx.run(['config', 'wizard', '--answer', 'default-cli=kimi']);
  assert.strictEqual(kimi.status, 0, `choosing kimi completes the wizard (stderr: ${kimi.stderr})`);
  const withKimi = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.strictEqual(withKimi.default_cli, 'kimi');

  const reset = ctx.run(['config', '--reset-wizard']);
  assert.strictEqual(reset.status, 0, `config --reset-wizard exits 0 (stderr: ${reset.stderr})`);
  const afterReset = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.ok(!afterReset.wizard_completed, 'reset lets the wizard run again');

  const zcode = ctx.run(['config', 'wizard', '--answer', 'default-cli=zcode']);
  assert.strictEqual(zcode.status, 0, `choosing zcode completes the wizard (stderr: ${zcode.stderr})`);
  const withZcode = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.strictEqual(withZcode.default_cli, 'zcode');

  assert.strictEqual(withZcode.safety.kimi, 'none');
  assert.strictEqual(withZcode.safety.zcode, 'cli-enforced');
  assert.deepStrictEqual(withZcode.safety, withKimi.safety, 'the safety block is identical whatever default_cli is');
});

// --- headless driver ----------------------------------------------------------

test('headless --json then --answer completes the same config', () => {
  const ctx = project(BASIC_FIXTURE);
  const json = ctx.run(['config', 'wizard', '--json']);
  assert.strictEqual(json.status, 0, `config wizard --json exits 0 (stderr: ${json.stderr})`);
  const listed = JSON.parse(json.stdout);
  assert.deepStrictEqual(sorted(listed.discovered), ['claude', 'kimi', 'zcode']);
  assert.deepStrictEqual(sorted(listed.default_candidates), ['claude', 'kimi', 'zcode']);

  const answered = ctx.run(['config', 'wizard', '--answer', 'default-cli=kimi']);
  assert.strictEqual(answered.status, 0, `--answer exits 0 (stderr: ${answered.stderr})`);
  const twoStep = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.strictEqual(twoStep.wizard_completed, true);
  assert.strictEqual(twoStep.default_cli, 'kimi');
  assert.deepStrictEqual(
    sorted(Object.keys(twoStep.clis)),
    ['claude', 'kimi', 'zcode'],
    'clis records every discovered key',
  );
  assert.strictEqual(twoStep.clis.kimi.path, '/opt/fake-bin/kimi');
  assert.strictEqual(twoStep.clis.kimi.version, '2.5.3');

  // The same completion reached without the --json step.
  const direct = project(BASIC_FIXTURE);
  const one = direct.run(['config', 'wizard', '--answer', 'default-cli=kimi']);
  assert.strictEqual(one.status, 0, `standalone --answer exits 0 (stderr: ${one.stderr})`);
  const oneStep = JSON.parse(fs.readFileSync(direct.configPath, 'utf8'));
  assert.deepStrictEqual(twoStep, oneStep, '--json then --answer completes the same config as --answer alone');

  const show = ctx.run(['config', 'show']);
  assert.strictEqual(show.status, 0, `config show exits 0 (stderr: ${show.stderr})`);
  assert.deepStrictEqual(JSON.parse(show.stdout), twoStep, 'config show prints the completed config');
});

// --- capability matrix vs the vendored delegates -------------------------------

test('the matrix agrees cell for cell with the vendored implementers registry keys', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const { MATRIX } = require(path.join(repoRoot, 'lib', 'delegation', 'capabilities.js'));

  const vendored = fs
    .readdirSync(path.join(repoRoot, 'delegates', 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith('-delegate'))
    .map((entry) => entry.name.replace(/-delegate$/, ''))
    .sort();
  assert.deepStrictEqual(
    vendored,
    ['claude', 'codex', 'kimi', 'opencode', 'zcode'],
    'the vendored delegate set is the owner-pinned five engines',
  );
  assert.deepStrictEqual(
    sorted(Object.keys(MATRIX)),
    vendored,
    'MATRIX keys equal the vendored <key>-delegate directory names',
  );

  for (const key of vendored) {
    const cell = MATRIX[key];
    assert.ok(cell && typeof cell === 'object', `MATRIX[${key}] exists`);
    assert.strictEqual(typeof cell.readOnly, 'string', `MATRIX[${key}].readOnly is the read-only class`);
    const relay = path.join(repoRoot, 'delegates', 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
    assert.ok(fs.existsSync(relay), `the vendored relay exists for ${key}`);
    assert.strictEqual(typeof cell.relay, 'string', `MATRIX[${key}].relay is a path`);
    assert.strictEqual(
      path.resolve(repoRoot, cell.relay),
      relay,
      `MATRIX[${key}].relay points at delegates/skills/${key}-delegate/scripts/relay.mjs`,
    );
  }

  // Read-only class cells, as recorded in the implementers registry: kimi has
  // no CLI-enforced read-only mode; the other four enforce it via --read-only.
  assert.strictEqual(MATRIX.kimi.readOnly, 'none');
  assert.strictEqual(MATRIX.kimi.readOnlyFlag, null);
  for (const key of ['claude', 'codex', 'opencode', 'zcode']) {
    assert.strictEqual(MATRIX[key].readOnly, 'cli-enforced', `MATRIX[${key}].readOnly`);
    assert.strictEqual(MATRIX[key].readOnlyFlag, '--read-only', `MATRIX[${key}].readOnlyFlag`);
  }
});

// --- engine boundary ------------------------------------------------------------

test('an engine outside the vendored delegate-skills set is never listed and is rejected as default (exit 2 UNSUPPORTED_ENGINE)', () => {
  const ctx = project(UNSUPPORTED_FIXTURE);
  const json = ctx.run(['config', 'wizard', '--json']);
  assert.strictEqual(json.status, 0, `--json exits 0 even with an unsupported discovery entry (stderr: ${json.stderr})`);
  const listed = JSON.parse(json.stdout);
  assert.ok(!json.stdout.includes('ghostcli'), 'the unsupported engine is never listed');
  assert.deepStrictEqual(sorted(listed.discovered), ['claude', 'kimi', 'zcode']);
  assert.deepStrictEqual(sorted(listed.default_candidates), ['claude', 'kimi', 'zcode']);

  const rejected = ctx.run(['config', 'wizard', '--answer', 'default-cli=ghostcli']);
  assert.strictEqual(rejected.status, 2, `an unsupported default exits 2 (stderr: ${rejected.stderr})`);
  assert.ok(
    rejected.stderr.includes('UNSUPPORTED_ENGINE'),
    `stderr names the code word UNSUPPORTED_ENGINE: ${rejected.stderr}`,
  );
  const cfg = readConfig(ctx);
  assert.ok(!cfg || cfg.wizard_completed !== true, 'the refusal does not complete the wizard');
});
