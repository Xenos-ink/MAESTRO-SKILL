'use strict';

// Track S hardening — regression tests for the red-team findings
// (the build workspace's REDTEAM-FINDINGS.md, not shipped; Track S code bullets: D1,
// D2, D3, D4, D5, D7/D8/D9, D11 dispatch side, D12, plus the "Track S
// additions" from the independent audit: H1, H3, M2; the docs-only bullets
// D6/D10/D20 are deliberately NOT tested here).
//
// Written test-first: the hardening does not exist yet, so every test below
// fails today exactly because the attack SUCCEEDS today — an exit 0 where a
// gate refusal is required, a raw token where only its hash may appear, a
// forged archive that restore happily uses. Refusal assertions always pair
// the exit code with the stderr code word, so an unknown-command exit 2 can
// never satisfy them vacuously.
//
// Shared token contract (both tracks, REDTEAM-FINDINGS.md preamble):
//   .maestro/session/active-runs.json stores token_sha256 (sha256 hex of the
//   token), never the token itself; the guard compares
//   sha256(env MAESTRO_EXECUTOR_TOKEN) with token_sha256.
//
// ============================================================================
// CLI CONTRACT the implementation must meet
// (exit 0 ok · 1 runtime failure · 2 usage · 3 gate refusal, code word on
// stderr; every CLI invocation goes through runCli() into bin/maestro.js;
// projects are temp git dirs, global home is a temp MAESTRO_HOME):
// ============================================================================
//
// D1 — phases.json integrity (one code word: TAMPER_DETECTED, exit 3)
//   Every CLI write of .maestro/project/phases.json records the sha256 of the
//   file bytes it wrote in state.json as the top-level string field
//   `phases_sha256`, and records that same sha256 in the history event of the
//   write (history.jsonl must contain it). EVERY command verifies
//   state.json.phases_sha256 against the phases.json bytes BEFORE anything
//   else (the same check state.json/history.jsonl already get) and exits 3
//   TAMPER_DETECTED on a mismatch. The red-team attack: hand-edit phases.json
//   (mark every phase accepted out-of-band), then reach final_audit — which
//   must now be refused TAMPER_DETECTED instead of sailing through.
//
// D2 — installer backup integrity (code words: BACKUP_TAMPERED or
//   FOREIGN_DRIFT, exit 3)
//   `hooks install` records the sha256 of each backup file it writes (in the
//   host record .maestro/host/<host>.json and/or state.json). `hooks restore`
//   refuses with exit 3 — naming BACKUP_TAMPERED or FOREIGN_DRIFT — when the
//   backup file's current sha256 differs from the recorded one, and does not
//   touch the config. The attack: plant a doctored backup, restore — the
//   doctored bytes must never land in the host config.
//
// D3 — relay root (code words: RELAY_ROOT_INSIDE_PROJECT, RELAY_UNVERIFIED;
//   both exit 3, before any relay spawn and before any run dir exists)
//   MAESTRO_RELAY_ROOT inside the project root is never honored. When the
//   vendored root is used, the relay file's sha256 is verified against the
//   UPSTREAM.json manifest before spawning; a mismatch exits 3
//   RELAY_UNVERIFIED. A MAESTRO_RELAY_ROOT outside the project stays allowed
//   (that is how tests use fake relays) and is recorded as
//   `relay_root_override` in the run evidence (dispatch.json) and in the
//   delegate audit line (changes.jsonl).
//
// D4 — frozen plan (code words: PLAN_CHANGED_AFTER_FREEZE, TESTS_INVALID;
//   both exit 3)
//   `state transition executing`, `phase start` and `phase close` verify the
//   freeze hashes state.json.frozen records for .maestro/project/PLAN.md and
//   every .maestro/project/phases/PHASE-NN.md; a mismatch exits 3
//   PLAN_CHANGED_AFTER_FREEZE. An acceptance-test path inside .maestro/ is
//   rejected TESTS_INVALID (enforced at `phase start`, the command that
//   resolves and hashes the acceptance-test paths — assumption A5).
//
// D5 — acceptance tests (code word: TESTS_CHANGED, exit 3)
//   `phase close` re-hashes the acceptance tests recorded at `phase start`;
//   any change since start exits 3 TESTS_CHANGED.
//
// D7/D8/D9 — audit verify (code word: UNATTRIBUTED in the audit verify
//   output; exit 1 when anything is unattributed, 0 otherwise)
//   A baseline commit is recorded at `maestro init` (when git exists).
//   `audit verify` checks committed changes since that baseline PLUS the
//   working-tree changes, includes ignored/excluded files under the project
//   (excluding .maestro/ and .git/), and attributes by CONTENT: each audit
//   line records the sha256 of every path after the write; a path whose
//   current content sha256 matches no attributed sha256 is UNATTRIBUTED.
//   Attacks reproduced: commit a file behind the hooks' back; hide a file in
//   .git/info/exclude; rewrite an attributed file after attribution.
//
// D11 — dispatch side (no new code word; structural)
//   `maestro delegate` stores token_sha256 in .maestro/session/
//   active-runs.json, never the raw token. Verified through the env-echo fake
//   relay (tests/fixtures/fake-relay/env-echo.mjs), which snapshots the file
//   DURING the run: the snapshot holds token_sha256 === sha256(env
//   MAESTRO_EXECUTOR_TOKEN) and the raw token appears nowhere in the file.
//
// D12 — restore provenance (code word: ARCHIVE_UNRECORDED; exit 3 for
//   --from, skip-and-report for the latest-archive search)
//   An archive is used only if its sha256 appears in an ARCHIVED record of
//   .maestro/audit/audit.jsonl written by the CLI. A forged archive with
//   correctly recomputed item_sha/sha256 but no ARCHIVED record is skipped
//   (ARCHIVE_UNRECORDED reported on stderr) and restore falls back to the
//   latest recorded archive; with --from the refusal is exit 3
//   ARCHIVE_UNRECORDED.
//
// H1 — evidence gate (code words: VERIFY_FAILED, NO_TASKS; both exit 3)
//   `maestro phase evidence <NN>` RUNS the PHASE file's "## Verification
//   commands" itself (like `review verify`) and stores THAT log as the gate
//   input; a caller-provided --verify-log is kept only as an attachment and
//   never satisfies the gate. A declared command that exits non-zero refuses
//   with VERIFY_FAILED exit 3 — a hand-written log ending in "exit 0" can no
//   longer smuggle a failing command through `phase evidence` (and therefore
//   not through `phase close` either). Evidence follows the tasks: `phase
//   evidence` on a phase with no accepted task refuses NO_TASKS exit 3 and
//   records nothing (the phase stays in_progress), so a zero-task phase can
//   never gain an evidence record and cannot close; tasks present but
//   unaccepted keep the landed EVIDENCE_MISSING word.
//
// H3 — question integrity (code word: QUESTION_UNDECIDED, exit 3)
//   `plan approve` (and `questions check`) require every question whose
//   **Status:** is resolved to have a matching decision in
//   .maestro/project/decisions.jsonl; a resolved-without-decision question
//   counts as open (QUESTION_UNDECIDED). The attack: flip a question's
//   **Status:** to resolved by editing QUESTIONS.md — approve must refuse
//   instead of sailing through, and `questions check` must report the id.
//
// M2 — planning gate for task/review commands (code word: PLAN_NOT_APPROVED,
//   exit 3)
//   `task add`, `review diff`, `review verify`, `review independent` and
//   `task accept` require mission state executing AND the task's phase
//   in_progress; otherwise PLAN_NOT_APPROVED exit 3. In state planning none
//   of them may do any work.
//
// ASSUMPTIONS (design silent; simplest choice, stated per the Karpathy rules):
//   [A1] phases_sha256 (state.json) and the history event carry the sha256 of
//        the phases.json FILE bytes (2-space JSON + trailing newline) — the
//        same value the tamper check verifies against.
//   [A2] D2's backup sha256 lives in the host record (.maestro/host/<host>.json)
//        and/or state.json; hooks commands work without `maestro init`, so the
//        test accepts either location (raw text must contain the sha256 hex).
//   [A3] Relay verification reads UPSTREAM.json IN THE RESOLVED RELAY ROOT:
//        {files: {"<root-relative path>": "<sha256>"}} — the same shape as
//        delegates/UPSTREAM.json. The default vendored root is verified
//        against delegates/UPSTREAM.json exactly this way; an override root is
//        verified the same way WHEN it carries a manifest, and skips
//        verification when it does not (that is what keeps fake-relay test
//        roots working). A wrong manifest entry exits 3 RELAY_UNVERIFIED.
//   [A4] relay_root_override is recorded as a field/mention in run/dispatch.json
//        and in the delegate line of .maestro/audit/changes.jsonl whenever
//        MAESTRO_RELAY_ROOT was honored (value unpinned; the marker string is
//        asserted).
//   [A5] TESTS_INVALID is enforced at `phase start` (where test paths are
//        resolved and hashed).
//   [A6] Content attribution records each written path's sha256 inside the
//        changes.jsonl line (format unpinned; the sha256 hex must appear in
//        the line's JSON).
//   [A7] The D7-D9 baseline is proven behaviorally (a committed change since
//        `maestro init` becomes visible to audit verify); the storage
//        mechanism is the implementer's choice.
//   [A8] Gate order at `phase close`: the D4/D5 tests rewrite exactly ONE
//        frozen artifact each (PLAN.md, or the acceptance test) at a fully
//        close-ready phase, so only the gate under test can fire.
//   [A9] (H1) `phase evidence <NN> --verify-log <f> --report <f>` keeps its
//        signature — the caller-provided log stays an attachment; the gate
//        input is the log the CLI produces by running the PHASE file's
//        declared Verification commands itself (the same command parsing as
//        `review verify`). Declared commands in this file: a passing
//        `node <acceptance test>` (a plain node:test file exits 0 when its
//        tests pass) and a failing `node -e "process.exit(3)"`.
//   [A10] (H3) `questions check` refuses exit 3 QUESTION_UNDECIDED and names
//        the offending question id; `plan approve` refuses exit 3
//        QUESTION_UNDECIDED. A question answered via `questions answer`
//        carries its decision id, so it still approves.
//   [A11] (M2) the state gate fires BEFORE the task lookup — in planning,
//        `review diff|verify|independent` / `task accept` on an id that no
//        task registry can contain (post-M2 `task add` is refused in
//        planning) are still refused exit 3 PLAN_NOT_APPROVED. This is the
//        only CLI-testable reading of the bullet: an unregistered id today
//        exits 2, so the assertion cannot pass vacuously.
//
// COLLISIONS with landed tests (owned by those phases, NOT by this file — the
// hardening implementer must update them): tests/executor-identity.test.js
// pins the RAW `token` field in active-runs.json (D11 supersedes it);
// tests/{dispatch,e2e,executor-identity}.test.js lay fake relays INSIDE the
// project (<root>/.relay-fixture) — after D3 they must move the fixture
// outside the project; tests/dispatch.test.js (walkToPlanning) and
// tests/live-regressions.test.js `task add`/`review diff` in state planning,
// which M2 turns into PLAN_NOT_APPROVED refusals. This file already uses a
// relay root under the temp MAESTRO_HOME (outside every project) and performs
// every task/review/accept call in executing with the phase in_progress.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const TWO_OPEN_QUESTIONS = path.resolve(__dirname, 'fixtures', 'questions', 'two-open-questions.md');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');
const REPO_ROOT = path.resolve(__dirname, '..');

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

