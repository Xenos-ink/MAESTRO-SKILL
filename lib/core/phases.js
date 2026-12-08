'use strict';

// P4 — phase and task lifecycle (master mission §6.3, §6.5). Runtime status
// lives in ONE CLI-owned file, .maestro/project/phases.json; gates never read
// markdown checkboxes. Every status change appends one PHASE_STATUS or
// TASK_STATUS event to the hash-chained history (history.appendEvent).
//
//   phases: pending -> tests_defined -> in_progress -> evidence_collected
//           -> under_review -> accepted | rework -> in_progress
//   tasks:  open -> delegated -> returned -> reviewed -> accepted | rework
//           (review may start straight from open or rework: open/rework ->
//           reviewed once diff, verify and independent review are recorded)
//
// phases.json: {phases: {<NN>: {status, file, tests: {<path>: sha256},
//   evidence: {verify_log, report, attachment?}}}, tasks: {<id>: {phase,
//   status, implementer, contract, review: {diff, verify, independent}}}}
// Each stored artifact is {path (project-relative), sha256}.
//
// Track S hardening:
//   D1  every write of phases.json goes through save(), which records the
//       sha256 of the exact bytes in its history event and in state.json
//       (history.verifyIntegrity checks both on every command).
//   D4  phase start / evidence / close verify the plan freeze hashes
//       (PLAN_CHANGED_AFTER_FREEZE); an acceptance test inside .maestro/ is
//       TESTS_INVALID.
//   D5  phase close re-hashes the acceptance tests hashed at start (TESTS_CHANGED).
//   H1  phase evidence RUNS the PHASE file's Verification commands itself; a
//       caller's --verify-log is only an attachment. Close needs >= 1 task (NO_TASKS).
//   M2  task add / review / accept need state executing and the task's phase
//       in_progress (assertWorkOpen, PLAN_NOT_APPROVED).
// Track S2 hardening:
//   N1  phase evidence re-checks the start hashes before and after its run.
//   N2  acceptance tests are resolved with fs.realpathSync.native; the real
//       path must be inside the project and outside .maestro/ and is hashed.
//   N11 a task carries `returned` {via: 'cli'|'native', ...} only once it came
//       back from `maestro delegate` (markReturned); task accept refuses
//       NOT_DELEGATED without it. phase close needs a clean audit verify.
// Round 3:
//   R7  task rework clears `returned`; a reviewed task may be delegated again
//       (reviewed -> delegated), which clears its stale review records.
// Phase 08 (D-008):
//       task recontract (owner, state planning) replaces the contract of a
//       task that is not accepted and puts it back to open (recontractTask).

const fs = require('node:fs');
const path = require('node:path');

