'use strict';

// P12 — executor identity for CLI implementers under installed hooks (design
// gap; master mission §6.6 dispatch + §6.9 guard/audit, extended by the phase
// brief). With `-d -h` a CLI implementer (e.g. `claude -p`) launched by the
// relay runs its own host session inside the project, loads MAESTRO's project
// hooks, has no agent_id, and is therefore denied product writes by
// MAESTRO's own guard as if it were the main agent
// (MAIN_AGENT_PRODUCT_WRITE). Written test-first: the feature does not exist
// yet, so tests 2–7 fail now and test 1 pins today's behaviour by design.
//
// CONTRACT the implementation must meet (code words are exact):
//
//   Dispatch (lib/commands/delegate.js + lib/delegation/dispatch.js, the CLI
//   relay route: `maestro [-d] delegate --contract <f> --tier heavy`):
//     - a run TOKEN is generated per dispatch: random, >=128 bits (>=22 chars
//       in any hex/base64 spelling; e.g. crypto.randomBytes(16).toString('hex'));
//     - BEFORE spawning the relay, one run record is added to
//       <root>/.maestro/session/active-runs.json — a JSON ARRAY of records
//         [ { "token_sha256": <sha256 hex of the token>, "run_id": <string>,
//             "engine": <key>, "task_id": <string>, "phase": <string>,
//             "started_at": <ISO-8601> } ]
//       (hardening D11: only the token's sha256 is stored, never the token
//       itself), where run_id is the dispatch run id (the same id dispatch.json
//       records and the audit actor carries), engine is the engine key
//       (e.g. "kimi"), task_id/phase identify the delegated task. Idle state:
//       [] — the file being absent is equivalent;
//     - the relay child (and therefore the implementer CLI and every hook
//       process it spawns) inherits MAESTRO_EXECUTOR_TOKEN=<token> through
//       the spawnSync environment (spawnSync env, no shell);
//     - WHEN THE RELAY RETURNS — completed, failed or INTERRUPTED — the
//       record is removed: active-runs.json holds no record with that
//       token_sha256 (entry removed, [] or the file absent).
//
//   Guard (hooks/core/guard.js via PreToolUse; host claude-code exercised —
//   the VERIFIED payload shape, as in tests/e2e.test.js; payloads WITHOUT
//   agent_id; payloads WITH agent_id keep the existing subagent path):
//     - MAESTRO_EXECUTOR_TOKEN unset -> today's behaviour: a product write is
//       DENIED with MAIN_AGENT_PRODUCT_WRITE and no EXECUTOR_TOKEN_UNKNOWN
//       line is logged;
//     - set and sha256-matching a record.token_sha256 in active-runs.json ->
//       the call is an EXECUTOR, not the main agent:
//         * writes to CLI-only .maestro files stay DENIED with CLI_ONLY_FILE
//           (the CLI-only check comes BEFORE the executor branch);
//         * product writes are ALLOWED only while the lifecycle state is
//           executing AND that record's phase is in_progress in
//           .maestro/project/phases.json; otherwise DENIED PLAN_NOT_APPROVED;
//     - set but matching NO record -> IGNORED: the payload is judged as the
//       main agent (product write -> MAIN_AGENT_PRODUCT_WRITE) and a line
//       naming EXECUTOR_TOKEN_UNKNOWN is appended to
//       .maestro/audit/guard.log.
//
//   Audit (hooks/core/events/post_tool_use.js): in executor context (a
//   matching token) the PostToolUse line in .maestro/audit/changes.jsonl
//   carries actor `cli:<engine>:<run_id>` (engine/run_id from the matched
//   record); unmatched/unset keeps today's `main` / `subagent:<id>` actors.
//
//   Fixture (tests/fixtures/fake-relay/env-echo.mjs, NEW): honours the relay
//   CLI, echoes {schema 'fake-relay.executor-env.v1', token: string|null,
//   active_runs_raw: string|null} into <out-dir>/executor-env.json, and —
//   with MAESTRO_FAKE_RELAY_FAIL=1 in its environment — reports status
//   "failed" with a stderrTail and exits 1 (still echoing first).
//
//   Test strategy: state is prepared with the landed CLI only (the
//   walkToExecuting helper: maestro init + state transition <to> --reason x
//   after writing .maestro/project/GOAL.md, then the P3/P4 plan/phase
//   commands, as in tests/dispatch.test.js / tests/e2e.test.js). The
//   active-runs.json entry is CLI-owned and cannot be hand-written, and it
//   exists only while the relay child is alive; so every executor test first
//   dispatches task t1 through the env-echo fake to CAPTURE the exact bytes
//   the CLI wrote at run time, then restores those bytes verbatim to
//   recreate the mid-run window before spawning the real hook entry with
//   MAESTRO_EXECUTOR_TOKEN set. ASSUMPTION: restoring captured bytes is the
//   only CLI-only way to observe the mid-run window.
//
//   Exit codes (lib/cli/main.js): 0 ok · 1 runtime failure · 2 usage ·
//   3 gate refusal with the gate code word on stderr. Projects are temp git
//   dirs with a temp MAESTRO_HOME (tests/helpers.js); no real agent CLI, no
//   network.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const PAYLOADS_DIR = path.join(repoRoot, 'tests', 'fixtures', 'payloads');
const BASIC_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const FAKE_RELAY_DIR = path.join(__dirname, 'fixtures', 'fake-relay');