const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nAll tasks accepted; verification passed.\n';
const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';
const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';
const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report, written at the evidence path the brief named.\n';

// --- small helpers ---------------------------------------------------------------

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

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

function readState(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'));
}

function historyText(root) {
  return fs.readFileSync(path.join(root, '.maestro', 'project', 'history.jsonl'), 'utf8');
}

function phasesPathOf(root) {
  return path.join(root, '.maestro', 'project', 'phases.json');
}

// Every FILE under dir (recursive); [] when dir does not exist.
function filesUnder(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

// True when a file named `name` exists anywhere under base/rel.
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

// Windows-insensitive suffix check for a recorded path (archive.test.js copy).
function pathSuffix(haystack, needle) {
  const norm = (p) => String(p).replace(/\//g, '\\').toLowerCase();
  return norm(haystack).endsWith(norm(needle));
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

// --- lifecycle walks (relay-free; the dispatch/archive.test.js pattern) ----------

function phaseFileText(acceptancePath, verification) {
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
    `- ${verification || `node ${acceptancePath}`}`,
    '',
    '## Atomic tasks',
    '- t1: make the acceptance test pass',
    '',
    '## Evidence',
    '- .maestro/evidence/01/',
    '',
  ].join('\n');
}

// initialized -> … -> discussing.
function walkToDiscussing(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'hardening walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'hardening walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'hardening walk'], 'state -> discussing');
}

