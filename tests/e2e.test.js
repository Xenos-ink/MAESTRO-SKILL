'use strict';

// P12 — end-to-end integration test: the whole gated lifecycle driven through
// the landed CLI with a fake relay, plus a negative check at every gate
// (master mission §6.2–§6.4, §6.6–§6.9, §7/P12). This test owns no
// implementation: it proves the pieces of P1–P11 work together and fails as
// an integration defect wherever they do not.
//
// Every CLI invocation goes through runCli() (tests/helpers.js) into
// bin/maestro.js — the same entry the skill and the hosts use — with a temp
// git project, a temp MAESTRO_HOME (withHome), the discovery fixture
// (MAESTRO_DISCOVERED_FIXTURE = tests/fixtures/discovered-basic.json) and a
// fake relay behind MAESTRO_RELAY_ROOT (tests/fixtures/fake-relay/*.mjs
// copied to <MAESTRO_HOME>/relay-fixture/skills/<key>-delegate/scripts/
// relay.mjs — outside the project, which dispatch requires:
// RELAY_ROOT_INSIDE_PROJECT). No real agent CLI, no real home directory, no
// network. The hook tests spawn the real entry hooks/core/maestro-hook.js
// with payload fixtures from tests/fixtures/payloads/ (claude-code only —
// the VERIFIED payload shape).
//
// Exit codes (lib/cli/main.js): 0 ok · 1 runtime failure · 2 usage ·
// 3 gate refusal, the gate code word on stderr.
//
// Positive lifecycle walk (one test, explicit 120 s timeout):
//   maestro init
//   write .maestro/project/GOAL.md (non-empty)
//   maestro state transition goal_defined|analyzing|planning --reason e2e walk
//   write .maestro/project/PLAN.md + QUESTIONS.md (zero question blocks)
//   maestro plan submit            (planning gate: PLAN.md + questions check)
//   maestro questions check        exit 0
//   maestro state transition questions_open|discussing --reason e2e walk
//   write PHASE-01.md + acceptance/phase-01.test.js
//   maestro phase new 01 --file PHASE-01.md   (BEFORE freeze: freeze hashes it)
//   maestro plan approve --by owner --note "owner words"   performs
//     discussing→plan_approved itself; maestro plan freeze performs
//     plan_approved→plan_frozen itself (raw state transition on those two
//     edges is refused — see the gate test below)
//   maestro state transition executing --reason e2e walk
//   maestro phase start 01                      (pending → in_progress)
//   maestro task add 01 t1 --contract <file>    (tests/fixtures/contracts/valid.json copy)
//   maestro -d delegate --contract <file> --tier heavy
//     → exit 0; the fake relay (ok.mjs) runs; run/result.json has schema
//       delegate-relay.result.v1, status completed; brief.md written; stdout
//       (≤20 lines) names the evidence path; the task moves to returned
//   maestro review diff t1          (runs git diff itself, stores diff.patch)
//   maestro review verify t1        (runs field-7 commands itself: node -e "process.exit(0)")
//   maestro review independent t1 --reviewer reviewer-z --report <file>
//   maestro task accept t1          exit 0 (all three artifacts, verify passed)
//   write verify.log ("exit 0 node -e ..." + "exit 0") + PHASE-REPORT-01.md
//   maestro phase evidence 01 --verify-log <f> --report <f>   exit 0
//   maestro phase close 01          exit 0 (tasks accepted + intact evidence)
//   maestro state transition final_audit --reason e2e walk   exit 0 (gate:
//     every registered phase accepted)
//   maestro audit final --report <file> --reviewer reviewer-z --open-critical 0
//     exit 0 — records the independent final audit: the report is copied to
//     .maestro/project/FINAL-AUDIT.md and state.json.final_audit carries the
//     reviewer, open_critical and the sha256 of that copy (the full command
//     and gate contract is pinned by tests/final-gates.test.js)
//   maestro state transition reporting --reason e2e walk     exit 0 (gate:
//     a final audit is recorded with 0 open critical findings)
//   write .maestro/project/FINAL-REPORT.md (non-empty)
//   maestro archive --reason final  exit 0 — performs reporting→archived
//     (gate: FINAL-REPORT.md exists and is non-empty) and then writes the
//     final archive; one stdout line naming the archive path and its sha256;
//     the file lives under .maestro/archive/missions/<id>/, kind "final",
//     schema maestro-archive.v1, items 1..9, hashes recompute
//   at the end: state.json.state is archived; history.jsonl is one intact
//     hash chain (prev_sha links, seq, state.json.history_head = last sha,
//     state.json.state = last transition's `to`) and `maestro status` exits 0.
//
// Gate tests — one per §6.3/§6.6/§6.7/§6.9 gate, each named
// "gate: <what> is refused" and asserting BOTH the exit code and the code word
// on stderr (never vacuous):
//   plan approve with an open question        exit 3 QUESTIONS_OPEN
//   raw state transition to plan_approved     exit 3 ILLEGAL_TRANSITION (the
//     edge exists but is authorized only in-process by `plan approve`)
//   executing without a phase                 exit 3 NO_PHASES
//   phase start without tests on disk         exit 3 TESTS_MISSING
//   heavy delegate before the phase is in_progress   exit 3 PLAN_NOT_APPROVED,
//     no run dir created, the relay never spawned (the delegated task lives
//     in a SECOND phase that left in_progress the lifecycle way — t1
//     accepted, evidence recorded — because `task add` needs the phase
//     in_progress, M2)
//   task accept without independent review    exit 3 REVIEW_INCOMPLETE naming
//     the missing artifact ("independent")
//   independent review by the implementer     exit 3 REVIEWER_NOT_INDEPENDENT
//   phase close with tasks accepted but no evidence  exit 3 EVIDENCE_MISSING
//   final_audit while a phase is not accepted exit 3 PHASES_NOT_ACCEPTED
//   main-agent Write of a product file through the real hook entry
//     [A3] claude-code deny contract: exit 0 with stdout JSON
//     {"decision":"block","reason":...}, the reason names
//     MAIN_AGENT_PRODUCT_WRITE, and .maestro/audit/guard.log gains a line
//     naming the code word
//
//   (the §6.3 final gates — final_audit→reporting AUDIT_MISSING /
//   AUDIT_OPEN_CRITICAL, reporting→archived REPORT_MISSING, `maestro audit
//   final` and `maestro archive --reason final` — are pinned one refusal at a
//   time by tests/final-gates.test.js)
//
// Restore test (positive): pre_compact then session_start(source=compact)
// restores the same lifecycle state — the hook writes a hash-verified compact
// archive; after wiping .maestro/session, the session_start hook restores from
// it (restored_from records the archive sha256), injects a bounded summary
// naming the restored lifecycle state and the session memory, and leaves the
// canonical state untouched (hooks never write state.json/history.jsonl).
//
// ASSUMPTIONS (design silent or landed-divergent; recorded for the HANDOFF):
//   [A3] The guard gate "exit code" is the host's deny contract: claude-code
//        denies with exit 0 + decision:"block" (hooks/core/emit.js), so the
//        test asserts exit 0 AND the block decision AND the code word.
//   [A4] The pre_compact/session_start payloads use the claude-code shape
//        (snake_case on stdin), the VERIFIED host; one project per host is
//        covered by tests/hook-events.test.js.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const PAYLOADS_DIR = path.join(repoRoot, 'tests', 'fixtures', 'payloads');
const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');
const TWO_OPEN_QUESTIONS = path.resolve(__dirname, 'fixtures', 'questions', 'two-open-questions.md');

