'use strict';

// P8 acceptance tests — the verified 9-item archive and restore (master
// mission §6.8, phase P8 "Tests first"). Written before the implementation;
// every test must fail until `maestro archive` and `maestro restore` exist
// (today both are unknown commands and exit 2, so each assertion below fails
// for the missing feature).
//
// CLI contract under test (exit 0 ok · 1 runtime failure · 2 usage · 3 gate
// refusal with the code word on stderr):
//
//   maestro archive [--reason compact|checkpoint|final]
//     Exit 0 prints exactly ONE line on stdout naming the archive file path
//     and its sha256 (64 lowercase hex chars). Archives live under
//     .maestro/archive/compact/ for --reason compact and checkpoint;
//     --reason final (only from state reporting: it checks the
//     reporting→archived gate — a non-empty .maestro/project/FINAL-REPORT.md
//     is required; the gate contract is pinned by tests/final-gates.test.js —
//     then writes and verifies the archive, and only then transitions to
//     archived, so item 2 snapshots reporting and the transition's history
//     line names the archive path and sha256) moves the mission under
//     .maestro/archive/missions/<id>/
//     (<id> is the implementer's unique archive-directory name; the design
//     does not pin its format). An archive file is JSON:
//       {schema:'maestro-archive.v1', kind, ts,
//        items:{'1'..'9'}, item_sha:{'1'..'9'}, sha256}
//     kind mirrors --reason; ts parses as a date. The nine items (§6.8):
//       1 goal (path + sha256 of .maestro/project/GOAL.md)
//       2 lifecycle (state, plan, history_head)
//       3 current phase and task statuses
//       4 questions (open/resolved ids + QUESTIONS.md sha256)
//       5 tail of the decision log (last 20)
//       6 in-flight delegations (contract ids + run paths)
//       7 evidence index (paths only)
//       8 session memory (notes and user directives for this session)
//       9 next action and blockers
//     Every project archives all nine keys: an item with nothing to report is
//     still present (empty value). Owner requirement (GOAL Memory row) mapped
//     onto the items and asserted here: current task / current phase / last
//     completed task → item 3; what is not yet done → item 9; the user's
//     important decisions → item 5; the last agent delegated to → item 6;
//     references to execution results/evidence → item 7; the last safe
//     stopping point → the archive record itself plus restore's restored_from;
//     write success verified before reporting success → the MAESTRO_FAULT
//     tests. Hash definitions pinned by these tests (simplest self-consistent
//     choice): item_sha[k] = sha256(JSON.stringify(items[k])) and the
//     top-level sha256 = sha256(JSON.stringify(archive minus its own sha256
//     field)), both over the compact serialization — re-parsing the file and
//     re-stringifying must reproduce every hash.
//     Write protocol (§6.8): build the object; write <file>.tmp, fsync,
//     rename; re-read and recompute every hash and compare; ONLY then append
//     an ARCHIVED line to the audit log under .maestro/audit/ and exit 0. On
//     any failure: remove the temp file, exit 1, print ARCHIVE_FAILED on
//     stderr, and append a HOOK_ARCHIVE_FAILED event line to history.jsonl
//     (the hash chain stays intact). Fault injection: MAESTRO_FAULT=
//     archive-write (the tmp write fails) | archive-verify (the verification
//     fails). A faulted run must leave no archive that `restore` would accept.
//
//   maestro restore [--from <file>] [--json]
//     Picks the latest VALID archive, re-checks its hashes, rebuilds the nine
//     items, and records restored_from (the archive file used). An invalid
//     archive is never used: it is skipped and reported on stderr with
//     ARCHIVE_CORRUPT, and restore falls back to the previous valid archive.
//     With no valid archive at all: exit 3, stderr names NO_ARCHIVE. With
//     --json, stdout is exactly one JSON document,
//     {items:{'1'..'9'}, restored_from:'<archive path>'} (extra keys
//     allowed); without --json the output is human-readable.
//
// Lifecycle walks: the compact/checkpoint tests use P2/P3 commands only —
// maestro init, write .maestro/project/GOAL.md, `maestro state transition
// <to> --reason x`, PLAN.md + `questions add --file`, `questions answer`,
// `plan approve`, and `memory set --scope session|project` — so the archived
// items carry real content instead of empty shells. The final-archive test
// walks the full lifecycle to state reporting exactly like
// tests/final-gates.test.js (phase/task/review gates + `audit final`), because
// `archive --reason final` runs only from reporting.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