const audit = require('./audit.js');
const contract = require('./contract.js');
const evidence = require('./evidence.js');
const { sha256, retryBusy, writeAtomic } = require('./fsx.js');
const { phasesDir, verifyFreeze } = require('./gates-plan.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const memory = require('./memory.js');
const paths = require('./paths.js');
const state = require('./state.js');

const { gateError } = history;

const PHASE_NEXT = {
  pending: ['tests_defined'],
  tests_defined: ['in_progress'],
  in_progress: ['evidence_collected'],
  evidence_collected: ['under_review'],
  under_review: ['accepted', 'rework'],
  rework: ['in_progress'],
  accepted: [],
};

const TASK_NEXT = {
  open: ['delegated', 'reviewed'],
  delegated: ['returned', 'reviewed'],
  returned: ['reviewed'],
  // reviewed -> delegated: a reworked task reviewed again without a new
  // delegation has no `returned` record (R7) and must be delegated again.
  reviewed: ['accepted', 'rework', 'delegated'],
  rework: ['delegated', 'reviewed'],
  accepted: [],
};

const PHASE_SECTIONS = [
  'Objective',
  'Scope',
  'Out of scope',
  'Owned files',
  'Acceptance tests',
  'Verification commands',
  'Atomic tasks',
  'Evidence',
];

const PHASE_ID = /^\d+$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const statusPath = history.phasesPath;
const phaseFile = (root, id) => path.join(phasesDir(root), `PHASE-${id}.md`);
const APPROVED_PLANS = ['approved', 'frozen'];
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

function usageError(message) {
  return state.usageError(message);
}

// sha256 of the phases.json bytes each loaded store was read from (null: no
// file); save() refuses a store whose base is no longer on disk.
const baseSha = new WeakMap();

const currentSha = (root) => (fs.existsSync(statusPath(root)) ? sha256(fs.readFileSync(statusPath(root))) : null);

// Recovers an interrupted write first (A1-09), so a store is never read
// from the pre-crash phases.json.
function load(root) {
  history.recover(root);
  const file = statusPath(root);
  let store = { phases: {}, tasks: {} };
  let sha = null;
  if (fs.existsSync(file)) {
    const bytes = fs.readFileSync(file);
    sha = sha256(bytes);
    try {
      store = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw gateError('TAMPER_DETECTED', '.maestro/project/phases.json is not valid JSON');
    }
  }
  baseSha.set(store, sha);
  return store;
}

// The only writer of phases.json: appends history event `type` (data plus
// phases_sha256) and records the same sha256 in state.json, then writes the
// exact bytes that sha256 covers. A1-09: under the project lock, an
// interrupted write is recovered first; a store read from bytes that are no
// longer phases.json (another command saved since) is refused
// CONCURRENT_WRITE before anything is written; the bytes are staged in
// phases.json.next and renamed into place after the state.json commit, so a
// crash at any write is rolled back or forward on the next load.
function save(root, store, type, data) {
  const text = `${JSON.stringify(store, null, 2)}\n`;
  const sha = sha256(text);
  withLock(root, () => {
    history.recover(root);
    if (baseSha.get(store) !== currentSha(root)) {
      throw gateError('CONCURRENT_WRITE', '.maestro/project/phases.json changed since this command read it (another maestro command saved in between); run the command again');
    }
    const next = history.phasesNextPath(root);
    writeAtomic(next, text);
    history.appendEvent(type, { ...data, phases_sha256: sha }, { root, patch: { phases_sha256: sha } });
    retryBusy(() => fs.renameSync(next, statusPath(root)));
    baseSha.set(store, sha);
  });
}

// M2 / tiers: work on a task needs plan approved|frozen and state executing
// (checked first, before any task lookup) and, when phaseId is given, that
// phase in_progress. `why` names the refused action.
function assertWorkOpen(stateObj, why, phaseId, phaseStatus) {
  if (stateObj.state !== 'executing' || !APPROVED_PLANS.includes(stateObj.plan)) {
    throw gateError(
      'PLAN_NOT_APPROVED',
      `${why} needs plan approved|frozen and state executing (now plan ${stateObj.plan}, state ${stateObj.state})`,
    );
  }
  if (phaseId !== undefined && phaseStatus !== 'in_progress') {
    throw gateError('PLAN_NOT_APPROVED', `${why} needs phase ${phaseId} in_progress (now ${phaseStatus}); run "maestro phase start ${phaseId}"`);
  }
}

// --- PHASE-NN.md parser ------------------------------------------------------

// {sections: {<lowercase heading>: [lines]}} from `## Heading` blocks.
function parsePhaseText(text) {
  const sections = {};
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      current = h[1].toLowerCase();
      sections[current] = [];
    } else if (/^#\s/.test(line)) {
      current = null;
    } else if (current) {
      sections[current].push(line);
    }
  }
  return sections;
}