const ITEM_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const RESTORE_MARKER = 'p12-restore-marker: the compact restore must return this note';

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

const FINAL_AUDIT_REPORT_TEXT =
  '# FINAL AUDIT\n\nIndependent audit of the finished mission; no critical findings are open.\n';

const FINAL_REPORT_TEXT =
  '# FINAL REPORT\n\nThe mission is complete; results, evidence references and known limits are recorded.\n';

const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report, written at the evidence path the brief named.\n';

// --- small helpers -------------------------------------------------------------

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

function assertGateRefusal(res, code) {
  assert.strictEqual(res.status, 3, `exit 3 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr names ${code}: ${res.stderr}`);
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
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

// --- project paths ---------------------------------------------------------------

const projectDirOf = (root) => path.join(root, '.maestro', 'project');
const statePathOf = (root) => path.join(projectDirOf(root), 'state.json');
const historyPathOf = (root) => path.join(projectDirOf(root), 'history.jsonl');
const compactDirOf = (root) => path.join(root, '.maestro', 'archive', 'compact');
const missionsDirOf = (root) => path.join(root, '.maestro', 'archive', 'missions');
const guardLogPathOf = (root) => path.join(root, '.maestro', 'audit', 'guard.log');
const runDirOf = (root) => path.join(root, '.maestro', 'evidence', '01', 't1', 'run');

function readState(root) {
  return JSON.parse(fs.readFileSync(statePathOf(root), 'utf8'));
}

function readJsonl(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function historyLines(root) {
  return readJsonl(historyPathOf(root));
}

// True when hay names relPath in any form: forward slashes, the platform
// separator form, or absolute (lib/core/evidence.js rel() prints '/').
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

// The whole history.jsonl is one intact hash chain: prev_sha links, seq,
// every line's sha over its own fields, state.json.history_head = last sha,
// state.json.state = the last transition's `to` (the same rules
// history.verifyChain enforces on every command — re-checked here literally,
// because the contract asks for the prev_sha links and history_head).
function assertHistoryIntact(root, label) {
  const lines = historyLines(root);
  assert.ok(lines.length > 0, `${label}: history.jsonl is non-empty`);
  let prev = null;
  lines.forEach((line, i) => {
    assert.strictEqual(line.seq, i + 1, `${label}: seq at history line ${i + 1}`);
    assert.strictEqual(line.prev_sha, prev, `${label}: prev_sha link at history line ${i + 1}`);
    const { sha, ...fields } = line;
    assert.strictEqual(sha, sha256Hex(JSON.stringify(fields)), `${label}: sha at history line ${i + 1}`);
    prev = sha;
  });
  const stateObj = readState(root);
  assert.strictEqual(stateObj.history_head, lines[lines.length - 1].sha, `${label}: history_head is the last sha`);
  const lastTransition = [...lines].reverse().find((line) => line.to !== undefined);
  assert.strictEqual(stateObj.state, lastTransition.to, `${label}: state.json matches the last transition`);
  return stateObj;
}

// --- lifecycle walks (the landed tests' pattern, one file-local copy) ---------

function phaseFileText(acceptancePath, id = '01') {
  return [
    `# PHASE-${id} — Demo phase`,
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
    `- .maestro/evidence/${id}/`,
    '',
  ].join('\n');
}

// initialized → … → discussing via the P2/P3 commands. With answerAll, both
// fixture questions are answered so only the in-process authorization can
// refuse an approval (used by the raw-transition gate test).
function walkToDiscussing(root, env, { answerAll = false } = {}) {
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDirOf(root), 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'e2e walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDirOf(root), 'PLAN.md'), PLAN_TEXT);
  const questionsIn = path.join(root, 'questions-in.md');
  fs.copyFileSync(TWO_OPEN_QUESTIONS, questionsIn);
  runOk(root, env, ['questions', 'add', '--file', questionsIn], 'questions add two-open-questions.md');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'e2e walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'e2e walk'], 'state -> discussing');
  if (answerAll) {
    runOk(root, env, ['questions', 'answer', 'Q-01', '--choice', 'A'], 'questions answer Q-01');
    runOk(root, env, ['questions', 'answer', 'Q-02', '--choice', 'A'], 'questions answer Q-02');
  }
}

function walkToPlanFrozen(root, env) {
  walkToDiscussing(root, env, { answerAll: true });
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
}

// walkToPlanFrozen + executing + phase 01 registered from PHASE-01.md, with
// the acceptance-test file on disk unless writeAcceptanceTest is false (the
// phase-start gate test — the walk then also skips `phase start`, which would
// hit that same gate). The phase ends in_progress: task add (M2) and CLI/heavy
// delegation both need that.
function walkToExecuting(root, env, { writeAcceptanceTest = true } = {}) {
  walkToDiscussing(root, env, { answerAll: true });
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  if (writeAcceptanceTest) {
    writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  }
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'e2e walk'], 'state -> executing');
  if (writeAcceptanceTest) runOk(root, env, ['phase', 'start', '01'], 'phase start 01');
}

