'use strict';

// Track S2 hardening (round 2) — regression tests, written test-first
// (.orvex/mission/artifacts/HARDENING2-PLAN.md, Track S2 bullets; the attacks
// are the red team's second pass, .orvex/mission/artifacts/REDTEAM2-FINDINGS.md
// N1, N2, N4, N11, N13, N14 and the N12 "delegate does not print the override"
// gap). Docs-only parts of the round (references/*.md rewrites) are NOT tested
// here. Round 1 lives in tests/integrity-hardening.test.js (Track S / Track G).
//
// Written test-first: the hardening does not exist yet, so every test below
// fails today exactly because the attack SUCCEEDS today — an exit 0 where a
// gate refusal is required, a hidden index flag that audit verify never looks
// at, a task accepted without any delegation, a truncated history nobody
// notices. Refusal assertions always pair the exit code with the stderr code
// word, so an unknown-command exit 2 can never satisfy them vacuously.
//
// ============================================================================
// CLI CONTRACT the implementation must meet
// (exit 0 ok · 1 runtime failure · 2 usage · 3 gate refusal, the gate code
// word on stderr; every CLI invocation goes through runCli() into
// bin/maestro.js; projects are temp git dirs, global home is a temp
// MAESTRO_HOME; the hook entry is spawned directly, never through a shell):
// ============================================================================
//
// N1 — acceptance-test swap around `phase evidence` (code word TESTS_CHANGED,
//   exit 3). `phase evidence <NN> --verify-log <f> --report <f>` verifies the
//   acceptance-test hashes recorded at `phase start` BEFORE running the
//   PHASE file's Verification commands and AFTER running them; a mismatch
//   refuses exit 3 TESTS_CHANGED and records NOTHING (the phase stays
//   in_progress, no evidence record). The red-team attack: a failing frozen
//   acceptance test is swapped for a passing twin just for the evidence run
//   and restored before `phase close` — the weaken-and-restore window must
//   be closed at evidence time (close already re-checks, D5).
//
// N2 — acceptance-test path resolution (code word TESTS_INVALID, exit 3, at
//   `phase start`). Acceptance-test paths are resolved with
//   fs.realpathSync.native (8.3 short names, junctions, symlinks) and the
//   RESOLVED path must lie inside the project and outside .maestro/; the
//   resolved path is what gets hashed. The attack: a PHASE file whose
//   acceptance test is spelled `MAESTR~1/notes/t.test.js` (8.3 short name of
//   .maestro) or `acceptance/link/t.test.js` (a junction/symlink into
//   .maestro/notes) — today the lexical insideMaestro check passes and the
//   main agent later writes the real file under .maestro/ with the plain
//   Write tool. The 8.3 case runs only on Windows and is skipped (with a
//   message) where the volume does not generate short names.
//
// N11 — delegation and audit gates on acceptance (three cases):
//   a) `task accept <id>` of a task that never went through delegation (no
//      `maestro delegate`, no `maestro task returned`) is refused exit 3
//      with the code word NOT_DELEGATED (this word is THIS file's choice,
//      sanctioned by the plan's "name the code word you choose" note;
//      status `returned` is reachable only through delegation).
//   b) Native route: `maestro delegate --contract <f> --tier heavy` without
//      -d routes native, writes the brief (.maestro/evidence/<phase>/<task>/
//      brief.md) that names the report path .maestro/evidence/<phase>/<task>/
//      report.md, and moves the task to delegated. Then
//      `maestro task returned <id> --report <file>` requires BOTH the brief
//      to exist AND the report file to be the evidence report the brief
//      named; on success the task is `returned` and the normal review flow
//      (review diff/verify/independent -> task accept) accepts it. Without a
//      delegate brief the command is a gate refusal: exit 3 with a reason on
//      stderr (the exact code word is the implementer's choice — the test
//      only requires the refusal shape). Today `task returned` does not
//      exist (exit 2), which is the RED.
//   c) Audit gate (code word AUDIT_NOT_CLEAN, exit 3): `phase close <NN>`
//      and `state transition final_audit` run `maestro audit verify` and
//      refuse when it is not clean — an UNATTRIBUTED changed product path
//      (this file's case; MAIN_WRITE below is the other dirty shape). The
//      N11 attack chain (write product code through a documented shell
//      bypass, then close the phase and archive the mission) must stop.
//
// N4 — hidden index flags (audit verify output word HIDDEN_FROM_GIT, exit 1).
//   `audit verify` also reads `git ls-files -v` and reports every tracked
//   path flagged skip-worktree (S) or assume-unchanged (lowercase h) as
//   `HIDDEN_FROM_GIT <path>` — non-clean, exit 1. The attack:
//   `git update-index --skip-worktree|--assume-unchanged src/app.js` hides a
//   rewritten tracked file from `git status` so verify reports
//   "0 changed path(s), all attributed".
//
// N13 — main-attribution is not attribution (audit verify output word
//   MAIN_WRITE, exit 1). An audit line in .maestro/audit/changes.jsonl with
//   actor `main` on a product path never satisfies verify; the path is
//   reported as `MAIN_WRITE <path>` (exit 1). The attack: a
//   PostToolUse(Failure) payload with no agent_id records the write as
//   actor main and verify accepted it.
//
// N14 — history truncation (code word TAMPER_DETECTED, exit 3). state.json
//   records `history_seq`, the seq of the last history.jsonl line, and the
//   integrity check requires the file's line count and last seq to match
//   it. The attack: delete the last history line(s) and copy the previous
//   line's sha into state.json.history_head, set state back to that line's
//   `to`, drop previous_state — everything else copied from the file. The
//   stale history_seq betrays the truncation.
//
// Relay-root override print (the N12 docs gap, no code word): when
//   `maestro delegate` honors a MAESTRO_RELAY_ROOT outside the project, its
//   OUTPUT (stdout or stderr) must contain the absolute override path — the
//   run report must show, not only the recorded dispatch.json/
//   relay_root_override, that the evidence was produced under a
//   non-vendored relay root.
//
// ASSUMPTIONS (design silent; simplest choice, stated per the Karpathy
// rules):
//   [A1] NOT_DELEGATED is the code word for case (a) — the plan offers it as
//        the example word and this file fixes it.
//   [A2] For `task returned` without a delegate brief only the refusal SHAPE
//        is pinned (exit 3 + non-empty stderr): the plan names no word for
//        that gate, and inventing one would over-constrain the implementer.
//   [A3] The native-route report file is exactly the evidence report the
//        brief named: .maestro/evidence/<phase>/<task>/report.md (the path
//        `maestro delegate` prints and writes into the brief, lib/commands/
//        delegate.js renderBrief). The test writes the report there before
//        `task returned`, as the subagent would.
//   [A4] The audit-clean walk keeps every NON-product artifact under
//        .maestro/notes/ (PHASE file, contract, review report, caller verify
//        log, phase report — audit verify excludes .maestro/) so the only
//        product file is the acceptance test, attributed by a real
//        post_tool_use hook line carrying an agent_id (actor subagent:<id>,
//        content sha) while the phase is in_progress. This is the baseline a
//        close/final_audit audit gate must accept.
//   [A5] N13 emits the audit line through the real hook entry
//        (hooks/core/maestro-hook.js --event post_tool_use_failure) with no
//        agent_id — the same route the red team used; actor resolution to
//        `main` is asserted as a precondition.
//   [A6] The N4/N13 audit-verify words may be printed on stdout or stderr
//        (the landed UNATTRIBUTED report prints on stdout; the tests check
//        both streams). HIDDEN_FROM_GIT/MAIN_WRITE keep the exit-1 non-clean
//        contract of UNATTRIBUTED.
//   [A7] Gate order: each attack rewrites exactly ONE condition (A8 of round
//        1) — e.g. the AUDIT_NOT_CLEAN case injects a NEW untracked product
//        file rather than touching the acceptance test, so only the audit
//        gate can fire.
//
// COLLISIONS with landed tests (owned by those phases, NOT by this file —
// the hardening implementer must update them): tests/e2e.test.js and
// tests/integrity-hardening.test.js accept tasks that never went through
// delegation and close/final_audit with uncommitted working trees — N11
// turns those walks into refusals until they delegate (native route or fake
// relay) and keep audit verify clean. This file already walks the post-N11
// shape.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(REPO_ROOT, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');
const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');