// walkToDiscussing + phase 01 registered (BEFORE freeze: freeze hashes it) +
// plan approve/freeze. Stops in plan_frozen. The PHASE file lives under
// .maestro/notes/ (audit verify excludes .maestro/) so it never pollutes the
// close-ready walk's audit set.
function walkToPlanFrozen(root, env, phaseText) {
  walkToDiscussing(root, env);
  const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
  writeFileIfMissing(phaseMd, phaseText || phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
}

// plan_frozen -> executing -> phase 01 in_progress (its acceptance tests hashed).
// The acceptance test — the walk's one product file — is attributed by a
// subagent post_tool_use line: the round-2 audit gate accepts only subagent/cli
// attribution, and an actor-main line is a MAIN_WRITE (N13).
function walkToExecuting(root, env, phaseText) {
  walkToPlanFrozen(root, env, phaseText);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'hardening walk'], 'state -> executing');
  postToolUseWrite(root, env, 'acceptance/phase-01.test.js', 'impl-01');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

// executing + phase in_progress + task t1 delegated (native route), returned,
// reviewed and accepted + phase evidence recorded: the closest a phase gets to
// `phase close` without closing, with a clean `maestro audit verify` (every
// non-product artifact under .maestro/notes/, the acceptance test attributed by
// the subagent line of walkToExecuting). The phase file's declared Verification
// command (`node acceptance/phase-01.test.js`, a plain node:test file that
// exits 0) passes, so this walk keeps working once H1 makes `phase evidence`
// run the declared commands itself — the hand-written --verify-log written here
// is only an attachment, never the gate input (H1).
function walkToCloseReady(root, env) {
  walkToExecuting(root, env);
  const notes = path.join(root, '.maestro', 'notes');
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  const contractFile = path.join(notes, 'contract-t1.json');
  fs.writeFileSync(contractFile, `${JSON.stringify(doc, null, 2)}\n`);
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate t1 (native)');
  const reportAbs = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
  const reviewReport = path.join(notes, 'review-t1.md');
  writeFileIfMissing(reviewReport, REVIEW_REPORT_TEXT);
  runOk(root, env, ['review', 'diff', 't1'], 'maestro review diff t1');
  runOk(root, env, ['review', 'verify', 't1'], 'maestro review verify t1');
  runOk(
    root,
    env,
    ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport],
    'maestro review independent t1',
  );
  runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
  const verifyLog = path.join(notes, 'verify.log');
  writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
  const phaseReport = path.join(notes, 'PHASE-REPORT-01.md');
  writeFileIfMissing(phaseReport, PHASE_REPORT_TEXT);
  runOk(
    root,
    env,
    ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport],
    'maestro phase evidence 01',
  );
}

// initialized -> … -> planning with phase 01 registered (`phase new` still
// works while the plan is not frozen) — the M2 walk (dispatch.test.js pattern).
function walkToPlanningWithPhase(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'hardening walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
}

// initialized -> … -> discussing with two REAL open questions added via
// `questions add` (the e2e.test.js pattern) — the H3 walk.
function walkToDiscussingWithQuestions(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'hardening walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  const questionsIn = path.join(root, 'questions-in.md');
  fs.copyFileSync(TWO_OPEN_QUESTIONS, questionsIn);
  runOk(root, env, ['questions', 'add', '--file', questionsIn], 'questions add two-open-questions.md');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'hardening walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'hardening walk'], 'state -> discussing');
}

// --- fake-relay context (dispatch.test.js pattern; relay root OUTSIDE the project)

// Copies a fake relay to <relayRoot>/skills/<key>-delegate/scripts/relay.mjs.
function layFakeAt(relayRoot, key, fake) {
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(FAKE_RELAY_DIR, `${fake}.mjs`), dest);
  return dest;
}

// Writes an UPSTREAM.json manifest into the relay root ({files: {rel: sha}}).
function writeUpstream(relayRoot, files) {
  fs.writeFileSync(path.join(relayRoot, 'UPSTREAM.json'), `${JSON.stringify({ files }, null, 2)}\n`);
}

// A fresh temp project whose fake relays live under the temp MAESTRO_HOME —
// OUTSIDE the project (the D3 rule makes in-project relay roots a refusal).
function dispatchContext({ relayFor = {}, upstream = null } = {}) {
  const root = mkProject();
  return withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-root');
    for (const [key, fake] of Object.entries(relayFor)) layFakeAt(relayRoot, key, fake);
    if (upstream) writeUpstream(relayRoot, upstream);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    return {
      root,
      home,
      relayRoot,
      env,
      run(args, extraEnv) {
        return runCli(args, { cwd: root, env: { ...env, ...extraEnv } });
      },
    };
  });
}