const ITEM_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const ANSWER_TEXT = 'Archive is the source of truth for restore; verify its hash first';
const ARCHIVE_NOTE = 'never edit product code';
const NEXT_STEP = 'implement archive and restore, then rerun the suite';
const CHECKPOINT_MARKER = 'snapshot taken after the compact archive';

// Text fixtures of the final-gates walk (the tests/final-gates.test.js set).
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

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify the P8 archive and restore round-trip.',
  '## Intent', '- Literal ask: verify archive and restore.',
  '## End result', 'The archive round-trip works.',
  '## Problem', 'Archive and restore are unverified.',
  '## What exists now', 'A repository with archive commands.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');
const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Verify the P8 archive and restore lifecycle.',
  '',
  '## Assumptions',
  'Node >= 18; no external dependencies.',
  '',
  '## Non-goals',
  'No live agent runs; no network access.',
  '',
  '## Architecture',
  'maestro CLI over .maestro/ project state.',
  '',
  '## Phases index',
  'P8 — archive and restore.',
  '',
  '## Risks',
  'Hash wording may drift from the mission.',
  '',
  '## Verification strategy',
  'node --test tests/archive.test.js',
  '',
].join('\n');

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256File(file) {
  return sha256(fs.readFileSync(file));
}

function projectDir(root) {
  return path.join(root, '.maestro', 'project');
}

function archiveDir(root) {
  return path.join(root, '.maestro', 'archive');
}

function compactDir(root) {
  return path.join(archiveDir(root), 'compact');
}

function missionsDir(root) {
  return path.join(archiveDir(root), 'missions');
}

function sessionDirPath(root) {
  return path.join(root, '.maestro', 'session');
}

function historyPath(root) {
  return path.join(projectDir(root), 'history.jsonl');
}

function readState(root) {
  return JSON.parse(fs.readFileSync(path.join(projectDir(root), 'state.json'), 'utf8'));
}

