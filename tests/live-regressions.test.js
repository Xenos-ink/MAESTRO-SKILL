'use strict';

// P12 live-regression tests — three defects the Commander found while running
// MAESTRO live with a real `claude` implementer (dispatch p12da-tests: tests
// only, written BEFORE the fix; each test below must fail now for exactly its
// defect and pass once the fix lands).
//
// Every CLI invocation goes through runCli() (tests/helpers.js) into
// bin/maestro.js — the landed CLI — in a temp git project with a temp
// MAESTRO_HOME (withHome), the discovery fixture
// (tests/fixtures/discovered-basic.json) and a fake relay behind
// MAESTRO_RELAY_ROOT (tests/fixtures/fake-relay/create-file.mjs copied to
// <MAESTRO_HOME>/relay-fixture/skills/<key>-delegate/scripts/relay.mjs —
// outside the project, which dispatch requires: RELAY_ROOT_INSIDE_PROJECT).
// Walk helpers follow tests/dispatch.test.js / tests/e2e.test.js. No real
// agent CLI, no real home directory, no network.
//
// Exit codes (lib/cli/main.js): 0 ok · 1 runtime failure · 2 usage ·
// 3 gate refusal with the code word on stderr.
//
// CLI contract the implementer must meet (the fix):
//
//   D1 — `maestro review diff <task-id>`
//     Runs the diff itself and records .maestro/evidence/<phase>/<task>/
//     diff.patch + its sha256 (exit 0). Today it stores bare `git diff`
//     output, which is EMPTY when the executor only created untracked files
//     (sha256 of the empty string, e3b0c442...). Required: the patch is a
//     complete diff of the run's changes — tracked modifications AND a
//     new-file hunk (diff header naming the path plus the added content
//     lines) for EVERY untracked file inside the task contract's scope
//     (contract field 4). Untracked files outside the scope — and the
//     untracked .maestro/ parts — must not appear in the patch.
//
//   D2 — `maestro [-d] delegate --contract <f> --tier heavy`
//     On success (relay status completed): exactly one audit line appended to
//     .maestro/audit/changes.jsonl — {ts, tool: 'delegate', paths, actor:
//     'cli:<key>:<run-id>', ok: true} — and the stdout summary keeps its
//     `touched files: <n>` line. Today `paths` and <n> come from the relay's
//     result.json touchedFiles self-report; the real relays compute that as
//     raw `git status --porcelain` lines, so the audit attributes every
//     untracked path in the project — pre-existing untracked files the owner
//     created before the run and the untracked .maestro/ parts — to the
//     executor. Required: `paths` (project-relative, forward slashes, the
//     form audit verify compares) and <n> are the set of paths whose content
//     changed between a snapshot taken just before the relay spawn and one
//     taken just after it (new, modified or deleted), excluding .maestro/;
//     a pre-existing untracked file left unchanged must not appear.
//
//   D3 — `maestro questions none --reason <text>`  (new subcommand)
//     The owner's rule "when the user is not needed, do not create artificial
//     discussion" has no CLI path today: `maestro questions add --file <md>`
//     with a zero-question file prints `maestro: questions added: none` and
//     writes nothing, so .maestro/project/QUESTIONS.md stays missing and the
//     planning -> questions_open gate refuses with
//     QUESTION_INVALID: .maestro/project/QUESTIONS.md is missing. Required:
//     `maestro questions none --reason <text>` exits 0, writes
//     .maestro/project/QUESTIONS.md recording 'no decision needs the owner'
//     together with the reason (a file `questions check` accepts — zero
//     question blocks), and appends exactly one entry to
//     .maestro/project/decisions.jsonl (the landed D-NNN id chain). After it,
//     maestro questions check exits 0 with 0 open questions, the
//     planning -> questions_open -> discussing walk works, and
//     `maestro plan approve --by owner --note "<owner words>"` performs
//     discussing -> plan_approved. `questions add` keeps its current
//     behaviour (zero blocks -> no file created); the fix is the new command.
//
// Fixture contract (tests/fixtures/fake-relay/create-file.mjs): the fake
// relay creates src/new.js inside --cd (content carries the marker
// "live-regression-d1") and reports touchedFiles the way the REAL relays do
// (delegates/UPSTREAM-README.md: "touchedFiles is a review aid based on git
// status"): the raw `git status --porcelain` lines of --cd — pre-existing
// untracked files and the untracked .maestro/ parts included.
//
// ASSUMPTIONS (design silent; recorded for the HANDOFF):
//   [A1] Audit `paths` are project-relative with forward slashes, the form
//        lib/core/audit.js projectRelative() stores and audit verify compares.
//   [A2] The QUESTIONS.md "none" record is readable prose; the test pins the
//        phrase 'no decision needs the owner' and the literal --reason text,
//        not the surrounding wording.
//   [A3] `questions none` may be run in state planning (the defect scene);
//        nothing in the gate table forbids it there.
//   [A4] `maestro questions check` keeps its landed stdout format, which
//        names the open count ('0 open').

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');

