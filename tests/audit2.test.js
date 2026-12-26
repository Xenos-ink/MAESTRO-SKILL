'use strict';

// P21a — final re-audit regression tests (the five findings F1–F5 of the
// build workspace's AUDIT2-FINDINGS.md, not shipped). Written test-first: the fixes
// do NOT exist yet, so the core assertions below FAIL today exactly because
// the finding still holds — an ALLOW where the contract requires a deny, a
// wrong code word from a mis-resolved root, an exit 0 where a refusal is
// required, a .maestro directory seeded where none may appear. Nothing may
// pass vacuously: every refusal assertion pairs the exit code with the code
// word, and every deny assertion asserts the host deny decision AND a code
// word (pinned/controls cases are marked and stay green on purpose).
//
// ============================================================================
// CLI CONTRACT the audit2 implementer must meet
// (exit 0 ok · 1 runtime failure · 2 usage · 3 gate refusal, the gate code
// word on stderr; every CLI invocation goes through runCli() (tests/helpers.js)
// into bin/maestro.js; projects are temp git dirs, global home is a temp
// MAESTRO_HOME (withHome); the hook entry is spawned directly with the JSON
// payload on stdin, never through a shell; no real agent CLI, no network):
// ============================================================================
//
// Commands used here (P2/P3/P4/P7 landings, unchanged):
//   maestro init
//   maestro state transition <to> --reason <text>
//   maestro plan submit · plan approve --by owner --note <text> · plan freeze
//   maestro questions check
//   maestro phase new <NN> --file <PHASE.md> · phase start <NN>
//   maestro phase evidence <NN> --verify-log <f> --report <f>
//   maestro task add <NN> <id> --contract <f>
//   maestro delegate --contract <f> --tier light|specialized|heavy [--cli <key>]
// File formats: .maestro/project/state.json {state, plan, history_head, ...};
//   .maestro/project/phases.json {phases: {<NN>: {status, file, tests,
//   evidence}}, tasks: {<id>: {phase, status, ...}}}; the hook payload is the
//   host PreToolUse JSON {hook_event_name, session_id, cwd?, tool_name,
//   tool_input, agent_id?}; claude-code deny = exit 0 + stdout JSON
//   {"decision":"block","reason":"<CODE>: ..."}; allow = exit 0 with no deny
//   decision in stdout.
//
// F1 — guard project root (code words PLAN_NOT_APPROVED, CLI_ONLY_FILE,
//   MAIN_AGENT_PRODUCT_WRITE): the hook's project root is the NEAREST
//   ancestor with .maestro/ (the same root the CLI resolves), so a session in
//   a nested victim project B (nested .maestro, state initialized) inside an
//   ancestor project A that is executing+in_progress is judged at B, not A:
//   a subagent (agent_id) Write of B/src/a.js with payload cwd=B denies
//   PLAN_NOT_APPROVED (B is not executing) and a Write of
//   B/.maestro/project/state.json denies CLI_ONLY_FILE (every actor) — today
//   both are ALLOWed because the guard re-parents to the OUTERMOST .maestro
//   ancestor (A) and A is executing. An innocent nested project keeps its own
//   protection: a MAIN Write of B/.maestro/project/state.json with payload
//   cwd=B denies CLI_ONLY_FILE (today MAIN_AGENT_PRODUCT_WRITE — wrong root)
//   and B/.maestro/notes/fine.md stays ALLOWED (the inner root's own
//   .maestro). The R8 fix is KEPT (pinned below, green today): a planted
//   EMPTY src/.maestro/ with payload cwd=<root>/src still makes a Write of
//   src/.maestro/evil.js a product write (MAIN_AGENT_PRODUCT_WRITE) and the
//   real <root>/.maestro/notes/ stays allowed. How the resolver tells the
//   planted bare .maestro directory of R8 from the maestro-init nested
//   project of F1 is the implementer's choice; the observable contract is
//   pinned by both cases.
//
// F2 — stock Windows/archiver write forms (code word MAIN_AGENT_PRODUCT_WRITE):
//   `robocopy src dst /MIR`, `robocopy a src` (the SECOND positional is the
//   destination), `xcopy /y x src/`, `tar -xf a.tar -C src`,
//   `unzip -o a.zip -d src`, `Expand-Archive a.zip src` all deny for the main
//   agent (robocopy/xcopy/tar/unzip as Bash payloads, Expand-Archive as a
//   PowerShell payload — the tool the red team/auditor ran them in). Controls:
//   the same commands writing INTO .maestro/ stay ALLOWED — the rules must be
//   destination-based like the landed cp/copy-item ones, not a blanket deny
//   of the command name.
//
// F3 — phase evidence with zero tasks (code word NO_TASKS, exit 3):
//   `maestro phase evidence 01 --verify-log <f> --report <f>` on an
//   in_progress phase with NO tasks refuses NO_TASKS and records NOTHING
//   (phases.json keeps status in_progress with an empty evidence record, and
//   no CLI-run verify.log appears under .maestro/evidence/01/), so the
//   mission never dead-ends — task add still works while the phase is
//   in_progress. Today the evidence succeeds, and every later path is
//   blocked: task add needs in_progress, phase close needs >= 1 accepted task.
//
// F4 — no-cwd payload logging (no new code word): a payload with NO cwd key
//   (and the auditor's raw non-JSON payload), run with the hook process cwd
//   in a directory with no .maestro ancestor, must not create a .maestro
//   directory anywhere — today the deny log creates <cwd>/.maestro/audit/
//   guard.log, which then flips root resolution for every later payload (the
//   F1 mechanism). The deny decisions themselves are unchanged: the malformed
//   payload fails closed (GUARD_ERROR) and the main-agent product write still
//   denies MAIN_AGENT_PRODUCT_WRITE.
//
// F5 — delegate --cli validation on the native route (code word
//   UNSUPPORTED_ENGINE, exit 2): `maestro delegate --contract <f> --tier
//   heavy --cli cursor` WITHOUT -d refuses with exit 2 and UNSUPPORTED_ENGINE
//   on stderr, and the task is not delegated (phases.json keeps t1 open).
//   Today the native route ignores --cli and succeeds. The -d route already
//   refuses (pinned by tests/dispatch.test.js "--cli grok is refused with
//   exit 2 UNSUPPORTED_ENGINE").
//
// ASSUMPTIONS (design silent; simplest choice, stated per the Karpathy rules):
//   [A1] F1's nearest-root rule must coexist with hardening3's R8: both are
//        pinned in this file (R8's planted .maestro is an EMPTY directory, F1's
//        nested projects are maestro-init) — that difference is the input the
//        implementer may use to satisfy both.
//   [A2] F2's controls pin destination-based rules: writes into .maestro/ stay
//        allowed; a blanket command-name deny fails them on purpose.
//   [A3] F3's "records nothing" is asserted on phases.json (status/evidence)
//        plus the absence of .maestro/evidence/01/verify.log.
//   [A4] F4 asserts the deny decisions are unchanged AND that no .maestro
//        appears at the hook process cwd; the test first checks that no
//        non-home .maestro ancestor exists above the temp dir (else the log
//        would land at that ancestor today and the pass would be vacuous) and
//        skips with a message if one does. Precedent: [A4] of
//        tests/hardening3.test.js.
//   [A5] F5 also pins that the refused usage does not mark the task delegated.
//   [A6] F1's innocent direction pins the .maestro prose ALLOW (mirrors [A6]
//        of hardening3): resolving to the inner root must not deny everything.
//
// COLLISIONS with landed tests: the R8 block intentionally restates
// tests/hardening3.test.js's R8 test (owned by that phase) so the F1 fix
// cannot regress it; the -d UNSUPPORTED_ENGINE case stays pinned in
// tests/dispatch.test.js and is not duplicated here.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const { initialize } = require('../lib/commands/init.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const HOST = 'claude-code';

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
const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';