function readJsonl(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

// True when needle appears anywhere inside the parsed JSON value — the §6.8
// item shapes pin the content, not the exact key names, so the tests match
// values (same approach as tests/plan-gate.test.js).
function containsValue(value, needle) {
  if (value === needle) return true;
  if (Array.isArray(value)) return value.some((item) => containsValue(item, needle));
  if (value && typeof value === 'object') {
    return Object.values(value).some((item) => containsValue(item, needle));
  }
  return false;
}

function runOk(root, env, args, what) {
  const r = runCli(args, { cwd: root, env });
  assert.strictEqual(r.status, 0, `${what} must exit 0 — stderr: ${r.stderr.trim() || '(empty)'}`);
  return r;
}

function initProject(root, env) {
  runOk(root, env, ['init'], 'maestro init (P2)');
  const goal = path.join(projectDir(root), 'GOAL.md');
  fs.mkdirSync(path.dirname(goal), { recursive: true });
  fs.writeFileSync(goal, GOAL_TEXT);
}

function transitionTo(root, env, to) {
  const r = runCli(['state', 'transition', to, '--reason', 'p8 test walk'], { cwd: root, env });
  assert.strictEqual(r.status, 0, `state transition ${to} (P2) must exit 0 — stderr: ${r.stderr.trim() || '(empty)'}`);
}

function writePlan(root) {
  fs.mkdirSync(projectDir(root), { recursive: true });
  fs.writeFileSync(path.join(projectDir(root), 'PLAN.md'), PLAN_TEXT);
}

// Copies the fixture into the temp project (house rule: fixtures are copied,
// never referenced in place) and runs `questions add` on the copy.
function addQuestions(root, env, fixtureName) {
  const local = path.join(root, 'questions-in.md');
  fs.copyFileSync(path.resolve(__dirname, 'fixtures', 'questions', fixtureName), local);
  runOk(root, env, ['questions', 'add', '--file', local], `questions add ${fixtureName}`);
}

// initialized → … → discussing, with a decision (answered Q-01), a promoted
// memory key (second decision) and two session notes in place, so the
// archived items 2, 4, 5 and 8 carry real content. Q-02 stays open.
function walkToDiscussing(root, env) {
  initProject(root, env);
  for (const to of ['goal_defined', 'analyzing', 'planning']) transitionTo(root, env, to);
  writePlan(root);
  addQuestions(root, env, 'two-open-questions.md');
  transitionTo(root, env, 'questions_open');
  runOk(
    root,
    env,
    ['questions', 'answer', 'Q-01', '--choice', 'B', '--text', ANSWER_TEXT],
    'questions answer Q-01 (records decision D-001)',
  );
  transitionTo(root, env, 'discussing');
  runOk(root, env, ['memory', 'set', 'user_directive', ARCHIVE_NOTE, '--scope', 'session'], 'memory set user_directive');
  runOk(root, env, ['memory', 'set', 'next_step', NEXT_STEP, '--scope', 'session'], 'memory set next_step');
  runOk(root, env, ['memory', 'set', 'theme', 'dark', '--scope', 'session'], 'memory set theme');
  runOk(root, env, ['memory', 'promote', 'theme', '--from', 'session', '--to', 'project'], 'memory promote theme (records decision D-002)');
}

// --- the final-gates walk (the tests/final-gates.test.js shortest legal walk) -----

// PHASE-01.md with the eight sections `maestro phase new` requires.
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

// Copies the contract fixture into the project (implementer "kimi"); under
// .maestro/notes/ so it stays out of the audit verify set.
function writeContract(root, name) {
  const doc = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures', 'contracts', 'valid.json'), 'utf8'));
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
    session_id: 'sess-archive-1',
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

// initialized → … → reporting through the landed CLI gates (the final-gates
// pattern): phase 01 registered, started, task t1 delegated through the native
// route (`maestro delegate` + `maestro task returned`, round-2 N11 — `task
// accept` refuses NOT_DELEGATED otherwise), reviewed and accepted, phase
// evidence and close, then in final_audit `audit final` with reviewer-z (≠ the
// accepted task's implementer kimi) and 0 open critical findings, then the
// gated transition to reporting. Round-2 walk shape (tests/
// integrity-hardening2.test.js [A4]): every non-product artifact under
// .maestro/notes/ and the acceptance test attributed by a subagent line, so
// `phase close` and executing -> final_audit pass their audit verify gate.
// No relay, no wizard: nothing delegates to a CLI.
function walkToReporting(root, env) {
  initProject(root, env);
  for (const to of ['goal_defined', 'analyzing', 'planning']) transitionTo(root, env, to);
  writePlan(root);
  fs.writeFileSync(path.join(projectDir(root), 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'plan submit');
  runOk(root, env, ['questions', 'check'], 'questions check');
  transitionTo(root, env, 'questions_open');
  transitionTo(root, env, 'discussing');
  const notes = path.join(root, '.maestro', 'notes');
  fs.mkdirSync(notes, { recursive: true });
  const phaseMd = path.join(notes, 'PHASE-01.md');
  fs.writeFileSync(phaseMd, phaseFileText('acceptance/phase-01.test.js'));
  fs.mkdirSync(path.join(root, 'acceptance'), { recursive: true });
  fs.writeFileSync(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  transitionTo(root, env, 'executing');
  emitSubagentWrite(root, env, 'acceptance/phase-01.test.js');
  runOk(root, env, ['phase', 'start', '01'], 'phase start 01');
  const contractFile = writeContract(root, 'contract-t1');
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'task add 01 t1');
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate t1 (native)');
  const reportAbs = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, NATIVE_REPORT_TEXT);
  runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
  const reviewReport = path.join(notes, 'review-t1.md');
  fs.writeFileSync(reviewReport, REVIEW_REPORT_TEXT);
  runOk(root, env, ['review', 'diff', 't1'], 'review diff t1');
  runOk(root, env, ['review', 'verify', 't1'], 'review verify t1');
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport], 'review independent t1');
  runOk(root, env, ['task', 'accept', 't1'], 'task accept t1');
  const verifyLog = path.join(notes, 'verify.log');
  fs.writeFileSync(verifyLog, PASSING_VERIFY_LOG);
  const phaseReport = path.join(notes, 'PHASE-REPORT-01.md');
  fs.writeFileSync(phaseReport, PHASE_REPORT_TEXT);
  runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport], 'phase evidence 01');
  runOk(root, env, ['phase', 'close', '01'], 'phase close 01');
  transitionTo(root, env, 'final_audit');
  const auditReport = path.join(notes, 'final-audit-report.md');
  fs.writeFileSync(auditReport, FINAL_AUDIT_REPORT_TEXT);
  runOk(root, env, ['audit', 'final', '--report', auditReport, '--reviewer', 'reviewer-z', '--open-critical', '0'], 'audit final');
  transitionTo(root, env, 'reporting');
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

