'use strict';

// PHASE-01 acceptance tests (test-first) for MAESTRO Effort review gates
// (SC-02; implemented in PHASE-03).
//
// Contract under test (.maestro/project/GOAL.md, .maestro/project/PLAN.md):
//   1. `max` effort: `task accept` requires `diff` + `verify` + `independent`
//      (refuses REVIEW_INCOMPLETE without `independent`); `phase close` promotes
//      the phase to `accepted`.
//   2. `high` effort: `task accept` succeeds with `diff` + `verify` alone (still
//      enforcing REVIEW_INCOMPLETE without diff/verify, VERIFY_FAILED,
//      NOT_DELEGATED, and OUT_OF_SCOPE); `phase close` refuses
//      REVIEW_INCOMPLETE until `maestro review phase <NN> --reviewer <id>
//      --report <file>` is recorded (refusing REVIEWER_NOT_INDEPENDENT if
//      reviewer matches any task implementer in that phase), after which
//      `phase close` moves the phase to `accepted`. If every task in the phase
//      already carries its own intact `independent` review, `phase close`
//      succeeds without an extra `review phase`.
//   3. `medium` effort (default): phases may declare `## Review group` in
//      PHASE-NN.md or `--group <name>` on `maestro phase new`; when phase 01
//      and phase 02 share group `ui`, `phase close 01` holds phase 01 in
//      `under_review` (NOT `accepted`), allows phase 02 to start and run, and
//      `phase close 02` refuses REVIEW_INCOMPLETE until `maestro review group
//      ui --reviewer <id> --report <file>` passes (refusing
//      REVIEWER_NOT_INDEPENDENT against any implementer in phase 01 OR phase
//      02), after which `phase close 02` promotes BOTH phase 01 and phase 02
//      to `accepted`. Ungrouped phases in `medium` require per-phase
//      independent review like `high` (D-002).
//   4. Rework before `accepted`: `maestro phase rework <NN> --reason "<why>"`
//      moves an `under_review` phase to `rework` (refusing ILLEGAL_TRANSITION
//      on `accepted`), clears its phase/group review and evidence, and
//      `maestro phase start <NN>` moves `rework -> in_progress` so a fix task
//      can be added, delegated, verified, and reviewed cleanly.
//   5. `low` effort: `task accept` requires `diff` + `verify`; `phase close`
//      verifies tasks/evidence/`audit verify` and moves phase to `under_review`
//      (NOT `accepted`); `executing -> final_audit` succeeds with
//      `under_review` phases in `low` (still refusing PHASES_NOT_ACCEPTED if
//      any phase is `pending`/`in_progress`/`evidence_collected`, and still
//      refusing AUDIT_NOT_CLEAN`); defect rework via `final_audit -> executing`
//      + `phase rework <NN>` + fix works cleanly; `maestro audit final
//      --report <f> --reviewer <id> --open-critical 0` refuses
//      REVIEWER_NOT_INDEPENDENT against ANY task implementer, keeps phases in
//      `under_review` when open-critical > 0, and atomically promotes pending
//      `under_review` phases to `accepted` when open-critical === 0 so
//      `final_audit -> reporting -> archived` succeeds.
//
// Isolation: every test runs inside a temp project (mkProject) and temp
// MAESTRO_HOME (withHome); uses only built-in node:* modules and ../helpers.js.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');
const BASIC_FIXTURE = path.join(repoRoot, 'tests', 'fixtures', 'discovered-basic.json');
const CREATE_FILES_RELAY = path.join(repoRoot, 'tests', 'fixtures', 'r1802', 'p01t2', 'create-files.mjs');

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify effort-aware review gates end to end.',
  '## Intent', '- Literal ask: scale independent review cadence by effort level.',
  '## End result', 'All effort levels enforce quality and integrity gates accurately.',
  '## Problem', 'Review cadence is currently fixed at max for every mission.',
  '## What exists now', 'Per-task independent review is required unconditionally.',
  '## Constraints', '- Node >= 18; no external runtime dependencies.',
  '## Must not be touched', '- delegates/**',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Exercise effort-aware review gates in isolated temp projects.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No external publishing.',
  '',
  '## Architecture',
  '- Minimal temp-project fixture.',
  '',
  '## Phases index',
  '- 01: demo phase 01 (PHASE-01.md)',
  '- 02: demo phase 02 (PHASE-02.md)',
  '',
  '## Risks',
  '- None.',
  '',
  '## Verification strategy',
  '- node acceptance/phase-01.test.js',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';