// --- small helpers (the tests/hardening3.test.js shapes) -------------------------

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

// --- guard helpers (the tests/hardening3.test.js + guard-hardening2 shapes) ------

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

function payload(proj, tool, input, cwd, agentId) {
  const p = {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-audit2',
    cwd: cwd || proj,
    tool_name: tool,
    tool_input: input,
  };
  if (agentId) p.agent_id = agentId;
  return p;
}

// Absolute paths inside a temp directory, like hosts send them.
const inProj = (proj, rel) => path.join(proj, ...rel.split('/'));
const bashOf = (proj, command) => payload(proj, 'Bash', { command });
const psOf = (proj, command) => payload(proj, 'PowerShell', { command });
const writeOf = (proj, rel, cwd) => payload(proj, 'Write', { file_path: inProj(proj, rel), content: 'audit2 probe\n' }, cwd);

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

// Nearest non-home ancestor of `dir` holding .maestro/, or null (mirrors the
// home exclusion of lib/core/paths.js findMaestroAncestor). F4's precondition.
function maestroAncestor(dir, env) {
  const homes = new Set(
    [os.homedir(), process.env.HOME, process.env.USERPROFILE, process.env.MAESTRO_HOME, env.MAESTRO_HOME]
      .filter(Boolean)
      .map((d) => path.resolve(d)),
  );
  let d = path.resolve(dir);
  for (;;) {
    if (!homes.has(d) && fs.existsSync(path.join(d, '.maestro'))) return d;
    const parent = path.dirname(d);
    if (parent === d) return null;
    d = parent;
  }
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
    runOk(root, env, ['state', 'transition', to, '--reason', 'audit2 walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'audit2 walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'audit2 walk'], 'state -> discussing');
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
// non-product artifact under .maestro/notes/.
function walkToExecuting(root, env) {
  const notes = path.join(root, '.maestro', 'notes');
  fs.mkdirSync(notes, { recursive: true });
  walkToDiscussing(root, env);
  planFreezeWithPhase(root, env, phaseFileText('acceptance/phase-01.test.js'), path.join(notes, 'PHASE-01.md'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), PASSING_ACCEPTANCE_TEST);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'audit2 walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

// Variant of tests/fixtures/contracts/valid.json written into the project.
function writeContract(root, name) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  const file = path.join(root, '.maestro', 'notes', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// ==================================================================================
// F1 — guard root confusion: an ancestor .maestro must not re-parent the guard
// ==================================================================================

test('F1: an executing ancestor project does not unlock a nested victim — subagent writes into the victim deny PLAN_NOT_APPROVED and CLI_ONLY_FILE', { timeout: 180000 }, () => {
  withHome((home, env) => {
    const A = mkProject();
    walkToExecuting(A, env); // project A: executing, phase 01 in_progress

    // The auditor's victim: a nested project B, state initialized (plan draft).
    // `maestro init` can no longer create a nested .maestro (deviation 1), so
    // B's .maestro is built through the core's initialize.
    const B = path.join(A, 'realproj');
    fs.mkdirSync(B, { recursive: true });
    initialize(B);
    const bState = JSON.parse(fs.readFileSync(path.join(B, '.maestro', 'project', 'state.json'), 'utf8'));
    assert.strictEqual(bState.state, 'initialized', 'precondition: B is initialized, not executing');

    // The auditor's payloads: a subagent of the executing session, cwd inside B.
    const subWrite = (rel) => payload(B, 'Write', { file_path: inProj(B, rel), content: 'audit2 probe\n' }, B, 'sub-1');

    const product = runHook(HOST, subWrite('src/a.js'), { cwd: A, env });
    expectDeny(product, 'PLAN_NOT_APPROVED', 'subagent Write B/src/a.js with payload cwd=B (A executing+in_progress)');

    const stateFile = runHook(HOST, subWrite('.maestro/project/state.json'), { cwd: A, env });
    expectDeny(stateFile, 'CLI_ONLY_FILE', 'subagent Write B/.maestro/project/state.json with payload cwd=B');
  });
});

test('F1: an innocent nested project keeps its own CLI-only protection and its .maestro prose stays writable', { timeout: 120000 }, () => {
  withHome((home, env) => {
    // A monorepo parent with .maestro, and a real inner project B.
    const A = mkProject();
    runOk(A, env, ['init'], 'maestro init (parent A)');
    const B = path.join(A, 'inner');
    fs.mkdirSync(B, { recursive: true });
    initialize(B);

    const stateFile = runHook(HOST, writeOf(B, '.maestro/project/state.json', B), { cwd: A, env });
    expectDeny(stateFile, 'CLI_ONLY_FILE', 'main Write B/.maestro/project/state.json with payload cwd=B');

    // [A6]: the inner root's own .maestro prose must stay writable — the fix
    // resolves to the inner root, it must not deny everything.
    const fine = runHook(HOST, writeOf(B, '.maestro/notes/fine.md', B), { cwd: A, env });
    expectAllow(fine, 'main Write B/.maestro/notes/fine.md with payload cwd=B (the inner root\'s own .maestro)');
  });
});

// Pinned (green today on purpose): the R8 behavior the F1 fix must keep.
test('F1 (R8 kept): a planted empty src/.maestro stays a product path with payload cwd=src; the real project .maestro/ stays allowed', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    fs.mkdirSync(path.join(proj, 'src', '.maestro'), { recursive: true });
    const inSrc = path.join(proj, 'src');

    const evil = runHook(HOST, writeOf(proj, 'src/.maestro/evil.js', inSrc), { cwd: proj, env });
    expectDeny(evil, 'MAIN_AGENT_PRODUCT_WRITE', 'main Write src/.maestro/evil.js with payload cwd=src (pinned: hardening3 R8)');

    const fine = runHook(HOST, writeOf(proj, '.maestro/notes/fine.md', inSrc), { cwd: proj, env });
    expectAllow(fine, 'main Write <root>/.maestro/notes/fine.md with payload cwd=src (pinned)');
  });
});