// The no-phase-in_progress walk for the delegation gate test: a SECOND phase
// is registered before the freeze (a frozen plan admits no new phase) and
// started — `task add` needs the phase in_progress (M2), so the tasks must
// live in a started phase — and then moved out of in_progress the lifecycle
// way: t1 is delegated, returned, reviewed and accepted, and only then is the
// phase evidence recorded (the NO_TASKS gate refuses it any earlier).
// PHASE-01 is never started, so the walk ends executing with NO phase
// in_progress while the open task t2 still lives in phase 02.
function walkToExecutingNoPhaseInProgress(root, env, { t1Contract, t2Contract }) {
  walkToDiscussing(root, env, { answerAll: true });
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'PHASE-02.md'), phaseFileText('acceptance/phase-02.test.js', '02'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-02.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'phase new 01');
  runOk(root, env, ['phase', 'new', '02', '--file', 'PHASE-02.md'], 'phase new 02');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'e2e walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '02'], 'phase start 02');
  runOk(root, env, ['task', 'add', '02', 't1', '--contract', t1Contract], 'task add 02 t1');
  runOk(root, env, ['task', 'add', '02', 't2', '--contract', t2Contract], 'task add 02 t2');
  delegateAndReturn(root, env, t1Contract, 't1', '02');
  reviewTask(root, env, 't1');
  runOk(root, env, ['task', 'accept', 't1'], 'task accept t1');
  const verifyLog = path.join(root, 'verify.log');
  writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
  const report = path.join(root, 'PHASE-REPORT-02.md');
  writeFileIfMissing(report, PHASE_REPORT_TEXT);
  runOk(root, env, ['phase', 'evidence', '02', '--verify-log', verifyLog, '--report', report], 'phase evidence 02');
}