const HOST = 'claude-code'; // the VERIFIED payload shape (tests/e2e.test.js precedent)

// --- lifecycle texts (the tests/dispatch.test.js walk copies) --------------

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

const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';
const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nExecutor identity phase report.\n';
const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

// --- small helpers ----------------------------------------------------------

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

// Spawn the real hook entry with spawnSync, no shell; the JSON payload on
// stdin. env is the FULL child env.
function runHook(event, payload, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', HOST, '--event', event], {
    cwd,
    env: env === undefined ? process.env : env,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function loadPayload(name) {
  return JSON.parse(fs.readFileSync(path.join(PAYLOADS_DIR, HOST, `${name}.json`), 'utf8'));
}

// cwd becomes the temp project; the relative file_path becomes absolute
// inside it (hosts send absolute paths) — tests/guard.test.js pattern.
function realize(payload, proj) {
  const copy = JSON.parse(JSON.stringify(payload));
  copy.cwd = proj;
  const input = copy.tool_input;
  if (input && typeof input.file_path === 'string' && input.file_path.length > 0) {
    input.file_path = path.join(proj, input.file_path);
  }
  return copy;
}

// claude-code deny: exit 0 + stdout JSON {"decision":"block","reason":...};
// the reason names the code word (hooks/core/emit.js).
function expectDeny(res, codeWord, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: claude-code deny exits 0, got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  let out;
  try {
    out = JSON.parse(res.stdout);
  } catch (err) {
    assert.fail(`${label}: deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
  }
  assert.strictEqual(out.decision, 'block', `${label}: deny must set decision:"block" (stdout: ${res.stdout})`);
  assert.ok(typeof out.reason === 'string' && out.reason.length > 0, `${label}: deny must carry a reason`);
  assert.ok(out.reason.includes(codeWord), `${label}: the deny reason must name ${codeWord} (reason: ${out.reason})`);
}

// claude-code allow: exit 0 and no deny decision anywhere in stdout.
function expectAllow(res, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: expected exit 0 (allow), got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  const out = res.stdout.trim();
  if (out !== '') {
    let parsed;
    try {
      parsed = JSON.parse(out);
    } catch (err) {
      assert.fail(`${label}: stdout must be empty or JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
    }
    const denied =
      parsed.decision === 'block' ||
      (parsed.hookSpecificOutput && parsed.hookSpecificOutput.permissionDecision === 'deny');
    assert.ok(!denied, `${label}: allow must not carry a deny decision (${res.stdout})`);
  }
}

const guardLogPathOf = (root) => path.join(root, '.maestro', 'audit', 'guard.log');
const activeRunsPathOf = (root) => path.join(root, '.maestro', 'session', 'active-runs.json');
const runDirOf = (root, taskId = 't1', phaseId = '01') => path.join(root, '.maestro', 'evidence', phaseId, taskId, 'run');

function guardLogText(root) {
  try {
    return fs.readFileSync(guardLogPathOf(root), 'utf8');
  } catch {
    return '';
  }
}

function guardLogLines(root) {
  return guardLogText(root)
    .split('\n')
    .filter((line) => line.trim() !== '');
}

function changesLines(root) {
  const file = path.join(root, '.maestro', 'audit', 'changes.jsonl');
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    if (raw.trim() === '') continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      // skipped: a torn line must not break the assertion
    }
  }
  return out;
}