function auditLines(root) {
  return filesUnder(path.join(root, '.maestro', 'audit'))
    .filter((file) => file.endsWith('.jsonl'))
    .flatMap((file) => readJsonl(file));
}

// The §6.8 "only then append ARCHIVED" line of a successful archive run.
function findArchivedAuditLine(root) {
  return auditLines(root).find((line) => JSON.stringify(line).includes('ARCHIVED'));
}

function parsedArchiveFiles(dir) {
  return filesUnder(dir).map((file) => {
    try {
      return { file, archive: JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      return null;
    }
  }).filter(Boolean);
}

// The one file under dir whose archive carries exactly this sha256.
function archiveWithSha(dir, sha, label) {
  const hits = parsedArchiveFiles(dir).filter((entry) => entry.archive.sha256 === sha);
  assert.strictEqual(
    hits.length,
    1,
    `${label}: exactly one archive file under ${dir} carries sha256 ${sha} (found ${hits.length})`,
  );
  return hits[0].file;
}

// The newest archive file under .maestro/archive/compact/.
function newestCompactArchive(root) {
  const all = parsedArchiveFiles(compactDir(root));
  assert.ok(all.length > 0, `at least one archive file exists under ${compactDir(root)}`);
  const sorted = all.sort((a, b) => fs.statSync(a.file).mtimeMs - fs.statSync(b.file).mtimeMs);
  return sorted[sorted.length - 1];
}

// Runs a successful archive and checks the pinned one-line stdout contract.
function archiveOk(root, env, reason, what) {
  const r = runOk(root, env, ['archive', '--reason', reason], what);
  const lines = r.stdout.replace(/\r\n/g, '\n').trim().split('\n');
  assert.strictEqual(lines.length, 1, `${what}: stdout is exactly one line — stdout: ${r.stdout.trim()}`);
  const match = /([0-9a-f]{64})/.exec(lines[0]);
  assert.ok(match, `${what}: the line carries the archive sha256 — stdout: ${lines[0]}`);
  return { line: lines[0], sha256: match[1] };
}

function parseRestoreJson(r, what) {
  const restored = JSON.parse(r.stdout);
  assert.ok(
    restored && typeof restored === 'object' && restored.items && typeof restored.items === 'object',
    `${what}: --json prints one JSON document {items, restored_from} — stdout: ${r.stdout.trim()}`,
  );
  assert.deepStrictEqual(
    Object.keys(restored.items).sort(),
    ITEM_KEYS,
    `${what}: the restored items carry exactly the nine keys`,
  );
  assert.ok(
    typeof restored.restored_from === 'string' && restored.restored_from.length > 0,
    `${what}: restore records restored_from — stdout: ${r.stdout.trim()}`,
  );
  return restored;
}

// Windows-insensitive suffix check for a recorded path.
function pathSuffix(haystack, needle) {
  const norm = (p) => String(p).replace(/\//g, '\\').toLowerCase();
  return norm(haystack).endsWith(norm(needle));
}

test('simulate compact: snapshot the 9 items → archive → wipe session memory → restore → deepEqual on all 9 items', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToDiscussing(root, env);

    const out = archiveOk(root, env, 'compact', 'maestro archive --reason compact');
    const file = archiveWithSha(compactDir(root), out.sha256, 'compact archive');
    assert.ok(out.line.includes(path.basename(file)), `the stdout line names the archive path — stdout: ${out.line}`);
    const archive = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(archive.schema, 'maestro-archive.v1');
    assert.strictEqual(archive.kind, 'compact');
    assert.deepStrictEqual(
      Object.keys(archive.items).sort(),
      ITEM_KEYS,
      'the archive carries exactly the nine item keys (owner items all present)',
    );
    assert.ok(
      containsValue(archive.items['8'], ARCHIVE_NOTE) && containsValue(archive.items['8'], NEXT_STEP),
      'item 8 snapshots the session notes, so the round-trip below is not empty versus empty',
    );

    fs.rmSync(sessionDirPath(root), { recursive: true, force: true });
    assert.ok(!fs.existsSync(sessionDirPath(root)), 'the session memory is really gone before the restore');

    const r = runOk(root, env, ['restore', '--json'], 'restore --json after the wipe');
    const restored = parseRestoreJson(r, 'restore --json');
    assert.deepStrictEqual(restored.items, archive.items, 'the restored 9 items deepEqual the archived items');
    assert.ok(pathSuffix(restored.restored_from, path.basename(file)), `restored_from names the archive used — ${restored.restored_from}`);

    const r2 = runOk(root, env, ['restore', '--from', file, '--json'], 'restore --from <file> --json');
    assert.deepStrictEqual(
      parseRestoreJson(r2, 'restore --from').items,
      archive.items,
      'restore --from rebuilds the same 9 items',
    );

    assert.strictEqual(runCli(['status'], { cwd: root, env }).status, 0, 'the project stays consistent after the restore');
  });
});