const ACCEPTANCE_TEST_TEXT = "'use strict';\nrequire('node:assert').ok(true);\n";
const NATIVE_REPORT_TEXT = '# Task report\n\nCompleted cleanly.\n';
const REVIEW_REPORT_TEXT = '# Independent review\n\nNo critical findings.\n';
const PHASE_REPORT_TEXT = '# Phase report\n\nAll tasks accepted; verification passed.\n';
const FINAL_AUDIT_TEXT = '# Final audit\n\nIndependent pre-delivery audit completed.\n';
const FINAL_REPORT_TEXT = '# Final report\n\nMission complete.\n';
const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';

function put(root, rel, text) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function phaseText(id, { group, tasks = ['t1'] } = {}) {
  const lines = [
    `# PHASE-${id} — Demo phase ${id}`,
    '',
    '## Objective',
    `Minimal phase ${id}.`,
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
    `- acceptance/phase-${id}.test.js`,
    '',
    '## Verification commands',
    `- node acceptance/phase-${id}.test.js`,
    '',
    '## Atomic tasks',
    ...tasks.map((tid) => `- ${tid}: demo task ${tid}`),
    '',
    '## Evidence',
    `- .maestro/evidence/${id}/`,
    '',
  ];
  if (group) {
    lines.push('## Review group', `- ${group}`, '');
  }
  return lines.join('\n');
}

function writeContract(root, taskId, overrides = {}) {
  const base = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  const doc = { ...base, task_id: taskId, ...overrides };
  return put(root, `.maestro/notes/contract-${taskId}.json`, `${JSON.stringify(doc, null, 2)}\n`);
}

function runOk(root, env, args, label) {
  const res = runCli(args, { cwd: root, env });
  const what = label || `maestro ${args.join(' ')}`;
  assert.strictEqual(res.status, 0, `${what} must exit 0 (got ${res.status}); stdout: ${res.stdout}; stderr: ${res.stderr}`);
  return res;
}

function assertGateRefusal(res, code, detail) {
  assert.strictEqual(
    res.status,
    3,
    `expected exit 3 (${code}), got ${res.status}; stdout: ${res.stdout}; stderr: ${res.stderr}`,
  );
  assert.ok(res.stderr.includes(code), `expected stderr to include ${code}: ${res.stderr}`);
  if (detail) {
    assert.ok(res.stderr.includes(detail), `expected stderr to include "${detail}": ${res.stderr}`);
  }
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env, home));
}

function readPhases(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'phases.json'), 'utf8'));
}

function readState(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'));
}

function emitSubagentWrite(root, env, relPath) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-p26',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, ...relPath.split('/')), content: 'x\n' },
    agent_id: 'impl-01',
  };
  const res = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', 'claude-code', '--event', 'post_tool_use'],
    { cwd: root, env: { ...process.env, ...env }, input: JSON.stringify(payload), encoding: 'utf8' },
  );
  assert.strictEqual(res.status, 0, `post_tool_use hook must exit 0: ${res.stderr}`);
}

function initAndPlanToExecuting(root, env, { effort, phases }) {
  runOk(root, env, ['init'], 'maestro init');
  if (effort) {
    runOk(root, env, ['effort', effort], `maestro effort ${effort}`);
  }
  put(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'p26 walk'], `state -> ${to}`);
  }
  put(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  put(root, '.maestro/project/QUESTIONS.md', QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'plan submit');
  runOk(root, env, ['questions', 'check'], 'questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'p26 walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'p26 walk'], 'state -> discussing');

  for (const p of phases) {
    const phaseMd = put(
      root,
      `.maestro/notes/PHASE-${p.id}.md`,
      phaseText(p.id, { group: p.mdGroup, tasks: p.tasks }),
    );
    put(root, `acceptance/phase-${p.id}.test.js`, ACCEPTANCE_TEST_TEXT);
    const args = ['phase', 'new', p.id, '--file', phaseMd];
    if (p.cliGroup) args.push('--group', p.cliGroup);
    runOk(root, env, args, `phase new ${p.id}`);
  }

  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner approved'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'p26 walk'], 'state -> executing');

  for (const p of phases) {
    emitSubagentWrite(root, env, `acceptance/phase-${p.id}.test.js`);
  }
}

