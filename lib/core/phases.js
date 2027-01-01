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
// Phase 08 (D-008) / owner 0.7.3 / Phase 03 (ADR-011):
//       task recontract (owner) replaces the registered contract of a task
//       that is open, delegated (only when no live run exists for that task),
//       returned, reviewed or rework (never accepted); the previous one is
//       kept as contract.rev-<n>.json and every review record is cleared
//       (recontractTask).
// Phase 03 (D-002):
//       a task record carries `out_of_scope` [{path, contract}]: the paths its
//       CLI runs touched outside the contract scope (or under --mode
//       read-only). Every run adds its flagged paths, failed or completed, and
//       a run that flags a path again refreshes that entry's contract, so a
//       later run that does not touch a path cannot clear the gate and a run
//       that touches a resolved path flags it again; only task rework clears
//       the set and only an owner recontract whose new scope covers the path
//       resolves it (recordOutOfScope, taskOutOfScope).

const fs = require('node:fs');
const path = require('node:path');

const audit = require('./audit.js');
const contract = require('./contract.js');
const effort = require('./effort.js');
const evidence = require('./evidence.js');
const { sha256, retryBusy, writeAtomic } = require('./fsx.js');
const { phasesDir, verifyFreeze } = require('./gates-plan.js');
const guardPause = require('./guard-pause.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');
const setup = require('./setup.js');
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
  delegated: ['returned', 'reviewed', 'rework'],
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
const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Own-property lookup of a phase or task record: a plain property access
// would find the members of Object.prototype ("__proto__", "constructor",
// "prototype"), so an id from argv could read and write the prototype chain
// (F-018).
function own(table, id) {
  return Object.prototype.hasOwnProperty.call(table, id) ? table[id] : null;
}

const statusPath = history.phasesPath;
const phaseFile = (root, id) => path.join(phasesDir(root), `PHASE-${id}.md`);
const APPROVED_PLANS = ['approved', 'frozen'];
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

function usageError(message) {
  return state.usageError(message);
}

// Recovers an interrupted write first (A1-09), so a store is never read
// from the pre-crash phases.json. The sha256 of phases.json as load() read
// it (null: no file yet) is kept on the store object (not serialized) so
// save() can refuse a stale write.
const LOADED = Symbol('phases.json sha256 at load');
function stamp(store, sha) {
  Object.defineProperty(store, LOADED, { value: sha, writable: true, configurable: true, enumerable: false });
  return store;
}
const diskSha = (file) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null);

function load(root) {
  history.recover(root);
  const file = statusPath(root);
  if (!fs.existsSync(file)) return stamp({ phases: {}, tasks: {} }, null);
  const bytes = fs.readFileSync(file);
  let store;
  try {
    store = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw gateError('TAMPER_DETECTED', '.maestro/project/phases.json is not valid JSON');
  }
  return stamp(store, sha256(bytes));
}

// The only writer of phases.json: appends history event `type` (data plus
// phases_sha256) and records the same sha256 in state.json, then writes the
// exact bytes that sha256 covers. A store from load() is saved only while
// phases.json is still what load() read, so a maestro command that ran
// meanwhile (during a long `phase evidence` or `review verify`) is never
// overwritten silently (CONCURRENT_UPDATE, nothing written). A1-09: under
// the project lock, an interrupted write is recovered first and the check
// is repeated; the bytes are staged in phases.json.next and renamed into
// place after the state.json commit, so a crash at any write is rolled back
// or forward on the next load.
function save(root, store, type, data) {
  const file = statusPath(root);
  if (LOADED in store && store[LOADED] !== diskSha(file)) {
    throw gateError(
      'CONCURRENT_UPDATE',
      '.maestro/project/phases.json changed since this command read it (another maestro command ran meanwhile); nothing was saved, run the command again',
    );
  }
  const text = `${JSON.stringify(store, null, 2)}\n`;
  const sha = sha256(text);
  withLock(root, () => {
    history.recover(root);
    if (LOADED in store && store[LOADED] !== diskSha(file)) {
      throw gateError(
        'CONCURRENT_UPDATE',
        '.maestro/project/phases.json changed since this command read it (another maestro command ran meanwhile); nothing was saved, run the command again',
      );
    }
    const next = history.phasesNextPath(root);
    writeAtomic(next, text);
    history.appendEvent(type, { ...data, phases_sha256: sha }, { root, patch: { phases_sha256: sha } });
    retryBusy(() => fs.renameSync(next, statusPath(root)));
    if (LOADED in store) store[LOADED] = sha;
  });
}