test('the archive file sha256 is recomputed and matches, and each item_sha matches its item', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToDiscussing(root, env);

    const out = archiveOk(root, env, 'compact', 'maestro archive --reason compact');
    const file = archiveWithSha(compactDir(root), out.sha256, 'compact archive');
    const archive = JSON.parse(fs.readFileSync(file, 'utf8'));

    assert.strictEqual(archive.schema, 'maestro-archive.v1', 'the schema is maestro-archive.v1');
    assert.strictEqual(archive.kind, 'compact', 'kind mirrors --reason');
    assert.ok(typeof archive.ts === 'string' && !Number.isNaN(Date.parse(archive.ts)), `ts parses as a date — ${archive.ts}`);
    assert.deepStrictEqual(Object.keys(archive.items).sort(), ITEM_KEYS, 'items has exactly the keys 1..9');
    assert.deepStrictEqual(Object.keys(archive.item_sha).sort(), ITEM_KEYS, 'item_sha has exactly the keys 1..9');

    const { sha256: recorded, ...rest } = archive;
    assert.strictEqual(
      recorded,
      sha256(JSON.stringify(rest)),
      'the recorded sha256 recomputes over the archive minus its own sha256 field',
    );
    for (const key of ITEM_KEYS) {
      assert.strictEqual(
        archive.item_sha[key],
        sha256(JSON.stringify(archive.items[key])),
        `item_sha[${key}] matches item ${key}`,
      );
    }

    // Owner requirement mapping: each item carries its real content.
    const goalFile = path.join(projectDir(root), 'GOAL.md');
    const questionsFile = path.join(projectDir(root), 'QUESTIONS.md');
    const state = readState(root);
    assert.ok(containsValue(archive.items['1'], 'GOAL.md'), 'item 1 names the goal file');
    assert.ok(containsValue(archive.items['1'], sha256File(goalFile)), 'item 1 carries the goal sha256');
    assert.ok(containsValue(archive.items['2'], state.state), `item 2 carries the state (${state.state})`);
    assert.ok(containsValue(archive.items['2'], state.plan), `item 2 carries the plan (${state.plan})`);
    assert.ok(containsValue(archive.items['2'], state.history_head), 'item 2 carries the history_head');
    assert.ok(archive.items['3'] !== undefined, 'item 3 (phase and task statuses) is present');
    assert.ok(containsValue(archive.items['4'], 'Q-01') && containsValue(archive.items['4'], 'Q-02'), 'item 4 carries the question ids');
    assert.ok(containsValue(archive.items['4'], sha256File(questionsFile)), 'item 4 carries the QUESTIONS.md sha256');
    assert.ok(containsValue(archive.items['5'], 'D-001') && containsValue(archive.items['5'], 'D-002'), 'item 5 carries the decision ids');
    assert.ok(archive.items['6'] !== undefined, 'item 6 (in-flight delegations) is present');
    assert.ok(archive.items['7'] !== undefined, 'item 7 (evidence index) is present');
    assert.ok(
      containsValue(archive.items['8'], ARCHIVE_NOTE) && containsValue(archive.items['8'], NEXT_STEP),
      'item 8 carries the session notes and user directives',
    );
    assert.ok(archive.items['9'] !== undefined && archive.items['9'] !== null, 'item 9 (next action and blockers) is present');

    assert.ok(findArchivedAuditLine(root), 'a successful archive appends its ARCHIVED line to the audit log');
  });
});

