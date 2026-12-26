'use strict';

// Final lifecycle gates (master mission §6.3 rows final_audit and reporting,
// and the lifecycle "Final Independent Audit -> Final Report -> Archive
// Session") — acceptance tests written BEFORE the implementation (test-first
// protocol, §7). This file must FAIL until the fix dispatch lands
// `maestro audit final` and the two §6.3 gates; every failure must come from
// exactly that missing feature, never from a vacuous pass (each refusal test
// asserts BOTH the exit code and the code word on stderr).
//
// Fixed contract under test (the implementer must meet it exactly):
//
//   Command:    `maestro audit final --report <file> --reviewer <id>
//               --open-critical <n>` (the `audit` command gains a `final`
//               subcommand), reached only through runCli().
//               - --report <file> must be an existing, non-empty file (else
//                 usage exit 2, the `review independent --report` rule).
//               - --open-critical <n> must be a non-negative integer, stored
//                 as a number (else usage exit 2).
//               - Exit 0 records the independent final audit through the CLI:
//                 the report bytes are copied verbatim to
//                 .maestro/project/FINAL-AUDIT.md and the project state file
//                 (<root>/.maestro/project/state.json) gains a `final_audit`
//                 object carrying at least {reviewer, open_critical, sha256},
//                 where sha256 is the sha256 of the exact FINAL-AUDIT.md
//                 bytes. Tests assert presence of those three fields, not an
//                 exact key set (the tests/state.test.js rule).
//               - Exit 3 REVIEWER_NOT_INDEPENDENT when <id> equals the
//                 implementer of ANY accepted task (case- and
//                 whitespace-insensitive comparison, the `review independent`
//                 rule): nothing is recorded, no history line is appended.
//               - The record is kept even when open_critical > 0 (exit 0).
//
//   Gates (§6.3; every refusal exits 3 with the code word on stderr, appends
//   NO history line and leaves state.json.state unchanged):
//   - final_audit -> reporting (raw `maestro state transition reporting
//     --reason ...`): AUDIT_MISSING when no final audit is recorded;
//     AUDIT_OPEN_CRITICAL when the recorded audit has open_critical > 0.
//   - reporting -> archived: REPORT_MISSING unless
//     .maestro/project/FINAL-REPORT.md exists and is non-empty (a non-empty
//     file unlocks the transition — the gate is content-based, not a flag).
//   - `maestro archive --reason final`: allowed ONLY in state reporting,
//     where it (1) checks reporting -> archived through the same
//     REPORT_MISSING gate WITHOUT transitioning, (2) writes and verifies the
//     final archive (item 2 therefore snapshots reporting), and (3) only then
//     performs the reporting -> archived transition, whose history line's
//     reason names the archive path and sha256 exactly as
//     "maestro archive --reason final: <path> sha256 <sha256>" (exit 0, one
//     stdout line naming the archive path and its sha256, kind "final" under
//     .maestro/archive/missions/<id>/). On an archive failure it exits 1 with
//     ARCHIVE_FAILED, the mission stays in reporting (the command can be
//     re-run) and no archive file is left under archive/missions/. In any
//     other state it is refused with ILLEGAL_TRANSITION and writes nothing
//     (no archive file anywhere under .maestro/archive/).
//
//   Exit codes (lib/cli/main.js): 0 ok · 2 usage · 3 gate refusal, the gate
//   code word on stderr.
//
//   Lifecycle walks use only CLI commands (the tests/e2e.test.js pattern,
//   minus delegation: a task needs review artifacts, not a relay, to be
//   accepted): maestro init, maestro state transition <to> --reason x
//   (P2 commands; .maestro/project/GOAL.md written first), plan
//   submit/approve/freeze, phase new/start/evidence/close, task add/accept,
//   review diff/verify/independent. tests/fixtures/contracts/valid.json pins
//   the accepted task's implementer to "kimi" — every positive audit runs
//   with --reviewer reviewer-z, and the REVIEWER_NOT_INDEPENDENT case with
//   --reviewer kimi. No wizard, no discovery fixture, no relay: nothing here
//   delegates.
//
//   ASSUMPTIONS (design silent; stated for the HANDOFF):
//   - The audit record lives in state.json under `final_audit` ("the project
//     state" of §6.3/§6.4); no other storage format is pinned.
//   - `audit final` is exercised in state final_audit only; whether it is
//     refused in other states is left to the implementer.
//   - Whether a successful `audit final` appends a history event is not
//     asserted either way.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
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