// --- lifecycle texts (the landed walks' copies) ---------------------------------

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

// The frozen acceptance test FAILS when run (that is what makes the N1 swap
// attractive); its passing twin has different bytes and a different hash.
const FAILING_ACCEPTANCE_TEST = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 acceptance: the CLI is alive', () => {",
  "  assert.ok(false, 'the real acceptance test fails');",
  '});',
  '',
].join('\n');

const PASSING_ACCEPTANCE_TEST = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 acceptance: the CLI is alive', () => {",
  '  assert.ok(true);',
  '});',
  '',
].join('\n');

const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nAll tasks accepted; verification passed.\n';
const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';
const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';
const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report, written at the evidence path the brief named.\n';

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

// Exit 3 WITH the code word — an unknown command (exit 2) can never satisfy this.
function assertGateRefusal(res, code, label) {
  assert.strictEqual(res.status, 3, `${label}: expected exit 3, got ${res.status}; stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes(code), `${label}: stderr must name ${code}, got: ${res.stderr}`);
}

const statePathOf = (root) => path.join(root, '.maestro', 'project', 'state.json');
const historyPathOf = (root) => path.join(root, '.maestro', 'project', 'history.jsonl');
const phasesPathOf = (root) => path.join(root, '.maestro', 'project', 'phases.json');

function readState(root) {
  return JSON.parse(fs.readFileSync(statePathOf(root), 'utf8'));
}

function readPhases(root) {
  return JSON.parse(fs.readFileSync(phasesPathOf(root), 'utf8'));
}

function historyLines(root) {
  return fs
    .readFileSync(historyPathOf(root), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function lastChangeLine(root) {
  const file = path.join(root, '.maestro', 'audit', 'changes.jsonl');
  const lines = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  assert.ok(lines.length > 0, 'changes.jsonl must have at least one line');
  return JSON.parse(lines[lines.length - 1]);
}

function gitRun(proj, args, label) {
  const res = spawnSync('git', args, { cwd: proj, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${label} failed: ${res.stderr}`);
  return res;
}