const SCOPE_FILE = 'src/new.js'; // the file the fake relay creates
const SCOPE_MARKER = 'live-regression-d1'; // inside that file's content
const OWNER_FILE = 'scratch-notes.txt'; // the owner's pre-existing untracked file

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

// --- small helpers (the landed tests' pattern, file-local copies) ---------------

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

// Variant of tests/fixtures/contracts/valid.json written into the project.
function writeContract(root, name, patch = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  Object.assign(doc, patch);
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// Copies a fake relay to <relayRoot>/skills/<key>-delegate/scripts/relay.mjs.
// relayRoot must be OUTSIDE the project (RELAY_ROOT_INSIDE_PROJECT).
function layRelay(relayRoot, key, fake) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(FAKE_RELAY_DIR, `${fake}.mjs`), dest);
  return relayRoot;
}

// A fresh temp project with its own MAESTRO_HOME, the discovery fixture and a
// MAESTRO_RELAY_ROOT holding the requested fake relays. The relay fixture
// lives in the temp home — outside the project, which dispatch requires (D3)
// — and is cleaned up with the home.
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

// initialized -> ... -> executing with phase 01 in_progress (landed commands
// only; QUESTIONS.md is written directly, as in tests/dispatch.test.js).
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
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

// initialized -> ... -> planning with PLAN.md on disk (state still planning).
function walkToPlanning(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
}

function addTask(root, env, contractFile) {
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], `maestro task add 01 t1 (${contractFile})`);
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

// The `tool: "delegate"` lines of .maestro/audit/changes.jsonl.
function delegateAuditLines(root) {
  return readJsonl(path.join(root, '.maestro', 'audit', 'changes.jsonl')).filter((line) => line.tool === 'delegate');
}

// --- D1 -------------------------------------------------------------------------