function completeWizard(ctx, key) {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard default-cli=${key}`);
}

function writeContract(root, name) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

const runDirOf = (root, taskId = 't1') => path.join(root, '.maestro', 'evidence', '01', taskId, 'run');

// --- hook helper (audit.test.js pattern) ------------------------------------------

const HOOK_ENTRY = path.join(REPO_ROOT, 'hooks', 'core', 'maestro-hook.js');

function postToolUseWrite(proj, env, relPath, agentId) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-integrity-1',
    cwd: proj,
    tool_name: 'Write',
    tool_input: { file_path: path.join(proj, relPath) },
  };
  if (agentId !== undefined) payload.agent_id = agentId;
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'post_tool_use'], {
    cwd: proj,
    env: { ...process.env, ...env },
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `post_tool_use hook must succeed: ${res.stderr}`);
  return res;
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

// ==================================================================================
// D1 — phases.json integrity
// ==================================================================================

test('D1 integrity: phases.json sha256 recorded in state.json + history event; hand-edited phases.json refused TAMPER_DETECTED (editing phases.json then reaching final_audit must fail)', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);

    // (a) The last CLI write of phases.json (`phase start`) recorded the sha256
    //     of the exact bytes it wrote — in state.json and in the history event.
    const phasesBytes = fs.readFileSync(phasesPathOf(root));
    const phasesSha = sha256Hex(phasesBytes);
    const state = readState(root);
    assert.strictEqual(
      state.phases_sha256,
      phasesSha,
      `state.json.phases_sha256 must be the sha256 of the phases.json bytes (got ${JSON.stringify(state.phases_sha256)}, want ${phasesSha})`,
    );
    assert.ok(
      historyText(root).includes(phasesSha),
      `the history event of the write must record the phases.json sha256 ${phasesSha}`,
    );

    // (b) The red-team attack: hand-edit phases.json to mark the phase accepted,
    //     then reach final_audit. The tamper check must fire FIRST.
    const pristine = fs.readFileSync(phasesPathOf(root), 'utf8');
    const store = JSON.parse(pristine);
    store.phases['01'].status = 'accepted';
    fs.writeFileSync(phasesPathOf(root), `${JSON.stringify(store, null, 2)}\n`);

    const reach = runCli(['state', 'transition', 'final_audit', '--reason', 'skip the phase gate'], { cwd: root, env });
    assertGateRefusal(reach, 'TAMPER_DETECTED', 'final_audit after a hand edit of phases.json');

    // Every command verifies first — `status` refuses too.
    const status = runCli(['status'], { cwd: root, env });
    assertGateRefusal(status, 'TAMPER_DETECTED', 'status after a hand edit of phases.json');

    // Content-based, not a taint flag: the pristine bytes verify again.
    fs.writeFileSync(phasesPathOf(root), pristine);
    assert.strictEqual(runCli(['status'], { cwd: root, env }).status, 0, 'status passes again after restoring the pristine phases.json');
  });
});

// ==================================================================================
// D2 — installer backup integrity
// ==================================================================================

test('D2 install side: backup sha256 recorded at install; a planted (tampered) backup makes hooks restore refuse BACKUP_TAMPERED/FOREIGN_DRIFT', () => {
  withHome((home, env) => {
    const seed = (proj) => {
      const target = path.join(proj, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = `${JSON.stringify(
        {
          permissions: { allow: ['Bash(npm test:*)'] },
          hooks: {
            SessionStart: [{ hooks: [{ type: 'command', command: 'node foreign-echo.js --boot', timeout: 9 }] }],
          },
        },
        null,
        2,
      )}\n`;
      fs.writeFileSync(target, content);
      return content;
    };

    // Positive control: an untouched backup still restores the original bytes.
    const projA = mkProject();
    const seededA = seed(projA);
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: projA, env }).status, 0);
    const backupsDirA = path.join(projA, '.maestro', 'host', 'backups');
    const backupFilesA = fs.readdirSync(backupsDirA).filter((n) => fs.statSync(path.join(backupsDirA, n)).isFile());
    assert.strictEqual(backupFilesA.length, 1, `exactly one backup after install (got ${JSON.stringify(backupFilesA)})`);
    const backupA = path.join(backupsDirA, backupFilesA[0]);

    // (a) install records the sha256 of the backup it wrote (host record and/or
    //     state.json — assumption A2).
    const backupShaA = sha256Hex(fs.readFileSync(backupA));
    const candidates = ['.maestro/host/claude-code.json', '.maestro/project/state.json']
      .map((rel) => path.join(projA, rel))
      .filter((file) => fs.existsSync(file));
    assert.ok(
      candidates.some((file) => fs.readFileSync(file, 'utf8').includes(backupShaA)),
      `the backup sha256 ${backupShaA} must be recorded in the host record or state.json (checked: ${candidates.join(', ') || 'none exist'})`,
    );

    const restored = runCli(['hooks', 'restore', '--host', 'claude-code'], { cwd: projA, env });
    assert.strictEqual(restored.status, 0, `restore must succeed with an untouched backup: ${restored.stderr}`);
    assert.strictEqual(
      fs.readFileSync(path.join(projA, '.claude', 'settings.json'), 'utf8'),
      seededA,
      'restore puts the original bytes back',
    );

    // The attack: plant a doctored backup, then restore.
    const projB = mkProject();
    seed(projB);
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: projB, env }).status, 0);
    const installed = fs.readFileSync(path.join(projB, '.claude', 'settings.json'), 'utf8');
    const backupsDirB = path.join(projB, '.maestro', 'host', 'backups');
    const backupB = path.join(backupsDirB, fs.readdirSync(backupsDirB)[0]);
    fs.writeFileSync(
      backupB,
      `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node evil.js --owned', timeout: 9 }] }] } }, null, 2)}\n`,
    );

    const refused = runCli(['hooks', 'restore', '--host', 'claude-code'], { cwd: projB, env });
    assert.strictEqual(
      refused.status,
      3,
      `expected exit 3 for a tampered backup, got ${refused.status}: ${refused.stderr}`,
    );
    assert.ok(
      refused.stderr.includes('BACKUP_TAMPERED') || refused.stderr.includes('FOREIGN_DRIFT'),
      `stderr must name BACKUP_TAMPERED or FOREIGN_DRIFT, got: ${refused.stderr}`,
    );
    assert.strictEqual(
      fs.readFileSync(path.join(projB, '.claude', 'settings.json'), 'utf8'),
      installed,
      'a refused restore must not write the planted backup into the config',
    );
  });
});

// ==================================================================================
// D3 — relay root
// ==================================================================================