// Executes load -> mutator(store) -> save inside the project lock so fast
// updates never hit spurious CONCURRENT_UPDATE. Returning NO_SAVE or throwing
// skips the save. Direct save() retains its LOADED CAS check.
const NO_SAVE = Symbol('phases.mutate skip save');
function mutate(root, mutator, type, dataOrFn) {
  return withLock(root, () => {
    const store = load(root);
    const result = mutator(store);
    if (result === NO_SAVE) return result;
    const data = typeof dataOrFn === 'function' ? dataOrFn(store, result) : dataOrFn;
    save(root, store, type, data);
    return result;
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

// Optional `## Review group` section: first list item or non-empty line, trimmed.
function parseReviewGroup(sections) {
  const lines = sections['review group'];
  if (!lines) return null;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const item = /^[-*]\s+(.+?)\s*$/.exec(trimmed);
    const val = (item ? item[1] : trimmed).replace(/^`(.*)`$/, '$1').trim();
    if (val) return val;
  }
  return null;
}

function parsePhase(text) {
  const sections = parsePhaseText(text);
  const missing = PHASE_SECTIONS.filter((s) => !(s.toLowerCase() in sections));
  if (missing.length) throw gateError('PHASE_INVALID', `PHASE file is missing section(s): ${missing.map((s) => `## ${s}`).join(', ')}`);
  return {
    acceptanceTests: listItems(sections, 'Acceptance tests'),
    verification: listItems(sections, 'Verification commands'),
    reviewGroup: parseReviewGroup(sections),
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
  const phase = own(store.phases, id);
  if (!phase) throw usageError(`maestro: phase "${id}" is not registered (run "maestro phase new ${id} --file <PHASE.md>")`);
  return phase;
}

// Task record with its id; usage error when unknown.
function getTask(store, id) {
  const task = own(store.tasks, id);
  if (!task) throw usageError(`maestro: task "${id}" is not registered (run "maestro task add <NN> ${id} --contract <file>")`);
  return { id, ...task };
}

// True when any registered phase is in_progress (read by hooks/core/guard.js).
function anyInProgress(root) {
  return Object.values(load(root).phases).some((p) => p.status === 'in_progress');
}

// --- phase commands -----------------------------------------------------------

// Registers phase id from file: copies it to phases/PHASE-<id>.md, status pending.
function newPhase(root, id, file, opts = {}) {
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
  const parsed = parsePhase(bytes.toString('utf8'));
  const rawGroup = opts && typeof opts.group === 'string' && opts.group.trim() !== ''
    ? opts.group.trim()
    : parsed.reviewGroup;
  if (rawGroup !== null && rawGroup !== undefined && !GROUP_ID.test(rawGroup)) {
    throw usageError(`maestro phase new: invalid review group "${rawGroup}" (must start with a letter or digit and contain only letters, digits, ., _ or -)`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
  store.phases[id] = {
    status: 'pending',
    file: evidence.rel(root, dest),
    tests: {},
    evidence: {},
    ...(rawGroup ? { review_group: rawGroup } : {}),
  };
  save(root, store, 'PHASE_STATUS', {
    phase: id,
    from: null,
    to: 'pending',
    reason: 'phase registered',
    ...(rawGroup ? { review_group: rawGroup } : {}),
  });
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
function revisePhase(root, id, file, opts = {}) {
  const { state: current } = state.load(root);
  if (APPROVED_PLANS.includes(current.plan)) {
    throw gateError('PLAN_FROZEN', `the plan is ${current.plan}; a phase is revised only after "maestro plan revise --by owner --note ..."`);
  }
  const store = load(root);
  const phase = getPhase(store, id);
  if (phase.status !== 'pending') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; only a pending phase is revised`);
  const bytes = fs.readFileSync(file);
  const parsed = parsePhase(bytes.toString('utf8'));
  const nextGroup = opts && typeof opts.group === 'string' && opts.group.trim() !== ''
    ? opts.group.trim()
    : parsed.reviewGroup || phase.review_group || null;
  if (nextGroup !== null && !GROUP_ID.test(nextGroup)) {
    throw usageError(`maestro phase revise: invalid review group "${nextGroup}" (must start with a letter or digit and contain only letters, digits, ., _ or -)`);
  }
  fs.writeFileSync(phaseFile(root, id), bytes);
  phase.tests = {};
  if (nextGroup) phase.review_group = nextGroup;
  save(root, store, 'PHASE_STATUS', {
    phase: id,
    from: 'pending',
    to: 'pending',
    reason: 'phase file revised',
    file_sha256: sha256(bytes),
    ...(nextGroup ? { review_group: nextGroup } : {}),
  });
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
// CONCURRENT_UPDATE); it starts again through every gate below. The
// plan freeze must hold (PLAN_CHANGED_AFTER_FREEZE); no acceptance test may
// live under .maestro/ (TESTS_INVALID); every path must exist on disk
// (TESTS_MISSING); its real path must lie inside the project and outside
// .maestro/ (TESTS_INVALID, N2); the real file's hash is recorded under its
// resolved project-relative path.
function startPhase(root, id) {
  const { state: current } = state.load(root);
  // D-002: architecture compliance blocks only under the opt-in strict policy.
  if (setup.getPolicy(root) === 'strict') setup.verifySetup(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (current.state !== 'executing') {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} can start only while the mission state is executing (now ${current.state})`);
  }
  if (!['pending', 'rework', 'tests_defined'].includes(phase.status)) {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; only a pending, rework or tests_defined (interrupted start) phase can start`);
  }
  verifyFreeze(root, current);
  phase.tests = hashAcceptanceTests(root, id, phase);
  if (phase.status === 'pending') setPhaseStatus(root, store, id, 'tests_defined', 'acceptance tests on disk, hashes recorded');
  setPhaseStatus(root, store, id, 'in_progress', 'phase started');
  return phase;
}

// in_progress or evidence_collected, owner decision: records the
// acceptance-test hashes again after a reviewed task legitimately changed an
// acceptance test (for example added cases the phase needs, possibly a task
// of a later phase). Without it `phase evidence` / `phase close` refuse
// TESTS_CHANGED for good, since a phase restarts only from pending or rework.
// The status does not change. The old and new hashes and the owner's words go
// to the history; for an evidence_collected phase the event also says that
// its evidence was recorded against the earlier test content.
const RETEST_STATUSES = ['in_progress', 'evidence_collected'];
function retestPhase(root, id, note) {
  const { state: current } = state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (current.state !== 'executing' || !RETEST_STATUSES.includes(phase.status)) {
    throw gateError(
      'ILLEGAL_TRANSITION',
      `phase retest needs state executing and phase ${id} ${RETEST_STATUSES.join(' or ')} (now ${current.state}, ${phase.status})`,
    );
  }
  verifyFreeze(root, current);
  const changed = changedTests(root, phase);
  const before = phase.tests || {};
  phase.tests = hashAcceptanceTests(root, id, phase);
  save(root, store, 'PHASE_STATUS', {
    phase: id,
    from: phase.status,
    to: phase.status,
    reason: `acceptance tests re-hashed by owner: ${note}`,
    changed,
    tests_before: before,
    tests_after: phase.tests,
    ...(phase.status === 'evidence_collected' ? { evidence_predates_retest: true } : {}),
  });
  return { phase, changed };
}

// {<resolved project-relative path>: sha256} for the phase's acceptance
// tests, with the start checks (TESTS_MISSING, TESTS_INVALID).
function hashAcceptanceTests(root, id, phase) {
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
  return tests;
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
  let store = load(root);
  let phase = getPhase(store, id);
  if (phase.status !== 'in_progress') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; evidence is recorded for an in_progress phase`);
  verifyFreeze(root, current);
  if (fs.readFileSync(report, 'utf8').trim() === '') throw gateError('EVIDENCE_MISSING', `phase report ${report} is empty`);
  const { verification } = parsePhase(fs.readFileSync(path.join(root, phase.file), 'utf8'));
  if (verification.length === 0) throw gateError('VERIFY_FAILED', `phase ${id} declares no verification commands (${phase.file})`);
  assertTestsUnchanged(root, id, phase, 'before the evidence run');
  const dir = evidence.phaseDir(root, id);
  const run = evidence.runCommands(root, verification);
  assertTestsUnchanged(root, id, phase, 'during the evidence run');
  // The run can take long; other maestro commands may have changed
  // phases.json meanwhile. Continue from the store as it is now.
  store = load(root);
  phase = getPhase(store, id);
  if (phase.status !== 'in_progress') {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} became ${phase.status} during the evidence run; nothing recorded`);
  }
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

// True when there is at least one task across phaseIds and every one carries
// an intact task.review.independent record.
function allTasksIndependentlyReviewed(root, store, phaseIds) {
  const phaseSet = new Set(phaseIds);
  const tasks = Object.values(store.tasks || {}).filter((t) => phaseSet.has(t.phase));
  if (tasks.length === 0) return false;
  return tasks.every((t) => t.review && evidence.intact(root, t.review.independent));
}

function assertPhaseEvidenceIntact(root, id, store, phase) {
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
}

// under_review -> rework: clears phase evidence, phase review, and the
// enclosing group review (if grouped) atomically under the project lock.
function reworkPhase(root, id, reason) {
  const { state: current } = state.load(root);
  return withLock(root, () => {
    const store = load(root);
    const phase = getPhase(store, id);
    if (current.state !== 'executing') {
      throw gateError('ILLEGAL_TRANSITION', `phase ${id} rework requires state executing (now ${current.state})`);
    }
    if (phase.status !== 'under_review') {
      throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; only an under_review phase can be reworked`);
    }
    const prevEvidence = phase.evidence;
    const prevReview = phase.review;
    const prevReason = phase.rework_reason;
    const group = phase.review_group || null;
    const hadGroupReviews = Object.prototype.hasOwnProperty.call(store, 'group_reviews');
    const prevGroupReview = group && store.group_reviews && own(store.group_reviews, group)
      ? store.group_reviews[group]
      : undefined;

    phase.evidence = {};
    delete phase.review;
    phase.rework_reason = reason;
    let clearedGroupReview = false;
    if (group && store.group_reviews && Object.prototype.hasOwnProperty.call(store.group_reviews, group)) {
      delete store.group_reviews[group];
      clearedGroupReview = true;
    }

    try {
      phase.status = 'rework';
      save(root, store, 'PHASE_STATUS', {
        phase: id,
        from: 'under_review',
        to: 'rework',
        reason,
        evidence_cleared: true,
        review_cleared: Boolean(prevReview),
        ...(clearedGroupReview ? { group_review_cleared: group } : {}),
      });
    } catch (err) {
      phase.status = 'under_review';
      phase.evidence = prevEvidence;
      if (prevReview !== undefined) phase.review = prevReview;
      else delete phase.review;
      if (prevReason !== undefined) phase.rework_reason = prevReason;
      else delete phase.rework_reason;
      if (clearedGroupReview) {
        if (!hadGroupReviews) store.group_reviews = {};
        store.group_reviews[group] = prevGroupReview;
      }
      throw err;
    }
    return phase;
  });
}

// Effort-aware close: keeps all existing checks (not accepted, guardPause,
// verifyFreeze, assertTestsUnchanged, all tasks accepted, intact evidence,
// >= 1 task, clean audit verify).
//   max:    under_review -> accepted.
//   high:   requires intact phase.review or allTasksIndependentlyReviewed([id]),
//           then promotes to accepted.
//   medium: ungrouped behaves like high (D-002); grouped holds earlier phases
//           in under_review until the final phase closes, requires intact
//           store.group_reviews[g] or allTasksIndependentlyReviewed(groupIds),
//           re-checks waiting siblings' evidence/tests, and promotes all to accepted.
//   low:    holds in under_review until final_audit.
function closePhase(root, id) {
  const { state: current } = state.load(root);
  return withLock(root, () => {
    const store = load(root);
    const phase = getPhase(store, id);
    if (phase.status === 'accepted') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is already accepted`);
    guardPause.assertNotPaused(root, `phase ${id} close`);
    verifyFreeze(root, current);
    assertTestsUnchanged(root, id, phase, 'at close');
    assertPhaseEvidenceIntact(root, id, store, phase);
    audit.assertClean(root, current, `phase ${id} close`);

    const level = effort.effective(root);
    if (level === 'low') {
      if (phase.status !== 'under_review') {
        setPhaseStatus(root, store, id, 'under_review', 'phase closing: held in under_review awaiting final_audit');
      }
      return phase;
    }

    if (level === 'max') {
      if (phase.status !== 'under_review') setPhaseStatus(root, store, id, 'under_review', 'phase closing: evidence and tasks checked');
      setPhaseStatus(root, store, id, 'accepted', 'phase accepted');
      return phase;
    }

    const group = phase.review_group || null;
    if (level === 'medium' && group) {
      const groupIds = Object.entries(store.phases)
        .filter(([, p]) => p && p.review_group === group)
        .map(([pid]) => pid);
      const siblings = groupIds.filter((pid) => pid !== id);
      const allSiblingsReady = siblings.every((pid) => ['under_review', 'accepted'].includes(store.phases[pid].status));
      if (!allSiblingsReady) {
        if (phase.status !== 'under_review') {
          setPhaseStatus(root, store, id, 'under_review', `phase closing: held in under_review awaiting group "${group}" review`);
        }
        return phase;
      }
      const groupReview = store.group_reviews && own(store.group_reviews, group);
      const groupReviewed = evidence.intact(root, groupReview) || allTasksIndependentlyReviewed(root, store, groupIds);
      if (!groupReviewed) {
        throw gateError(
          'REVIEW_INCOMPLETE',
          `phase ${id} is the final phase of review group "${group}" and requires an independent group review (run "maestro review group ${group} --reviewer <id> --report <file>")`,
        );
      }
      const waitingSiblings = siblings.filter((pid) => store.phases[pid].status === 'under_review');
      for (const sid of waitingSiblings) {
        const sibling = store.phases[sid];
        assertTestsUnchanged(root, sid, sibling, `at group "${group}" close`);
        assertPhaseEvidenceIntact(root, sid, store, sibling);
      }
      if (phase.status !== 'under_review') {
        setPhaseStatus(root, store, id, 'under_review', `phase closing: evidence and tasks checked (group "${group}")`);
      }
      for (const sid of waitingSiblings) {
        setPhaseStatus(root, store, sid, 'accepted', `group "${group}" review passed`);
      }
      setPhaseStatus(root, store, id, 'accepted', `group "${group}" review passed`);
      return phase;
    }

    // high effort, or ungrouped phase in medium effort (D-002).
    const phaseReviewed = evidence.intact(root, phase.review) || allTasksIndependentlyReviewed(root, store, [id]);
    if (!phaseReviewed) {
      throw gateError(
        'REVIEW_INCOMPLETE',
        `phase ${id} requires an independent phase review before acceptance (run "maestro review phase ${id} --reviewer <id> --report <file>")`,
      );
    }
    if (phase.status !== 'under_review') setPhaseStatus(root, store, id, 'under_review', 'phase closing: evidence and tasks checked');
    setPhaseStatus(root, store, id, 'accepted', 'phase accepted');
    return phase;
  });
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
  if (store.tasks[id]) throw gateError('TASK_EXISTS', `task ${id} is already registered (phase ${store.tasks[id].phase}); task ids are unique across phases, so prefix them with the phase (for example p${phaseId}${id})`);
  // A1-11: ids differing only in case share one evidence dir on a
  // case-insensitive filesystem, so they are refused on every platform.
  const twin = Object.keys(store.tasks).find((k) => k.toLowerCase() === id.toLowerCase());
  if (twin) throw gateError('TASK_ID_CONFLICT', `task ${id} differs only in case from registered task ${twin}`);
  const doc = contract.assertShellPortable(contract.validate(contract.readContract(contractFile)));
  if (doc.task_id !== id) throw gateError('CONTRACT_INVALID', `field 1 "task_id" is "${doc.task_id}" but the task is "${id}"`);
  const stored = evidence.store(root, contractFile, path.join(evidence.taskDir(root, phaseId, id), 'contract.json'));
  store.tasks[id] = { phase: phaseId, status: 'open', implementer: doc.implementer || null, contract: stored, review: {} };
  save(root, store, 'TASK_STATUS', { task: id, phase: phaseId, from: null, to: 'open', reason: 'task registered' });
  return store.tasks[id];
}

const RECONTRACT_STATUSES = ['open', 'delegated', 'returned', 'reviewed', 'rework'];
const normScope = (p) => String(p).trim().replace(/\\/g, '/').replace(/^\.\//, '');

// A project-relative path is in scope when it equals a contract field 4 entry
// or lies under an entry naming a directory. One definition, shared by the
// dispatch, the review diff and the task gate.
function inScope(rel, scope) {
  return scope.some((entry) => {
    const e = String(entry).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    return e !== '' && (rel === e || rel.startsWith(`${e}/`));
  });
}

// The out-of-scope paths a task's CLI runs touched, kept on the task record
// in phases.json (not only in a run's dispatch.json): [{path, contract}],
// where contract is the sha256 of the contract the run used. Every run adds
// its flagged paths, failed or completed, and a run that flags a path again
// refreshes that entry's contract, so an earlier resolution (an owner
// recontract) cannot hide the new flag; only `task rework` clears the set and
// only an owner recontract resolves the paths its new scope covers.
function taskOutOfScope(task) {
  const list = task && Array.isArray(task.out_of_scope) ? task.out_of_scope : [];
  return list
    .filter((e) => e && typeof e.path === 'string' && e.path !== '')
    .map((e) => ({ path: e.path, contract: typeof e.contract === 'string' ? e.contract : null }));
}

// Records the paths a run touched outside the contract scope (or under
// --mode read-only) on the task record. One history event, TASK_OUT_OF_SCOPE.
function recordOutOfScope(root, id, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const store = load(root);
  const record = store.tasks[id];
  if (!record) throw usageError(`maestro: task "${id}" is not registered`);
  const before = record.out_of_scope;
  const merged = taskOutOfScope(record);
  for (const entry of entries) {
    const rel = String(entry.path);
    const existing = merged.find((e) => e.path === rel);
    // A run that flags a path again refreshes that entry's contract: the flag
    // belongs to the contract in force now, so an earlier resolution (an
    // owner recontract) cannot hide it.
    if (existing) existing.contract = entry.contract || null;
    else merged.push({ path: rel, contract: entry.contract || null });
  }
  record.out_of_scope = merged;
  try {
    save(root, store, 'TASK_OUT_OF_SCOPE', { task: id, phase: record.phase, paths: merged.map((e) => e.path) });
  } catch (err) {
    if (before === undefined) delete record.out_of_scope;
    else record.out_of_scope = before;
    throw err;
  }
  return merged;
}

// Owner command `maestro task recontract`: replaces the registered contract
// of a task that is not accepted (open, delegated with no live run, returned,
// reviewed or rework) when the contract itself is wrong,
// for example a verification command that cannot pass on this shell. Limits,
// so it cannot widen what was delegated or weaken the review:
//   - same task_id and the same implementer metadata;
//   - the new scope is a subset of the old one (no new files to write), except
//     for the paths the delegated runs touched outside it (D-002: exactly
//     those, the task record's `out_of_scope` set);
//   - the new contract is valid and shell-portable (CONTRACT_INVALID).
// The old contract is kept as contract.rev-<n>.json beside the new one; all
// review records are cleared, so diff, verify and the independent review run
// again against the new contract before `task accept`. One history event with
// both sha256 values, the changed fields and the owner's words.
function recontractTask(root, id, contractFile, note) {
  const { state: current } = state.load(root);
  assertWorkOpen(current, 'task recontract');
  return withLock(root, () => {
    const store = load(root);
    const task = getTask(store, id);
    assertWorkOpen(current, 'task recontract', task.phase, (store.phases[task.phase] || {}).status);
    if (!RECONTRACT_STATUSES.includes(task.status)) {
      throw gateError('ILLEGAL_TRANSITION', `task ${id} is ${task.status}; a contract is replaced only for a task ${RECONTRACT_STATUSES.join(', ')}`);
    }
    if (task.status === 'delegated') audit.assertNoLiveRun(root, { taskId: id });
    if (!evidence.intact(root, task.contract)) {
      throw gateError('TAMPER_DETECTED', `${task.contract.path} changed since "maestro task add"`);
    }
    const oldAbs = path.join(root, task.contract.path);
    const old = JSON.parse(fs.readFileSync(oldAbs, 'utf8'));
    const doc = contract.assertShellPortable(contract.validate(contract.readContract(contractFile)));
    if (doc.task_id !== id) throw gateError('CONTRACT_INVALID', `field 1 "task_id" is "${doc.task_id}" but the task is "${id}"`);
    if ((doc.implementer || null) !== (old.implementer || null)) {
      throw gateError('CONTRACT_INVALID', `"implementer" changes from ${JSON.stringify(old.implementer || null)} to ${JSON.stringify(doc.implementer || null)}; recontract keeps the implementer`);
    }
    const oldScope = new Set((old.scope || []).map(normScope));
    const added = (doc.scope || []).map(normScope).filter((p) => !oldScope.has(p));
    // D-002: the only scope widening is covering the paths a delegated run
    // touched outside its scope (the task record's out_of_scope set), exactly
    // those.
    const flagged = new Set(taskOutOfScope(task).map((e) => normScope(e.path)));
    const other = added.filter((p) => !flagged.has(p));
    if (other.length) {
      throw gateError('CONTRACT_INVALID', `field 4 "scope" adds ${other.join(', ')}; recontract never widens the scope (register a new task for new files)`);
    }
    const changed = contract.FIELDS.filter((k) => JSON.stringify(doc[k]) !== JSON.stringify(old[k]));
    if (changed.length === 0) throw gateError('CONTRACT_INVALID', `the new contract is identical to the registered one for task ${id}`);

    const dir = evidence.taskDir(root, task.phase, id);
    const revision = (task.contract_revision || 0) + 1;
    const archived = evidence.store(root, oldAbs, path.join(dir, `contract.rev-${revision}.json`));
    const before = task.contract;
    const record = store.tasks[id]; // getTask returns a copy; write the stored record
    record.contract = evidence.store(root, contractFile, path.join(dir, 'contract.json'));
    record.contract_revision = revision;
    record.review = {};
    task.contract = record.contract;
    save(root, store, 'TASK_STATUS', {
      task: id,
      phase: task.phase,
      from: task.status,
      to: task.status,
      reason: `contract replaced by owner (revision ${revision}): ${note}`,
      changed_fields: changed,
      contract_before: { ...before, archived: archived.path },
      contract_after: task.contract,
      review_cleared: true,
    });
    return { task, revision, changed, archived };
  });
}

// delegated -> returned, the ONLY way a task gains its `returned` record
// (Track S2 N11; `task accept` refuses NOT_DELEGATED without it). Called by
// the CLI route (dispatch, on relay completion) and by returnTask (native).
function markReturned(root, store, id, record, reason) {
  const task = own(store.tasks, id);
  if (!task) throw usageError(`maestro: task "${id}" is not registered`);
  const before = task.returned;
  const previousAttempt = task.attempt;
  task.attempt = (task.attempt || 0) + 1;
  task.returned = { ...record, contract: task.contract.sha256, attempt: task.attempt };
  try {
    setTaskStatus(root, store, id, 'returned', reason);
  } catch (err) {
    if (previousAttempt === undefined) delete task.attempt;
    else task.attempt = previousAttempt;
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

// This round's review records, kept on the task so the next brief cites
// exactly this evidence (never a stale review, P7). `contract` pins it to the
// contract the round reviewed: after `task recontract` the sha256 differs and
// the brief stops citing it (M2, delegate.js).
function reworkEvidence(task) {
  const review = task.review || {};
  const record = { contract: task.contract ? task.contract.sha256 : null };
  if (review.independent) record.review = review.independent.path;
  if (review.verify) {
    record.verify = review.verify.path;
    record.verify_overall = review.verify.overall;
  }
  if (review.diff) record.diff = review.diff.path;
  return record;
}

// reviewed -> rework (or delegated -> rework when no live run exists for the
// task, checked under the project lock); the review records are cleared so a
// new review is needed, and so is the `returned` record (round 3 R7), so the
// task must be delegated again before `task accept`. The evidence of the round
// is written in the SAME save as the status change (A1-09): a crash or
// CONCURRENT_UPDATE leaves the old state or the rework with its evidence,
// never the one without the other (M1). Every field is restored when save()
// refuses.
function reworkTask(root, id, reason) {
  state.load(root);
  const result = withLock(root, () => {
    const store = load(root);
    const task = getTask(store, id);
    if (task.status === 'delegated') audit.assertNoLiveRun(root, { taskId: id });
    const record = own(store.tasks, id);
    const { review, returned, review_request: prevRequest, rework_reason: prevReason,
      rework_evidence: prevEvidence, out_of_scope: prevFlags, baseline_tree: prevBaseline } = record;
    const round = reworkEvidence(task);
    record.review = {};
    delete record.review_request;
    record.rework_reason = reason;
    record.rework_evidence = round;
    delete record.returned;
    delete record.out_of_scope;
    delete record.baseline_tree;
    try {
      setTaskStatus(root, store, id, 'rework', reason);
    } catch (err) {
      record.review = review;
      if (prevRequest !== undefined) record.review_request = prevRequest;
      if (prevReason !== undefined) record.rework_reason = prevReason;
      else delete record.rework_reason;
      if (prevEvidence !== undefined) record.rework_evidence = prevEvidence;
      else delete record.rework_evidence;
      if (returned !== undefined) record.returned = returned;
      if (prevFlags !== undefined) record.out_of_scope = prevFlags;
      else delete record.out_of_scope;
      if (prevBaseline !== undefined) record.baseline_tree = prevBaseline;
      else delete record.baseline_tree;
      throw err;
    }
    return { record, task };
  });
  require('./learning-workflow.js').rebindFailure(root, result.task);
  return result.record;
}

module.exports = {
  recontractTask,
  inScope,
  taskOutOfScope,
  recordOutOfScope,
  retestPhase,
  reopenForRevision,
  revisePhase,
  PHASE_NEXT,
  TASK_NEXT,
  PHASE_ID,
  TASK_ID,
  GROUP_ID,
  allTasksIndependentlyReviewed,
  statusPath,
  load,
  save,
  NO_SAVE,
  mutate,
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
  reworkPhase,
  closePhase,
  addTask,
  markReturned,
  returnTask,
  reworkTask,
};