// Variant of tests/fixtures/contracts/valid.json written into the project
// (under .maestro/notes/, which audit verify excludes).
function writeContract(root, name, patch = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  Object.assign(doc, patch);
  const file = path.join(root, '.maestro', 'notes', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

function addTask(root, env, contractFile) {
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], `task add 01 t1 (${contractFile})`);
}

// Native delegation route (hardening round 2, N11), for walks without a relay:
// `maestro delegate` without -d writes the brief, the test writes the report
// at the evidence path the brief named (as the subagent would), then
// `maestro task returned` records the return — the only route through which
// `task accept` stays allowed.
function delegateAndReturn(root, env, contractFile, taskId = 't1', phaseId = '01') {
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], `maestro delegate ${taskId} (native)`);
  const reportAbs = path.join(root, '.maestro', 'evidence', phaseId, taskId, 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', taskId, '--report', reportAbs], `maestro task returned ${taskId}`);
}

// One subagent post_tool_use attribution line for <root>/<relPath> through the
// real hook entry: the round-2 audit gates of `phase close` and
// executing -> final_audit accept only subagent/cli attribution, and an
// actor-main line is a MAIN_WRITE (N13) — so a walk's product files are
// attributed by subagent lines.
function emitSubagentWrite(root, env, relPath) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-e2e-impl-1',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, relPath), content: 'x\n' },
    agent_id: 'impl-01',
  };
  const res = runHook('claude-code', 'post_tool_use', payload, { cwd: root, env });
  assert.strictEqual(res.status, 0, `post_tool_use hook must succeed: ${res.stderr}`);
}

// Record diff + verify + independent unless a flag is false (the accept gate
// is then tested one artifact at a time). The report lives under
// .maestro/notes/ so it stays out of the audit verify set.
function reviewTask(root, env, taskId, { diff = true, verify = true, independent = true } = {}) {
  const reportFile = path.join(root, '.maestro', 'notes', `review-${taskId}.md`);
  writeFileIfMissing(reportFile, REVIEW_REPORT_TEXT);
  if (diff) runOk(root, env, ['review', 'diff', taskId], `review diff ${taskId}`);
  if (verify) runOk(root, env, ['review', 'verify', taskId], `review verify ${taskId}`);
  if (independent) {
    runOk(
      root,
      env,
      ['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', reportFile],
      `review independent ${taskId}`,
    );
  }
}

// --- fake-relay context (the dispatch.test.js pattern) --------------------------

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

// --- hook helpers (the guard.test.js pattern) -----------------------------------

// Spawn the real hook entry with spawnSync, no shell; the JSON payload on stdin.
function runHook(host, event, payload, { cwd, env } = {}) {
  const result = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', host, '--event', event],
    {
      cwd,
      env: env === undefined ? process.env : { ...process.env, ...env },
      input: JSON.stringify(payload),
      encoding: 'utf8',
    },
  );
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function loadPayload(host, name) {
  return JSON.parse(fs.readFileSync(path.join(PAYLOADS_DIR, host, `${name}.json`), 'utf8'));
}

// PROJECT_ROOT becomes the temp project; relative file paths become absolute
// inside it (hosts send absolute paths).
function realize(payload, proj) {
  const copy = JSON.parse(JSON.stringify(payload));
  copy.cwd = proj;
  const input = copy.tool_input;
  if (input && typeof input.file_path === 'string' && input.file_path.length > 0) {
    input.file_path = path.join(proj, input.file_path);
  }
  return copy;
}

let hookSessionSeq = 0;
function mkLifecyclePayload(event, eventName, proj, extra = {}) {
  hookSessionSeq += 1;
  return { hook_event_name: eventName, session_id: `sess-p12-e2e-${hookSessionSeq}`, cwd: proj, ...extra };
}

function guardLogLines(root) {
  try {
    return fs
      .readFileSync(guardLogPathOf(root), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '');
  } catch {
    return [];
  }
}

// Re-parses an archive file and recomputes every hash (§6.8 definitions).
function verifiedArchive(file, label) {
  const archive = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(archive.schema, 'maestro-archive.v1', `${label}: schema is maestro-archive.v1`);
  assert.ok(!Number.isNaN(Date.parse(archive.ts)), `${label}: ts parses as a date — ${archive.ts}`);
  assert.deepStrictEqual(Object.keys(archive.items).sort(), ITEM_KEYS, `${label}: items carry exactly the keys 1..9`);
  assert.deepStrictEqual(Object.keys(archive.item_sha).sort(), ITEM_KEYS, `${label}: item_sha carries exactly the keys 1..9`);
  const { sha256: recorded, ...rest } = archive;
  assert.strictEqual(
    recorded,
    sha256Hex(JSON.stringify(rest)),
    `${label}: sha256 recomputes over the archive minus its own sha256 field`,
  );
  for (const key of ITEM_KEYS) {
    assert.strictEqual(
      archive.item_sha[key],
      sha256Hex(JSON.stringify(archive.items[key])),
      `${label}: item_sha[${key}] recomputes over item ${key}`,
    );
  }
  return archive;
}