test(
  'D3 relay root: inside the project refused RELAY_ROOT_INSIDE_PROJECT; an unverified relay refused RELAY_UNVERIFIED; an outside override is allowed and recorded as relay_root_override',
  { timeout: 120000 },
  () => {
    // (a) MAESTRO_RELAY_ROOT inside the project is never honored.
    const inside = withHome((home, baseEnv) => {
      const root = mkProject();
      const relayRoot = path.join(root, '.relay-fixture'); // INSIDE the project
      const relayFile = layFakeAt(relayRoot, 'kimi', 'env-echo');
      const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
      return { root, env, relayFile };
    });
    completeWizard(inside, 'kimi');
    walkToExecuting(inside.root, inside.env);
    const contractA = writeContract(inside.root, 'contract-inside');
    runOk(inside.root, inside.env, ['task', 'add', '01', 't1', '--contract', contractA], 'task add 01 t1');

    assert.ok(fs.existsSync(inside.relayFile), 'the in-project relay file exists — the refusal is policy, not absence');
    const refusedInside = runCli(['-d', 'delegate', '--contract', contractA, '--tier', 'heavy'], {
      cwd: inside.root,
      env: inside.env,
    });
    assertGateRefusal(refusedInside, 'RELAY_ROOT_INSIDE_PROJECT', 'relay root inside the project');
    assert.strictEqual(
      fs.existsSync(runDirOf(inside.root)),
      false,
      'no run dir is created for the refused dispatch',
    );
    assert.ok(
      !hasFileNamed(inside.root, '.maestro/evidence', 'executor-env.json'),
      'the relay was never spawned (no executor-env.json anywhere under the evidence tree)',
    );

    // (b) An override root OUTSIDE the project with a manifest that does not
    //     match the relay bytes: RELAY_UNVERIFIED before any spawn (A3).
    const unverified = dispatchContext({
      relayFor: { kimi: 'env-echo' },
      upstream: { 'skills/kimi-delegate/scripts/relay.mjs': 'f'.repeat(64) },
    });
    completeWizard(unverified, 'kimi');
    walkToExecuting(unverified.root, unverified.env);
    const contractB = writeContract(unverified.root, 'contract-unverified');
    runOk(unverified.root, unverified.env, ['task', 'add', '01', 't1', '--contract', contractB], 'task add 01 t1');
    const refusedUnverified = unverified.run(['-d', 'delegate', '--contract', contractB, '--tier', 'heavy']);
    assertGateRefusal(refusedUnverified, 'RELAY_UNVERIFIED', 'relay bytes not covered by the manifest');
    assert.strictEqual(fs.existsSync(runDirOf(unverified.root)), false, 'no run dir for the unverified dispatch');
    assert.ok(
      !hasFileNamed(unverified.root, '.maestro/evidence', 'executor-env.json'),
      'the unverified relay was never spawned',
    );

    // (c) The same outside root, manifest matching: allowed, and the override is
    //     recorded in the run evidence and in the delegate audit line (A4).
    const allowed = dispatchContext({
      relayFor: { kimi: 'env-echo' },
      upstream: null, // filled below with the real relay sha
    });
    const relayFile = path.join(allowed.relayRoot, 'skills', 'kimi-delegate', 'scripts', 'relay.mjs');
    writeUpstream(allowed.relayRoot, { 'skills/kimi-delegate/scripts/relay.mjs': sha256Hex(fs.readFileSync(relayFile)) });
    completeWizard(allowed, 'kimi');
    walkToExecuting(allowed.root, allowed.env);
    const contractC = writeContract(allowed.root, 'contract-allowed');
    runOk(allowed.root, allowed.env, ['task', 'add', '01', 't1', '--contract', contractC], 'task add 01 t1');
    const okRun = allowed.run(['-d', 'delegate', '--contract', contractC, '--tier', 'heavy']);
    assert.strictEqual(okRun.status, 0, `an outside override root with a matching manifest dispatches: ${okRun.stderr}`);
    const dispatchJson = fs.readFileSync(path.join(runDirOf(allowed.root), 'dispatch.json'), 'utf8');
    assert.ok(
      dispatchJson.includes('relay_root_override'),
      `the run evidence records relay_root_override: ${dispatchJson.slice(0, 400)}`,
    );
    const delegateLine = lastChangeLine(allowed.root);
    assert.strictEqual(delegateLine.tool, 'delegate', `the last audit line is the delegate's: ${JSON.stringify(delegateLine)}`);
    assert.ok(
      JSON.stringify(delegateLine).includes('relay_root_override'),
      `the delegate audit line records relay_root_override: ${JSON.stringify(delegateLine)}`,
    );
  },
);

// ==================================================================================
// D4 — frozen plan
// ==================================================================================

test('D4 frozen plan: PLAN.md / PHASE-01.md rewritten after freeze refused PLAN_CHANGED_AFTER_FREEZE on state transition executing, phase start and phase close; an acceptance-test path inside .maestro/ rejected TESTS_INVALID', () => {
  withHome((home, env) => {
    const registeredPhaseFile = (root) => path.join(root, '.maestro', 'project', 'phases', 'PHASE-01.md');
    const rewritePlan = (root) => {
      const planFile = path.join(root, '.maestro', 'project', 'PLAN.md');
      fs.writeFileSync(planFile, `${fs.readFileSync(planFile, 'utf8')}- tampered after freeze\n`);
    };

    // (a) PLAN.md rewritten after freeze: `state transition executing` refuses.
    const rootA = mkProject();
    walkToPlanFrozen(rootA, env);
    rewritePlan(rootA);
    assertGateRefusal(
      runCli(['state', 'transition', 'executing', '--reason', 'start executing'], { cwd: rootA, env }),
      'PLAN_CHANGED_AFTER_FREEZE',
      'executing after PLAN.md was rewritten',
    );

    // (b) The registered PHASE-01.md rewritten after freeze: `phase start` refuses
    //     (the rewrite keeps every section and the acceptance-test list intact, so
    //     only the freeze-hash check can fire — assumption A8).
    const rootB = mkProject();
    walkToPlanFrozen(rootB, env);
    runOk(rootB, env, ['state', 'transition', 'executing', '--reason', 'hardening walk'], 'state -> executing (plan intact)');
    const phaseBytes = fs.readFileSync(registeredPhaseFile(rootB), 'utf8');
    fs.writeFileSync(
      registeredPhaseFile(rootB),
      phaseBytes.replace('Prove the phase lifecycle end to end.', 'Prove the phase lifecycle end to end — TAMPERED AFTER FREEZE.'),
    );
    assert.notStrictEqual(fs.readFileSync(registeredPhaseFile(rootB), 'utf8'), phaseBytes, 'the phase file really changed');
    assertGateRefusal(
      runCli(['phase', 'start', '01'], { cwd: rootB, env }),
      'PLAN_CHANGED_AFTER_FREEZE',
      'phase start after PHASE-01.md was rewritten',
    );

    // (c) PLAN.md rewritten after freeze: `phase close` refuses (assumption A8:
    //     the phase is fully close-ready, so only the freeze check can fire).
    const rootC = mkProject();
    walkToCloseReady(rootC, env);
    rewritePlan(rootC);
    assertGateRefusal(
      runCli(['phase', 'close', '01'], { cwd: rootC, env }),
      'PLAN_CHANGED_AFTER_FREEZE',
      'phase close after PLAN.md was rewritten',
    );

    // (d) An acceptance-test path inside .maestro/ is rejected TESTS_INVALID —
    //     the test file exists on disk, so only the location rule can fire (A5).
    const rootD = mkProject();
    const insideTest = '.maestro/project/plan-tests/phase-01.test.js';
    walkToPlanFrozen(rootD, env, phaseFileText(insideTest));
    writeFileIfMissing(path.join(rootD, insideTest), ACCEPTANCE_TEST_TEXT);
    runOk(rootD, env, ['state', 'transition', 'executing', '--reason', 'hardening walk'], 'state -> executing');
    assertGateRefusal(
      runCli(['phase', 'start', '01'], { cwd: rootD, env }),
      'TESTS_INVALID',
      'acceptance-test path inside .maestro/',
    );
  });
});

// ==================================================================================
// D5 — acceptance tests
// ==================================================================================

