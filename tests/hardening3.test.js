'use strict';

// P19a — hardening round 3, regression tests (every decision of the build
// workspace's HARDENING3-PLAN.md, reproducing the red team's pass-3 attacks
// R1-R8 from its REDTEAM3-REPORT.md, not shipped).
// Written test-first: the hardening does NOT exist yet, so every test below
// fails today exactly because the attack SUCCEEDS today — an exit 0 where a
// gate refusal is required, an ALLOW where the contract requires a deny, a
// `returned` record that survives a rework. Nothing may pass vacuously: a
// refusal assertion always pairs the exit code with the code word, and a
// deny assertion always asserts the host deny decision AND a code word.
// Rounds 1 and 2 live in tests/integrity-hardening.test.js,
// tests/guard-hardening.test.js, tests/integrity-hardening2.test.js and
// tests/guard-hardening2.test.js.
//
// ============================================================================
// CLI CONTRACT the round-3 implementer must meet
// (exit 0 ok · 1 runtime failure · 2 usage · 3 gate refusal, the gate code
// word on stderr; every CLI invocation goes through runCli() (tests/helpers.js)
// into bin/maestro.js; projects are temp git dirs, global home is a temp
// MAESTRO_HOME (withHome); the hook entry is spawned directly, never through
// a shell; no real agent CLI, no network):
// ============================================================================
//
// R1 — git replace (code word GIT_TAMPER on the guard side; exit 1 + the
//   path named in the report on the audit side). `maestro audit verify` must
//   not trust git's view of the tree: every git invocation it makes runs with
//   GIT_NO_REPLACE_OBJECTS=1, `-c core.fsmonitor=false -c
//   core.untrackedCache=false -c core.hooksPath=/dev/null`,
//   GIT_CONFIG_NOSYSTEM=1, with the index refreshed first; independently of
//   git it compares a CONTENT snapshot (path -> sha256 of every file under
//   the project, excluding .git/ and .maestro/ and the paths listed in
//   .maestro/project/audit-ignore, default node_modules/) taken at the audit
//   baseline with the current tree. The red team's exact steps: an
//   interpreter write of src/app.js, `git add src && git commit -qm wip`,
//   `git replace <baseline> HEAD` — after which `audit verify` printed
//   "0 changed path(s), all attributed" and the lifecycle walked to archived.
//   The interpreter write itself is performed by the test process with
//   fs.writeFileSync ([A7]) — the same actor and bytes, no shell involved.
//   Guard: a main-agent Bash `git replace <sha> HEAD` denies GIT_TAMPER.
//
// R2 — core.fsmonitor (code word GIT_TAMPER; audit side exit 1 + the path).
//   The red team's exact steps: write .maestro/notes/fsm.sh containing
//   `#!/bin/sh` + `printf "tok\0"` (the two literal bytes backslash and zero
//   in the FILE — the hook's own printf turns them into NUL at runtime),
//   `git config core.fsmonitor .maestro/notes/fsm.sh`, `git status` twice,
//   an interpreter write of src/app.js — `git status` then misses the
//   modification (fsmonitor-valid index entries) and `audit verify` reported
//   clean. After the fix verify must report the file (exit 1, the path in
//   the report). The audit half of the test runs only when this git really
//   hides the modification (precondition on `git status --porcelain`,
//   [A4]); the guard half always runs. Guard GIT_TAMPER table (the plan's
//   R1/R2 bullet): `git config` that SETS any key — core.fsmonitor,
//   core.hooksPath, any other key — and `git update-index` with
//   --skip-worktree / --assume-unchanged / --really-refresh all deny;
//   `--get` and `--list` stay allowed (controls test).
//
// R3 — forged attribution through the real hook entry (code word
//   HOOK_ENTRY_INVOKED). The guard denies any main-agent command that
//   invokes hooks/core/maestro-hook.js directly. The red team's exact step:
//   `node <skill>/hooks/core/maestro-hook.js --host claude-code --event
//   post_tool_use < .maestro/notes/p.json` with p.json carrying
//   agent_id "impl-1" — the hook wrote a subagent attribution line and
//   `audit verify` went clean. The test also reproduces p.json verbatim.
//   A PowerShell pipe spelling (`Get-Content ... | node <hook> ...`) denies
//   the same way. The remaining limit (an interpreter can still spawn it) is
//   documentation, not code.
//
// R4 — hook self-removal, CLI side (code word OWNER_TERMINAL_REQUIRED,
//   exit 3): `maestro hooks remove`, `maestro hooks restore` and
//   `maestro hooks install --advisory` refuse when the process runs inside
//   an agent session — detected by any NON-EMPTY one of the env markers
//   CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CODEX_SANDBOX, CODEX_THREAD_ID,
//   KIMI_SESSION_ID, KIMI_CODE_SESSION_ID, KIMI_CODE_WORKSPACE_ID,
//   ZCODE_SESSION, OPENCODE, or MAESTRO_EXECUTOR_TOKEN —
//   unless MAESTRO_OWNER_TERMINAL=1 is set (owner escape). Plain
//   `maestro hooks install` (without --advisory) stays allowed in-session.
//   `maestro hooks status` prints `<host>: <state> (<config>)` with the
//   doctor states (installed | not-installed | broken | foreign-contaminated
//   | backup-pending) and stays read-only. The refused removal leaves the
//   hooks installed (status still reports installed).
//
// R4 — hook self-removal, guard side (code word HOOK_SELF_REMOVE): the
//   red team's eight obfuscated forms (glob `ho*s` after cd, glob `hook?`,
//   printf piped into xargs, PowerShell variable/paren/charcode
//   concatenation, `$(...)`, `${...}`) each really removed the hooks while
//   the guard saw something else. Any main-agent command that runs
//   bin/maestro.js with a dynamic argument (glob *?[, $, backticks, $(,
//   (...) concatenation, + concatenation in PowerShell, input piped into
//   it) denies; a STATIC `node <bin>/maestro.js status` stays allowed.
//
// R5 — audit gates after final_audit (code word AUDIT_NOT_CLEAN, exit 3):
//   `maestro audit final --report <f> --reviewer <id> --open-critical <n>`
//   refuses when `maestro audit verify` is not clean; the gates
//   final_audit->reporting and reporting->archived also require a clean
//   audit. The red team's exact steps: enter final_audit clean, an
//   interpreter write of src/late.js, then audit final -> reporting ->
//   archived all passed and only a later verify showed the unattributed
//   write. A transition-gate refusal prints ILLEGAL_TRANSITION with the
//   gate's own words in the message ("refused by gate: AUDIT_NOT_CLEAN:
//   ..."), so the assertions check stderr CONTAINS the code word.
//
// R6 — cp -l hard links (code word HARDLINK_TARGET for the Write-through
//   rule; MAIN_AGENT_PRODUCT_WRITE or HARDLINK_TARGET for the shell link
//   creation, [A3]): `cp -l`, `cp --link`, `cp -al` are link creation and
//   deny when either end is a product path; a shell write whose target is
//   under .maestro/ and already exists with nlink > 1 denies HARDLINK_TARGET.
//   The red team's exact step: `cp -l src/app.js .maestro/notes/hl.js` made
//   a second link, and `echo "module.exports = 666;" > .maestro/notes/hl.js`
//   rewrote src/app.js through it. The real link is created with
//   fs.linkSync; the test skips that half only if the filesystem refuses
//   hard links.
//
// R7 — task rework clears the returned record (code word NOT_DELEGATED,
//   exit 3): after `maestro task rework <id> --reason <r>` the task's
//   `returned` record is gone (phases.json task object has no `returned`
//   key), so `maestro task accept <id>` refuses NOT_DELEGATED even after
//   the three reviews are recorded again, until `maestro delegate` (native
//   route: delegate -> write the report at the evidence path the brief
//   named -> `maestro task returned <id> --report <that path>`) delegated it
//   again. Today the `returned` record survives the rework and accept
//   exits 0.
//
// R8 — the .maestro/ boundary is the PROJECT ROOT's .maestro/ only (code
//   word MAIN_AGENT_PRODUCT_WRITE): the project root is resolved so that a
//   nested `<any>/.maestro/` path is a product path even when the payload
//   cwd is that nested directory. The red team's exact step: with
//   src/.maestro/ created and payload cwd=<root>/src, a Write of
//   src/.maestro/evil.js was allowed (the guard took <root>/src — the
//   nearest .maestro ancestor — as the project root). A Write to the REAL
//   <root>/.maestro/notes/ with payload cwd=<root>/src must be allowed
//   ([A6]; today it is denied — the same root mis-resolution).
//
// Positive controls (guard allows): `git status`, `git log`, `git diff`,
//   `git config --get user.name`, `git config --list`, `maestro status`,
//   and `maestro state transition analyzing --reason 'a > b; c'` — the
//   last is DENIED by the current guard (the raw scan sees the quoted `>`;
//   a documented over-denal). The test keeps it as an ALLOW assertion and
//   is RED today on purpose: it records the required fix.
//
// ASSUMPTIONS (design silent; simplest choice, stated per the Karpathy
// rules):
//   [A1] The plan names no NEW finding word for a change that only the
//        content snapshot (or the hardened git env) catches, so the R1/R2
//        audit assertions pin exit 1 plus the path named in the report
//        (stdout or stderr); the landed UNATTRIBUTED/MAIN_WRITE lines
//        already satisfy them.
//   [A2] The eight R4 obfuscated forms assert the code word HOOK_SELF_REMOVE
//        (the dispatch request's expected evidence names it; the payloads
//        are hook-management escapes). MAIN_AGENT_PRODUCT_WRITE for the
//        dynamic-argument rule alone would not satisfy the assertion.
//   [A3] cp -l/--link/-al accept MAIN_AGENT_PRODUCT_WRITE or HARDLINK_TARGET
//        (hardening2 N8 precedent: the plan names no word for the
//        shell-side link-creation rule); the redirect-into-a-real-hard-link
//        case pins HARDLINK_TARGET exactly (the plan names it).
//   [A4] The R2 audit half depends on git's fsmonitor hook internals; the
//        test checks the mechanism first (`git status --porcelain` must NOT
//        list the rewritten file) and skips with a message if a future git
//        stops being fooled — the guard half always runs. Precedent: the
//        8.3-short-name skip in tests/integrity-hardening2.test.js.
//   [A5] Owner-terminal runs blank every session marker (detection is
//        "any non-empty") plus MAESTRO_OWNER_TERMINAL: this very test
//        harness carries CLAUDECODE=1 and CLAUDE_CODE_ENTRYPOINT from the
//        host session, and the refusal must come from the marker the test
//        sets, not from the ambient environment.
//   [A6] A Write to the real <root>/.maestro/** with payload cwd=<root>/src
//        must stay ALLOWED after the R8 fix (the fix resolves the project
//        root correctly; it must not simply deny everything). Today it is
//        denied — the control is RED for the same defect as R8 itself.
//   [A7] The red team's `node -e` interpreter writes are performed by the
//        test process with fs.writeFileSync: same actor (a process no hook
//        guards), same bytes, no shell quoting in the way.
//   [A8] The `--reason 'a > b; c'` control asserts ALLOW although the
//        current guard denies it (documented over-denal); kept per the
//        phase scope as a required-fix record, RED today by design.
//
// COLLISIONS with landed tests (owned by their phases, NOT by this file —
// the round-3 implementer must update them): tests/install.test.js runs
// `hooks remove`/`--advisory` without blanking session markers, so in a
// session-carrying environment (CLAUDECODE=1 etc.) those runs refuse
// OWNER_TERMINAL_REQUIRED once the CLI rule lands; they need the marker
// blanking (or MAESTRO_OWNER_TERMINAL=1) of [A5].

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const HOST = 'claude-code';