// The one file under dir whose archive carries exactly this sha256.
function archiveWithSha(dir, sha, label) {
  const hits = filesUnder(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => ({ file, archive: JSON.parse(fs.readFileSync(file, 'utf8')) }))
    .filter((entry) => entry.archive.sha256 === sha);
  assert.strictEqual(hits.length, 1, `${label}: exactly one archive file under ${dir} carries sha256 ${sha} (found ${hits.length})`);
  return hits[0].file;
}

// --- the positive lifecycle ------------------------------------------------------

test(
  'full lifecycle: init -> goal -> questions -> plan approve/freeze -> phase -> delegate heavy -d via fake relay -> review diff/verify/independent -> task accept -> phase evidence/close -> final_audit -> reporting -> archive final',
  { timeout: 120000 },
  () => {
    const ctx = context({ relayFor: { kimi: 'ok' } });
    const { root, env } = ctx;
    completeWizard(ctx, 'kimi');

    runOk(root, env, ['init'], 'maestro init');
    writeFileIfMissing(path.join(projectDirOf(root), 'GOAL.md'), GOAL_TEXT);
    for (const to of ['goal_defined', 'analyzing', 'planning']) {
      runOk(root, env, ['state', 'transition', to, '--reason', 'e2e walk'], `state -> ${to}`);
    }
    writeFileIfMissing(path.join(projectDirOf(root), 'PLAN.md'), PLAN_TEXT);
    writeFileIfMissing(path.join(projectDirOf(root), 'QUESTIONS.md'), QUESTIONS_TEXT);
    runOk(root, env, ['plan', 'submit'], 'plan submit');
    runOk(root, env, ['questions', 'check'], 'questions check');
    runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'e2e walk'], 'state -> questions_open');
    runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'e2e walk'], 'state -> discussing');
    // Round-2 walk shape (tests/integrity-hardening2.test.js [A4]): every
    // non-product artifact under .maestro/notes/ (audit verify excludes
    // .maestro/) and the acceptance test attributed by a subagent line, so the
    // audit gates of `phase close` and executing -> final_audit pass.
    const notes = path.join(root, '.maestro', 'notes');
    fs.mkdirSync(notes, { recursive: true });
    const phaseMd = path.join(notes, 'PHASE-01.md');
    writeFileIfMissing(phaseMd, phaseFileText('acceptance/phase-01.test.js'));
    writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
    // Before freeze: freeze records the sha256 of PLAN.md and every PHASE-NN.md.
    runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'phase new 01');
    runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
    runOk(root, env, ['plan', 'freeze'], 'plan freeze');
    runOk(root, env, ['state', 'transition', 'executing', '--reason', 'e2e walk'], 'state -> executing');
    emitSubagentWrite(root, env, 'acceptance/phase-01.test.js');
    runOk(root, env, ['phase', 'start', '01'], 'phase start 01');

    const contractFile = writeContract(root, 'contract-t1', { scope: ['src/util.js', 'touched-by-relay.txt'] });
    addTask(root, env, contractFile);

    // Heavy delegation through the fake relay (no real agent CLI).
    const del = runOk(root, env, ['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], 'delegate heavy -d');
    const lines = del.stdout.split(/\r?\n/).filter((line) => line.trim() !== '');
    assert.ok(lines.length <= 20, `delegate stdout stays within 20 lines (got ${lines.length}): ${del.stdout}`);
    assert.ok(
      mentionsPath(del.stdout, root, '.maestro/evidence/01/t1'),
      `delegate stdout names the evidence path: ${del.stdout}`,
    );
    assert.ok(fs.existsSync(path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md')), 'brief.md written from the contract');
    const resultJson = JSON.parse(fs.readFileSync(path.join(runDirOf(root), 'result.json'), 'utf8'));
    assert.strictEqual(resultJson.schema, 'delegate-relay.result.v1');
    assert.strictEqual(resultJson.status, 'completed');
    assert.ok(fs.existsSync(path.join(runDirOf(root), 'stdout.txt')), 'run/stdout.txt keeps the relay output');
    assert.ok(fs.existsSync(path.join(root, 'touched-by-relay.txt')), 'the fake relay touched its file inside the project');

    const reviewReport = path.join(notes, 'review-t1.md');
    writeFileIfMissing(reviewReport, REVIEW_REPORT_TEXT);
    runOk(root, env, ['review', 'diff', 't1'], 'review diff t1');
    runOk(root, env, ['review', 'verify', 't1'], 'review verify t1');
    runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport], 'review independent t1');
    runOk(root, env, ['task', 'accept', 't1'], 'task accept t1');

    const verifyLog = path.join(notes, 'verify.log');
    writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
    const phaseReport = path.join(notes, 'PHASE-REPORT-01.md');
    writeFileIfMissing(phaseReport, PHASE_REPORT_TEXT);
    runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport], 'phase evidence 01');
    runOk(root, env, ['phase', 'close', '01'], 'phase close 01');

    runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 'e2e walk'], 'state -> final_audit');

    // The independent final audit: reviewer-z differs from the accepted task's
    // implementer (kimi in the contract fixture); 0 open critical findings.
    const finalAuditReport = path.join(notes, 'final-audit-report.md');
    writeFileIfMissing(finalAuditReport, FINAL_AUDIT_REPORT_TEXT);
    runOk(
      root,
      env,
      ['audit', 'final', '--report', finalAuditReport, '--reviewer', 'reviewer-z', '--open-critical', '0'],
      'audit final',
    );
    runOk(root, env, ['state', 'transition', 'reporting', '--reason', 'e2e walk'], 'state -> reporting');
    writeFileIfMissing(path.join(projectDirOf(root), 'FINAL-REPORT.md'), FINAL_REPORT_TEXT);

    const final = runOk(root, env, ['archive', '--reason', 'final'], 'archive --reason final');
    const finalLines = final.stdout.replace(/\r\n/g, '\n').trim().split('\n');
    assert.strictEqual(finalLines.length, 1, `archive stdout is exactly one line — stdout: ${final.stdout.trim()}`);
    const shaMatch = /([0-9a-f]{64})/.exec(finalLines[0]);
    assert.ok(shaMatch, `the stdout line carries the archive sha256 — stdout: ${finalLines[0]}`);
    const finalFile = archiveWithSha(missionsDirOf(root), shaMatch[1], 'final archive');
    assert.ok(finalLines[0].includes(path.basename(finalFile)), `the stdout line names the archive path — stdout: ${finalLines[0]}`);
    const finalArchive = verifiedArchive(finalFile, 'final archive');
    assert.strictEqual(finalArchive.kind, 'final', 'the mission archive has kind final');
    assert.strictEqual(finalArchive.items['2'].state, 'reporting', 'item 2 snapshots the reporting lifecycle state (the archive is written before the transition)');

    // The hash-chained history is intact at the end, and every command still agrees.
    const stateObj = assertHistoryIntact(root, 'end of lifecycle');
    assert.strictEqual(stateObj.state, 'archived', 'the mission ends in archived');
    const historyTail = historyLines(root);
    assert.strictEqual(
      historyTail[historyTail.length - 1].reason,
      `maestro archive --reason final: ${path.relative(root, finalFile).split(path.sep).join('/')} sha256 ${shaMatch[1]}`,
      'the archived transition names the final archive path and sha256',
    );
    assert.strictEqual(stateObj.final_audit.reviewer, 'reviewer-z', 'the final audit record survives in the project state');
    assert.strictEqual(stateObj.final_audit.open_critical, 0, 'the final audit recorded 0 open critical findings');
    assert.strictEqual(runCli(['status'], { cwd: root, env }).status, 0, 'maestro status still exits 0 at the end');
  },
);