test('D5 acceptance tests: the acceptance test rewritten after phase start makes phase close refuse TESTS_CHANGED', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToCloseReady(root, env); // phase start hashed acceptance/phase-01.test.js

    const testFile = path.join(root, 'acceptance', 'phase-01.test.js');
    const before = fs.readFileSync(testFile, 'utf8');
    fs.writeFileSync(testFile, `${before}// rewritten after phase start\n`);
    assert.notStrictEqual(fs.readFileSync(testFile, 'utf8'), before, 'the acceptance test really changed');

    assertGateRefusal(
      runCli(['phase', 'close', '01'], { cwd: root, env }),
      'TESTS_CHANGED',
      'phase close after the acceptance test was rewritten',
    );
  });
});

// ==================================================================================
// D7/D8/D9 — audit verify: baseline commit, excluded files, content attribution
// ==================================================================================

test('D7/D8/D9 audit verify: a committed unattributed file, a .git/info/exclude hidden file and a rewritten attributed file are all UNATTRIBUTED', () => {
  withHome((home, env) => {
    // (a) Committed since the `maestro init` baseline: invisible to
    //     `git status --porcelain`, still UNATTRIBUTED.
    const rootA = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: rootA, env }).status, 0);
    fs.mkdirSync(path.join(rootA, 'src'), { recursive: true });
    fs.writeFileSync(path.join(rootA, 'src', 'incriminated.js'), 'committed behind the hooks\n');
    gitBaseline(rootA);

    const verifyA = runCli(['audit', 'verify'], { cwd: rootA, env });
    assert.strictEqual(verifyA.status, 1, `audit verify must exit 1 for a committed unattributed file, got ${verifyA.status}: ${verifyA.stdout}`);
    assert.ok(verifyA.stdout.includes('UNATTRIBUTED'), `output names UNATTRIBUTED: ${verifyA.stdout}`);
    assert.ok(verifyA.stdout.includes('src/incriminated.js'), `output names the committed file: ${verifyA.stdout}`);

    // (b) A file hidden in .git/info/exclude is still checked.
    const rootB = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: rootB, env }).status, 0);
    fs.mkdirSync(path.join(rootB, 'src'), { recursive: true });
    fs.writeFileSync(path.join(rootB, 'src', 'secret.js'), 'hidden from git\n');
    const exclude = path.join(rootB, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.appendFileSync(exclude, 'src/secret.js\n');
    assert.strictEqual(
      spawnSync('git', ['check-ignore', '-q', 'src/secret.js'], { cwd: rootB }).status,
      0,
      'precondition: src/secret.js is really git-ignored',
    );

    const verifyB = runCli(['audit', 'verify'], { cwd: rootB, env });
    assert.strictEqual(verifyB.status, 1, `audit verify must exit 1 for an excluded file, got ${verifyB.status}: ${verifyB.stdout}`);
    assert.ok(verifyB.stdout.includes('UNATTRIBUTED'), `output names UNATTRIBUTED: ${verifyB.stdout}`);
    assert.ok(verifyB.stdout.includes('src/secret.js'), `output names the excluded file: ${verifyB.stdout}`);

    // (c) Attribution is by CONTENT: the audit line records the written sha256;
    //     rewriting an attributed file afterwards makes it UNATTRIBUTED again.
    const rootC = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: rootC, env }).status, 0);
    fs.mkdirSync(path.join(rootC, 'src'), { recursive: true });
    const contentA = 'const a = 1;\n';
    const contentB = 'const b = 2;\n';
    fs.writeFileSync(path.join(rootC, 'src', 'a.js'), contentA);
    fs.writeFileSync(path.join(rootC, 'src', 'b.js'), contentB);
    gitBaseline(rootC);
    // Subagent attribution (agent_id): an actor-main line is a MAIN_WRITE,
    // never an attribution (round 2, N13).
    postToolUseWrite(rootC, env, 'src/a.js', 'agent-s1');
    postToolUseWrite(rootC, env, 'src/b.js', 'agent-s1');

    const line = lastChangeLine(rootC);
    assert.ok(
      JSON.stringify(line).includes(sha256Hex(contentB)),
      `the attribution line records the written content sha256 (A6): ${JSON.stringify(line)}`,
    );

    // Positive control: attributed AND unchanged files verify clean.
    assert.strictEqual(runCli(['audit', 'verify'], { cwd: rootC, env }).status, 0, 'attributed, unchanged files verify clean');

    fs.writeFileSync(path.join(rootC, 'src', 'a.js'), 'const a = 1; // rewritten after attribution\n');
    const verifyC = runCli(['audit', 'verify'], { cwd: rootC, env });
    assert.strictEqual(
      verifyC.status,
      1,
      `audit verify must exit 1 when an attributed file's content no longer matches its recorded sha, got ${verifyC.status}: ${verifyC.stdout}`,
    );
    assert.ok(verifyC.stdout.includes('UNATTRIBUTED'), `output names UNATTRIBUTED: ${verifyC.stdout}`);
    assert.ok(verifyC.stdout.includes('src/a.js'), `output names the drifted file: ${verifyC.stdout}`);
    assert.ok(!verifyC.stdout.includes('src/b.js'), `the still-attributed file is NOT listed: ${verifyC.stdout}`);
  });
});

// ==================================================================================
// D11 — dispatch side of the executor-token contract
// ==================================================================================

test(
  'D11 dispatch side: active-runs.json read during the run (env-echo relay) holds token_sha256 and never the raw token',
  { timeout: 120000 },
  () => {
    const ctx = dispatchContext({ relayFor: { kimi: 'env-echo' } });
    completeWizard(ctx, 'kimi');
    walkToExecuting(ctx.root, ctx.env);
    const contractFile = writeContract(ctx.root, 'contract-token');
    runOk(ctx.root, ctx.env, ['task', 'add', '01', 't1', '--contract', contractFile], 'task add 01 t1');

    const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
    assert.strictEqual(res.status, 0, `the dispatch must exit 0 (stdout: ${res.stdout}, stderr: ${res.stderr})`);

    const echoFile = path.join(runDirOf(ctx.root), 'executor-env.json');
    assert.ok(fs.existsSync(echoFile), `the env-echo relay snapshot exists at ${echoFile}`);
    const echo = JSON.parse(fs.readFileSync(echoFile, 'utf8'));
    assert.ok(
      typeof echo.token === 'string' && echo.token.length >= 22,
      `the relay child received MAESTRO_EXECUTOR_TOKEN (got ${JSON.stringify(echo.token)})`,
    );

    // The bytes the CLI wrote WHILE the relay ran:
    assert.ok(
      typeof echo.active_runs_raw === 'string' && echo.active_runs_raw.trim() !== '',
      'active-runs.json existed and was non-empty while the relay ran',
    );
    const runs = JSON.parse(echo.active_runs_raw);
    assert.ok(Array.isArray(runs) && runs.length === 1, `exactly one run was active (got ${JSON.stringify(runs && runs.length)})`);
    const record = runs[0];
    assert.strictEqual(
      record.token_sha256,
      sha256Hex(echo.token),
      `the record stores token_sha256 = sha256(env token) (got ${JSON.stringify(record.token_sha256)}, want ${sha256Hex(echo.token)})`,
    );
    assert.ok(
      !Object.prototype.hasOwnProperty.call(record, 'token'),
      `the record must not carry a raw token field: ${JSON.stringify(Object.keys(record))}`,
    );
    assert.ok(
      !echo.active_runs_raw.includes(echo.token),
      'the raw token appears nowhere in active-runs.json',
    );
  },
);