function addDelegateReturn(root, env, phaseId, taskId, contractOverrides = {}) {
  const contractFile = writeContract(root, taskId, contractOverrides);
  runOk(root, env, ['task', 'add', phaseId, taskId, '--contract', contractFile], `task add ${phaseId} ${taskId}`);
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], `delegate ${taskId}`);
  const reportAbs = put(root, `.maestro/evidence/${phaseId}/${taskId}/report.md`, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', taskId, '--report', reportAbs], `task returned ${taskId}`);
  return contractFile;
}

function reviewArtifacts(root, env, taskId, { diff = true, verify = true, independent = false, reviewer = 'reviewer-z' } = {}) {
  if (diff) runOk(root, env, ['review', 'diff', taskId], `review diff ${taskId}`);
  if (verify) runOk(root, env, ['review', 'verify', taskId], `review verify ${taskId}`);
  if (independent) {
    const report = put(root, `.maestro/notes/review-${taskId}.md`, REVIEW_REPORT_TEXT);
    runOk(
      root,
      env,
      ['review', 'independent', taskId, '--reviewer', reviewer, '--report', report],
      `review independent ${taskId}`,
    );
  }
}

function recordEvidence(root, env, phaseId, suffix = 'a') {
  const verifyLog = put(root, `.maestro/notes/verify-${phaseId}-${suffix}.log`, PASSING_VERIFY_LOG);
  const report = put(root, `.maestro/notes/PHASE-REPORT-${phaseId}-${suffix}.md`, PHASE_REPORT_TEXT);
  runOk(
    root,
    env,
    ['phase', 'evidence', phaseId, '--verify-log', verifyLog, '--report', report],
    `phase evidence ${phaseId}`,
  );
}

// ---------------------------------------------------------------------------
// 1. max effort
// ---------------------------------------------------------------------------

test('p26: max effort requires diff + verify + independent on task accept and promotes phase to accepted', () => {
  inProject((root, env) => {
    initAndPlanToExecuting(root, env, { effort: 'max', phases: [{ id: '01', tasks: ['p01t1'] }] });
    runOk(root, env, ['phase', 'start', '01']);

    addDelegateReturn(root, env, '01', 'p01t1');
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true, independent: false });

    const refused = runCli(['task', 'accept', 'p01t1'], { cwd: root, env });
    assertGateRefusal(refused, 'REVIEW_INCOMPLETE', 'independent');

    reviewArtifacts(root, env, 'p01t1', { diff: false, verify: false, independent: true, reviewer: 'reviewer-z' });
    runOk(root, env, ['task', 'accept', 'p01t1']);

    recordEvidence(root, env, '01');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'accepted', 'max effort phase close promotes to accepted');
  });
});

// ---------------------------------------------------------------------------
// 2. high effort
// ---------------------------------------------------------------------------