test('MAESTRO_FAULT=archive-write → exit 1, no archive file and no .tmp left, HOOK_ARCHIVE_FAILED recorded', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToDiscussing(root, env);

    const r = runCli(['archive', '--reason', 'compact'], { cwd: root, env: { ...env, MAESTRO_FAULT: 'archive-write' } });

    assert.strictEqual(r.status, 1, `expected exit 1, got ${r.status} — stderr: ${r.stderr.trim()}`);
    assert.ok(r.stderr.includes('ARCHIVE_FAILED'), `stderr names ARCHIVE_FAILED — stderr: ${r.stderr.trim()}`);
    assert.strictEqual(
      filesUnder(archiveDir(root)).length,
      0,
      `no archive file and no .tmp left under ${archiveDir(root)} (found: ${filesUnder(archiveDir(root)).join(', ')})`,
    );
    assert.ok(
      readJsonl(historyPath(root)).some((line) => line.type === 'HOOK_ARCHIVE_FAILED'),
      'a HOOK_ARCHIVE_FAILED event is recorded in history.jsonl',
    );
    assert.strictEqual(runCli(['status'], { cwd: root, env }).status, 0, 'the history chain still verifies after the failure');
    assert.strictEqual(findArchivedAuditLine(root), undefined, 'no ARCHIVED audit line on a failed write (only-then semantics)');
  });
});

test('MAESTRO_FAULT=archive-verify → exit 1, tmp removed', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToDiscussing(root, env);

    const r = runCli(['archive', '--reason', 'compact'], { cwd: root, env: { ...env, MAESTRO_FAULT: 'archive-verify' } });

    assert.strictEqual(r.status, 1, `expected exit 1, got ${r.status} — stderr: ${r.stderr.trim()}`);
    assert.ok(r.stderr.includes('ARCHIVE_FAILED'), `stderr names ARCHIVE_FAILED — stderr: ${r.stderr.trim()}`);
    const tmps = filesUnder(archiveDir(root)).filter((file) => file.endsWith('.tmp'));
    assert.strictEqual(tmps.length, 0, `the tmp file is removed (found: ${tmps.join(', ')})`);
    assert.ok(
      readJsonl(historyPath(root)).some((line) => line.type === 'HOOK_ARCHIVE_FAILED'),
      'a HOOK_ARCHIVE_FAILED event is recorded on any failure (§6.8 step 4)',
    );
    assert.strictEqual(runCli(['status'], { cwd: root, env }).status, 0, 'the history chain still verifies after the failure');
    assert.strictEqual(findArchivedAuditLine(root), undefined, 'no ARCHIVED audit line on a failed verification');

    // Write success is verified before reporting success: a run that reported
    // failure must leave nothing restore would accept.
    const res = runCli(['restore', '--json'], { cwd: root, env });
    assert.strictEqual(res.status, 3, `restore must refuse after the failed archive run, got ${res.status} — stderr: ${res.stderr.trim()}`);
    assert.ok(res.stderr.includes('NO_ARCHIVE'), `stderr names NO_ARCHIVE — stderr: ${res.stderr.trim()}`);
  });
});

test('a corrupted archive is skipped by restore and reported', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToDiscussing(root, env);

    const out1 = archiveOk(root, env, 'compact', 'first archive (compact)');
    const file1 = archiveWithSha(compactDir(root), out1.sha256, 'first archive');
    const archive1 = JSON.parse(fs.readFileSync(file1, 'utf8'));

    runOk(root, env, ['memory', 'set', 'checkpoint_marker', CHECKPOINT_MARKER, '--scope', 'session'], 'memory set checkpoint_marker');
    const out2 = archiveOk(root, env, 'checkpoint', 'second archive (checkpoint)');
    const newest = newestCompactArchive(root);
    assert.strictEqual(newest.archive.kind, 'checkpoint', 'the newest archive is the checkpoint');
    assert.strictEqual(newest.archive.sha256, out2.sha256, 'the newest archive is the one just written');
    assert.notDeepStrictEqual(
      archive1.items,
      newest.archive.items,
      'the two archives differ in their items (the fallback below is proven, not vacuous)',
    );

    // Flip one byte inside the recorded sha256 hex of the newest archive: the
    // JSON stays parseable but no longer verifies.
    const buf = fs.readFileSync(newest.file);
    const at = buf.indexOf(Buffer.from(newest.archive.sha256, 'utf8'));
    assert.ok(at !== -1, 'the recorded sha256 hex is found in the archive bytes');
    buf[at] ^= 0x01;
    fs.writeFileSync(newest.file, buf);
    JSON.parse(fs.readFileSync(newest.file, 'utf8')); // still valid JSON — the corruption is content-level

    const r = runCli(['restore', '--json'], { cwd: root, env });

    assert.strictEqual(r.status, 0, `restore must fall back and succeed, got ${r.status} — stderr: ${r.stderr.trim()}`);
    assert.ok(r.stderr.includes('ARCHIVE_CORRUPT'), `stderr reports ARCHIVE_CORRUPT — stderr: ${r.stderr.trim()}`);
    const restored = parseRestoreJson(r, 'restore after corruption');
    assert.deepStrictEqual(restored.items, archive1.items, 'the previous valid archive is used');
    assert.ok(pathSuffix(restored.restored_from, path.basename(file1)), `restored_from names the previous valid archive — ${restored.restored_from}`);
  });
});