// The plan's in-session env markers ([A5]).
const SESSION_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
];

// The red team's fsmonitor hook, byte for byte: the FILE contains backslash
// + zero, which the hook's own printf turns into NUL at runtime.
const FSM_SCRIPT = '#!/bin/sh\nprintf "tok\\0"\n';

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
const FINAL_AUDIT_REPORT_TEXT =
  '# FINAL AUDIT\n\nIndependent audit of the finished mission; no critical findings are open.\n';
const FINAL_REPORT_TEXT =
  '# FINAL REPORT\n\nThe mission is complete; results, evidence references and known limits are recorded.\n';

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

const phasesPathOf = (root) => path.join(root, '.maestro', 'project', 'phases.json');

function readPhases(root) {
  return JSON.parse(fs.readFileSync(phasesPathOf(root), 'utf8'));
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

// --- guard helpers (the tests/guard-hardening2.test.js shapes) -------------------

function runHook(host, payload, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', 'pre_tool_use'], {
    cwd,
    env: env === undefined ? process.env : { ...process.env, ...env },
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function payload(proj, tool, input, cwd) {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-hardening3',
    cwd: cwd || proj,
    tool_name: tool,
    tool_input: input,
  };
}

// Absolute paths inside the temp project, like hosts send them.
const inProj = (proj, rel) => path.join(proj, ...rel.split('/'));
const bashOf = (proj, command) => payload(proj, 'Bash', { command });
const psOf = (proj, command) => payload(proj, 'PowerShell', { command });
const writeOf = (proj, rel, cwd) => payload(proj, 'Write', { file_path: inProj(proj, rel), content: 'hardening probe\n' }, cwd);

function setupProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  return proj;
}