// >=128 bits of entropy: at least 22 chars in any hex/base64 spelling.
function assertToken(token, label) {
  assert.ok(
    typeof token === 'string' && token.length >= 22,
    `${label}: MAESTRO_EXECUTOR_TOKEN must be set for the relay child and carry >=128 bits (>=22 chars); got ${JSON.stringify(token)}`,
  );
}

// The run records the relay SAW at run time (env-echo snapshot). The file
// format is a JSON array of run records.
function midRunRecords(echo, label) {
  assert.ok(
    typeof echo.active_runs_raw === 'string' && echo.active_runs_raw.trim() !== '',
    `${label}: active-runs.json existed and was non-empty while the relay ran (got ${JSON.stringify(echo.active_runs_raw)})`,
  );
  const runs = JSON.parse(echo.active_runs_raw);
  assert.ok(Array.isArray(runs), `${label}: active-runs.json is a JSON array of run records`);
  return runs;
}

// Recreates the mid-run window with the CLI's own bytes: writes the snapshot
// env-echo captured back verbatim and returns the single run record. D11: the
// record carries token_sha256, and it must be the sha256 of the very token
// the relay received (the token itself is never written to disk).
function restoreActiveRun(root, echo, label) {
  const runs = midRunRecords(echo, label);
  assert.strictEqual(runs.length, 1, `${label}: exactly one run was active while the relay ran (got ${runs.length})`);
  const record = runs[0];
  assert.ok(
    record && typeof record.token_sha256 === 'string' && record.token_sha256 !== '',
    `${label}: the record carries the token's sha256: ${JSON.stringify(record)}`,
  );
  assert.strictEqual(
    record.token_sha256,
    sha256Hex(echo.token),
    `${label}: token_sha256 is the sha256 of the token the relay received: ${JSON.stringify(record)}`,
  );
  fs.mkdirSync(path.dirname(activeRunsPathOf(root)), { recursive: true });
  fs.writeFileSync(activeRunsPathOf(root), echo.active_runs_raw);
  return record;
}

// True when the CLI has cleared the run: the file is absent/empty, or holds
// no record with this token's sha256 (D11: records carry token_sha256 only).
function runCleared(root, token) {
  const file = activeRunsPathOf(root);
  if (!fs.existsSync(file)) return true;
  const text = fs.readFileSync(file, 'utf8').trim();
  if (text === '') return true;
  let runs;
  try {
    runs = JSON.parse(text);
  } catch {
    return false;
  }
  return Array.isArray(runs) && runs.every((record) => record.token_sha256 !== sha256Hex(token));
}

// --- lifecycle walks (the tests/dispatch.test.js copies) --------------------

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

// initialized -> ... -> executing, phase 01 in_progress (the dispatch.test.js
// walk; landed CLI commands only).
function walkToExecuting(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'executor walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'executor walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'executor walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'executor walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

// The second-phase walk for the not-in_progress deny test: PHASE-01 and
// PHASE-02 are both registered before the freeze (a frozen plan admits no new
// phase) and only phase 02 is started — `task add` and the dispatch need the
// phase in_progress (M2), so the executor's task must live in a started
// phase. The test then moves phase 02 forward (t1 accepted, evidence
// recorded) so the run record's phase is genuinely no longer in_progress
// while the mission stays executing.
function walkToExecutingSecondPhase(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'executor walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'executor walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'executor walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'PHASE-02.md'), phaseFileText('acceptance/phase-02.test.js', '02'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-02.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['phase', 'new', '02', '--file', 'PHASE-02.md'], 'maestro phase new 02');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'executor walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '02'], 'maestro phase start 02');
}

// --- fake-relay context (the tests/dispatch.test.js pattern) ----------------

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
    return { root, home, env, run(args, extraEnv) { return runCli(args, { cwd: root, env: { ...env, ...extraEnv } }); } };
  });
}

