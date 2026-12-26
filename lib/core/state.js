'use strict';

// P2 — mission lifecycle state machine (master mission §6.3). The whole
// transition table is data here; gates are predicates registered per edge.
// An unregistered gate passes. P2 registers only initialized→goal_defined;
// later phases register theirs from lib/core/gates-*.js (see loadGates).

const fs = require('node:fs');
const path = require('node:path');

const { sha256, writeJson } = require('./fsx.js');
const goal = require('./goal.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');

const { gateError, noProjectError, usageError } = history;

const INITIAL = 'initialized';
const SUSPENDED = 'suspended';
const TERMINAL = ['archived'];

// The §6.3 mission-state table, from → [to, ...]. Every non-terminal state
// may also go to suspended (reason recorded); from suspended the only exit is
// the recorded previous_state. Gated edges (predicates registered via
// registerGate): initialized→goal_defined GOAL.md passes `maestro goal check`
// (here);
// planning→questions_open, discussing→plan_approved, plan_approved→plan_frozen,
// plan_frozen→executing (gates-plan.js); executing→final_audit,
// final_audit→reporting, reporting→archived (later phases).
const TRANSITIONS = {
  initialized: ['goal_defined'],
  goal_defined: ['analyzing'],
  analyzing: ['planning'],
  planning: ['questions_open'],
  questions_open: ['discussing', 'planning'],
  discussing: ['questions_open', 'plan_approved'],
  plan_approved: ['plan_frozen', 'planning'],
  plan_frozen: ['executing', 'planning'],
  executing: ['final_audit', 'planning'],
  final_audit: ['reporting', 'executing'],
  reporting: ['archived'],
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
  const file = paths.goalPath(root);
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').trim() === '') {
    return '.maestro/project/GOAL.md is missing or empty';
  }
  // D-001: the goal must pass `maestro goal check` (sections, criteria,
  // trace) before the mission may be defined.
  try {
    goal.check(root, file);
  } catch (err) {
    if (err.code !== 'GATE') throw err;
    return `${err.gate}: ${err.message}`;
  }
  return true;
});

// Allowed next states for a state object.
function allowedNext(stateObj) {
  if (stateObj.state === SUSPENDED) return [stateObj.previous_state];
  if (TERMINAL.includes(stateObj.state)) return [];
  return [...(TRANSITIONS[stateObj.state] || []), SUSPENDED];
}

function writeState(root, stateObj) {
  writeJson(paths.statePath(root), stateObj);
}

// ADR-002 — the core is the one writer of session/current.json and
// project/delegation.json; command modules call these instead of writing the
// two files themselves.

// Writes the live session record.
function writeSessionRecord(root, record) {
  return writeJson(paths.sessionRecordPath(root), record);
}

// Writes the owner's persistent CLI-delegation setting. Under the one project
// lock, the hash-chained event that authorizes the setting is appended first;
// a command that cannot record its event (LOCK_TIMEOUT, a broken chain) writes
// no setting. `carriedBy` marks an event minted by a mission shelve/resume.
function writeDelegationSetting(root, setting, carriedBy) {
  return withLock(root, () => {
    if (fs.existsSync(paths.statePath(root))) {
      history.appendEvent(
        setting.delegation === 'cli' ? 'DELEGATION_ENABLED' : 'DELEGATION_DISABLED',
        {
          delegation: setting.delegation,
          set_by: setting.set_by,
          ts: setting.ts,
          // The digest of the bytes writeJson writes for `setting`.
          setting_sha256: sha256(`${JSON.stringify(setting, null, 2)}\n`),
          ...(carriedBy ? { carried_by: carriedBy } : {}),
        },
        { root, actor: setting.set_by },
      );
    }
    writeJson(paths.delegationSettingPath(root), setting);
  });
}

// Reads state.json and verifies its integrity — the history chain and
// phases.json (history.verifyIntegrity; TAMPER_DETECTED on any mismatch).
// Returns {state, lines}. A write a crashed command left half done is
// rolled back or forward first (history.recover, A1-09).
function load(root) {
  history.recover(root);
  const stateObj = history.readStateFile(root);
  if (!stateObj) throw noProjectError(root);
  const lines = history.verifyIntegrity(root, stateObj);
  return { state: stateObj, lines };
}

// Creates state.json (plus the `extra` fields) and the genesis history line.
// Returns the state object.
function init(root, actor, extra = {}) {
  const line = history.appendTransition(root, { from: null, to: INITIAL, actor, reason: 'maestro init' });
  const stateObj = { state: INITIAL, plan: 'draft', ...extra, history_head: line.sha, history_seq: line.seq };
  writeState(root, stateObj);
  return stateObj;
}

// Throws ILLEGAL_TRANSITION unless `to` is allowed from the current state and
// its gate passes; changes nothing. Returns the current state object.
function checkTransition(root, to) {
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
  return current;
}

// Under the project lock (lib/core/lock.js): check, append and write are one
// step for concurrent maestro processes. `patch` fields (e.g. plan) go into
// the same state.json write (A1-09: one commit per command); a field set to
// undefined is not written.
function transition(root, to, reason, actor, patch = {}) {
  return withLock(root, () => {
    const current = checkTransition(root, to);
    const from = current.state;
    const line = history.appendTransition(root, { from, to, actor, reason });
    // Keep every other field (e.g. the plan freeze hashes); previous_state
    // exists only while suspended.
    const next = { ...current, ...patch, state: to, history_head: line.sha, history_seq: line.seq };
    if (to === SUSPENDED) next.previous_state = from;
    else delete next.previous_state;
    writeState(root, next);
    return next;
  });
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
  checkTransition,
  transition,
  writeSessionRecord,
  writeDelegationSetting,
  gateError,
  usageError,
};