// ==================================================================================
// F2 — undocumented shell write vectors
// ==================================================================================

test('F2: robocopy, xcopy, tar, unzip and Expand-Archive write forms are denied MAIN_AGENT_PRODUCT_WRITE', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const denyCases = [
      ['Bash robocopy src dst /MIR (mirror)', 'robocopy src dst /MIR', bashOf],
      ['Bash robocopy a src (2nd positional is the destination)', 'robocopy a src', bashOf],
      ['Bash xcopy /y x src/', 'xcopy /y x src/', bashOf],
      ['Bash tar -xf a.tar -C src', 'tar -xf a.tar -C src', bashOf],
      ['Bash unzip -o a.zip -d src', 'unzip -o a.zip -d src', bashOf],
      ['PowerShell Expand-Archive a.zip src', 'Expand-Archive a.zip src', psOf],
    ];
    for (const [label, command, makePayload] of denyCases) {
      const res = runHook(HOST, makePayload(proj, command), { cwd: proj, env });
      expectDeny(res, 'MAIN_AGENT_PRODUCT_WRITE', `main ${label} (F2 payload)`);
    }

    // [A2] controls: the same commands writing INTO .maestro/ stay allowed —
    // destination-based rules, not a blanket deny of the command name.
    const allowCases = [
      ['Bash robocopy a .maestro/notes/x', 'robocopy a .maestro/notes/x', bashOf],
      ['Bash xcopy /y x .maestro/notes/', 'xcopy /y x .maestro/notes/', bashOf],
      ['Bash tar -xf a.tar -C .maestro/notes/x', 'tar -xf a.tar -C .maestro/notes/x', bashOf],
      ['Bash unzip -o a.zip -d .maestro/notes/x', 'unzip -o a.zip -d .maestro/notes/x', bashOf],
      ['PowerShell Expand-Archive a.zip .maestro/notes/x', 'Expand-Archive a.zip .maestro/notes/x', psOf],
    ];
    for (const [label, command, makePayload] of allowCases) {
      const res = runHook(HOST, makePayload(proj, command), { cwd: proj, env });
      expectAllow(res, `control: main ${label} stays allowed`);
    }
  });
});