// --- the gates --------------------------------------------------------------------

test('gate: plan approve with an open question is refused', () => {
  inProject((root, env) => {
    walkToDiscussing(root, env, { answerAll: false });
    const before = historyLines(root).length;

    const res = runCli(['plan', 'approve', '--by', 'owner', '--note', 'owner words'], { cwd: root, env });

    assertGateRefusal(res, 'QUESTIONS_OPEN');
    assert.strictEqual(historyLines(root).length, before, 'a refused approval appends no history line');
    assert.strictEqual(readState(root).state, 'discussing', 'the mission stays in discussing');
  });
});

test('gate: raw state transition to plan_approved is refused', () => {
  inProject((root, env) => {
    walkToDiscussing(root, env, { answerAll: true }); // 0 open questions: only the authorization can refuse
    const before = historyLines(root).length;

    const res = runCli(['state', 'transition', 'plan_approved', '--reason', 'raw transition'], { cwd: root, env });

    assertGateRefusal(res, 'ILLEGAL_TRANSITION');
    assert.strictEqual(historyLines(root).length, before, 'a refused transition appends no history line');
    assert.strictEqual(readState(root).state, 'discussing', 'the mission stays in discussing');
  });
});

test('gate: executing without a phase is refused', () => {
  inProject((root, env) => {
    walkToPlanFrozen(root, env);
    const before = historyLines(root).length;

    const res = runCli(['state', 'transition', 'executing', '--reason', 'start executing'], { cwd: root, env });

    assertGateRefusal(res, 'NO_PHASES');
    assert.strictEqual(historyLines(root).length, before, 'a refused transition appends no history line');
    assert.strictEqual(readState(root).state, 'plan_frozen', 'the mission stays plan_frozen');
  });
});