test('p26: high effort accepts diff + verify while enforcing diff, verify, VERIFY_FAILED, NOT_DELEGATED, and OUT_OF_SCOPE', () => {
  inProject((root, env, home) => {
    initAndPlanToExecuting(root, env, { effort: 'high', phases: [{ id: '01', tasks: ['tNoDiff', 'tNoVerify', 'tFailVerify', 'tNotDelegated', 'tOk', 'tOos'] }] });
    runOk(root, env, ['phase', 'start', '01']);

    // Missing diff -> REVIEW_INCOMPLETE (diff)
    addDelegateReturn(root, env, '01', 'tNoDiff');
    reviewArtifacts(root, env, 'tNoDiff', { diff: false, verify: true });
    assertGateRefusal(runCli(['task', 'accept', 'tNoDiff'], { cwd: root, env }), 'REVIEW_INCOMPLETE', 'diff');

    // Missing verify -> REVIEW_INCOMPLETE (verify)
    addDelegateReturn(root, env, '01', 'tNoVerify');
    reviewArtifacts(root, env, 'tNoVerify', { diff: true, verify: false });
    assertGateRefusal(runCli(['task', 'accept', 'tNoVerify'], { cwd: root, env }), 'REVIEW_INCOMPLETE', 'verify');

    // Failing verification -> VERIFY_FAILED
    addDelegateReturn(root, env, '01', 'tFailVerify', { verification: ['node -e "process.exit(1)"'] });
    runOk(root, env, ['review', 'diff', 'tFailVerify']);
    const badVerify = runCli(['review', 'verify', 'tFailVerify'], { cwd: root, env });
    assert.strictEqual(badVerify.status, 3, `failing verify must exit 3 (got ${badVerify.status}); stderr: ${badVerify.stderr}`);
    assertGateRefusal(runCli(['task', 'accept', 'tFailVerify'], { cwd: root, env }), 'VERIFY_FAILED');

    // Non-delegated task with diff + verify -> NOT_DELEGATED
    const ndContract = writeContract(root, 'tNotDelegated');
    runOk(root, env, ['task', 'add', '01', 'tNotDelegated', '--contract', ndContract]);
    reviewArtifacts(root, env, 'tNotDelegated', { diff: true, verify: true });
    assertGateRefusal(runCli(['task', 'accept', 'tNotDelegated'], { cwd: root, env }), 'NOT_DELEGATED');

    // Delegated task with diff + verify only (no per-task independent) -> accepted
    addDelegateReturn(root, env, '01', 'tOk');
    reviewArtifacts(root, env, 'tOk', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'tOk']);
    assert.strictEqual(readPhases(root).tasks.tOk.status, 'accepted', 'high effort accepts task with diff + verify');

    // Delegated CLI run touching an out-of-scope file -> OUT_OF_SCOPE
    const relayRoot = path.join(home, 'relay-fixture');
    const relayDest = path.join(relayRoot, 'skills', 'kimi-delegate', 'scripts', 'relay.mjs');
    fs.mkdirSync(path.dirname(relayDest), { recursive: true });
    fs.copyFileSync(CREATE_FILES_RELAY, relayDest);
    const cliEnv = {
      ...env,
      MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE,
      MAESTRO_RELAY_ROOT: relayRoot,
      R1802_CREATE_FILES: 'src/util.js,scripts/postinstall.js',
    };
    runOk(root, cliEnv, ['config', 'wizard', '--answer', 'default-cli=kimi'], 'config wizard kimi');
    runOk(root, cliEnv, ['-d'], 'owner terminal enable -d');
    const oosContract = writeContract(root, 'tOos');
    runOk(root, cliEnv, ['task', 'add', '01', 'tOos', '--contract', oosContract]);
    runOk(root, cliEnv, ['-d', 'delegate', '--contract', oosContract, '--tier', 'heavy'], 'delegate tOos');
    reviewArtifacts(root, cliEnv, 'tOos', { diff: true, verify: true, independent: false });
    assertGateRefusal(runCli(['task', 'accept', 'tOos'], { cwd: root, env: cliEnv }), 'OUT_OF_SCOPE');
  });
});

test('p26: high effort requires independent phase review before phase close promotes to accepted', () => {
  inProject((root, env) => {
    initAndPlanToExecuting(root, env, { effort: 'high', phases: [{ id: '01', tasks: ['p01t1'] }] });
    runOk(root, env, ['phase', 'start', '01']);

    addDelegateReturn(root, env, '01', 'p01t1', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p01t1']);
    recordEvidence(root, env, '01');

    // No phase review and no per-task independent review -> REVIEW_INCOMPLETE
    assertGateRefusal(runCli(['phase', 'close', '01'], { cwd: root, env }), 'REVIEW_INCOMPLETE');

    // Reviewer matching task implementer -> REVIEWER_NOT_INDEPENDENT
    const reviewReport = put(root, '.maestro/notes/phase-review-01.md', REVIEW_REPORT_TEXT);
    assertGateRefusal(
      runCli(['review', 'phase', '01', '--reviewer', 'kimi', '--report', reviewReport], { cwd: root, env }),
      'REVIEWER_NOT_INDEPENDENT',
    );

    // Independent phase review passes and unlocks phase close -> accepted
    runOk(root, env, ['review', 'phase', '01', '--reviewer', 'reviewer-z', '--report', reviewReport]);
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'accepted', 'phase 01 must be accepted after review phase');
  });
});