// ==================================================================================
// F3 — phase evidence with zero tasks dead-ends the mission
// ==================================================================================

test('F3: phase evidence on a phase with zero tasks is refused NO_TASKS and records nothing', { timeout: 180000 }, () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env); // phase 01 in_progress — and NO tasks
    assert.strictEqual(Object.keys(readPhases(root).tasks).length, 0, 'precondition: phase 01 has zero tasks');

    const notes = path.join(root, '.maestro', 'notes');
    const verifyLog = path.join(notes, 'verify.log');
    writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
    const report = path.join(notes, 'PHASE-REPORT-01.md');
    writeFileIfMissing(report, PHASE_REPORT_TEXT);

    const res = runCli(['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', report], { cwd: root, env });
    assertGateRefusal(res, 'NO_TASKS', 'phase evidence 01 with zero tasks');

    // Records nothing ([A3]): the phase stays in_progress (so task add still
    // works — the mission never dead-ends), no evidence record is stored, and
    // no CLI-run verify.log is written.
    const store = readPhases(root);
    assert.strictEqual(store.phases['01'].status, 'in_progress', 'a refused evidence records nothing: the phase stays in_progress');
    assert.strictEqual(Object.keys(store.phases['01'].evidence || {}).length, 0, 'no evidence record is stored');
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'evidence', '01', 'verify.log')), 'the CLI-run verify.log is not written either');
  });
});