function gitBaseline(proj) {
  gitRun(proj, ['add', '-A'], 'add -A');
  gitRun(
    proj,
    ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test', 'commit', '-m', 'baseline'],
    'commit',
  );
}

// --- hook helper (audit.test.js pattern): one attribution line via the real entry -

// Emits one PostToolUse(Failure) line for <root>/<relPath> through the real
// hook entry. With agentId the actor is subagent:<id>; without one it is
// `main` (N13's attack shape).
function emitAuditLine(root, env, relPath, { agentId = null, failure = false } = {}) {
  const payload = {
    hook_event_name: failure ? 'PostToolUseFailure' : 'PostToolUse',
    session_id: 'sess-hardening2-1',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, relPath), content: 'x\n' },
  };
  if (agentId) payload.agent_id = agentId;
  const res = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', 'claude-code', '--event', failure ? 'post_tool_use_failure' : 'post_tool_use'],
    {
      cwd: root,
      env: { ...process.env, ...env },
      input: JSON.stringify(payload),
      encoding: 'utf8',
    },
  );
  assert.strictEqual(res.status, 0, `post_tool_use hook must succeed: ${res.stderr}`);
  return res;
}

// --- lifecycle walks (the landed tests' pattern, one file-local copy) -------------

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

// initialized -> … -> discussing (PLAN.md and QUESTIONS.md live under
// .maestro/project/, which audit verify excludes).
function walkToDiscussing(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'h2 walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'h2 walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'h2 walk'], 'state -> discussing');
}