const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nAll tasks accepted; verification passed.\n';

const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

const PASSING_VERIFY_LOG = 'exit 0 node -e "process.exit(0)"\nexit 0\n';

const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report, written at the evidence path the brief named.\n';

const FINAL_AUDIT_REPORT_TEXT =
  '# FINAL AUDIT\n\nIndependent audit of the finished mission; no critical findings are open.\n';

const FINAL_REPORT_TEXT =
  '# FINAL REPORT\n\nThe mission is complete; results, evidence references and known limits are recorded.\n';

// --- small helpers (the tests/e2e.test.js pattern) -------------------------------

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

// Every FILE under dir (recursive, sorted); [] when dir does not exist.
function filesUnder(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

// --- project paths -----------------------------------------------------------------

const projectDirOf = (root) => path.join(root, '.maestro', 'project');
const statePathOf = (root) => path.join(projectDirOf(root), 'state.json');
const historyPathOf = (root) => path.join(projectDirOf(root), 'history.jsonl');
const finalAuditPathOf = (root) => path.join(projectDirOf(root), 'FINAL-AUDIT.md');
const finalReportPathOf = (root) => path.join(projectDirOf(root), 'FINAL-REPORT.md');
const archiveDirOf = (root) => path.join(root, '.maestro', 'archive');
const missionsDirOf = (root) => path.join(archiveDirOf(root), 'missions');

function readState(root) {
  return JSON.parse(fs.readFileSync(statePathOf(root), 'utf8'));
}

function historyLines(root) {
  return fs
    .readFileSync(historyPathOf(root), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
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

function writeContract(root, name) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')); // implementer "kimi"
  const file = path.join(root, '.maestro', 'notes', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// One subagent post_tool_use attribution line for <root>/<relPath> through the
// real hook entry: the round-2 audit gates of `phase close` and
// executing -> final_audit accept only subagent/cli attribution, and an
// actor-main line is a MAIN_WRITE (N13) — so the walk's one product file, the
// acceptance test, is attributed by a subagent.
function emitSubagentWrite(root, env, relPath) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-final-gates-1',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, relPath), content: 'x\n' },
    agent_id: 'impl-01',
  };
  const res = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', 'claude-code', '--event', 'post_tool_use'],
    { cwd: root, env: { ...process.env, ...env }, input: JSON.stringify(payload), encoding: 'utf8' },
  );
  assert.strictEqual(res.status, 0, `post_tool_use hook must succeed: ${res.stderr}`);
}

// --- the lifecycle walk --------------------------------------------------------------

// initialized -> … -> final_audit through the landed CLI gates, with phase 01
// accepted: task t1 (contract implementer "kimi") is delegated through the
// native route (`maestro delegate` + `maestro task returned`, round-2 N11 —
// `task accept` refuses NOT_DELEGATED otherwise), then goes through review
// diff/verify/independent and accept, phase evidence and close. Round-2 walk
// shape (tests/integrity-hardening2.test.js [A4]): every non-product artifact
// under .maestro/notes/ (audit verify excludes .maestro/) and the acceptance
// test attributed by a subagent line, so `phase close` and
// executing -> final_audit pass their `maestro audit verify` gate.
function reviewTask(root, env, taskId) {
  const reportFile = path.join(root, '.maestro', 'notes', `review-${taskId}.md`);
  writeFileIfMissing(reportFile, REVIEW_REPORT_TEXT);
  runOk(root, env, ['review', 'diff', taskId], `review diff ${taskId}`);
  runOk(root, env, ['review', 'verify', taskId], `review verify ${taskId}`);
  runOk(root, env, ['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', reportFile], `review independent ${taskId}`);
}

function walkToFinalAudit(root, env) {
  const notes = path.join(root, '.maestro', 'notes');
  fs.mkdirSync(notes, { recursive: true });
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDirOf(root), 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'final-gates walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDirOf(root), 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDirOf(root), 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'plan submit');
  runOk(root, env, ['questions', 'check'], 'questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'final-gates walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'final-gates walk'], 'state -> discussing');
  const phaseMd = path.join(notes, 'PHASE-01.md');
  writeFileIfMissing(phaseMd, phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'final-gates walk'], 'state -> executing');
  emitSubagentWrite(root, env, 'acceptance/phase-01.test.js');
  runOk(root, env, ['phase', 'start', '01'], 'phase start 01');
  const contractFile = writeContract(root, 'contract-t1');
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'task add 01 t1');
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate t1 (native)');
  const reportAbs = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
  reviewTask(root, env, 't1');
  runOk(root, env, ['task', 'accept', 't1'], 'task accept t1');
  const verifyLog = path.join(notes, 'verify.log');
  writeFileIfMissing(verifyLog, PASSING_VERIFY_LOG);
  const phaseReport = path.join(notes, 'PHASE-REPORT-01.md');
  writeFileIfMissing(phaseReport, PHASE_REPORT_TEXT);
  runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport], 'phase evidence 01');
  runOk(root, env, ['phase', 'close', '01'], 'phase close 01');
  runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 'final-gates walk'], 'state -> final_audit');
}

