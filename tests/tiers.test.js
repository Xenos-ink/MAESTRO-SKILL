'use strict';

// P7 — delegation tiers: three separate layers (master mission §6.6).
//
//   | tier        | executor                                          | rule |
//   | light       | native economical subagent                        | contract field 4 "scope" may list NO product files to write (read and analysis only) — otherwise CONTRACT_INVALID |
//   | specialized | native specialized subagent                       | any scope |
//   | heavy       | native subagent by default; CLI implementer only when delegation is enabled | needs plan ∈ {approved, frozen}, mission state executing AND the task's phase in_progress (Commander decision 2026-11-17; the guard's rule, the lifecycle order select phase -> tasks -> delegate) |
//
// CLI contract the implementation must meet (§6.2, §6.6):
//
//   maestro delegate --contract <file> --tier light|specialized|heavy
//                     [--mode write|read-only] [--cli <key>] [--accept-limitation]
//
//   Native tiers (light and specialized always; heavy without CLI delegation):
//     - validate the contract for the tier (the landed lib/core/contract.js
//       rejects a light contract whose scope lists files) and check the plan
//       gate (§6.6) exactly as for the CLI tier;
//     - write brief.md under .maestro/evidence/<phase>/<task>/ (§6.4 layout;
//       <task> is the contract's field 1 task_id from the task registry,
//       <phase> that task's phase);
//     - print a launch instruction naming the brief path, and exit 0;
//     - NEVER spawn a relay. These tests prove it by pointing
//       MAESTRO_RELAY_ROOT at a fake relay that would leave a mark
//       (argv.json in the run dir) — which must never appear.
//
//   CLI delegation is enabled either by `-d` before the command word on the
//   same invocation (ctx.flags.delegate) or by a session flag: bare
//   `maestro -d` (no command, wizard completed) records
//   <root>/.maestro/session/current.json with delegation "cli"; bare
//   `maestro` without -d records delegation "native" (§6.2 step 3). A later
//   `maestro delegate ... --tier heavy` without -d then routes through the
//   relay. Light NEVER routes to the CLI tier, even with -d.
//
//   The light tier with a contract whose scope lists product files to write
//   is refused before anything runs: exit 3, CONTRACT_INVALID on stderr.
//
//   Exit codes: 0 ok · 1 runtime failure · 2 usage · 3 gate refusal.
//
// Every CLI run goes through runCli() with a temp project, a temp
// MAESTRO_HOME and the discovered-keys fixture — never the real home, a real
// agent CLI, or the network. The fake relays of tests/fixtures/fake-relay/
// are copied into <MAESTRO_HOME>/relay-fixture/ and addressed via
// MAESTRO_RELAY_ROOT: the relay root must live OUTSIDE the project, which
// dispatch enforces (RELAY_ROOT_INSIDE_PROJECT), and the temp home is
// outside it and cleaned up with it.
//
// Current state: the P7 implementation is landed in this worktree and the
// tests below pass against it. The phase-in_progress part of the plan gate is
// enforced in tests/dispatch.test.js (dispatch owns the gate tests).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship MAESTRO-SKILL per the approved goal.',
  '## Intent', '- Literal ask: ship MAESTRO-SKILL.',
  '## End result', 'MAESTRO-SKILL ships.',
  '## Problem', 'The mission is not complete.',
  '## What exists now', 'A repository with the mission state.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the maestro CLI per the approved goal.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing; no GUI.',
  '',
  '## Architecture',
  '- One CLI (bin/maestro.js) over lib/ modules; state under .maestro/.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- Gate ordering may need adjustment.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const ACCEPTANCE_TEST_TEXT = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 acceptance: the CLI is alive', () => {",
  '  assert.ok(true);',
  '});',
  '',
].join('\n');

function phaseFileText(acceptancePath) {
  return [
    '# PHASE-01 — Demo phase',
    '',
    '## Objective',
    'Prove the phase lifecycle end to end.',
    '',
    '## Scope',
    '- src/util.js',
    '',
    '## Out of scope',
    '- everything else',
    '',
    '## Owned files',
    '- src/util.js',
    '',
    '## Acceptance tests',
    `- ${acceptancePath}`,
    '',
    '## Verification commands',
    `- node ${acceptancePath}`,
    '',
    '## Atomic tasks',
    '- t1: make the acceptance test pass',
    '',
    '## Evidence',
    '- .maestro/evidence/01/',
    '',
  ].join('\n');
}

// --- small helpers ---------------------------------------------------------------

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `walk: ${what} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function assertGateRefusal(res, code) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr names ${code}: ${res.stderr}`);
}

// True when hay names relPath in any form (forward-slash, platform-separator or
// absolute), as lib/core/evidence.js rel() prints forward slashes.
function mentionsPath(hay, root, relPath) {
  return (
    hay.includes(relPath) ||
    hay.includes(relPath.split('/').join(path.sep)) ||
    hay.includes(path.resolve(root, relPath))
  );
}

function hasFileNamed(base, rel, name) {
  const dir = path.join(base, rel);
  if (!fs.existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        if (entry.name === name) return true;
        continue;
      }
      stack.push(path.join(current, entry.name));
    }
  }
  return false;
}

// Variant of tests/fixtures/contracts/valid.json written into the project.
// scopeOverride replaces field 4 (the light tier needs an empty scope).
function writeContract(root, name, { scopeOverride, omitImplementer = false } = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  if (omitImplementer) delete doc.implementer;
  if (scopeOverride !== undefined) doc.scope = scopeOverride;
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// Copies a fake relay to <relayRoot>/skills/<key>-delegate/scripts/relay.mjs.
// relayRoot must be OUTSIDE the project (RELAY_ROOT_INSIDE_PROJECT).
function layRelay(relayRoot, key, fake) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'fake-relay', `${fake}.mjs`), dest);
  return relayRoot;
}