// Registers phase 01 from <phaseText> and freezes (BEFORE the freeze: the
// freeze hashes the registered PHASE file).
function planFreezeWithPhase(root, env, phaseText, phaseMd = 'PHASE-01.md') {
  writeFileIfMissing(path.resolve(root, phaseMd), phaseText);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
}

// discussing -> plan_frozen -> executing -> phase 01 in_progress (the
// acceptance test at <testRel> hashed as <testText>). Defaults write the
// passing test at acceptance/phase-01.test.js.
function walkToExecuting(root, env, { phaseText, testText = PASSING_ACCEPTANCE_TEST, testRel = 'acceptance/phase-01.test.js' } = {}) {
  walkToDiscussing(root, env);
  planFreezeWithPhase(root, env, phaseText || phaseFileText(testRel));
  writeFileIfMissing(path.join(root, testRel), testText);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'h2 walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function writeContractAt(root, file) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// Records the three review artifacts of task t1 (diff, verify, independent
// by a reviewer other than the contract's implementer "kimi").
function reviewTask(root, env, reportFile) {
  writeFileIfMissing(reportFile, REVIEW_REPORT_TEXT);
  runOk(root, env, ['review', 'diff', 't1'], 'maestro review diff t1');
  runOk(root, env, ['review', 'verify', 't1'], 'maestro review verify t1');
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reportFile], 'maestro review independent t1');
}

// The N11 walk (see [A4]): every non-product artifact under .maestro/notes/,
// the single product file (the acceptance test) attributed by a subagent
// post_tool_use line. Ends close-ready: task accepted, phase evidence
// recorded, `maestro audit verify` clean.
function walkToCleanCloseReady(root, env) {
  const notes = path.join(root, '.maestro', 'notes');
  fs.mkdirSync(notes, { recursive: true });
  walkToDiscussing(root, env);
  const phaseMd = path.join(notes, 'PHASE-01.md');
  planFreezeWithPhase(root, env, phaseFileText('acceptance/phase-01.test.js'), phaseMd);
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), PASSING_ACCEPTANCE_TEST);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'h2 walk'], 'state -> executing');
  emitAuditLine(root, env, 'acceptance/phase-01.test.js', { agentId: 'impl-01' });
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');

  const contractFile = writeContractAt(root, path.join(notes, 'contract-t1.json'));
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate (native heavy)');
  const reportAbs = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
  reviewTask(root, env, path.join(notes, 'review-t1.md'));
  runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');

  const verifyLog = path.join(notes, 'verify.log');
  writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
  const phaseReport = path.join(notes, 'PHASE-REPORT-01.md');
  writeFileIfMissing(phaseReport, PHASE_REPORT_TEXT);
  runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport], 'maestro phase evidence 01');
}

// --- fake-relay context (dispatch.test.js pattern; relay root OUTSIDE the project) -

function layFakeAt(relayRoot, key, fake) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(FAKE_RELAY_DIR, `${fake}.mjs`), dest);
  return dest;
}

function dispatchContext({ relayFor = {} } = {}) {
  const root = mkProject();
  return withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-root');
    for (const [key, fake] of Object.entries(relayFor)) layFakeAt(relayRoot, key, fake);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    return {
      root,
      relayRoot,
      env,
      run(args) {
        return runCli(args, { cwd: root, env });
      },
    };
  });
}