// `audit final` with reviewer reviewer-z (≠ the accepted task's implementer
// kimi) and n open critical findings.
function recordFinalAudit(root, env, openCritical) {
  const report = path.join(root, '.maestro', 'notes', 'final-audit-report.md');
  writeFileIfMissing(report, FINAL_AUDIT_REPORT_TEXT);
  return runCli(
    ['audit', 'final', '--report', report, '--reviewer', 'reviewer-z', '--open-critical', String(openCritical)],
    { cwd: root, env },
  );
}

// Walks to reporting: audit recorded with 0 open critical findings, then the
// (now gated) transition out of final_audit.
function walkToReporting(root, env) {
  walkToFinalAudit(root, env);
  const recorded = recordFinalAudit(root, env, 0);
  assert.strictEqual(recorded.status, 0, `walk: audit final must exit 0 (got ${recorded.status}); stderr: ${recorded.stderr}`);
  runOk(root, env, ['state', 'transition', 'reporting', '--reason', 'final-gates walk'], 'state -> reporting');
}

// --- the positive audit record -------------------------------------------------------

test('audit final records the independent final audit in the project state', () => {
  inProject((root, env) => {
    walkToFinalAudit(root, env);

    const res = recordFinalAudit(root, env, 0);

    assert.strictEqual(res.status, 0, `audit final must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
    assert.strictEqual(
      fs.readFileSync(finalAuditPathOf(root), 'utf8'),
      FINAL_AUDIT_REPORT_TEXT,
      'the report is copied verbatim to .maestro/project/FINAL-AUDIT.md',
    );
    const stateObj = readState(root);
    assert.ok(
      stateObj.final_audit && typeof stateObj.final_audit === 'object',
      `state.json records the final audit — state.json: ${JSON.stringify(stateObj)}`,
    );
    assert.strictEqual(stateObj.final_audit.reviewer, 'reviewer-z', 'the reviewer is recorded');
    assert.strictEqual(stateObj.final_audit.open_critical, 0, 'open_critical is recorded as a number');
    assert.strictEqual(
      stateObj.final_audit.sha256,
      sha256Hex(fs.readFileSync(finalAuditPathOf(root))),
      'the recorded sha256 is over the FINAL-AUDIT.md bytes',
    );
    assert.strictEqual(stateObj.state, 'final_audit', 'recording the audit is not a transition: the mission stays in final_audit');
  });
});

// --- the gates -----------------------------------------------------------------------

test('gate: final_audit -> reporting with open critical findings is refused', () => {
  inProject((root, env) => {
    walkToFinalAudit(root, env);

    // The record is kept even when open_critical > 0.
    const recorded = recordFinalAudit(root, env, 2);
    assert.strictEqual(recorded.status, 0, `audit final must exit 0 even with open_critical > 0 (got ${recorded.status}); stderr: ${recorded.stderr}`);
    assert.ok(fs.existsSync(finalAuditPathOf(root)), 'the audit report copy exists');
    assert.strictEqual(readState(root).final_audit.open_critical, 2, 'the record keeps open_critical 2');

    const before = historyLines(root).length;
    const res = runCli(['state', 'transition', 'reporting', '--reason', 'open critical findings'], { cwd: root, env });

    assertGateRefusal(res, 'AUDIT_OPEN_CRITICAL');
    assert.strictEqual(historyLines(root).length, before, 'a refused transition appends no history line');
    assert.strictEqual(readState(root).state, 'final_audit', 'the mission stays in final_audit');
  });
});

test('raw state transition reporting is refused without an audit', () => {
  inProject((root, env) => {
    walkToFinalAudit(root, env);
    const before = historyLines(root).length;

    const res = runCli(['state', 'transition', 'reporting', '--reason', 'no audit yet'], { cwd: root, env });

    assertGateRefusal(res, 'AUDIT_MISSING');
    assert.strictEqual(historyLines(root).length, before, 'a refused transition appends no history line');
    assert.strictEqual(readState(root).state, 'final_audit', 'the mission stays in final_audit');
    assert.ok(!fs.existsSync(finalAuditPathOf(root)), 'no FINAL-AUDIT.md exists without a recorded audit');
  });
});

test('gate: audit final by the implementer of an accepted task is refused', () => {
  inProject((root, env) => {
    walkToFinalAudit(root, env); // task t1 is accepted; its contract implementer is "kimi"
    const report = path.join(root, '.maestro', 'notes', 'final-audit-report.md');
    writeFileIfMissing(report, FINAL_AUDIT_REPORT_TEXT);
    const before = historyLines(root).length;

    const res = runCli(['audit', 'final', '--report', report, '--reviewer', 'kimi', '--open-critical', '0'], { cwd: root, env });

    assertGateRefusal(res, 'REVIEWER_NOT_INDEPENDENT');
    assert.strictEqual(historyLines(root).length, before, 'the refused audit appends no history line');
    assert.ok(!fs.existsSync(finalAuditPathOf(root)), 'no report copy is written by the refused audit');
    assert.strictEqual(readState(root).final_audit, undefined, 'no audit record is left in the project state');
  });
});

test('gate: reporting -> archived without a non-empty FINAL-REPORT.md is refused', () => {
  inProject((root, env) => {
    walkToReporting(root, env);

    const refuse = (label) => {
      const before = historyLines(root).length;
      const res = runCli(['state', 'transition', 'archived', '--reason', label], { cwd: root, env });
      assertGateRefusal(res, 'REPORT_MISSING');
      assert.strictEqual(historyLines(root).length, before, `${label}: a refused transition appends no history line`);
      assert.strictEqual(readState(root).state, 'reporting', `${label}: the mission stays in reporting`);
    };

    refuse('no report written yet'); // .maestro/project/FINAL-REPORT.md missing
    fs.writeFileSync(finalReportPathOf(root), ''); // exists but empty
    refuse('report exists but is empty');

    // The gate is content-based: a non-empty report unlocks the transition.
    fs.writeFileSync(finalReportPathOf(root), FINAL_REPORT_TEXT);
    const ok = runCli(['state', 'transition', 'archived', '--reason', 'report written'], { cwd: root, env });
    assert.strictEqual(ok.status, 0, `a non-empty FINAL-REPORT.md unlocks archived (got ${ok.status}); stderr: ${ok.stderr}`);
    assert.strictEqual(readState(root).state, 'archived', 'the mission is archived');
  });
});

test('gate: archive --reason final outside reporting is refused and writes nothing', () => {
  inProject((root, env) => {
    walkToFinalAudit(root, env); // state final_audit: not reporting
    const before = historyLines(root).length;
    const archiveFilesBefore = filesUnder(archiveDirOf(root));

    const res = runCli(['archive', '--reason', 'final'], { cwd: root, env });

    assertGateRefusal(res, 'ILLEGAL_TRANSITION');
    assert.strictEqual(historyLines(root).length, before, 'a refused archive appends no history line');
    assert.strictEqual(readState(root).state, 'final_audit', 'the mission stays in final_audit');
    assert.deepStrictEqual(
      filesUnder(archiveDirOf(root)),
      archiveFilesBefore,
      'no archive file is written anywhere under .maestro/archive/',
    );
  });
});

// --- the positive archive path ---------------------------------------------------------

test('archive --reason final in reporting performs reporting -> archived and writes the final archive', () => {
  inProject((root, env) => {
    walkToReporting(root, env);
    fs.writeFileSync(finalReportPathOf(root), FINAL_REPORT_TEXT);

    const res = runCli(['archive', '--reason', 'final'], { cwd: root, env });

    assert.strictEqual(res.status, 0, `archive --reason final must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
    const outLines = res.stdout.replace(/\r\n/g, '\n').trim().split('\n');
    assert.strictEqual(outLines.length, 1, `archive stdout is exactly one line — stdout: ${res.stdout.trim()}`);
    const shaMatch = /([0-9a-f]{64})/.exec(outLines[0]);
    assert.ok(shaMatch, `the stdout line carries the archive sha256 — stdout: ${outLines[0]}`);

    // The archive is written before the transition: the mission ends archived,
    // and the archived transition names the archive it just wrote.
    assert.strictEqual(readState(root).state, 'archived', 'archive --reason final performs reporting -> archived');
    const lines = historyLines(root).map((line) => JSON.parse(line));
    assert.strictEqual(lines[lines.length - 1].from, 'reporting', 'the last history line moves from reporting');
    assert.strictEqual(lines[lines.length - 1].to, 'archived', 'the last history line moves to archived');
    assert.strictEqual(readState(root).history_head, lines[lines.length - 1].sha, 'history_head matches the archived transition');

    // The final archive is written under .maestro/archive/missions/<id>/.
    assert.ok(fs.existsSync(missionsDirOf(root)), '.maestro/archive/missions/ exists');
    const hits = filesUnder(missionsDirOf(root))
      .filter((file) => file.endsWith('.json'))
      .map((file) => ({ file, archive: JSON.parse(fs.readFileSync(file, 'utf8')) }))
      .filter((entry) => entry.archive.sha256 === shaMatch[1]);
    assert.strictEqual(hits.length, 1, `exactly one archive file carries the stdout sha256 (found ${hits.length})`);
    assert.strictEqual(hits[0].archive.kind, 'final', 'the mission archive has kind final');
    assert.strictEqual(hits[0].archive.items['2'].state, 'reporting', 'item 2 snapshots the reporting lifecycle state (the archive is written before the transition)');
    assert.ok(outLines[0].includes(path.basename(hits[0].file)), `the stdout line names the archive path — stdout: ${outLines[0]}`);
    assert.strictEqual(
      lines[lines.length - 1].reason,
      `maestro archive --reason final: ${path.relative(root, hits[0].file).split(path.sep).join('/')} sha256 ${shaMatch[1]}`,
      'the archived transition names the final archive path and sha256',
    );
    assert.ok(fs.existsSync(finalAuditPathOf(root)), 'the recorded FINAL-AUDIT.md is still in place');
  });
});

// An archive failure must never leave the mission archived: the gate is
// checked and the archive is written and verified BEFORE the transition, so a
// faulted run exits 1 with the mission still in reporting and the command can
// simply be re-run.
test('final archive failure leaves the mission in reporting and can be re-run', () => {
  inProject((root, env) => {
    walkToReporting(root, env);
    fs.writeFileSync(finalReportPathOf(root), FINAL_REPORT_TEXT);
    const before = historyLines(root).length;

    const failed = runCli(['archive', '--reason', 'final'], { cwd: root, env: { ...env, MAESTRO_FAULT: 'archive-write' } });

    assert.strictEqual(failed.status, 3, `the faulted archive must exit 3 (got ${failed.status}); stderr: ${failed.stderr}`);
    assert.ok(failed.stderr.includes('ARCHIVE_FAILED'), `stderr names ARCHIVE_FAILED: ${failed.stderr}`);
    assert.strictEqual(readState(root).state, 'reporting', 'the mission stays in reporting after the failed archive');
    assert.strictEqual(filesUnder(missionsDirOf(root)).length, 0, 'no archive file is left under .maestro/archive/missions/');

    const retry = runCli(['archive', '--reason', 'final'], { cwd: root, env });

    assert.strictEqual(retry.status, 0, `the re-run must exit 0 (got ${retry.status}); stderr: ${retry.stderr}`);
    assert.strictEqual(readState(root).state, 'archived', 'the re-run archives the mission');
    const lines = historyLines(root).map((line) => JSON.parse(line));
    const last = lines[lines.length - 1];
    assert.strictEqual(last.from, 'reporting', 'the re-run appends the reporting -> archived transition');
    assert.strictEqual(last.to, 'archived', 'the re-run appends the reporting -> archived transition');
    assert.strictEqual(last.prev_sha, lines[lines.length - 2].sha, 'the history chain stays intact across the failure');
    assert.strictEqual(readState(root).history_head, last.sha, 'history_head matches the archived transition');
  });
});