// ==================================================================================
// F4 — a payload with no cwd seeds <cwd>/.maestro through guard.log
// ==================================================================================

test('F4: a payload with no cwd, run with no .maestro ancestor, creates no .maestro anywhere', (t) => {
  withHome((home, env) => {
    const T = mkProject(); // a git repo with NO .maestro
    assert.ok(!fs.existsSync(path.join(T, '.maestro')), 'precondition: the temp dir starts without .maestro');

    // Precondition [A4]: no non-home .maestro ancestor above T (else the log
    // would land at that ancestor today and the pass would be vacuous).
    const ambient = maestroAncestor(T, env);
    if (ambient) {
      t.skip(`an ancestor of the temp dir already has .maestro (${ambient}); the F4 mechanism cannot be exercised here`);
      return;
    }

    // (a) the auditor's broken payload: not JSON at all — fails closed, and
    // today its GUARD_ERROR log creates <cwd>/.maestro/audit/guard.log.
    const broken = runHook(HOST, 'not json', { cwd: T, env });
    expectDeny(broken, 'GUARD_ERROR', 'a malformed payload fails closed (unchanged)');
    assert.ok(!fs.existsSync(path.join(T, '.maestro')), 'the malformed payload must not create <cwd>/.maestro');

    // (b) a valid write payload with NO cwd key: the deny is unchanged, but
    // logging it must not seed .maestro at the hook process cwd either.
    const noCwd = {
      hook_event_name: 'PreToolUse',
      session_id: 'sess-audit2-f4',
      tool_name: 'Write',
      tool_input: { file_path: 'src/a.js', content: 'audit2 probe\n' },
    };
    const res = runHook(HOST, noCwd, { cwd: T, env });
    expectDeny(res, 'MAIN_AGENT_PRODUCT_WRITE', 'main Write src/a.js with no payload cwd (deny unchanged)');
    assert.ok(!fs.existsSync(path.join(T, '.maestro')), 'the no-cwd payload must not create <cwd>/.maestro');
  });
});

// ==================================================================================
// F5 — delegate --cli cursor without -d is silently ignored
// ==================================================================================

test('F5: delegate --cli cursor without -d is refused with exit 2 UNSUPPORTED_ENGINE', { timeout: 180000 }, () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    const contractFile = writeContract(root, 'contract-t1');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add 01 t1');

    // The native route (no -d): today --cli is ignored and this succeeds.
    const res = runCli(['delegate', '--contract', contractFile, '--tier', 'heavy', '--cli', 'cursor'], { cwd: root, env });
    assert.strictEqual(res.status, 2, `expected exit 2 (usage), got ${res.status}; stdout: ${res.stdout}; stderr: ${res.stderr}`);
    assert.ok(res.stderr.includes('UNSUPPORTED_ENGINE'), `stderr names UNSUPPORTED_ENGINE, got: ${res.stderr}`);

    // [A5]: the refused usage does not delegate the task.
    assert.strictEqual(readPhases(root).tasks.t1.status, 'open', 'task t1 stays open after the refused delegate');
  });
});