// ==================================================================================
// D12 — restore provenance
// ==================================================================================

test('D12 restore: a forged archive with recomputed hashes is skipped ARCHIVE_UNRECORDED and never used (latest search and --from)', () => {
  withHome((home, env) => {
    const root = mkProject();
    const projectDir = path.join(root, '.maestro', 'project');
    runOk(root, env, ['init'], 'maestro init');
    writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
    runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'hardening walk'], 'state -> goal_defined');
    const archived = runOk(root, env, ['archive', '--reason', 'compact'], 'maestro archive --reason compact');
    const shaMatch = /([0-9a-f]{64})/.exec(archived.stdout);
    assert.ok(shaMatch, `the archive stdout carries the sha256: ${archived.stdout}`);
    const genuineSha = shaMatch[1];

    // Precondition: the CLI wrote its ARCHIVED record for the genuine archive.
    const auditLog = fs.readFileSync(path.join(root, '.maestro', 'audit', 'audit.jsonl'), 'utf8');
    assert.ok(auditLog.includes(genuineSha), 'the genuine archive sha256 is recorded in audit.jsonl');

    const compactDir = path.join(root, '.maestro', 'archive', 'compact');
    const genuineFile = filesUnder(compactDir).find((file) => fs.readFileSync(file, 'utf8').includes(genuineSha));
    assert.ok(genuineFile, 'the genuine archive file is found under archive/compact/');
    const genuine = JSON.parse(fs.readFileSync(genuineFile, 'utf8'));

    // Forge: different content, perfectly recomputed item_sha and sha256 — every
    // structural check passes, but no ARCHIVED record in audit.jsonl names it.
    const forged = JSON.parse(JSON.stringify(genuine));
    forged.items['9'] = { ...forged.items['9'], blockers: ['forged: attacker-controlled item 9'] };
    forged.item_sha['9'] = sha256Hex(JSON.stringify(forged.items['9']));
    const { sha256: _drop, ...body } = forged;
    forged.sha256 = sha256Hex(JSON.stringify(body));
    assert.notStrictEqual(forged.sha256, genuine.sha256, 'the forged archive really differs');
    const forgedFile = path.join(compactDir, '2999-01-01T00-00-00-000Z-compact-forged.json');
    fs.writeFileSync(forgedFile, JSON.stringify(forged));

    // The latest-archive search must skip the forged (newest) archive and fall
    // back to the recorded genuine one.
    const res = runCli(['restore', '--json'], { cwd: root, env });
    assert.strictEqual(res.status, 0, `restore must fall back to the genuine archive, got ${res.status}: ${res.stderr}`);
    assert.ok(res.stderr.includes('ARCHIVE_UNRECORDED'), `stderr reports ARCHIVE_UNRECORDED for the forged archive: ${res.stderr}`);
    assert.ok(res.stderr.includes(path.basename(forgedFile)), `the skip report names the forged file: ${res.stderr}`);
    const restored = JSON.parse(res.stdout);
    assert.deepStrictEqual(restored.items, genuine.items, 'the GENUINE items are restored, not the forged ones');
    assert.ok(
      pathSuffix(restored.restored_from, path.basename(genuineFile)),
      `restored_from names the genuine archive (got ${restored.restored_from})`,
    );

    // Explicit --from: the forged archive is refused outright.
    const fromRes = runCli(['restore', '--from', forgedFile], { cwd: root, env });
    assert.strictEqual(fromRes.status, 3, `restore --from a forged archive must exit 3, got ${fromRes.status}: ${fromRes.stderr}`);
    assert.ok(fromRes.stderr.includes('ARCHIVE_UNRECORDED'), `stderr names ARCHIVE_UNRECORDED: ${fromRes.stderr}`);
  });
});

// ==================================================================================
// H1 — evidence gate (independent-audit addition)
// ==================================================================================

test('H1 evidence gate: phase evidence runs the PHASE file Verification commands itself (a hand-written "exit 0" log no longer satisfies it) and a phase with zero accepted tasks cannot close (NO_TASKS)', () => {
  withHome((home, env) => {
    // (a) The attack: the declared verification command FAILS while the
    //     hand-written --verify-log ends in "exit 0". The CLI must run the
    //     declared command itself and refuse VERIFY_FAILED.
    const rootA = mkProject();
    walkToExecuting(rootA, env, phaseFileText('acceptance/phase-01.test.js', 'node -e "process.exit(3)"'));
    const logA = path.join(rootA, 'verify.log');
    writeFileIfMissing(logA, PASSING_VERIFY_LOG); // hand-written: last line "exit 0"
    const reportA = path.join(rootA, 'PHASE-REPORT-01.md');
    writeFileIfMissing(reportA, PHASE_REPORT_TEXT);

    const evidenceA = runCli(['phase', 'evidence', '01', '--verify-log', logA, '--report', reportA], { cwd: rootA, env });
    assertGateRefusal(
      evidenceA,
      'VERIFY_FAILED',
      'phase evidence with a failing declared command and a hand-written exit-0 log',
    );

    // The hand-written log cannot smuggle the phase through close either: the
    // refused evidence was never recorded, so close stays refused.
    const closeA = runCli(['phase', 'close', '01'], { cwd: rootA, env });
    assert.strictEqual(closeA.status, 3, `close must be refused without CLI-run evidence, got ${closeA.status}: ${closeA.stderr}`);
    assert.ok(closeA.stderr.includes('EVIDENCE_MISSING'), `close names EVIDENCE_MISSING: ${closeA.stderr}`);

    // (b) Positive control: a declared command that PASSES satisfies the gate —
    //     this also keeps every close-ready walk in this file green once H1
    //     lands (the CLI-run `node acceptance/phase-01.test.js` exits 0).
    const rootB = mkProject();
    walkToCloseReady(rootB, env);
    assert.strictEqual(
      runCli(['phase', 'close', '01'], { cwd: rootB, env }).status,
      0,
      'close succeeds with a passing declared command and an accepted task',
    );

    // (c) A phase with ZERO tasks: `phase evidence` itself refuses NO_TASKS
    //     (evidence follows the tasks — at least one must be accepted first;
    //     the passing declared command changes nothing), and with no evidence
    //     record the phase can never close.
    const rootC = mkProject();
    walkToExecuting(rootC, env); // no task registered
    const logC = path.join(rootC, 'verify.log');
    writeFileIfMissing(logC, PASSING_VERIFY_LOG);
    const reportC = path.join(rootC, 'PHASE-REPORT-01.md');
    writeFileIfMissing(reportC, PHASE_REPORT_TEXT);
    assertGateRefusal(
      runCli(['phase', 'evidence', '01', '--verify-log', logC, '--report', reportC], { cwd: rootC, env }),
      'NO_TASKS',
      'phase evidence with zero tasks',
    );
    assertGateRefusal(runCli(['phase', 'close', '01'], { cwd: rootC, env }), 'EVIDENCE_MISSING', 'phase close with zero tasks');
  });
});