const runDir = (root) => path.join(root, '.maestro', 'evidence', '01', 't1', 'run');
const briefPath = (root) => path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md');
const sessionPath = (root) => path.join(root, '.maestro', 'session', 'current.json');

function readSession(root) {
  try {
    return JSON.parse(fs.readFileSync(sessionPath(root), 'utf8'));
  } catch {
    return null;
  }
}

// A fresh temp project with its own MAESTRO_HOME, the discovery fixture and a
// MAESTRO_RELAY_ROOT holding the requested fake relays (the relay spawn trap).
// The relay fixture lives in the temp home — outside the project, which
// dispatch requires (D3) — and is cleaned up with the home.
function context({ relayFor = {} } = {}) {
  const root = mkProject();
  return withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-fixture');
    for (const [key, fake] of Object.entries(relayFor)) layRelay(relayRoot, key, fake);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    return { root, home, env, run(args) { return runCli(args, { cwd: root, env }); } };
  });
}

function completeWizard(ctx, key) {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard --answer default-cli=${key}`);
}

// Lifecycle walk to state=executing (the phases.test.js pattern; only landed
// P2/P3/P4 commands) plus the task registration delegate dispatches for.
function walkToExecuting(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  // The acceptance-test file is on disk (written above), so `phase start`
  // cannot hit TESTS_MISSING; after it, phase 01 is in_progress — delegation
  // requires that (Commander decision 2026-11-17).
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function addTask(root, env, contractFile) {
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], `maestro task add 01 t1 (${contractFile})`);
}

// --- tier routing -------------------------------------------------------------------

test('without -d heavy routes to native and prints the brief path (no relay spawned)', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi'); // a default CLI exists; without -d it must not be used
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-heavy');
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(res.status, 0, `native heavy delegation exits 0 (stderr: ${res.stderr})`);
  assert.ok(
    mentionsPath(res.stdout, ctx.root, '.maestro/evidence/01/t1/brief.md'),
    `stdout names the brief path: ${res.stdout}`,
  );
  assert.ok(fs.existsSync(briefPath(ctx.root)), 'brief.md is written from the contract');
  assert.strictEqual(fs.existsSync(runDir(ctx.root)), false, 'no relay run dir is created');
  assert.ok(!hasFileNamed(ctx.root, '.maestro/evidence', 'argv.json'), 'the relay was never spawned');
});

test('light tier never routes to CLI even with -d', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  // The light tier may list no product files to write, so scope is empty.
  const contractFile = writeContract(ctx.root, 'contract-light', { scopeOverride: [] });
  addTask(ctx.root, ctx.env, contractFile);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'light']);
  assert.strictEqual(res.status, 0, `native light delegation exits 0 even with -d (stderr: ${res.stderr})`);
  assert.ok(
    mentionsPath(res.stdout, ctx.root, '.maestro/evidence/01/t1/brief.md'),
    `stdout names the brief path: ${res.stdout}`,
  );
  assert.ok(fs.existsSync(briefPath(ctx.root)), 'brief.md is written from the contract');
  assert.strictEqual(fs.existsSync(runDir(ctx.root)), false, 'no relay run dir is created');
  assert.ok(!hasFileNamed(ctx.root, '.maestro/evidence', 'argv.json'), 'the relay was never spawned');
});

// --- the light-tier scope rule -----------------------------------------------------

test('light tier with a contract whose scope lists product files to write is refused CONTRACT_INVALID', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-light-scope'); // valid.json scope kept
  addTask(ctx.root, ctx.env, contractFile); // task add validates without a tier, so this passes
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'light']);
  assertGateRefusal(res, 'CONTRACT_INVALID');
  assert.strictEqual(fs.existsSync(runDir(ctx.root)), false, 'nothing ran for the refused contract');
  assert.ok(!hasFileNamed(ctx.root, '.maestro/evidence', 'argv.json'), 'the relay was never spawned');
});

// --- session-flag enablement --------------------------------------------------------

test('bare maestro -d records the session flag delegation cli and a later heavy delegate without -d routes through the relay', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-session');
  addTask(ctx.root, ctx.env, contractFile);

  const plain = ctx.run([]); // bare maestro, no -d
  assert.strictEqual(plain.status, 0, `bare maestro exits 0 (stderr: ${plain.stderr})`);
  let session = readSession(ctx.root);
  assert.ok(session && session.delegation === 'native', `bare maestro records delegation "native" in ${sessionPath(ctx.root)}: ${JSON.stringify(session)}`);

  const withD = ctx.run(['-d']); // bare maestro -d
  assert.strictEqual(withD.status, 0, `bare maestro -d exits 0 (stderr: ${withD.stderr})`);
  session = readSession(ctx.root);
  assert.ok(session && session.delegation === 'cli', `bare maestro -d records delegation "cli": ${JSON.stringify(session)}`);

  const res = ctx.run(['delegate', '--contract', contractFile, '--tier', 'heavy']); // no -d
  assert.strictEqual(res.status, 0, `the session flag enables CLI delegation (stderr: ${res.stderr})`);
  const echoed = JSON.parse(fs.readFileSync(path.join(runDir(ctx.root), 'argv.json'), 'utf8'));
  assert.ok(echoed.argv.includes('--brief'), `the relay was spawned with a brief: ${JSON.stringify(echoed.argv)}`);
});
