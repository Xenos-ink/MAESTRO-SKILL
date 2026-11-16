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
//   evidence: {verify_log, report}}}, tasks: {<id>: {phase, status,
//   implementer, contract, review: {diff, verify, independent}}}}
// Each stored artifact is {path (project-relative), sha256}.

const fs = require('node:fs');
const path = require('node:path');

const contract = require('./contract.js');
const evidence = require('./evidence.js');
const { sha256, writeJson } = require('./fsx.js');
const { phasesDir } = require('./gates-plan.js');
const history = require('./history.js');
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
  reviewed: ['accepted', 'rework'],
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

const statusPath = (root) => path.join(paths.projectDir(root), 'phases.json');
const phaseFile = (root, id) => path.join(phasesDir(root), `PHASE-${id}.md`);

function usageError(message) {
  return state.usageError(message);
}

function load(root) {
  const file = statusPath(root);
  if (!fs.existsSync(file)) return { phases: {}, tasks: {} };
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw gateError('TAMPER_DETECTED', '.maestro/project/phases.json is not valid JSON');
  }
}

function save(root, store) {
  writeJson(statusPath(root), store);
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
  history.appendEvent('PHASE_STATUS', { phase: id, from, to, reason }, { root });
  phase.status = to;
  save(root, store);
}

function setTaskStatus(root, store, id, to, reason) {
  const task = store.tasks[id];
  const from = task.status;
  if (!TASK_NEXT[from].includes(to)) throw gateError('ILLEGAL_TRANSITION', `task ${id}: ${from} -> ${to} is not an allowed transition`);
  history.appendEvent('TASK_STATUS', { task: id, phase: task.phase, from, to, reason }, { root });
  task.status = to;
  save(root, store);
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
  if (store.phases[id] || fs.existsSync(phaseFile(root, id))) throw gateError('PHASE_EXISTS', `phase ${id} is already registered`);
  const bytes = fs.readFileSync(file);
  parsePhase(bytes.toString('utf8'));
  const dest = phaseFile(root, id);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
  history.appendEvent('PHASE_STATUS', { phase: id, from: null, to: 'pending', reason: 'phase registered' }, { root });
  store.phases[id] = { status: 'pending', file: evidence.rel(root, dest), tests: {}, evidence: {} };
  save(root, store);
  return store.phases[id];
}

// pending -> tests_defined -> in_progress (or rework -> in_progress). Every
// acceptance-test path must exist on disk (TESTS_MISSING); hashes recorded.
function startPhase(root, id) {
  const { state: current } = state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (current.state !== 'executing') {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} can start only while the mission state is executing (now ${current.state})`);
  }
  if (!['pending', 'rework'].includes(phase.status)) {
    throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; only a pending or rework phase can start`);
  }
  const { acceptanceTests } = parsePhase(fs.readFileSync(path.join(root, phase.file), 'utf8'));
  if (acceptanceTests.length === 0) throw gateError('TESTS_MISSING', `phase ${id} declares no acceptance tests`);
  const missing = acceptanceTests.filter((p) => !fs.existsSync(path.resolve(root, p)));
  if (missing.length) throw gateError('TESTS_MISSING', `phase ${id} acceptance test(s) not on disk: ${missing.join(', ')}`);
  const tests = {};
  for (const p of acceptanceTests) tests[p] = sha256(fs.readFileSync(path.resolve(root, p)));
  phase.tests = tests;
  if (phase.status === 'pending') setPhaseStatus(root, store, id, 'tests_defined', 'acceptance tests on disk, hashes recorded');
  setPhaseStatus(root, store, id, 'in_progress', 'phase started');
  return phase;
}