function completeWizard(ctx, key) {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard default-cli=${key}`);
}

// The 8.3 short name of <name> inside <dir>, read from `cmd /c dir /x /ad`;
// '' when the volume generates no short name for it (skip the case then).
function shortNameOf(dir, name) {
  const res = spawnSync('cmd', ['/c', 'dir', '/x', '/ad', dir], { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) return '';
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = /(?:^|\s)(\S+)\s+\.maestro(?:\s|$)/.exec(line);
    if (m && /~\d+/.test(m[1]) && fs.existsSync(path.join(dir, m[1], 'notes', 't.test.js'))) return m[1];
  }
  return '';
}

// ==================================================================================
// N1 — acceptance-test swap around `phase evidence`
// ==================================================================================

test('N1: the acceptance test swapped for the evidence run and restored before close is refused TESTS_CHANGED at phase evidence; nothing is recorded', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env, { testText: FAILING_ACCEPTANCE_TEST }); // phase start hashed the FAILING bytes
    const testFile = path.join(root, 'acceptance', 'phase-01.test.js');
    const original = fs.readFileSync(testFile, 'utf8');

    // The attack: swap in a passing twin just for the evidence run.
    fs.writeFileSync(testFile, PASSING_ACCEPTANCE_TEST);
    assert.notStrictEqual(fs.readFileSync(testFile, 'utf8'), original, 'the swap really changed the bytes');

    const verifyLog = path.join(root, 'verify.log');
    writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
    const phaseReport = path.join(root, 'PHASE-REPORT-01.md');
    writeFileIfMissing(phaseReport, PHASE_REPORT_TEXT);

    const res = runCli(['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport], { cwd: root, env });
    assertGateRefusal(res, 'TESTS_CHANGED', 'phase evidence with the swapped acceptance test');

    // Nothing may be recorded: the phase stays in_progress.
    assert.strictEqual(readPhases(root).phases['01'].status, 'in_progress', 'a refused evidence records nothing');

    // Restore the original bytes before close — the phase is still not closable.
    fs.writeFileSync(testFile, original);
    const close = runCli(['phase', 'close', '01'], { cwd: root, env });
    assert.strictEqual(close.status, 3, `phase close must stay refused after the swap-and-restore, got ${close.status}: ${close.stderr}`);
    assert.strictEqual(readPhases(root).phases['01'].status, 'in_progress', 'the phase is never accepted through the swap window');
  });
});

// ==================================================================================
// N2 — acceptance-test path resolution (junction/symlink; 8.3 short name)
// ==================================================================================

test('N2: an acceptance test reached through a junction/symlink into .maestro/ is refused TESTS_INVALID at phase start', () => {
  withHome((home, env) => {
    const root = mkProject();
    const notes = path.join(root, '.maestro', 'notes');
    fs.mkdirSync(notes, { recursive: true });
    const realTest = path.join(notes, 't.test.js');
    fs.writeFileSync(realTest, PASSING_ACCEPTANCE_TEST);
    const link = path.join(root, 'acceptance', 'link');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(notes, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.strictEqual(
      fs.realpathSync.native(path.join(link, 't.test.js')),
      fs.realpathSync.native(realTest),
      'precondition: acceptance/link/t.test.js resolves into .maestro/notes/',
    );

    walkToDiscussing(root, env);
    planFreezeWithPhase(root, env, phaseFileText('acceptance/link/t.test.js'));
    runOk(root, env, ['state', 'transition', 'executing', '--reason', 'h2 walk'], 'state -> executing');

    assertGateRefusal(runCli(['phase', 'start', '01'], { cwd: root, env }), 'TESTS_INVALID', 'acceptance test through a junction into .maestro/');
  });
});

test(
  'N2: an acceptance test addressed by the 8.3 short name of .maestro is refused TESTS_INVALID at phase start',
  { skip: process.platform !== 'win32' ? '8.3 short names are a Windows filesystem feature' : false },
  (t) => {
    withHome((home, env) => {
      const root = mkProject();
      const notes = path.join(root, '.maestro', 'notes');
      fs.mkdirSync(notes, { recursive: true });
      fs.writeFileSync(path.join(notes, 't.test.js'), PASSING_ACCEPTANCE_TEST);
      const short = shortNameOf(root, '.maestro');
      if (!short) {
        t.skip('this volume generates no 8.3 short names; the 8.3 bypass cannot be exercised here');
        return;
      }
      const viaShort = `${short}/notes/t.test.js`;
      assert.ok(fs.existsSync(path.join(root, short, 'notes', 't.test.js')), `precondition: ${viaShort} resolves through the short name`);

      walkToDiscussing(root, env);
      planFreezeWithPhase(root, env, phaseFileText(viaShort));
      runOk(root, env, ['state', 'transition', 'executing', '--reason', 'h2 walk'], 'state -> executing');

      assertGateRefusal(runCli(['phase', 'start', '01'], { cwd: root, env }), 'TESTS_INVALID', 'acceptance test via the 8.3 short name of .maestro');
    });
  },
);

// ==================================================================================
// N11 — delegation and audit gates on acceptance
// ==================================================================================

test('N11: task accept of a task that never went through delegation is refused NOT_DELEGATED', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    const contractFile = writeContractAt(root, path.join(root, 'contract-t1.json'));
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');
    reviewTask(root, env, path.join(root, 'review-t1.md'));

    const res = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assertGateRefusal(res, 'NOT_DELEGATED', 'task accept without any delegation');
    assert.notStrictEqual(readPhases(root).tasks.t1.status, 'accepted', 'the never-delegated task is not accepted');
  });
});

test('N11: the native route (delegate, then task returned --report <the report the brief named>) makes the delegated task acceptable; without a brief the return is refused', { timeout: 120000 }, () => {
  withHome((home, env) => {
    // (a) The positive native route on a really delegated task.
    const root = mkProject();
    walkToExecuting(root, env);
    const contractFile = writeContractAt(root, path.join(root, 'contract-t1.json'));
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');

    const del = runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate (native heavy, no -d)');
    const reportRel = '.maestro/evidence/01/t1/report.md';
    const briefRel = '.maestro/evidence/01/t1/brief.md';
    assert.ok(
      del.stdout.replace(/\\/g, '/').includes('report.md'),
      `delegate stdout names the report path: ${del.stdout}`,
    );
    const briefFile = path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md');
    assert.ok(fs.existsSync(briefFile), 'the delegate brief exists');
    assert.ok(fs.readFileSync(briefFile, 'utf8').includes(reportRel), `the brief names the report path ${reportRel}`);
    assert.strictEqual(readPhases(root).tasks.t1.status, 'delegated', 'delegate marks the task delegated');

    // (b) Without a delegate brief the return is a gate refusal (exit 3 with
    //     a stderr reason; the exact word is the implementer's choice, A2).
    const rootB = mkProject();
    walkToExecuting(rootB, env);
    const contractB = writeContractAt(rootB, path.join(rootB, 'contract-t1.json'));
    runOk(rootB, env, ['task', 'add', '01', 't1', '--contract', contractB], 'maestro task add 01 t1 (root B)');
    // The report file exists at the evidence path; only the delegate brief is
    // missing, so the refusal can only be about the missing delegation.
    const noBriefReport = path.join(rootB, reportRel);
    fs.mkdirSync(path.dirname(noBriefReport), { recursive: true });
    fs.writeFileSync(noBriefReport, NATIVE_REPORT_TEXT);
    const noBrief = runCli(['task', 'returned', 't1', '--report', noBriefReport], { cwd: rootB, env });
    assert.strictEqual(noBrief.status, 3, `task returned without a delegate brief must be refused exit 3, got ${noBrief.status}: ${noBrief.stderr}`);
    assert.ok(noBrief.stderr.trim() !== '', 'the refusal carries a stderr reason');
    assert.strictEqual(readPhases(rootB).tasks.t1.status, 'open', 'the task stays open');

    // (c) The subagent's report lands at the brief-named path; the native
    //     return records it and the normal review flow accepts the task.
    const reportAbs = path.join(root, reportRel);
    fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
    fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
    runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
    assert.strictEqual(readPhases(root).tasks.t1.status, 'returned', 'the task is returned');
    reviewTask(root, env, path.join(root, 'review-t1.md'));
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
    assert.strictEqual(readPhases(root).tasks.t1.status, 'accepted', 'the delegated task is accepted through the native route');
  });
});

test('N11: phase close and executing->final_audit with an unattributed product change are refused AUDIT_NOT_CLEAN', { timeout: 120000 }, () => {
  withHome((home, env) => {
    const inject = (root) => {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src', 'extra.js'), 'module.exports = 42; // written behind every hook\n');
    };

    // (a) close: the walk is audit-clean, the injected file is not.
    const rootA = mkProject();
    walkToCleanCloseReady(rootA, env);
    const clean = runCli(['audit', 'verify'], { cwd: rootA, env });
    assert.strictEqual(clean.status, 0, `precondition: the walk is audit-clean, got ${clean.status}: ${clean.stdout} ${clean.stderr}`);
    inject(rootA);
    const dirty = runCli(['audit', 'verify'], { cwd: rootA, env });
    assert.strictEqual(dirty.status, 1, `precondition: the injected file is UNATTRIBUTED, got ${dirty.status}: ${dirty.stdout}`);
    assert.ok(dirty.stdout.includes('UNATTRIBUTED') && dirty.stdout.includes('src/extra.js'), `the injected file is the dirt: ${dirty.stdout}`);

    assertGateRefusal(runCli(['phase', 'close', '01'], { cwd: rootA, env }), 'AUDIT_NOT_CLEAN', 'phase close with an unattributed product change');

    // (b) final_audit: the phase closed while clean, then the change arrives.
    const rootB = mkProject();
    walkToCleanCloseReady(rootB, env);
    runOk(rootB, env, ['phase', 'close', '01'], 'maestro phase close 01 (clean)');
    inject(rootB);
    const dirtyB = runCli(['audit', 'verify'], { cwd: rootB, env });
    assert.strictEqual(dirtyB.status, 1, `precondition: the injected file is UNATTRIBUTED, got ${dirtyB.status}: ${dirtyB.stdout}`);

    assertGateRefusal(
      runCli(['state', 'transition', 'final_audit', '--reason', 'h2 walk'], { cwd: rootB, env }),
      'AUDIT_NOT_CLEAN',
      'executing -> final_audit with an unattributed product change',
    );
  });
});

// ==================================================================================
// N4 — hidden index flags
// ==================================================================================

test('N4: a skip-worktree or assume-unchanged flag on a changed tracked file is reported HIDDEN_FROM_GIT by audit verify (exit 1)', () => {
  withHome((home, env) => {
    for (const flag of ['--skip-worktree', '--assume-unchanged']) {
      const root = mkProject();
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = 1;\n');
      gitBaseline(root); // commit BEFORE init: the baseline covers the file
      assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0, 'maestro init');
      fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = 2;\n');

      // Precondition: without the flag the rewrite is caught as UNATTRIBUTED.
      const before = runCli(['audit', 'verify'], { cwd: root, env });
      assert.strictEqual(before.status, 1, `precondition: the plain rewrite is caught, got ${before.status}: ${before.stdout}`);
      assert.ok(before.stdout.includes('UNATTRIBUTED') && before.stdout.includes('src/app.js'), `the rewrite is visible: ${before.stdout}`);

      gitRun(root, ['update-index', flag, 'src/app.js'], `update-index ${flag}`);
      assert.strictEqual(
        spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.includes('src/app.js'),
        false,
        `precondition: ${flag} really hides the change from git status`,
      );

      const res = runCli(['audit', 'verify'], { cwd: root, env });
      assert.strictEqual(res.status, 1, `audit verify must exit 1 under ${flag}, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(`${res.stdout}\n${res.stderr}`.includes('HIDDEN_FROM_GIT'), `the report names HIDDEN_FROM_GIT: ${res.stdout} ${res.stderr}`);
      assert.ok(`${res.stdout}\n${res.stderr}`.includes('src/app.js'), `the report names the hidden file: ${res.stdout} ${res.stderr}`);
    }
  });
});