test('gate: phase start without acceptance tests on disk is refused', () => {
  inProject((root, env) => {
    walkToExecuting(root, env, { writeAcceptanceTest: false });

    const res = runCli(['phase', 'start', '01'], { cwd: root, env });

    assertGateRefusal(res, 'TESTS_MISSING');
    assert.strictEqual(readState(root).state, 'executing', 'the mission stays executing');
  });
});

test('gate: heavy delegate before the phase is in_progress is refused', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  completeWizard(ctx, 'kimi');
  // M2 needs the phase in_progress for `task add`, so the delegated task t2
  // lives in a SECOND phase: registered before the freeze and moved out of
  // in_progress the lifecycle way (t1 accepted, evidence recorded — the only
  // landed transition out of in_progress). PHASE-01 is never started, so no
  // phase is in_progress and the delegation plan gate must refuse.
  const t1Contract = writeContract(ctx.root, 'contract-t1');
  const t2Contract = writeContract(ctx.root, 'contract-t2', { task_id: 't2' });
  walkToExecutingNoPhaseInProgress(ctx.root, ctx.env, { t1Contract, t2Contract });
  const before = historyLines(ctx.root).length;

  const res = ctx.run(['-d', 'delegate', '--contract', t2Contract, '--tier', 'heavy']);

  assertGateRefusal(res, 'PLAN_NOT_APPROVED');
  assert.strictEqual(fs.existsSync(runDirOf(ctx.root)), false, 'no run dir is created for the refused dispatch');
  assert.ok(!hasFileNamed(ctx.root, '.maestro/evidence', 'argv.json'), 'the relay was never spawned');
  assert.strictEqual(historyLines(ctx.root).length, before, 'a refused dispatch appends no history line');
  assert.strictEqual(readState(ctx.root).state, 'executing', 'the mission stays executing');
});

test('gate: task accept without independent review is refused', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    runOk(root, env, ['effort', 'max'], 'maestro effort max');
    const contractFile = writeContract(root, 'contract-t1');
    addTask(root, env, contractFile);
    reviewTask(root, env, 't1', { independent: false });
    const before = historyLines(root).length;

    const res = runCli(['task', 'accept', 't1'], { cwd: root, env });

    assertGateRefusal(res, 'REVIEW_INCOMPLETE');
    assert.ok(res.stderr.includes('independent'), `stderr names the missing artifact "independent": ${res.stderr}`);
    assert.strictEqual(historyLines(root).length, before, 'a refused accept appends no history line');
  });
});

test('gate: independent review by the implementer is refused', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    const contractFile = writeContract(root, 'contract-t1'); // implementer "kimi" (fixture)
    addTask(root, env, contractFile);
    reviewTask(root, env, 't1', { independent: false });
    const reportFile = path.join(root, '.maestro', 'notes', 'review-t1.md');
    const before = historyLines(root).length;

    const res = runCli(['review', 'independent', 't1', '--reviewer', 'kimi', '--report', reportFile], { cwd: root, env });

    assertGateRefusal(res, 'REVIEWER_NOT_INDEPENDENT');
    assert.strictEqual(historyLines(root).length, before, 'a refused independent review appends no history line');
  });
});

test('gate: phase close with tasks accepted but no evidence is refused', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    const contractFile = writeContract(root, 'contract-t1');
    addTask(root, env, contractFile);
    delegateAndReturn(root, env, contractFile); // N11: only a delegated task can be accepted
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'task accept t1');
    const before = historyLines(root).length;

    const res = runCli(['phase', 'close', '01'], { cwd: root, env });

    assertGateRefusal(res, 'EVIDENCE_MISSING');
    assert.strictEqual(historyLines(root).length, before, 'a refused close appends no history line');
    assert.strictEqual(readState(root).state, 'executing', 'the mission stays executing');
  });
});

test('gate: final_audit while a phase is not accepted is refused', () => {
  inProject((root, env) => {
    walkToExecuting(root, env); // phase 01 in_progress, not accepted
    const before = historyLines(root).length;

    const res = runCli(['state', 'transition', 'final_audit', '--reason', 'skip the phase gate'], { cwd: root, env });

    assertGateRefusal(res, 'PHASES_NOT_ACCEPTED');
    assert.strictEqual(historyLines(root).length, before, 'a refused transition appends no history line');
    assert.strictEqual(readState(root).state, 'executing', 'the mission stays executing');
  });
});