test('p26: high effort allows phase close without extra review phase when every task has intact independent review', () => {
  inProject((root, env) => {
    initAndPlanToExecuting(root, env, { effort: 'high', phases: [{ id: '01', tasks: ['p01t1'] }] });
    runOk(root, env, ['phase', 'start', '01']);

    addDelegateReturn(root, env, '01', 'p01t1', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true, independent: true, reviewer: 'reviewer-z' });
    runOk(root, env, ['task', 'accept', 'p01t1']);
    recordEvidence(root, env, '01');

    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'accepted', 'per-task independent reviews satisfy high effort phase gate');
  });
});

// ---------------------------------------------------------------------------
// 3. medium effort (default) & review groups
// ---------------------------------------------------------------------------

test('p26: medium effort (default) holds grouped phases in under_review and promotes all on group review', () => {
  inProject((root, env) => {
    // Do NOT pass effort: verifies default effort is medium.
    initAndPlanToExecuting(root, env, {
      phases: [
        { id: '01', mdGroup: 'ui', tasks: ['p01t1'] },
        { id: '02', cliGroup: 'ui', tasks: ['p02t1'] },
      ],
    });

    // Phase 01 closes to under_review (NOT accepted) because phase 02 shares group "ui".
    runOk(root, env, ['phase', 'start', '01']);
    addDelegateReturn(root, env, '01', 'p01t1', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p01t1']);
    recordEvidence(root, env, '01');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(
      readPhases(root).phases['01'].status,
      'under_review',
      'earlier phase in shared group ui must hold in under_review, not accepted',
    );

    // Phase 02 can start and run while phase 01 is under_review.
    runOk(root, env, ['phase', 'start', '02']);
    addDelegateReturn(root, env, '02', 'p02t1', { implementer: 'codex' });
    reviewArtifacts(root, env, 'p02t1', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p02t1']);
    recordEvidence(root, env, '02');

    // Closing the final phase in group ui requires group independent review.
    assertGateRefusal(runCli(['phase', 'close', '02'], { cwd: root, env }), 'REVIEW_INCOMPLETE');

    const groupReport = put(root, '.maestro/notes/group-review-ui.md', REVIEW_REPORT_TEXT);
    // Non-independent against phase 01 implementer ("kimi")
    assertGateRefusal(
      runCli(['review', 'group', 'ui', '--reviewer', 'kimi', '--report', groupReport], { cwd: root, env }),
      'REVIEWER_NOT_INDEPENDENT',
    );
    // Non-independent against phase 02 implementer ("codex")
    assertGateRefusal(
      runCli(['review', 'group', 'ui', '--reviewer', 'codex', '--report', groupReport], { cwd: root, env }),
      'REVIEWER_NOT_INDEPENDENT',
    );

    // Independent group review unlocks phase close 02 and promotes BOTH phases to accepted.
    runOk(root, env, ['review', 'group', 'ui', '--reviewer', 'reviewer-z', '--report', groupReport]);
    runOk(root, env, ['phase', 'close', '02']);
    const after = readPhases(root).phases;
    assert.strictEqual(after['01'].status, 'accepted', 'group review must promote phase 01 to accepted');
    assert.strictEqual(after['02'].status, 'accepted', 'group review must promote phase 02 to accepted');
  });
});

test('p26: medium effort ungrouped phase requires per-phase independent review like high (D-002)', () => {
  inProject((root, env) => {
    // Default medium effort, single ungrouped phase.
    initAndPlanToExecuting(root, env, { phases: [{ id: '01', tasks: ['p01t1'] }] });
    runOk(root, env, ['phase', 'start', '01']);

    addDelegateReturn(root, env, '01', 'p01t1', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p01t1']);
    recordEvidence(root, env, '01');

    assertGateRefusal(runCli(['phase', 'close', '01'], { cwd: root, env }), 'REVIEW_INCOMPLETE');
    const reviewReport = put(root, '.maestro/notes/phase-review-01.md', REVIEW_REPORT_TEXT);
    runOk(root, env, ['review', 'phase', '01', '--reviewer', 'reviewer-z', '--report', reviewReport]);
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'accepted', 'ungrouped medium phase promotes to accepted after review phase');
  });
});

// ---------------------------------------------------------------------------
// 4. phase rework before accepted
// ---------------------------------------------------------------------------

test('p26: phase rework moves under_review to rework, clears evidence and group review, refuses accepted, and re-enters in_progress', () => {
  inProject((root, env) => {
    initAndPlanToExecuting(root, env, {
      effort: 'medium',
      phases: [
        { id: '01', mdGroup: 'ui', tasks: ['p01t1', 'p01t2'] },
        { id: '02', cliGroup: 'ui', tasks: ['p02t1'] },
      ],
    });

    // Complete phase 01 -> under_review and record a group review while phase 01 is still under_review.
    runOk(root, env, ['phase', 'start', '01']);
    addDelegateReturn(root, env, '01', 'p01t1', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true });
    runOk(root, env, ['task', 'accept', 'p01t1']);
    recordEvidence(root, env, '01', 'first');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'under_review');

    const groupReport1 = put(root, '.maestro/notes/group-ui-1.md', REVIEW_REPORT_TEXT);
    runOk(root, env, ['review', 'group', 'ui', '--reviewer', 'reviewer-z', '--report', groupReport1]);

    // Rework phase 01 before accepted.
    runOk(root, env, ['phase', 'rework', '01', '--reason', 'UI defect found during review']);
    const reworked = readPhases(root).phases['01'];
    assert.strictEqual(reworked.status, 'rework', 'phase rework must move under_review -> rework');
    assert.strictEqual(
      Object.keys(reworked.evidence || {}).length,
      0,
      'phase rework must clear prior phase evidence',
    );

    // Re-enter in_progress, add fix task, delegate, verify, accept, re-record evidence, close -> under_review.
    runOk(root, env, ['phase', 'start', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'in_progress', 'phase start must move rework -> in_progress');
    addDelegateReturn(root, env, '01', 'p01t2', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t2', { diff: true, verify: true });
    runOk(root, env, ['task', 'accept', 'p01t2']);
    recordEvidence(root, env, '01', 'second');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'under_review');

    // Phase 02 completes: old group review must have been cleared by phase rework 01!
    runOk(root, env, ['phase', 'start', '02']);
    addDelegateReturn(root, env, '02', 'p02t1', { implementer: 'codex' });
    reviewArtifacts(root, env, 'p02t1', { diff: true, verify: true });
    runOk(root, env, ['task', 'accept', 'p02t1']);
    recordEvidence(root, env, '02');
    assertGateRefusal(
      runCli(['phase', 'close', '02'], { cwd: root, env }),
      'REVIEW_INCOMPLETE',
      undefined,
    );

    // Record a fresh group review and accept both phases.
    const groupReport2 = put(root, '.maestro/notes/group-ui-2.md', REVIEW_REPORT_TEXT);
    runOk(root, env, ['review', 'group', 'ui', '--reviewer', 'reviewer-z', '--report', groupReport2]);
    runOk(root, env, ['phase', 'close', '02']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'accepted');
    assert.strictEqual(readPhases(root).phases['02'].status, 'accepted');

    // Accepted phases cannot be reworked.
    assertGateRefusal(
      runCli(['phase', 'rework', '01', '--reason', 'too late'], { cwd: root, env }),
      'ILLEGAL_TRANSITION',
    );
  });
});

// ---------------------------------------------------------------------------
// 5. low effort & atomic final audit promotion
// ---------------------------------------------------------------------------

test('p26: low effort holds phases in under_review into final_audit, supports rework, and atomically promotes on clean audit final', () => {
  inProject((root, env) => {
    initAndPlanToExecuting(root, env, {
      effort: 'low',
      phases: [
        { id: '01', tasks: ['p01t1', 'p01t2'] },
        { id: '02', tasks: ['p02t1'] },
      ],
    });

    // Phase 01 closes to under_review (NOT accepted).
    runOk(root, env, ['phase', 'start', '01']);
    addDelegateReturn(root, env, '01', 'p01t1', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t1', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p01t1']);
    recordEvidence(root, env, '01', 'a');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'under_review', 'low effort phase close holds in under_review');

    // Phase 02 still pending -> executing -> final_audit must refuse PHASES_NOT_ACCEPTED.
    assertGateRefusal(
      runCli(['state', 'transition', 'final_audit', '--reason', 'phase 02 pending'], { cwd: root, env }),
      'PHASES_NOT_ACCEPTED',
    );

    // Phase 02 evidence_collected (not yet closed) -> still refuses PHASES_NOT_ACCEPTED.
    runOk(root, env, ['phase', 'start', '02']);
    addDelegateReturn(root, env, '02', 'p02t1', { implementer: 'codex' });
    reviewArtifacts(root, env, 'p02t1', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p02t1']);
    recordEvidence(root, env, '02', 'a');
    assertGateRefusal(
      runCli(['state', 'transition', 'final_audit', '--reason', 'phase 02 evidence_collected'], { cwd: root, env }),
      'PHASES_NOT_ACCEPTED',
    );

    // Close phase 02 -> under_review.
    runOk(root, env, ['phase', 'close', '02']);
    assert.strictEqual(readPhases(root).phases['02'].status, 'under_review');

    // Dirty unattributed product file -> still refuses AUDIT_NOT_CLEAN.
    const dirty = put(root, 'src/unattributed-dirty.js', '// dirty\n');
    assertGateRefusal(
      runCli(['state', 'transition', 'final_audit', '--reason', 'dirty tree'], { cwd: root, env }),
      'AUDIT_NOT_CLEAN',
    );
    fs.unlinkSync(dirty);

    // Clean tree with all phases under_review -> executing -> final_audit succeeds in low.
    runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 'low effort pre-delivery audit']);
    assert.strictEqual(readState(root).state, 'final_audit');

    // Defect found during final audit -> final_audit -> executing -> phase rework 01 -> fix -> back to final_audit.
    runOk(root, env, ['state', 'transition', 'executing', '--reason', 'defect found in final audit']);
    runOk(root, env, ['phase', 'rework', '01', '--reason', 'fix audit defect']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'rework');
    runOk(root, env, ['phase', 'start', '01']);
    addDelegateReturn(root, env, '01', 'p01t2', { implementer: 'kimi' });
    reviewArtifacts(root, env, 'p01t2', { diff: true, verify: true, independent: false });
    runOk(root, env, ['task', 'accept', 'p01t2']);
    recordEvidence(root, env, '01', 'b');
    runOk(root, env, ['phase', 'close', '01']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'under_review');
    runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 're-enter final audit after fix']);

    const auditReport = put(root, '.maestro/notes/final-audit.md', FINAL_AUDIT_TEXT);

    // Refuses REVIEWER_NOT_INDEPENDENT against ANY task implementer across all phases.
    assertGateRefusal(
      runCli(['audit', 'final', '--report', auditReport, '--reviewer', 'kimi', '--open-critical', '0'], { cwd: root, env }),
      'REVIEWER_NOT_INDEPENDENT',
    );
    assertGateRefusal(
      runCli(['audit', 'final', '--report', auditReport, '--reviewer', 'codex', '--open-critical', '0'], { cwd: root, env }),
      'REVIEWER_NOT_INDEPENDENT',
    );

    // Non-zero open critical keeps pending phases in under_review (no promotion).
    runOk(root, env, ['audit', 'final', '--report', auditReport, '--reviewer', 'reviewer-z', '--open-critical', '1']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'under_review', 'open critical > 0 must not promote phase 01');
    assert.strictEqual(readPhases(root).phases['02'].status, 'under_review', 'open critical > 0 must not promote phase 02');

    // Passing final audit (open-critical 0) atomically promotes pending under_review phases to accepted.
    runOk(root, env, ['audit', 'final', '--report', auditReport, '--reviewer', 'reviewer-z', '--open-critical', '0']);
    assert.strictEqual(readPhases(root).phases['01'].status, 'accepted', 'clean audit final must promote phase 01 to accepted');
    assert.strictEqual(readPhases(root).phases['02'].status, 'accepted', 'clean audit final must promote phase 02 to accepted');

    // Complete lifecycle: final_audit -> reporting -> archived.
    runOk(root, env, ['state', 'transition', 'reporting', '--reason', 'audit clean']);
    put(root, '.maestro/project/FINAL-REPORT.md', FINAL_REPORT_TEXT);
    runOk(root, env, ['archive', '--reason', 'final']);
    assert.strictEqual(readState(root).state, 'archived');
  });
});