// in_progress -> evidence_collected; the verify log must end with `exit 0`.
function recordPhaseEvidence(root, id, verifyLog, report) {
  state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (phase.status !== 'in_progress') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is ${phase.status}; evidence is recorded for an in_progress phase`);
  if (!evidence.verifyLogPassed(fs.readFileSync(verifyLog, 'utf8'))) {
    throw gateError('VERIFY_FAILED', `${verifyLog} does not end with the line "exit 0"`);
  }
  if (fs.readFileSync(report, 'utf8').trim() === '') throw gateError('EVIDENCE_MISSING', `phase report ${report} is empty`);
  const dir = evidence.phaseDir(root, id);
  phase.evidence = {
    verify_log: evidence.store(root, verifyLog, path.join(dir, 'verify.log')),
    report: evidence.store(root, report, path.join(dir, 'PHASE-REPORT.md')),
  };
  setPhaseStatus(root, store, id, 'evidence_collected', 'phase evidence recorded');
  return phase;
}

// evidence_collected -> under_review -> accepted. Requires every task of the
// phase accepted AND an intact evidence record whose verify log ends with
// `exit 0` (EVIDENCE_MISSING otherwise).
function closePhase(root, id) {
  state.load(root);
  const store = load(root);
  const phase = getPhase(store, id);
  if (phase.status === 'accepted') throw gateError('ILLEGAL_TRANSITION', `phase ${id} is already accepted`);
  const open = Object.entries(store.tasks)
    .filter(([, t]) => t.phase === id && t.status !== 'accepted')
    .map(([tid, t]) => `${tid} (${t.status})`);
  if (open.length) throw gateError('EVIDENCE_MISSING', `phase ${id} has task(s) not accepted: ${open.join(', ')}`);
  const ev = phase.evidence || {};
  const logOk = evidence.intact(root, ev.verify_log) && evidence.verifyLogPassed(fs.readFileSync(path.join(root, ev.verify_log.path), 'utf8'));
  if (!logOk || !evidence.intact(root, ev.report)) {
    throw gateError(
      'EVIDENCE_MISSING',
      `phase ${id} has no intact evidence record (verify log ending "exit 0" plus PHASE-REPORT); run "maestro phase evidence ${id} --verify-log <f> --report <f>"`,
    );
  }
  setPhaseStatus(root, store, id, 'under_review', 'phase closing: evidence and tasks checked');
  setPhaseStatus(root, store, id, 'accepted', 'phase accepted');
  return phase;
}

// --- task commands ------------------------------------------------------------

// Registers task id of phase from a valid contract (stored as contract.json).
function addTask(root, phaseId, id, contractFile) {
  if (!TASK_ID.test(id)) throw usageError(`maestro task add: task id "${id}" must be letters, digits, _ or -`);
  state.load(root);
  const store = load(root);
  const phase = getPhase(store, phaseId);
  if (phase.status === 'accepted') throw gateError('ILLEGAL_TRANSITION', `phase ${phaseId} is already accepted`);
  if (store.tasks[id]) throw gateError('TASK_EXISTS', `task ${id} is already registered (phase ${store.tasks[id].phase})`);
  const doc = contract.validate(contract.readContract(contractFile));
  if (doc.task_id !== id) throw gateError('CONTRACT_INVALID', `field 1 "task_id" is "${doc.task_id}" but the task is "${id}"`);
  const stored = evidence.store(root, contractFile, path.join(evidence.taskDir(root, phaseId, id), 'contract.json'));
  history.appendEvent('TASK_STATUS', { task: id, phase: phaseId, from: null, to: 'open', reason: 'task registered' }, { root });
  store.tasks[id] = { phase: phaseId, status: 'open', implementer: doc.implementer || null, contract: stored, review: {} };
  save(root, store);
  return store.tasks[id];
}

// reviewed -> rework; the review records are cleared so a new review is needed.
function reworkTask(root, id, reason) {
  state.load(root);
  const store = load(root);
  getTask(store, id);
  setTaskStatus(root, store, id, 'rework', reason);
  store.tasks[id].review = {};
  save(root, store);
  return store.tasks[id];
}

module.exports = {
  PHASE_NEXT,
  TASK_NEXT,
  statusPath,
  load,
  save,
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
  reworkTask,
};