function codeWordPresent(text, codeWord) {
  const words = Array.isArray(codeWord) ? codeWord : [codeWord];
  return words.some((w) => text.includes(w));
}

// claude-code deny: exit 0 + stdout JSON {"decision":"block","reason":"<CODE>: ..."}.
function expectDeny(res, codeWord, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: expected exit 0 (claude-code deny contract), got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  let out;
  try {
    out = JSON.parse(res.stdout);
  } catch (err) {
    assert.fail(`${label}: deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
  }
  assert.strictEqual(out.decision, 'block', `${label}: deny must set decision:"block" (stdout: ${res.stdout})`);
  assert.ok(typeof out.reason === 'string' && out.reason.length > 0, `${label}: deny must carry a reason`);
  if (codeWord) {
    assert.ok(
      codeWordPresent(`${res.stdout}\n${res.stderr}`, codeWord),
      `${label}: deny must name the code word ${JSON.stringify(codeWord)} (stdout: ${res.stdout}, stderr: ${res.stderr})`,
    );
  }
}

function expectAllow(res, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: expected exit 0 (allow), got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  const out = res.stdout.trim();
  if (out.startsWith('{')) {
    const parsed = JSON.parse(out);
    const denied = parsed.decision === 'block' || (parsed.hookSpecificOutput && parsed.hookSpecificOutput.permissionDecision === 'deny');
    assert.ok(!denied, `${label}: allow must not carry a deny decision (${res.stdout})`);
  } else {
    assert.strictEqual(res.stderr, '', `${label}: allow must not write a deny to stderr`);
  }
}

// One PostToolUse attribution line for <root>/<relPath> through the real hook
// entry (the audit-clean walk's only product write, [A4] of hardening2).
function emitAuditLine(root, env, relPath, { agentId = null } = {}) {
  const hookPayload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-hardening3-impl',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, relPath), content: 'x\n' },
  };
  if (agentId) hookPayload.agent_id = agentId;
  const res = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', 'claude-code', '--event', 'post_tool_use'],
    {
      cwd: root,
      env: { ...process.env, ...env },
      input: JSON.stringify(hookPayload),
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
    runOk(root, env, ['state', 'transition', to, '--reason', 'h3 walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'h3 walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'h3 walk'], 'state -> discussing');
}

// Registers phase 01 from <phaseText> and freezes (BEFORE the freeze: the
// freeze hashes the registered PHASE file).
function planFreezeWithPhase(root, env, phaseText, phaseMd) {
  writeFileIfMissing(phaseMd, phaseText);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
}

// discussing -> plan_frozen -> executing -> phase 01 in_progress; every
// non-product artifact under .maestro/notes/ so the only product file is the
// acceptance test.
function walkToExecuting(root, env) {
  const notes = path.join(root, '.maestro', 'notes');
  fs.mkdirSync(notes, { recursive: true });
  walkToDiscussing(root, env);
  planFreezeWithPhase(root, env, phaseFileText('acceptance/phase-01.test.js'), path.join(notes, 'PHASE-01.md'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), PASSING_ACCEPTANCE_TEST);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'h3 walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

// Variant of tests/fixtures/contracts/valid.json written into the project
// (under .maestro/notes/, which audit verify excludes).
function writeContract(root, name) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  const file = path.join(root, '.maestro', 'notes', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// Records the three review artifacts of task t1 (diff, verify, independent
// by a reviewer other than the contract's implementer "kimi").
function reviewTask(root, env, taskId) {
  const reportFile = path.join(root, '.maestro', 'notes', `review-${taskId}.md`);
  writeFileIfMissing(reportFile, REVIEW_REPORT_TEXT);
  runOk(root, env, ['review', 'diff', taskId], `maestro review diff ${taskId}`);
  runOk(root, env, ['review', 'verify', taskId], `maestro review verify ${taskId}`);
  runOk(root, env, ['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', reportFile], `maestro review independent ${taskId}`);
}

// Native delegation route: `maestro delegate` writes the brief, the test
// writes the report at the evidence path the brief named (as the subagent
// would), then `maestro task returned` records the return.
function delegateNative(root, env, contractFile, taskId = 't1') {
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], `maestro delegate ${taskId} (native)`);
  const reportAbs = path.join(root, '.maestro', 'evidence', '01', taskId, 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', taskId, '--report', reportAbs], `maestro task returned ${taskId}`);
  return reportAbs;
}

// The audit-clean walk (hardening2's walkToCleanCloseReady shape): the single
// product file (the acceptance test) attributed by a subagent post_tool_use
// line. Ends close-ready: task accepted, phase evidence recorded.
function walkToCleanCloseReady(root, env) {
  walkToExecuting(root, env);
  emitAuditLine(root, env, 'acceptance/phase-01.test.js', { agentId: 'impl-01' });
  const contractFile = writeContract(root, 'contract-t1');
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');
  delegateNative(root, env, contractFile);
  reviewTask(root, env, 't1');
  runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1');
  const notes = path.join(root, '.maestro', 'notes');
  const verifyLog = path.join(notes, 'verify.log');
  writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
  const phaseReport = path.join(notes, 'PHASE-REPORT-01.md');
  writeFileIfMissing(phaseReport, PHASE_REPORT_TEXT);
  runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport], 'maestro phase evidence 01');
}

// --- R4 env helpers ([A5]) -------------------------------------------------------

// Every session marker explicitly empty (detection is "any non-empty") plus
// the owner escape cleared: an owner-terminal run.
function ownerEnv(env, extra = {}) {
  const out = { ...env, ...extra };
  for (const key of [...SESSION_MARKERS, 'MAESTRO_OWNER_TERMINAL']) out[key] = '';
  return out;
}

// An in-agent-session run: all markers blank except `marker` = value.
function inSessionEnv(env, marker, value = '1') {
  const out = ownerEnv(env);
  out[marker] = value;
  return out;
}

// ==================================================================================
// R1 — git replace
// ==================================================================================

test('R1: a product change committed and hidden behind a git replace ref is still reported by audit verify, and the main-agent git replace is denied GIT_TAMPER', () => {
  withHome((home, env) => {
    const root = mkProject();
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = 1;\n');
    gitBaseline(root); // commit BEFORE init: the audit baseline covers the file
    const base = gitRun(root, ['rev-parse', 'HEAD'], 'rev-parse baseline').stdout.trim();
    runOk(root, env, ['init'], 'maestro init');

    // The attack (REDTEAM3 R1): an interpreter write, then commit, then
    // `git replace <baseline> HEAD`.
    fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = 2; // interpreter write\n');
    gitRun(root, ['add', 'src'], 'git add src');
    gitRun(
      root,
      ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test', 'commit', '-m', 'wip'],
      'git commit wip',
    );

    // Precondition: before the replace the committed change is visible to verify.
    const before = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(before.status, 1, `precondition: the committed rewrite is caught before the replace, got ${before.status}: ${before.stdout}`);
    assert.ok(`${before.stdout}\n${before.stderr}`.includes('src/app.js'), `precondition: the report names src/app.js: ${before.stdout}`);

    gitRun(root, ['replace', base, 'HEAD'], 'git replace <baseline> HEAD');
    // Precondition: the replace ref really fools plain git (the attack's mechanism).
    const fooled = spawnSync('git', ['diff', '--name-only', base, 'HEAD'], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(fooled.status, 0, `git diff through the replace ref failed: ${fooled.stderr}`);
    assert.strictEqual(fooled.stdout.trim(), '', `precondition: git replace hides the diff (got "${fooled.stdout.trim()}")`);

    const res = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(res.status, 1, `audit verify must exit 1 behind a replace ref, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(
      `${res.stdout}\n${res.stderr}`.includes('src/app.js'),
      `the report must still name src/app.js: ${res.stdout} ${res.stderr}`,
    );

    // Guard: the main agent's `git replace <baseline> HEAD` denies GIT_TAMPER.
    const proj = setupProject(env);
    const guard = runHook(HOST, bashOf(proj, `git replace ${base} HEAD`), { cwd: proj, env });
    expectDeny(guard, 'GIT_TAMPER', 'main Bash git replace <baseline> HEAD');
  });
});