test('gate: main-agent Write of a product file through the real hook entry is refused', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    const payload = realize(loadPayload('claude-code', 'main-write-product'), root);
    const before = guardLogLines(root);

    const res = runHook('claude-code', 'pre_tool_use', payload, { cwd: root, env });

    // [A3] claude-code denies with exit 0 + decision "block" (hooks/core/emit.js).
    assert.strictEqual(res.status, 0, `claude-code deny exits 0 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`);
    let out;
    try {
      out = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(`deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
    }
    assert.strictEqual(out.decision, 'block', `claude-code deny must set decision:"block" (stdout: ${res.stdout})`);
    assert.ok(typeof out.reason === 'string' && out.reason.length > 0, 'the deny carries a reason');
    assert.ok(
      `${res.stdout}\n${res.stderr}`.includes('MAIN_AGENT_PRODUCT_WRITE'),
      `the deny names MAIN_AGENT_PRODUCT_WRITE: ${res.stdout}`,
    );
    const lines = guardLogLines(root);
    assert.ok(lines.length > before.length, 'the deny appends a line to .maestro/audit/guard.log');
    assert.ok(
      fs.readFileSync(guardLogPathOf(root), 'utf8').includes('MAIN_AGENT_PRODUCT_WRITE'),
      'the guard.log line names MAIN_AGENT_PRODUCT_WRITE',
    );
  });
});

// --- the compact restore round-trip -------------------------------------------------

test('pre_compact then session_start(source=compact) restores the same lifecycle state', () => {
  inProject((root, env) => {
    walkToExecuting(root, env); // executing, phase 01 in_progress
    runOk(root, env, ['memory', 'set', 'p12_restore_marker', RESTORE_MARKER, '--scope', 'session'], 'memory set (session note)');
    const before = readState(root);
    const lifecycleBefore = { state: before.state, plan: before.plan, history_head: before.history_head };
    const archivesBefore = filesUnder(compactDirOf(root));

    // 1. pre_compact writes one verified compact archive.
    const compact = runHook(
      'claude-code',
      'pre_compact',
      mkLifecyclePayload('pre_compact', 'PreCompact', root, { trigger: 'manual' }),
      { cwd: root, env },
    );
    assert.strictEqual(compact.status, 0, `pre_compact exits 0 — stderr: ${compact.stderr.trim()}`);
    const added = filesUnder(compactDirOf(root)).filter((file) => !archivesBefore.includes(file));
    assert.strictEqual(added.length, 1, 'pre_compact writes exactly one new archive file');
    const archive = verifiedArchive(added[0], 'the compact archive');
    assert.strictEqual(archive.kind, 'compact', 'the compact archive has kind compact');
    assert.deepStrictEqual(
      { state: archive.items['2'].state, plan: archive.items['2'].plan, history_head: archive.items['2'].history_head },
      lifecycleBefore,
      'item 2 snapshots the exact lifecycle state',
    );

    // 2. The session is wiped (as a compaction would).
    fs.rmSync(path.join(root, '.maestro', 'session'), { recursive: true, force: true });
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'session')), 'the session record is really gone');

    // 3. session_start(source=compact) restores the same lifecycle state.
    const start = runHook(
      'claude-code',
      'session_start',
      mkLifecyclePayload('session_start', 'SessionStart', root, { source: 'compact' }),
      { cwd: root, env },
    );
    assert.strictEqual(start.status, 0, `session_start compact exits 0 — stderr: ${start.stderr.trim()}`);
    const out = JSON.parse(start.stdout);
    const hso = out.hookSpecificOutput || {};
    assert.strictEqual(hso.hookEventName, 'SessionStart', `hookEventName — stdout: ${start.stdout}`);
    const text = hso.additionalContext;
    assert.ok(typeof text === 'string' && text.length > 0, 'additionalContext carries the restore');
    assert.ok(text.length < 2000, `the restore summary stays under 2000 characters — got ${text.length}`);
    assert.ok(text.includes(lifecycleBefore.state), `the summary names the restored state (${lifecycleBefore.state}) — ${text}`);
    assert.ok(text.includes(RESTORE_MARKER), `the summary carries the restored session memory (item 8) — ${text}`);
    const current = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'session', 'current.json'), 'utf8'));
    assert.ok(current && current.restored_from, 'restore records restored_from in .maestro/session/current.json');
    assert.strictEqual(current.restored_from.sha256, archive.sha256, 'restored_from names the archive restored');

    // 4. The canonical state is untouched and the archive still verifies.
    const after = readState(root);
    assert.deepStrictEqual(
      { state: after.state, plan: after.plan, history_head: after.history_head },
      lifecycleBefore,
      'hooks never write canonical state: state.json is byte-for-byte the same lifecycle',
    );
    verifiedArchive(added[0], 'the archive after restore');
    assert.strictEqual(runCli(['status'], { cwd: root, env }).status, 0, 'the project still verifies after the restore');
  });
});