test('D1: review diff records the executor-created untracked file inside the contract scope and excludes untracked files outside it', () => {
  const ctx = context({ relayFor: { kimi: 'create-file' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  // The owner's own untracked file, outside the contract scope, untouched by the run.
  fs.writeFileSync(path.join(ctx.root, OWNER_FILE), 'owner notes written before the run\n');
  const contractFile = writeContract(ctx.root, 'contract-t1', { scope: [SCOPE_FILE] });
  addTask(ctx.root, ctx.env, contractFile);

  const del = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(del.status, 0, `the delegated run completes (stderr: ${del.stderr}); stdout: ${del.stdout}`);
  assert.ok(
    fs.existsSync(path.join(ctx.root, 'src', 'new.js')),
    'precondition: the fake relay really created the untracked in-scope file',
  );

  const res = ctx.run(['review', 'diff', 't1']);
  assert.strictEqual(res.status, 0, `review diff exits 0 (stderr: ${res.stderr}); stdout: ${res.stdout}`);

  const patch = fs.readFileSync(path.join(ctx.root, '.maestro', 'evidence', '01', 't1', 'diff.patch'), 'utf8');
  assert.ok(patch.includes(SCOPE_FILE), `the diff names the new in-scope file ${SCOPE_FILE}; patch: ${patch}`);
  assert.match(
    patch,
    new RegExp(`^\\+.*${SCOPE_MARKER}`, 'm'),
    `the diff carries the new file's content as an added line; patch: ${patch}`,
  );
  assert.ok(!patch.includes(OWNER_FILE), `the diff excludes the untracked file outside the scope; patch: ${patch}`);
  assert.ok(!patch.includes('.maestro'), `the diff excludes the untracked .maestro/ parts; patch: ${patch}`);
});

// --- D2 -------------------------------------------------------------------------

test('D2: delegate attributes only the files the run changed — no pre-existing untracked files, nothing under .maestro/', () => {
  const ctx = context({ relayFor: { kimi: 'create-file' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  // The owner's pre-existing untracked file, left unchanged by the run.
  fs.writeFileSync(path.join(ctx.root, OWNER_FILE), 'owner notes written before the run\n');
  const statusBefore = spawnSync('git', ['status', '--porcelain'], { cwd: ctx.root, encoding: 'utf8' });
  assert.ok(
    statusBefore.stdout.includes(OWNER_FILE),
    `precondition: ${OWNER_FILE} is untracked before the run; git status: ${statusBefore.stdout}`,
  );
  const contractFile = writeContract(ctx.root, 'contract-t1', { scope: [SCOPE_FILE] });
  addTask(ctx.root, ctx.env, contractFile);
  assert.strictEqual(delegateAuditLines(ctx.root).length, 0, 'precondition: no delegate audit line yet');

  const del = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(del.status, 0, `the delegated run completes (stderr: ${del.stderr}); stdout: ${del.stdout}`);

  const lines = delegateAuditLines(ctx.root);
  assert.strictEqual(lines.length, 1, `exactly one delegate audit line after the run: ${JSON.stringify(lines)}`);
  const line = lines[0];
  assert.strictEqual(line.ok, true, 'the audit line records ok: true');
  assert.ok(
    typeof line.actor === 'string' && line.actor.startsWith('cli:'),
    `the actor is the CLI run cli:<key>:<run-id>: ${line.actor}`,
  );
  assert.ok(Array.isArray(line.paths) && line.paths.length > 0, `the audit line carries paths: ${JSON.stringify(line.paths)}`);
  assert.ok(
    line.paths.includes(SCOPE_FILE),
    `the run's only real change ${SCOPE_FILE} is attributed; paths: ${JSON.stringify(line.paths)}`,
  );
  assert.ok(
    !line.paths.some((p) => String(p).includes(OWNER_FILE)),
    `the owner's unchanged untracked file is not attributed; paths: ${JSON.stringify(line.paths)}`,
  );
  assert.ok(
    !line.paths.some((p) => String(p).includes('.maestro')),
    `nothing under .maestro/ is attributed; paths: ${JSON.stringify(line.paths)}`,
  );
  assert.deepStrictEqual(
    [...line.paths].sort(),
    [SCOPE_FILE],
    `the attribution is exactly the set of changed paths: ${JSON.stringify(line.paths)}`,
  );
  assert.ok(del.stdout.includes('touched files: 1'), `the printed touched-files count matches the changed set: ${del.stdout}`);
});

// --- D3 -------------------------------------------------------------------------

test('D3: questions none records "no decision needs the owner" with the reason and opens the planning walk', () => {
  const root = mkProject();
  withHome((home, env) => {
    walkToPlanning(root, env);

    // The owner has no questions: `questions add` with a zero-question file
    // prints "added: none" and (today) leaves QUESTIONS.md uncreated.
    const noQuestions = path.join(root, 'no-questions.md');
    fs.writeFileSync(noQuestions, QUESTIONS_TEXT);
    const added = runOk(root, env, ['questions', 'add', '--file', noQuestions], 'questions add (zero question blocks)');
    assert.ok(added.stdout.includes('questions added: none'), `questions add reports none: ${added.stdout}`);
    const qfile = path.join(root, '.maestro', 'project', 'QUESTIONS.md');
    assert.strictEqual(fs.existsSync(qfile), false, 'questions add with zero blocks creates no QUESTIONS.md (unchanged behaviour)');
    const refused = runCli(['state', 'transition', 'questions_open', '--reason', 'walk'], { cwd: root, env });
    assert.strictEqual(refused.status, 3, `the planning gate refuses without QUESTIONS.md (stderr: ${refused.stderr})`);
    assert.ok(
      refused.stderr.includes('QUESTIONS.md is missing'),
      `the refusal names the missing file (the defect scene): ${refused.stderr}`,
    );

    // The required CLI path for the owner's rule.
    const reason = 'the plan makes no choice that needs the owner';
    const res = runCli(['questions', 'none', '--reason', reason], { cwd: root, env });
    assert.strictEqual(res.status, 0, `questions none exits 0 (stderr: ${res.stderr}); stdout: ${res.stdout}`);

    assert.ok(fs.existsSync(qfile), 'questions none writes .maestro/project/QUESTIONS.md');
    const qtext = fs.readFileSync(qfile, 'utf8');
    assert.ok(/no decision needs the owner/i.test(qtext), `QUESTIONS.md records the no-decision rule; content: ${qtext}`);
    assert.ok(qtext.includes(reason), `QUESTIONS.md records the reason; content: ${qtext}`);

    const check = runOk(root, env, ['questions', 'check'], 'questions check');
    assert.ok(check.stdout.includes('0 open'), `questions check passes with 0 open questions: ${check.stdout}`);

    const decisions = readJsonl(path.join(root, '.maestro', 'project', 'decisions.jsonl'));
    assert.strictEqual(decisions.length, 1, `exactly one decision-log entry was appended: ${JSON.stringify(decisions)}`);
    assert.ok(decisions[0].id, `the decision entry carries its D-NNN id: ${JSON.stringify(decisions[0])}`);
    assert.ok(
      typeof decisions[0].decision === 'string' && decisions[0].decision.trim() !== '',
      `the decision entry records a decision: ${JSON.stringify(decisions[0])}`,
    );

    runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
    runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
    runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  });
});