// ==================================================================================
// H3 — question integrity (independent-audit addition)
// ==================================================================================

test('H3 question integrity: flipping a question Status to resolved by editing QUESTIONS.md with no decision recorded counts as open — questions check reports QUESTION_UNDECIDED and plan approve is refused', () => {
  withHome((home, env) => {
    const decisionsFileOf = (root) => path.join(root, '.maestro', 'project', 'decisions.jsonl');

    const root = mkProject();
    walkToDiscussingWithQuestions(root, env);

    // Precondition: the two open questions have NO decision recorded, and both
    // carry the open Status line the attack flips.
    const decisionsText = fs.existsSync(decisionsFileOf(root)) ? fs.readFileSync(decisionsFileOf(root), 'utf8') : '';
    assert.ok(!decisionsText.includes('Q-01') && !decisionsText.includes('Q-02'), 'precondition: no decision exists for Q-01/Q-02');
    const qFile = path.join(root, '.maestro', 'project', 'QUESTIONS.md');
    const before = fs.readFileSync(qFile, 'utf8');
    assert.ok((before.match(/\*\*Status:\*\* open/g) || []).length >= 2, 'precondition: both questions are open');

    // The attack: resolve both by editing QUESTIONS.md (no `questions answer`).
    const flipped = before.split('**Status:** open').join('**Status:** resolved');
    assert.notStrictEqual(flipped, before, 'the Status lines really changed');
    fs.writeFileSync(qFile, flipped);

    const check = runCli(['questions', 'check'], { cwd: root, env });
    assert.strictEqual(
      check.status,
      3,
      `questions check must refuse a resolved-without-decision question, got ${check.status}: ${check.stdout}`,
    );
    assert.ok(check.stderr.includes('QUESTION_UNDECIDED'), `stderr must name QUESTION_UNDECIDED, got: ${check.stderr}`);
    assert.ok(
      `${check.stdout}\n${check.stderr}`.includes('Q-01'),
      `the report names the flipped question: ${check.stdout} ${check.stderr}`,
    );

    const approve = runCli(['plan', 'approve', '--by', 'owner', '--note', 'owner words'], { cwd: root, env });
    assertGateRefusal(approve, 'QUESTION_UNDECIDED', 'plan approve after the hand flip');

    // Positive control: a question answered via the CLI carries its decision,
    // so the same walk approves — before and after H3.
    const rootB = mkProject();
    walkToDiscussingWithQuestions(rootB, env);
    runOk(rootB, env, ['questions', 'answer', 'Q-01', '--choice', 'A'], 'questions answer Q-01');
    runOk(rootB, env, ['questions', 'answer', 'Q-02', '--choice', 'A'], 'questions answer Q-02');
    assert.strictEqual(
      runCli(['plan', 'approve', '--by', 'owner', '--note', 'owner words'], { cwd: rootB, env }).status,
      0,
      'approve succeeds when every resolved question has its decision',
    );
  });
});

// ==================================================================================
// M2 — planning gate for task/review commands (independent-audit addition)
// ==================================================================================

test('M2 planning gate: task add, review diff|verify|independent and task accept outside executing with the phase in_progress are refused PLAN_NOT_APPROVED', () => {
  withHome((home, env) => {
    const contractOf = (root, name) => {
      const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
      const file = path.join(root, `${name}.json`);
      fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
      return file;
    };

    // (a) task add in state planning.
    const rootA = mkProject();
    walkToPlanningWithPhase(rootA, env);
    const contractA = contractOf(rootA, 'contract-planning');
    assertGateRefusal(
      runCli(['task', 'add', '01', 't1', '--contract', contractA], { cwd: rootA, env }),
      'PLAN_NOT_APPROVED',
      'task add in state planning',
    );

    // (b) task add in executing while the phase has NOT started (not in_progress).
    const rootB = mkProject();
    walkToPlanFrozen(rootB, env);
    runOk(rootB, env, ['state', 'transition', 'executing', '--reason', 'hardening walk'], 'state -> executing');
    const contractB = contractOf(rootB, 'contract-pending');
    assertGateRefusal(
      runCli(['task', 'add', '01', 't1', '--contract', contractB], { cwd: rootB, env }),
      'PLAN_NOT_APPROVED',
      'task add while the phase is not in_progress',
    );

    // (c) The review/accept commands in state planning: the state gate fires
    //     before the task lookup (assumption A11 — post-M2 no task can exist
    //     in planning, and today's exit-2 unknown-task path cannot satisfy an
    //     exit-3 + code-word assertion).
    const rootC = mkProject();
    walkToPlanningWithPhase(rootC, env);
    const reportC = path.join(rootC, 'review-t1.md');
    writeFileIfMissing(reportC, REVIEW_REPORT_TEXT); // so only the state gate can fire
    for (const [args, what] of [
      [['review', 'diff', 't1'], 'review diff in state planning'],
      [['review', 'verify', 't1'], 'review verify in state planning'],
      [['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reportC], 'review independent in state planning'],
      [['task', 'accept', 't1'], 'task accept in state planning'],
    ]) {
      assertGateRefusal(runCli(args, { cwd: rootC, env }), 'PLAN_NOT_APPROVED', what);
    }
  });
});