// List items of a section, one entry per item, backticks stripped.
function listItems(sections, heading) {
  return (sections[heading.toLowerCase()] || [])
    .map((line) => /^\s*[-*]\s+(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map((m) => m[1].replace(/^`(.*)`$/, '$1').trim())
    .filter(Boolean);
}

function parsePhase(text) {
  const sections = parsePhaseText(text);
  const missing = PHASE_SECTIONS.filter((s) => !(s.toLowerCase() in sections));
  if (missing.length) throw gateError('PHASE_INVALID', `PHASE file is missing section(s): ${missing.map((s) => `## ${s}`).join(', ')}`);
  return {
    acceptanceTests: listItems(sections, 'Acceptance tests'),
    verification: listItems(sections, 'Verification commands'),
  };
}

// --- status changes (one history event each) --------------------------------

function setPhaseStatus(root, store, id, to, reason) {
  const phase = store.phases[id];
  const from = phase.status;
  if (!PHASE_NEXT[from].includes(to)) throw gateError('ILLEGAL_TRANSITION', `phase ${id}: ${from} -> ${to} is not an allowed transition`);
  phase.status = to;
  save(root, store, 'PHASE_STATUS', { phase: id, from, to, reason });
}

function setTaskStatus(root, store, id, to, reason) {
  const task = store.tasks[id];
  const from = task.status;
  if (!TASK_NEXT[from].includes(to)) throw gateError('ILLEGAL_TRANSITION', `task ${id}: ${from} -> ${to} is not an allowed transition`);
  task.status = to;
  save(root, store, 'TASK_STATUS', { task: id, phase: task.phase, from, to, reason });
}

function getPhase(store, id) {
  const phase = store.phases[id];
  if (!phase) throw usageError(`maestro: phase "${id}" is not registered (run "maestro phase new ${id} --file <PHASE.md>")`);
  return phase;
}

// Task record with its id; usage error when unknown.
function getTask(store, id) {
  const task = store.tasks[id];
  if (!task) throw usageError(`maestro: task "${id}" is not registered (run "maestro task add <NN> ${id} --contract <file>")`);
  return { id, ...task };
}

// True when any registered phase is in_progress (read by hooks/core/guard.js).
function anyInProgress(root) {
  return Object.values(load(root).phases).some((p) => p.status === 'in_progress');
}

// --- phase commands -----------------------------------------------------------

// Registers phase id from file: copies it to phases/PHASE-<id>.md, status pending.
function newPhase(root, id, file) {
  if (!PHASE_ID.test(id)) throw usageError(`maestro phase new: phase id "${id}" must be digits (e.g. 01)`);
  const { state: current } = state.load(root);
  if (current.plan === 'frozen') {
    throw gateError('PLAN_FROZEN', 'the plan is frozen (PLAN.md and every PHASE-NN.md are hashed); a new phase needs a new plan approval');
  }
  const store = load(root);
  if (store.phases[id]) throw gateError('PHASE_EXISTS', `phase ${id} is already registered`);
  const bytes = fs.readFileSync(file);
  const dest = phaseFile(root, id);
  // A1-09: an unregistered copy with the same bytes is the orphan of an
  // interrupted `phase new` and is copied again; other bytes are refused.
  if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(bytes)) {
    throw gateError('PHASE_EXISTS', `${evidence.rel(root, dest)} exists but phase ${id} is not registered; delete it or pass the same file`);
  }
  parsePhase(bytes.toString('utf8'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
  store.phases[id] = { status: 'pending', file: evidence.rel(root, dest), tests: {}, evidence: {} };
  save(root, store, 'PHASE_STATUS', { phase: id, from: null, to: 'pending', reason: 'phase registered' });
  return store.phases[id];
}

// plan revise: every phase that is not accepted goes back to pending (its
// recorded acceptance-test hashes are cleared; phase start records them
// again). One history event per phase.
function reopenForRevision(root, reason) {
  const store = load(root);
  for (const [id, phase] of Object.entries(store.phases)) {
    if (phase.status === 'accepted' || phase.status === 'pending') continue;
    const from = phase.status;
    phase.status = 'pending';
    phase.tests = {};
    save(root, store, 'PHASE_STATUS', { phase: id, from, to: 'pending', reason });
  }
}

// Replaces the PHASE file of a registered, pending phase while the plan is
// open again (draft, after plan revise or before the first approval).
function revisePhase(root, id, file) {
  const { state: current } = state.load(root);
  if (APPROVED_PLANS.includes(current.plan)) {
    throw gateError('PLAN_FROZEN', `the plan is ${current.plan}; a phase is revised only after "maestro plan revise --by owner --note ..."`);
  }
  const store = load(root);
  const phase = getPhase(store, id);
  if (phase.status !== 'pending') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; only a pending phase is revised`);
  const bytes = fs.readFileSync(file);
  parsePhase(bytes.toString('utf8'));
  fs.writeFileSync(phaseFile(root, id), bytes);
  phase.tests = {};
  save(root, store, 'PHASE_STATUS', { phase: id, from: 'pending', to: 'pending', reason: 'phase file revised', file_sha256: sha256(bytes) });
  return phase;
}

// True when the project-relative path p resolves inside <root>/.maestro/.
function insideMaestro(root, p) {
  const rel = path.relative(root, path.resolve(root, p)).split(path.sep).join('/');
  const folded = process.platform === 'win32' ? rel.toLowerCase() : rel;
  return folded === '.maestro' || folded.startsWith('.maestro/');
}

// Track S2 N2: the REAL location of acceptance test p (fs.realpathSync.native:
// 8.3 names, junctions, symlinks) as a project-relative path with forward
// slashes, or null when it does not exist, lies outside the project or
// inside .maestro/.
function resolveTest(root, p) {
  let real;
  try {
    real = fs.realpathSync.native(path.resolve(root, p));
  } catch {
    return null;
  }
  const rel = path.relative(audit.canonical(root), real);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  const relSlash = rel.split(path.sep).join('/');
  return insideMaestro(root, relSlash) ? null : relSlash;
}

// The acceptance tests hashed at `phase start` (keys are resolved paths)
// that no longer resolve to themselves or no longer match their hash.
function changedTests(root, phase) {
  return Object.entries(phase.tests || {})
    .filter(([p, sha]) => {
      const real = resolveTest(root, p);
      return real === null || fold(real) !== fold(p) || sha256(fs.readFileSync(path.resolve(root, real))) !== sha;
    })
    .map(([p]) => p);
}

function assertTestsUnchanged(root, id, phase, when) {
  const changed = changedTests(root, phase);
  if (changed.length) {
    throw gateError('TESTS_CHANGED', `phase ${id} acceptance test(s) changed since "maestro phase start" (${when}): ${changed.join(', ')}`);
  }
}

// pending -> tests_defined -> in_progress (or rework -> in_progress). A
// tests_defined phase is a start interrupted between its two saves (crash or
// CONCURRENT_WRITE); it starts again through every gate below. The
// plan freeze must hold (PLAN_CHANGED_AFTER_FREEZE); no acceptance test may
// live under .maestro/ (TESTS_INVALID); every path must exist on disk
// (TESTS_MISSING); its real path must lie inside the project and outside
// .maestro/ (TESTS_INVALID, N2); the real file's hash is recorded under its
// resolved project-relative path.
function startPhase(root, id) {
  const { state: current } = state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (current.state !== 'executing') {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} can start only while the mission state is executing (now ${current.state})`);
  }
  if (!['pending', 'rework', 'tests_defined'].includes(phase.status)) {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; only a pending, rework or tests_defined (interrupted start) phase can start`);
  }
  verifyFreeze(root, current);
  const { acceptanceTests } = parsePhase(fs.readFileSync(path.join(root, phase.file), 'utf8'));
  if (acceptanceTests.length === 0) throw gateError('TESTS_MISSING', `phase ${id} declares no acceptance tests`);
  const inside = acceptanceTests.filter((p) => insideMaestro(root, p));
  if (inside.length) {
    throw gateError('TESTS_INVALID', `phase ${id} acceptance test(s) under .maestro/ (CLI-owned, not product tests): ${inside.join(', ')}`);
  }
  const missing = acceptanceTests.filter((p) => !fs.existsSync(path.resolve(root, p)));
  if (missing.length) throw gateError('TESTS_MISSING', `phase ${id} acceptance test(s) not on disk: ${missing.join(', ')}`);
  const resolved = acceptanceTests.map((p) => [p, resolveTest(root, p)]);
  const escaped = resolved.filter(([, real]) => real === null).map(([p]) => p);
  if (escaped.length) {
    throw gateError(
      'TESTS_INVALID',
      `phase ${id} acceptance test(s) whose real path (links, junctions, 8.3 names resolved) is outside the project or under .maestro/: ${escaped.join(', ')}`,
    );
  }
  const tests = {};
  for (const [, real] of resolved) tests[real] = sha256(fs.readFileSync(path.resolve(root, real)));
  phase.tests = tests;
  if (phase.status === 'pending') setPhaseStatus(root, store, id, 'tests_defined', 'acceptance tests on disk, hashes recorded');
  setPhaseStatus(root, store, id, 'in_progress', 'phase started');
  return phase;
}

// in_progress -> evidence_collected. The CLI runs the registered PHASE file's
// "## Verification commands" itself (evidence.runCommands, the review verify
// runner) and stores THAT log as verify.log, the gate input; any non-zero
// exit refuses VERIFY_FAILED and records nothing. The acceptance tests hashed
// at start are re-checked BEFORE and AFTER the run (TESTS_CHANGED, N1; a
// refusal records nothing). A passing run for a phase with no accepted task
// refuses NO_TASKS before anything is stored (audit2 F3): the phase stays
// in_progress, so `task add` still works and the mission never dead-ends.
// The caller's verifyLog is kept only as the attachment verify.caller.log.
function recordPhaseEvidence(root, id, verifyLog, report) {
  const { state: current } = state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (phase.status !== 'in_progress') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; evidence is recorded for an in_progress phase`);
  verifyFreeze(root, current);
  if (fs.readFileSync(report, 'utf8').trim() === '') throw gateError('EVIDENCE_MISSING', `phase report ${report} is empty`);
  const { verification } = parsePhase(fs.readFileSync(path.join(root, phase.file), 'utf8'));
  if (verification.length === 0) throw gateError('VERIFY_FAILED', `phase ${id} declares no verification commands (${phase.file})`);
  assertTestsUnchanged(root, id, phase, 'before the evidence run');
  const dir = evidence.phaseDir(root, id);
  const run = evidence.runCommands(root, verification);
  assertTestsUnchanged(root, id, phase, 'during the evidence run');
  const logFile = path.join(dir, 'verify.log');
  if (run.overall !== 0) {
    const failed = run.results.filter((r) => r.code !== 0).map((r) => `exit ${r.code} ${r.command}`);
    const failedLog = evidence.storeContent(root, logFile, run.text);
    throw gateError('VERIFY_FAILED', `phase ${id} verification command(s) failed: ${failed.join('; ')} (log ${failedLog.path})`);
  }
  if (!Object.values(store.tasks).some((t) => t.phase === id && t.status === 'accepted')) {
    throw gateError(
      'NO_TASKS',
      `phase ${id} has no accepted task; record its evidence after at least one task is accepted ("maestro task add ${id} <id> --contract <file>", delegate, review, accept)`,
    );
  }
  const log = evidence.storeContent(root, logFile, run.text);
  phase.evidence = {
    verify_log: log,
    report: evidence.store(root, report, path.join(dir, 'PHASE-REPORT.md')),
    attachment: evidence.store(root, verifyLog, path.join(dir, 'verify.caller.log')),
  };
  setPhaseStatus(root, store, id, 'evidence_collected', 'phase evidence recorded (verification commands run by the CLI)');
  return phase;
}

// evidence_collected -> under_review -> accepted. Gate order: the plan
// freeze (PLAN_CHANGED_AFTER_FREEZE), the acceptance tests hashed at start
// (TESTS_CHANGED), every task of the phase accepted and an intact CLI-run
// evidence record (EVIDENCE_MISSING), at least one task (NO_TASKS), a clean
// `maestro audit verify` (AUDIT_NOT_CLEAN, N11). An under_review phase is a
// close interrupted between its two saves; it closes again through every gate.
function closePhase(root, id) {
  const { state: current } = state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (phase.status === 'accepted') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is already accepted`);
  verifyFreeze(root, current);
  assertTestsUnchanged(root, id, phase, 'at close');
  const tasks = Object.entries(store.tasks).filter(([, t]) => t.phase === id);
  const open = tasks.filter(([, t]) => t.status !== 'accepted').map(([tid, t]) => `${tid} (${t.status})`);
  if (open.length) throw gateError('EVIDENCE_MISSING', `phase ${id} has task(s) not accepted: ${open.join(', ')}`);
  const ev = phase.evidence || {};
  const logOk = evidence.intact(root, ev.verify_log) && evidence.verifyLogPassed(fs.readFileSync(path.join(root, ev.verify_log.path), 'utf8'));
  if (!logOk || !evidence.intact(root, ev.report)) {
    throw gateError(
      'EVIDENCE_MISSING',
      `phase ${id} has no intact evidence record (CLI-run verify log ending "exit 0" plus PHASE-REPORT); run "maestro phase evidence ${id} --verify-log <f> --report <f>"`,
    );
  }
  if (tasks.length === 0) throw gateError('NO_TASKS', `phase ${id} has no task; a phase closes only with at least one accepted task`);
  audit.assertClean(root, current, `phase ${id} close`);
  if (phase.status !== 'under_review') setPhaseStatus(root, store, id, 'under_review', 'phase closing: evidence and tasks checked');
  setPhaseStatus(root, store, id, 'accepted', 'phase accepted');
  return phase;
}

// --- task commands ------------------------------------------------------------

// Registers task id of phase from a valid contract (stored as contract.json);
// only while executing with that phase in_progress (M2).
function addTask(root, phaseId, id, contractFile) {
  if (!TASK_ID.test(id)) throw usageError(`maestro task add: task id "${id}" must be letters, digits, _ or -`);
  const { state: current } = state.load(root);
  assertWorkOpen(current, 'task add');
  const store = load(root);
  const phase = getPhase(store, phaseId);
  if (phase.status === 'accepted') throw gateError('ILLEGAL_TRANSITION', `phase ${phaseId} is already accepted`);
  assertWorkOpen(current, 'task add', phaseId, phase.status);
  if (store.tasks[id]) throw gateError('TASK_EXISTS', `task ${id} is already registered (phase ${store.tasks[id].phase})`);
  // A1-11: ids differing only in case share one evidence dir on a
  // case-insensitive filesystem, so they are refused on every platform.
  const twin = Object.keys(store.tasks).find((k) => k.toLowerCase() === id.toLowerCase());
  if (twin) throw gateError('TASK_ID_CONFLICT', `task ${id} differs only in case from registered task ${twin}`);
  const doc = contract.validate(contract.readContract(contractFile));
  if (doc.task_id !== id) throw gateError('CONTRACT_INVALID', `field 1 "task_id" is "${doc.task_id}" but the task is "${id}"`);
  const stored = evidence.store(root, contractFile, path.join(evidence.taskDir(root, phaseId, id), 'contract.json'));
  store.tasks[id] = { phase: phaseId, status: 'open', implementer: doc.implementer || null, contract: stored, review: {} };
  save(root, store, 'TASK_STATUS', { task: id, phase: phaseId, from: null, to: 'open', reason: 'task registered' });
  return store.tasks[id];
}

// delegated -> returned, the ONLY way a task gains its `returned` record
// (Track S2 N11; `task accept` refuses NOT_DELEGATED without it). Called by
// the CLI route (dispatch, on relay completion) and by returnTask (native).
function markReturned(root, store, id, record, reason) {
  const task = store.tasks[id];
  const before = task.returned;
  task.returned = record;
  try {
    setTaskStatus(root, store, id, 'returned', reason);
  } catch (err) {
    if (before === undefined) delete task.returned;
    else task.returned = before;
    throw err;
  }
}

// Native route: `maestro task returned <id> --report <file>`. Needs the task
// delegated by `maestro delegate` with its brief on disk naming the evidence
// report (NOT_DELEGATED), and <file> to BE that report (REPORT_INVALID),
// non-empty (EVIDENCE_MISSING). Records {via: 'native', report {path, sha256}}.
function returnTask(root, id, reportFile) {
  const { state: current } = state.load(root);
  assertWorkOpen(current, 'task returned');
  const store = load(root);
  const task = getTask(store, id);
  assertWorkOpen(current, 'task returned', task.phase, (store.phases[task.phase] || {}).status);
  const brief = path.join(evidence.taskDir(root, task.phase, id), 'brief.md');
  const expected = evidence.reportPath(root, task.phase, id);
  const expectedRel = evidence.rel(root, expected);
  if (task.status !== 'delegated' || !fs.existsSync(brief) || !fs.readFileSync(brief, 'utf8').includes(expectedRel)) {
    throw gateError(
      'NOT_DELEGATED',
      `task ${id} (${task.status}) has no "maestro delegate" brief naming ${expectedRel}; delegate it first ("maestro delegate --contract <file> --tier <tier>")`,
    );
  }
  if (fold(audit.canonical(reportFile)) !== fold(audit.canonical(expected))) {
    throw gateError('REPORT_INVALID', `--report ${reportFile} is not the evidence report the brief named (${expectedRel})`);
  }
  if (!fs.existsSync(expected) || fs.readFileSync(expected, 'utf8').trim() === '') {
    throw gateError('EVIDENCE_MISSING', `the report ${expectedRel} is missing or empty; the subagent writes it before "maestro task returned"`);
  }
  const report = { path: expectedRel, sha256: sha256(fs.readFileSync(expected)) };
  markReturned(root, store, id, { via: 'native', report }, 'native subagent report recorded');
  return store.tasks[id];
}

// reviewed -> rework; the review records are cleared so a new review is
// needed, and so is the `returned` record (round 3 R7), so the task must be
// delegated again before `task accept`.
function reworkTask(root, id, reason) {
  state.load(root);
  const store = load(root);
  getTask(store, id);
  const { review, returned, rework_reason: prevReason } = store.tasks[id];
  store.tasks[id].review = {};
  store.tasks[id].rework_reason = reason;
  delete store.tasks[id].returned;
  try {
    setTaskStatus(root, store, id, 'rework', reason);
  } catch (err) {
    store.tasks[id].review = review;
    if (prevReason !== undefined) store.tasks[id].rework_reason = prevReason;
    else delete store.tasks[id].rework_reason;
    if (returned !== undefined) store.tasks[id].returned = returned;
    throw err;
  }
  return store.tasks[id];
}

// Phase 08 (D-008): `maestro task recontract <id> --contract <file> --by
// owner --note <text>`. Only in state planning, i.e. after an owner plan
// revision (PLAN_NOT_REVISED); never for an accepted task (TASK_ACCEPTED);
// the new contract must be valid for the tier of the last delegation (heavy
// when never delegated) and keep the task id (CONTRACT_INVALID). Every
// refusal comes before any write. The old contract.json and the review
// records move to superseded/<n>/; the task goes back to open with no review
// and no `returned` record, so it is delegated again before accept. A
// decision line and a TASK_STATUS event record both sha256 and the note.
function recontractTask(root, id, contractFile, note) {
  const { state: current, lines } = state.load(root);
  if (current.state !== 'planning') {
    throw gateError(
      'PLAN_NOT_REVISED',
      `task recontract needs state planning, after "maestro plan revise --by owner --note ..." (now ${current.state})`,
    );
  }
  const store = load(root);
  const task = getTask(store, id);
  if (task.status === 'accepted') throw gateError('TASK_ACCEPTED', `task ${id} is accepted; its contract is not replaced`);
  const delegated = [...lines].reverse().find((l) => l.type === 'TASK_STATUS' && l.data && l.data.task === id && l.data.to === 'delegated');
  const tier = (delegated && (/^tier (\S+)/.exec(delegated.data.reason) || [])[1]) || 'heavy';
  // The bytes are read and validated once, before any write, and exactly
  // they are stored (--contract may be the registered contract.json itself).
  const bytes = fs.readFileSync(contractFile);
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw gateError('CONTRACT_INVALID', `${contractFile} is not valid JSON (${err.message})`);
  }
  const doc = contract.validate(parsed, tier);
  if (doc.task_id !== id) throw gateError('CONTRACT_INVALID', `field 1 "task_id" is "${doc.task_id}" but the task is "${id}"`);

  const oldSha = task.contract.sha256;
  const superseded = evidence.rel(root, evidence.supersede(root, task.phase, id));
  const stored = evidence.storeContent(root, path.join(evidence.taskDir(root, task.phase, id), 'contract.json'), bytes);
  const decision = memory.appendDecision(root, {
    decision: `task ${id} recontract: contract sha256 ${oldSha} -> ${stored.sha256}`,
    rationale: note,
  });
  const record = store.tasks[id];
  Object.assign(record, { status: 'open', implementer: doc.implementer || null, contract: stored, review: {} });
  delete record.returned;
  save(root, store, 'TASK_STATUS', {
    task: id,
    phase: task.phase,
    from: task.status,
    to: 'open',
    reason: `contract replaced by owner: ${note}`,
    old_sha256: oldSha,
    new_sha256: stored.sha256,
    decision: decision.id,
    superseded,
  });
  return { task: record, superseded, decision };
}

module.exports = {
  reopenForRevision,
  revisePhase,
  PHASE_NEXT,
  TASK_NEXT,
  statusPath,
  load,
  save,
  assertWorkOpen,
  parsePhase,
  setPhaseStatus,
  setTaskStatus,
  getPhase,
  getTask,
  anyInProgress,
  newPhase,
  startPhase,
  recordPhaseEvidence,
  closePhase,
  addTask,
  markReturned,
  returnTask,
  reworkTask,
  recontractTask,
};