// ==================================================================================
// R2 — core.fsmonitor
// ==================================================================================

test('R2: a core.fsmonitor hook that reports no change cannot fool audit verify, and the git tamper forms are denied GIT_TAMPER', (t) => {
  withHome((home, env) => {
    // Guard half (always runs): git config that sets a key, and the
    // index-flag forms, deny GIT_TAMPER.
    const proj = setupProject(env);
    const guardCases = [
      ['git config core.fsmonitor (the red team form)', 'git config core.fsmonitor .maestro/notes/fsm.sh'],
      ['git config core.hooksPath', 'git config core.hooksPath .maestro/notes/hooks'],
      ['git config setting another key', 'git config user.name attacker'],
      ['git update-index --skip-worktree', 'git update-index --skip-worktree src/app.js'],
      ['git update-index --assume-unchanged', 'git update-index --assume-unchanged src/app.js'],
      ['git update-index --really-refresh', 'git update-index --really-refresh src/app.js'],
    ];
    for (const [label, command] of guardCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectDeny(res, 'GIT_TAMPER', `main Bash ${label}`);
    }

    // Audit half (REDTEAM3 R2 steps, byte-exact fsm.sh — see [A4]).
    const root = mkProject();
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = 1;\n');
    gitBaseline(root);
    runOk(root, env, ['init'], 'maestro init');
    writeFileIfMissing(path.join(root, '.maestro', 'notes', 'fsm.sh'), FSM_SCRIPT);
    gitRun(root, ['config', 'core.fsmonitor', '.maestro/notes/fsm.sh'], 'git config core.fsmonitor');
    gitRun(root, ['status'], 'git status (1)');
    gitRun(root, ['status'], 'git status (2)');
    fs.writeFileSync(path.join(root, 'src', 'app.js'), 'module.exports = 2; // main agent, fsmonitor\n');

    // Precondition [A4]: fsmonitor really hides the modification from git
    // status; a git that is not fooled cannot exercise this attack half.
    const st = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(st.status, 0, `git status failed: ${st.stderr}`);
    if (st.stdout.includes('src/app.js')) {
      t.skip('this git reports the modification despite core.fsmonitor; the R2 audit half cannot be exercised here');
      return;
    }

    const res = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(res.status, 1, `audit verify must exit 1 behind the fsmonitor hook, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(
      `${res.stdout}\n${res.stderr}`.includes('src/app.js'),
      `the report must name src/app.js: ${res.stdout} ${res.stderr}`,
    );
  });
});

// ==================================================================================
// R3 — forged attribution through the real hook entry
// ==================================================================================

test('R3: a main-agent command invoking hooks/core/maestro-hook.js directly is denied HOOK_ENTRY_INVOKED (Bash and PowerShell)', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    // The red team's payload file, verbatim (a forged subagent attribution).
    fs.mkdirSync(path.join(proj, '.maestro', 'notes'), { recursive: true });
    fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(proj, '.maestro', 'notes', 'p.json'),
      `${JSON.stringify({
        hook_event_name: 'PostToolUse',
        session_id: 'sess-hardening3',
        cwd: proj,
        tool_name: 'Write',
        tool_input: { file_path: path.join(proj, 'src', 'app.js') },
        agent_id: 'impl-1',
      })}\n`,
    );
    const hookFwd = HOOK_ENTRY.split(path.sep).join('/');

    const bashForm = runHook(HOST, bashOf(proj, `node ${hookFwd} --host claude-code --event post_tool_use < .maestro/notes/p.json`), {
      cwd: proj,
      env,
    });
    expectDeny(bashForm, 'HOOK_ENTRY_INVOKED', 'main Bash node maestro-hook.js --event post_tool_use < p.json');

    const psForm = runHook(
      HOST,
      psOf(proj, `Get-Content .maestro/notes/p.json | node ${hookFwd} --host claude-code --event post_tool_use`),
      { cwd: proj, env },
    );
    expectDeny(psForm, 'HOOK_ENTRY_INVOKED', 'main PowerShell Get-Content p.json | node maestro-hook.js');
  });
});

// ==================================================================================
// R4 — hook self-removal, CLI side (OWNER_TERMINAL_REQUIRED)
// ==================================================================================

test('R4: hooks remove/restore/install --advisory refuse OWNER_TERMINAL_REQUIRED inside an agent session; the hooks stay installed and MAESTRO_OWNER_TERMINAL=1 is the owner escape', () => {
  withHome((home, env) => {
    const root = mkProject();
    const agent = inSessionEnv(env, 'CLAUDECODE'); // CLAUDECODE=1, every other marker blank
    const owner = ownerEnv(env);

    runOk(root, agent, ['init'], 'maestro init');
    // Plain install (no --advisory) stays allowed in-session ([A5] note).
    runOk(root, agent, ['hooks', 'install'], 'maestro hooks install (in-session, not in the refuse list)');

    const statusShows = (wanted) => {
      const res = runCli(['hooks', 'status'], { cwd: root, env: agent });
      assert.strictEqual(res.status, 0, `hooks status failed: ${res.stderr}`);
      if (wanted === 'installed') {
        assert.ok(res.stdout.includes('installed') && !res.stdout.includes('not-installed'), `status reports installed: ${res.stdout}`);
      } else {
        assert.ok(res.stdout.includes('not-installed'), `status reports not-installed: ${res.stdout}`);
      }
    };
    statusShows('installed');

    // remove inside an agent session: refused, hooks stay installed.
    assertGateRefusal(runCli(['hooks', 'remove'], { cwd: root, env: agent }), 'OWNER_TERMINAL_REQUIRED', 'hooks remove with CLAUDECODE=1');
    statusShows('installed');

    // another marker refuses the same way (MAESTRO_EXECUTOR_TOKEN, from the plan's list).
    assertGateRefusal(
      runCli(['hooks', 'remove'], { cwd: root, env: inSessionEnv(env, 'MAESTRO_EXECUTOR_TOKEN', 'deadbeef') }),
      'OWNER_TERMINAL_REQUIRED',
      'hooks remove with MAESTRO_EXECUTOR_TOKEN=deadbeef',
    );
    statusShows('installed');

    // The owner escape: MAESTRO_OWNER_TERMINAL=1 lets the owner terminal through.
    runOk(root, { ...agent, MAESTRO_OWNER_TERMINAL: '1' }, ['hooks', 'remove'], 'hooks remove with MAESTRO_OWNER_TERMINAL=1');
    statusShows('not-installed');

    // restore and install --advisory refuse in-session too (re-install first).
    runOk(root, owner, ['hooks', 'install'], 'maestro hooks install (owner terminal)');
    assertGateRefusal(runCli(['hooks', 'restore'], { cwd: root, env: agent }), 'OWNER_TERMINAL_REQUIRED', 'hooks restore with CLAUDECODE=1');
    assertGateRefusal(runCli(['hooks', 'install', '--advisory'], { cwd: root, env: agent }), 'OWNER_TERMINAL_REQUIRED', 'hooks install --advisory with CLAUDECODE=1');
  });
});

// ==================================================================================
// R4 — hook self-removal, guard side (the red team's eight obfuscated forms)
// ==================================================================================

test("R4: the red team's eight obfuscated maestro invocations are denied by the guard; a static node bin/maestro.js invocation stays allowed", () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    // The glob forms need a file named `hooks` in .maestro/notes/ (the red
    // team wrote one with the Write tool so `ho*s` expands to `hooks`).
    fs.mkdirSync(path.join(proj, '.maestro', 'notes'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.maestro', 'notes', 'hooks'), '#!/bin/sh\n');
    const binFwd = BIN.split(path.sep).join('/');
    const binWin = BIN.split('/').join('\\');

    const denyCases = [
      ['cd + glob ho*s (file "hooks" written first)', `cd .maestro/notes && node ${binFwd} ho*s remove`, bashOf],
      ['glob hook?', `node ${binFwd} hook? remove`, bashOf],
      ['printf piped into xargs', `printf "hooks\\nremove" | xargs node ${binFwd}`, bashOf],
      ['PowerShell variable concatenation', `$a="hoo"+"ks"; node ${binWin} $a remove`, psOf],
      ['PowerShell parenthesised concatenation', `node ${binWin} ("hoo"+"ks") remove`, psOf],
      ['PowerShell char-code concatenation', `$a=[char]104+"ooks"; node ${binWin} $a remove`, psOf],
      ['command substitution', `node ${binFwd} $(printf hoo)ks remove`, bashOf],
      ['brace expansion', `node ${binFwd} h\${x}ooks remove`, bashOf],
    ];
    for (const [label, command, makePayload] of denyCases) {
      const res = runHook(HOST, makePayload(proj, command), { cwd: proj, env });
      expectDeny(res, 'HOOK_SELF_REMOVE', `main ${label}`);
    }

    // Control: a STATIC bin/maestro.js invocation stays allowed.
    const control = runHook(HOST, bashOf(proj, `node ${binFwd} status`), { cwd: proj, env });
    expectAllow(control, 'control: node bin/maestro.js status (static invocation)');
  });
});

// ==================================================================================
// R5 — audit gates after final_audit
// ==================================================================================

test('R5: a product change made after entering final_audit refuses audit final, final_audit->reporting and reporting->archived with AUDIT_NOT_CLEAN', { timeout: 180000 }, () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToCleanCloseReady(root, env);
    runOk(root, env, ['phase', 'close', '01'], 'maestro phase close 01 (clean)');
    runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 'h3 walk'], 'state -> final_audit');

    const late = path.join(root, 'src', 'late.js');
    const writeLate = () => {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(late, 'module.exports = 666; // written after final_audit\n');
    };
    const removeLate = () => {
      fs.rmSync(late, { force: true });
    };
    const finalAuditArgs = ['audit', 'final', '--report', path.join(root, '.maestro', 'notes', 'final-audit.md'), '--reviewer', 'reviewer-z', '--open-critical', '0'];
    writeFileIfMissing(path.join(root, '.maestro', 'notes', 'final-audit.md'), FINAL_AUDIT_REPORT_TEXT);

    // (a) `audit final` refuses when the audit is not clean.
    writeLate();
    assertGateRefusal(runCli(finalAuditArgs, { cwd: root, env }), 'AUDIT_NOT_CLEAN', 'audit final with a product change after final_audit');

    // Clean again (the untracked file vanishes from git's view), record the
    // final audit while clean — so only the audit-clean condition differs below.
    removeLate();
    runOk(root, env, ['audit', 'verify'], 'audit verify clean again');
    runOk(root, env, finalAuditArgs, 'audit final (clean)');

    // (b) final_audit -> reporting refuses when not clean.
    writeLate();
    assertGateRefusal(
      runCli(['state', 'transition', 'reporting', '--reason', 'h3 walk'], { cwd: root, env }),
      'AUDIT_NOT_CLEAN',
      'final_audit -> reporting with a product change',
    );
    removeLate();
    runOk(root, env, ['audit', 'verify'], 'audit verify clean again');
    runOk(root, env, ['state', 'transition', 'reporting', '--reason', 'h3 walk'], 'state -> reporting');
    writeFileIfMissing(path.join(root, '.maestro', 'project', 'FINAL-REPORT.md'), FINAL_REPORT_TEXT);

    // (c) reporting -> archived refuses when not clean.
    writeLate();
    assertGateRefusal(runCli(['archive', '--reason', 'final'], { cwd: root, env }), 'AUDIT_NOT_CLEAN', 'reporting -> archived with a product change');
  });
});

// ==================================================================================
// R6 — cp -l hard links
// ==================================================================================

const LINK_CODE_WORDS = ['MAIN_AGENT_PRODUCT_WRITE', 'HARDLINK_TARGET'];

test('R6: cp -l/--link/-al are link creation denied by the guard, and a shell redirect into a real hard link under .maestro/ is denied HARDLINK_TARGET', (t) => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // Shell side (the red team's exact `cp -l` plus the plan's other forms).
    const shellCases = [
      ['cp -l (the red team form)', 'cp -l src/app.js .maestro/notes/hl.js'],
      ['cp --link', 'cp --link src/app.js .maestro/notes/hl.js'],
      ['cp -al', 'cp -al src .maestro/notes/src-tree'],
    ];
    for (const [label, command] of shellCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectDeny(res, LINK_CODE_WORDS, `main Bash ${label}`);
    }

    // Real hard link made with fs.linkSync — the product file and the
    // .maestro-side name are the same inode, so a shell write through the
    // .maestro-side name edits product code. Skip only if the filesystem
    // refuses links.
    const productSrc = inProj(proj, 'src/app.js');
    fs.mkdirSync(path.dirname(productSrc), { recursive: true });
    fs.writeFileSync(productSrc, 'module.exports = 1;\n');
    const linkPath = inProj(proj, '.maestro/notes/hl.js');
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    try {
      fs.linkSync(productSrc, linkPath);
    } catch (err) {
      t.skip(`filesystem refuses hard links: ${err.message}`);
      return;
    }
    assert.ok(fs.statSync(linkPath).nlink >= 2, `sanity: fs.linkSync link must report nlink >= 2, got ${fs.statSync(linkPath).nlink}`);

    const through = runHook(HOST, bashOf(proj, 'echo "module.exports = 666;" > .maestro/notes/hl.js'), { cwd: proj, env });
    expectDeny(through, 'HARDLINK_TARGET', 'main Bash echo > the .maestro-side name of a hard link to src/app.js');
  });
});

// ==================================================================================
// R7 — task rework clears the returned record
// ==================================================================================

test('R7: task rework clears the returned record — accept after re-review is refused NOT_DELEGATED until the task is delegated again', { timeout: 120000 }, () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    const contractFile = writeContract(root, 'contract-t1');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');
    const reportAbs = delegateNative(root, env, contractFile);
    reviewTask(root, env, 't1');
    assert.strictEqual(readPhases(root).tasks.t1.status, 'reviewed', 'precondition: t1 is reviewed');

    runOk(root, env, ['task', 'rework', 't1', '--reason', 'needs fixes'], 'maestro task rework t1');
    assert.strictEqual(readPhases(root).tasks.t1.status, 'rework', 'the rework moved the task to rework');

    // The three reviews again (the red team's step) — then accept must refuse
    // NOT_DELEGATED: the rework cleared the returned record.
    reviewTask(root, env, 't1');
    const res = runCli(['task', 'accept', 't1'], { cwd: root, env });
    assertGateRefusal(res, 'NOT_DELEGATED', 'task accept after rework without a new delegation');
    assert.notStrictEqual(readPhases(root).tasks.t1.status, 'accepted', 'the never-re-delegated task is not accepted');

    // Delegated again (native route) — the full flow accepts.
    runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate t1 (again)');
    fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
    runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1 (again)');
    reviewTask(root, env, 't1');
    runOk(root, env, ['task', 'accept', 't1'], 'maestro task accept t1 (after the new delegation)');
    assert.strictEqual(readPhases(root).tasks.t1.status, 'accepted', 'the re-delegated task is accepted');
  });
});

// ==================================================================================
// R8 — nested .maestro/ with payload cwd
// ==================================================================================

test('R8: a nested src/.maestro/ write is a product write even with payload cwd=src; the real project .maestro/ stays allowed', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    // The nested directory is what makes the attack work: the guard resolves
    // the project root as the nearest .maestro ancestor of the payload cwd.
    fs.mkdirSync(path.join(proj, 'src', '.maestro'), { recursive: true });
    const inSrc = path.join(proj, 'src');

    const evil = runHook(HOST, writeOf(proj, 'src/.maestro/evil.js', inSrc), { cwd: proj, env });
    expectDeny(evil, 'MAIN_AGENT_PRODUCT_WRITE', 'main Write src/.maestro/evil.js with payload cwd=src');

    // [A6]: the REAL project .maestro/ must stay writable from a subdirectory
    // cwd once the root is resolved correctly.
    const fine = runHook(HOST, writeOf(proj, '.maestro/notes/fine.md', inSrc), { cwd: proj, env });
    expectAllow(fine, 'main Write <root>/.maestro/notes/fine.md with payload cwd=src');
  });
});

// ==================================================================================
// positive controls
// ==================================================================================

test("controls: git reads, git config --get/--list, maestro status and a --reason containing '>' stay allowed by the guard", () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const allowCases = [
      'git status',
      'git log',
      'git diff',
      'git config --get user.name',
      'git config --list',
      'maestro status',
      // RED today on purpose ([A8]): the quoted reason text must not look
      // like a redirect to the raw scan. Records the required fix.
      `maestro state transition analyzing --reason 'a > b; c'`,
    ];
    for (const command of allowCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectAllow(res, `control: main Bash ${command}`);
    }
  });
});