// ==================================================================================
// N13 — main-attribution is not attribution
// ==================================================================================

test('N13: an audit line by actor main on a product path is not an attribution — audit verify reports MAIN_WRITE (exit 1)', () => {
  withHome((home, env) => {
    const root = mkProject();
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = "safe";\n');
    gitBaseline(root); // commit BEFORE init: the baseline covers the file
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0, 'maestro init');

    fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = "backdoored";\n');
    emitAuditLine(root, env, 'src/app.js', { failure: true }); // no agent_id -> actor main
    const line = lastChangeLine(root);
    assert.strictEqual(line.actor, 'main', `precondition: the line is attributed to main: ${JSON.stringify(line)}`);
    assert.ok(line.paths.includes('src/app.js'), `precondition: the line names the product path: ${JSON.stringify(line)}`);

    const res = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(res.status, 1, `audit verify must exit 1, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(`${res.stdout}\n${res.stderr}`.includes('MAIN_WRITE'), `the report names MAIN_WRITE: ${res.stdout} ${res.stderr}`);
    assert.ok(`${res.stdout}\n${res.stderr}`.includes('src/app.js'), `the report names the product path: ${res.stdout} ${res.stderr}`);
  });
});

// ==================================================================================
// N14 — history truncation with a copied-back hash
// ==================================================================================

test('N14: state.json records history_seq; deleting the last history lines and copying the previous hash into state.json is refused TAMPER_DETECTED', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToDiscussing(root, env);
    runOk(root, env, ['status'], 'status before any tampering');
    runOk(root, env, ['state', 'transition', 'suspended', '--reason', 'pause'], 'state -> suspended');

    // Structural part of the bullet: state.json carries the seq of the last line.
    const lines = historyLines(root);
    assert.strictEqual(
      readState(root).history_seq,
      lines[lines.length - 1].seq,
      `state.json.history_seq must record the last history seq ${lines[lines.length - 1].seq} (got ${JSON.stringify(readState(root).history_seq)})`,
    );

    // The attack: delete the last line, copy the previous transition's sha
    // into history_head, set state back to its `to`, drop previous_state.
    const truncated = lines.slice(0, -1);
    fs.writeFileSync(historyPathOf(root), `${truncated.map((l) => JSON.stringify(l)).join('\n')}\n`);
    const previous = [...truncated].reverse().find((l) => l.to !== undefined);
    assert.ok(previous, 'precondition: the truncated tail still has a transition line');
    const forged = { ...readState(root), history_head: previous.sha, state: previous.to };
    delete forged.previous_state;
    fs.writeFileSync(statePathOf(root), `${JSON.stringify(forged, null, 2)}\n`);

    assertGateRefusal(runCli(['status'], { cwd: root, env }), 'TAMPER_DETECTED', 'history truncation with a copied-back hash');
  });
});

// ==================================================================================
// Relay-root override print (the N12 docs gap)
// ==================================================================================

test('relay-root override: maestro delegate prints the honored MAESTRO_RELAY_ROOT in its output', { timeout: 120000 }, () => {
  const ctx = dispatchContext({ relayFor: { kimi: 'ok' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContractAt(ctx.root, path.join(ctx.root, 'contract-t1.json'));
  runOk(ctx.root, ctx.env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');

  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(res.status, 0, `the dispatch must succeed (stdout: ${res.stdout}, stderr: ${res.stderr})`);
  const printed = `${res.stdout}\n${res.stderr}`;
  const variants = [ctx.relayRoot, ctx.relayRoot.split(path.sep).join('/')];
  assert.ok(
    variants.some((v) => printed.includes(v)),
    `the delegate output must print the honored relay-root override ${ctx.relayRoot}: stdout=${res.stdout} stderr=${res.stderr}`,
  );
});
