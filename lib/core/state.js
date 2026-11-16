'use strict';

// P2 — mission lifecycle state machine (master mission §6.3). The whole
// transition table is data here; gates are predicates registered per edge.
// An unregistered gate passes. P2 registers only initialized→goal_defined;
// later phases register theirs from lib/core/gates-*.js (see loadGates).

const fs = require('node:fs');
const path = require('node:path');

const { writeJson } = require('./fsx.js');
const history = require('./history.js');
const paths = require('./paths.js');

const { gateError } = history;

const INITIAL = 'initialized';
const SUSPENDED = 'suspended';
const TERMINAL = ['archived'];

// from → [{to, gate}], `gate` naming the §6.3 predicate for that edge.
// Every non-terminal state may also go to suspended (reason recorded); from
// suspended the only exit is the recorded previous_state.
const TRANSITIONS = {
  initialized: [{ to: 'goal_defined', gate: 'GOAL.md exists and is non-empty' }],
  goal_defined: [{ to: 'analyzing', gate: null }],
  analyzing: [{ to: 'planning', gate: null }],
  planning: [{ to: 'questions_open', gate: 'PLAN.md exists, QUESTIONS.md passes questions check' }],
  questions_open: [
    { to: 'discussing', gate: null },
    { to: 'planning', gate: null },
  ],
  discussing: [
    { to: 'questions_open', gate: null },
    { to: 'plan_approved', gate: 'plan approval: 0 open questions, plan approved by owner' },
  ],
  plan_approved: [
    { to: 'plan_frozen', gate: 'freeze records sha256 of PLAN.md and every PHASE-NN.md' },
    { to: 'planning', gate: null },
  ],
  plan_frozen: [{ to: 'executing', gate: 'at least one phase with acceptance tests' }],
  executing: [{ to: 'final_audit', gate: 'phase evidence: every phase is accepted' }],
  final_audit: [
    { to: 'reporting', gate: 'independent audit recorded, 0 open critical findings' },
    { to: 'executing', gate: null },
  ],
  reporting: [{ to: 'archived', gate: 'FINAL-REPORT.md exists' }],
  archived: [],
};

const STATES = [...Object.keys(TRANSITIONS), SUSPENDED];

const gates = new Map();

function registerGate(from, to, predicate) {
  gates.set(`${from}->${to}`, predicate);
}

let gatesLoaded = false;

// Requires every lib/core/gates-*.js once; each registers its own gates.
function loadGates() {
  if (gatesLoaded) return;
  gatesLoaded = true;
  for (const name of fs.readdirSync(__dirname).sort()) {
    if (/^gates-.*\.js$/.test(name)) require(path.join(__dirname, name));
  }
}

registerGate('initialized', 'goal_defined', ({ root }) => {
  const goal = paths.goalPath(root);
  const ok = fs.existsSync(goal) && fs.readFileSync(goal, 'utf8').trim() !== '';
  return ok || '.maestro/project/GOAL.md is missing or empty';
});

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

// Allowed next states for a state object.
function allowedNext(stateObj) {
  if (stateObj.state === SUSPENDED) return [stateObj.previous_state];
  if (TERMINAL.includes(stateObj.state)) return [];
  return [...(TRANSITIONS[stateObj.state] || []).map((edge) => edge.to), SUSPENDED];
}

function writeState(root, stateObj) {
  writeJson(paths.statePath(root), stateObj);
}

// Reads state.json and verifies the history chain against it (TAMPER_DETECTED
// on any mismatch). Returns {state, lines}.
function load(root) {
  const stateObj = history.readStateFile(root);
  if (!stateObj) throw usageError(`maestro: no project initialized at ${root} (run "maestro init")`);
  const lines = history.verifyChain(root, stateObj);
  return { state: stateObj, lines };
}

// Creates state.json and the genesis history line. Returns the state object.
function init(root, actor) {
  const line = history.appendTransition(root, { from: null, to: INITIAL, actor, reason: 'maestro init' });
  const stateObj = { state: INITIAL, plan: 'draft', history_head: line.sha };
  writeState(root, stateObj);
  return stateObj;
}

function transition(root, to, reason, actor) {
  const { state: current } = load(root);
  const from = current.state;
  if (!allowedNext(current).includes(to)) {
    throw gateError('ILLEGAL_TRANSITION', `${from} -> ${to} is not an allowed transition`);
  }
  loadGates();
  const predicate = gates.get(`${from}->${to}`);
  if (predicate) {
    const verdict = predicate({ root, from, to, state: current });
    if (verdict !== true) {
      const why = typeof verdict === 'string' ? verdict : 'gate refused';
      throw gateError('ILLEGAL_TRANSITION', `${from} -> ${to} refused by gate: ${why}`);
    }
  }
  const line = history.appendTransition(root, { from, to, actor, reason });
  const next = { state: to, plan: current.plan };
  if (to === SUSPENDED) next.previous_state = from;
  next.history_head = line.sha;
  writeState(root, next);
  return next;
}

module.exports = {
  INITIAL,
  SUSPENDED,
  TERMINAL,
  TRANSITIONS,
  STATES,
  registerGate,
  loadGates,
  allowedNext,
  load,
  init,
  transition,
  gateError,
  usageError,
};