function completeWizard(ctx, key) {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard --answer default-cli=${key}`);
}

// Variant of tests/fixtures/contracts/valid.json written into the project.
function writeContract(root, name, patch = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  Object.assign(doc, patch);
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

function addTask(root, env, contractFile, id = 't1', phaseId = '01') {
  runOk(root, env, ['task', 'add', phaseId, id, '--contract', contractFile], `maestro task add ${phaseId} ${id}`);
}

// Runs the heavy -d dispatch through env-echo and returns {res, runDir, echo}.
function dispatchOk(ctx, contractFile, taskId = 't1', phaseId = '01') {
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(
    res.status,
    0,
    `the env-echo dispatch must exit 0 (stdout: ${res.stdout}, stderr: ${res.stderr})`,
  );
  const runDir = runDirOf(ctx.root, taskId, phaseId);
  const echoFile = path.join(runDir, 'executor-env.json');
  assert.ok(fs.existsSync(echoFile), `the fake relay echoed its environment to ${echoFile}`);
  return { res, runDir, echo: JSON.parse(fs.readFileSync(echoFile, 'utf8')) };
}

// A PostToolUse Write payload over a product file (absolute path, like hosts
// send; no agent_id — executor context).
function postWritePayload(proj) {
  return {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-executor-post',
    cwd: proj,
    tool_name: 'Write',
    tool_input: { file_path: path.join(proj, 'src', 'a.js'), content: 'written by the executor\n' },
  };
}

// Capture + restore shared by the executor tests: dispatch t1 through
// env-echo (phase phaseId), then put the captured run record back so the
// guard can see it. Returns {record, token}: token is the raw token the
// relay received (env MAESTRO_EXECUTOR_TOKEN; only its sha256 lives in the
// record — D11).
function captureExecutorRun(ctx, phaseId = '01') {
  const contractFile = writeContract(ctx.root, 'contract-exec');
  addTask(ctx.root, ctx.env, contractFile, 't1', phaseId);
  const { echo } = dispatchOk(ctx, contractFile, 't1', phaseId);
  assertToken(echo.token, 'executor capture');
  return { record: restoreActiveRun(ctx.root, echo, 'executor capture'), token: echo.token };
}

// --- the seven tests ----------------------------------------------------------

// Non-regression pin: expected to pass BEFORE and AFTER the feature lands.
test('main agent without token is still denied MAIN_AGENT_PRODUCT_WRITE', () => {
  const ctx = context({ relayFor: { kimi: 'env-echo' } });
  runOk(ctx.root, ctx.env, ['init'], 'maestro init');
  const before = guardLogLines(ctx.root);

  const res = runHook('pre_tool_use', realize(loadPayload('main-write-product'), ctx.root), {
    cwd: ctx.root,
    env: ctx.env, // no MAESTRO_EXECUTOR_TOKEN
  });

  expectDeny(res, 'MAIN_AGENT_PRODUCT_WRITE', 'main agent without token');
  assert.ok(
    guardLogLines(ctx.root).length > before.length,
    'the deny appends a line to .maestro/audit/guard.log',
  );
  assert.ok(
    guardLogText(ctx.root).includes('MAIN_AGENT_PRODUCT_WRITE'),
    'the guard.log line names MAIN_AGENT_PRODUCT_WRITE',
  );
  assert.ok(
    !guardLogText(ctx.root).includes('EXECUTOR_TOKEN_UNKNOWN'),
    'no token was offered, so no EXECUTOR_TOKEN_UNKNOWN line is logged',
  );
});

test(
  'executor with a valid token may write a product file while its phase is in_progress',
  { timeout: 120000 },
  () => {
    const ctx = context({ relayFor: { kimi: 'env-echo' } });
    completeWizard(ctx, 'kimi');
    walkToExecuting(ctx.root, ctx.env); // executing, phase 01 in_progress
    const { record, token } = captureExecutorRun(ctx);
    const executorEnv = { ...ctx.env, MAESTRO_EXECUTOR_TOKEN: token };

    const pre = runHook('pre_tool_use', realize(loadPayload('main-write-product'), ctx.root), {
      cwd: ctx.root,
      env: executorEnv,
    });
    expectAllow(pre, 'executor product write while phase 01 is in_progress');

    const post = runHook('post_tool_use', postWritePayload(ctx.root), { cwd: ctx.root, env: executorEnv });
    assert.strictEqual(post.status, 0, `post_tool_use never blocks (stderr: ${post.stderr})`);
    const actor = `cli:${record.engine}:${record.run_id}`;
    const lines = changesLines(ctx.root);
    const line = lines[lines.length - 1];
    assert.ok(line, 'post_tool_use appended an audit line to .maestro/audit/changes.jsonl');
    assert.strictEqual(line.actor, actor, `the audit actor is ${actor}: ${JSON.stringify(line)}`);
    assert.strictEqual(line.tool, 'Write', `the audit line names the tool: ${JSON.stringify(line)}`);
    assert.deepStrictEqual(line.paths, ['src/a.js'], `the audit line names the target: ${JSON.stringify(line)}`);
    assert.strictEqual(line.ok, true, `the audit line marks the call ok: ${JSON.stringify(line)}`);
  },
);

test(
  'executor with a valid token is denied while the phase is not in_progress (PLAN_NOT_APPROVED)',
  { timeout: 120000 },
  () => {
    const ctx = context({ relayFor: { kimi: 'env-echo' } });
    completeWizard(ctx, 'kimi');
    walkToExecutingSecondPhase(ctx.root, ctx.env); // executing, only phase 02 in_progress
    const { record, token } = captureExecutorRun(ctx, '02');
    assert.strictEqual(record.phase, '02', `the run record names the second phase: ${JSON.stringify(record)}`);

    // Move phase 02 out of in_progress with the landed lifecycle only: t1
    // (returned by the dispatch) is reviewed and accepted, and only then is
    // the phase evidence recorded — the NO_TASKS gate refuses it any earlier.
    // The restored run record keeps naming phase 02.
    const reviewReport = path.join(ctx.root, 'review-t1.md');
    writeFileIfMissing(reviewReport, REVIEW_REPORT_TEXT);
    runOk(ctx.root, ctx.env, ['review', 'diff', 't1'], 'maestro review diff t1');
    runOk(ctx.root, ctx.env, ['review', 'verify', 't1'], 'maestro review verify t1');
    runOk(
      ctx.root,
      ctx.env,
      ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport],
      'maestro review independent t1',
    );
    runOk(ctx.root, ctx.env, ['task', 'accept', 't1'], 'maestro task accept t1');
    const verifyLog = path.join(ctx.root, 'verify.log');
    writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
    const report = path.join(ctx.root, 'PHASE-REPORT-02.md');
    writeFileIfMissing(report, PHASE_REPORT_TEXT);
    runOk(
      ctx.root,
      ctx.env,
      ['phase', 'evidence', '02', '--verify-log', verifyLog, '--report', report],
      'maestro phase evidence 02',
    );

    const before = guardLogLines(ctx.root);
    const res = runHook('pre_tool_use', realize(loadPayload('main-write-product'), ctx.root), {
      cwd: ctx.root,
      env: { ...ctx.env, MAESTRO_EXECUTOR_TOKEN: token },
    });
    expectDeny(res, 'PLAN_NOT_APPROVED', 'executor write while the phase is not in_progress');
    assert.ok(
      guardLogLines(ctx.root).length > before.length,
      'the deny appends a line to .maestro/audit/guard.log',
    );
    assert.ok(
      guardLogText(ctx.root).includes('PLAN_NOT_APPROVED'),
      'the guard.log line names PLAN_NOT_APPROVED',
    );
  },
);

test('unknown token is ignored, judged as main agent, and logged EXECUTOR_TOKEN_UNKNOWN', () => {
  const ctx = context({ relayFor: { kimi: 'env-echo' } });
  runOk(ctx.root, ctx.env, ['init'], 'maestro init');
  const before = guardLogLines(ctx.root);

  const res = runHook('pre_tool_use', realize(loadPayload('main-write-product'), ctx.root), {
    cwd: ctx.root,
    env: { ...ctx.env, MAESTRO_EXECUTOR_TOKEN: 'stale-token-matching-no-run-0123456789abcdef' },
  });

  expectDeny(res, 'MAIN_AGENT_PRODUCT_WRITE', 'unknown token is judged as the main agent');
  assert.ok(
    guardLogLines(ctx.root).length > before.length,
    'the unknown token leaves a line in .maestro/audit/guard.log',
  );
  assert.ok(
    guardLogText(ctx.root).includes('EXECUTOR_TOKEN_UNKNOWN'),
    'guard.log names EXECUTOR_TOKEN_UNKNOWN',
  );
});

test('executor may not write CLI-only files', { timeout: 120000 }, () => {
  const ctx = context({ relayFor: { kimi: 'env-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const { record, token } = captureExecutorRun(ctx);
  const before = guardLogLines(ctx.root);

  const res = runHook('pre_tool_use', realize(loadPayload('main-write-maestro-state'), ctx.root), {
    cwd: ctx.root,
    env: { ...ctx.env, MAESTRO_EXECUTOR_TOKEN: token },
  });

  expectDeny(res, 'CLI_ONLY_FILE', 'executor may not write .maestro/project/state.json');
  assert.ok(
    guardLogLines(ctx.root).length > before.length,
    'the deny appends a line to .maestro/audit/guard.log',
  );
  assert.ok(guardLogText(ctx.root).includes('CLI_ONLY_FILE'), 'the guard.log line names CLI_ONLY_FILE');
});

test(
  'delegate passes MAESTRO_EXECUTOR_TOKEN to the relay and clears the active run afterwards',
  { timeout: 120000 },
  () => {
    const ctx = context({ relayFor: { kimi: 'env-echo' } });
    completeWizard(ctx, 'kimi');
    walkToExecuting(ctx.root, ctx.env);

    const contractFile = writeContract(ctx.root, 'contract-run-1');
    addTask(ctx.root, ctx.env, contractFile);
    const { runDir, echo } = dispatchOk(ctx, contractFile);

    assertToken(echo.token, 'first dispatch');
    const runs = midRunRecords(echo, 'first dispatch');
    assert.strictEqual(runs.length, 1, `exactly one run was active while the relay ran (got ${runs.length})`);
    const record = runs[0];
    assert.strictEqual(
      record.token_sha256,
      sha256Hex(echo.token),
      'the active record carries the sha256 of the token given to the relay (D11: the token itself is never stored)',
    );
    assert.strictEqual(record.engine, 'kimi', `the record names the engine: ${JSON.stringify(record)}`);
    assert.strictEqual(record.task_id, 't1', `the record names the task: ${JSON.stringify(record)}`);
    assert.strictEqual(record.phase, '01', `the record names the phase: ${JSON.stringify(record)}`);
    assert.ok(typeof record.run_id === 'string' && record.run_id !== '', `the record has a run_id: ${JSON.stringify(record)}`);
    assert.ok(
      !Number.isNaN(Date.parse(record.started_at)),
      `the record has an ISO-8601 started_at: ${JSON.stringify(record)}`,
    );
    const dispatchJson = JSON.parse(fs.readFileSync(path.join(runDir, 'dispatch.json'), 'utf8'));
    assert.strictEqual(
      dispatchJson.run_id,
      record.run_id,
      `the active run_id is the dispatch run id: ${JSON.stringify({ dispatch: dispatchJson.run_id, record: record.run_id })}`,
    );
    assert.ok(runCleared(ctx.root, echo.token), 'the active run is cleared after the relay returned');

    // A second dispatch gets a fresh token (the token is random, not reused).
    const contract2 = writeContract(ctx.root, 'contract-run-2', { task_id: 't2' });
    addTask(ctx.root, ctx.env, contract2, 't2');
    const second = dispatchOk(ctx, contract2, 't2');
    assertToken(second.echo.token, 'second dispatch');
    assert.notStrictEqual(
      second.echo.token,
      echo.token,
      'the token is random: a second dispatch generates a different one',
    );
    assert.ok(runCleared(ctx.root, second.echo.token), 'the second active run is cleared too');
  },
);

test('the same clearing after a failed relay', { timeout: 120000 }, () => {
  const ctx = context({ relayFor: { kimi: 'env-echo' } });
  completeWizard(ctx, 'kimi');
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract-run-fail');
  addTask(ctx.root, ctx.env, contractFile);

  // MAESTRO_FAKE_RELAY_FAIL=1 makes the fake relay report status "failed"
  // and exit 1 (the failed.mjs behaviour of env-echo.mjs).
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], {
    MAESTRO_FAKE_RELAY_FAIL: '1',
  });
  assert.strictEqual(res.status, 1, `the failed relay surfaces as exit 1 (stderr: ${res.stderr})`);
  assert.ok(res.stdout.includes('failed'), `stdout names the status failed: ${res.stdout}`);

  const echoFile = path.join(runDirOf(ctx.root), 'executor-env.json');
  assert.ok(fs.existsSync(echoFile), `the failing relay still echoed its environment to ${echoFile}`);
  const echo = JSON.parse(fs.readFileSync(echoFile, 'utf8'));
  assertToken(echo.token, 'failed dispatch');
  const runs = midRunRecords(echo, 'failed dispatch');
  assert.strictEqual(runs.length, 1, `exactly one run was active while the failing relay ran (got ${runs.length})`);
  assert.strictEqual(
    runs[0].token_sha256,
    sha256Hex(echo.token),
    'the active record carries the sha256 of the token given to the relay',
  );
  assert.ok(runCleared(ctx.root, echo.token), 'the failed run is cleared from active-runs.json too');
});