test('final archive moves the mission under archive/missions/<id>', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToReporting(root, env);
    // The reporting->archived gate of `archive --reason final` requires it
    // (tests/final-gates.test.js pins the gate).
    fs.writeFileSync(path.join(projectDir(root), 'FINAL-REPORT.md'), FINAL_REPORT_TEXT);

    const out = archiveOk(root, env, 'final', 'maestro archive --reason final');

    assert.ok(fs.existsSync(missionsDir(root)), '.maestro/archive/missions/ exists');
    const ids = fs.readdirSync(missionsDir(root), { withFileTypes: true });
    assert.ok(ids.length >= 1, 'the mission is moved under a mission id directory');
    assert.ok(
      ids.every((entry) => entry.isDirectory() && entry.name.length > 0),
      `every missions/ entry is a non-empty named directory (${ids.map((e) => e.name).join(', ')})`,
    );

    const file = archiveWithSha(missionsDir(root), out.sha256, 'final archive');
    assert.ok(out.line.includes(path.basename(file)), `the stdout line names the archive path — stdout: ${out.line}`);
    const archive = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(archive.schema, 'maestro-archive.v1');
    assert.strictEqual(archive.kind, 'final');
    assert.deepStrictEqual(
      Object.keys(archive.items).sort(),
      ITEM_KEYS,
      'the mission archive carries the nine items',
    );

    assert.strictEqual(
      filesUnder(compactDir(root)).length,
      0,
      'a final archive does not land under archive/compact/ — it lives under archive/missions/<id>/',
    );

    // The archive is written before the transition, so item 2 snapshots the
    // reporting state; only then does the mission become archived, and the
    // archived transition names the archive it just wrote.
    assert.strictEqual(readState(root).state, 'archived', 'the mission is archived after archive --reason final');
    assert.strictEqual(archive.items['2'].state, 'reporting', 'item 2 snapshots the reporting lifecycle state (the archive is written before the transition)');
    const lines = readJsonl(historyPath(root));
    const last = lines[lines.length - 1];
    assert.strictEqual(last.from, 'reporting', 'the last history line moves from reporting');
    assert.strictEqual(last.to, 'archived', 'the last history line moves to archived');
    assert.strictEqual(
      last.reason,
      `maestro archive --reason final: ${path.relative(root, file).split(path.sep).join('/')} sha256 ${out.sha256}`,
      'the archived transition names the final archive path and sha256',
    );
  });
});

test('restore with no archive exits 3 NO_ARCHIVE', () => {
  withHome((home, env) => {
    const root = mkProject();
    initProject(root, env);

    const r = runCli(['restore'], { cwd: root, env });
    assert.strictEqual(r.status, 3, `expected exit 3, got ${r.status} — stderr: ${r.stderr.trim()}`);
    assert.ok(r.stderr.includes('NO_ARCHIVE'), `stderr names NO_ARCHIVE — stderr: ${r.stderr.trim()}`);

    const rj = runCli(['restore', '--json'], { cwd: root, env });
    assert.strictEqual(rj.status, 3, `expected exit 3, got ${rj.status} — stderr: ${rj.stderr.trim()}`);
    assert.ok(rj.stderr.includes('NO_ARCHIVE'), `stderr names NO_ARCHIVE — stderr: ${rj.stderr.trim()}`);
  });
});
