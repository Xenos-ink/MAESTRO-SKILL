'use strict';

// P2 — append-only, hash-chained history (master mission §6.3).
// <root>/.maestro/project/history.jsonl, one JSON object per line:
//   transition: {seq, ts, from, to, actor, reason, prev_sha, sha}
//   event:      {seq, ts, type, data, actor, prev_sha, sha}
// sha = sha256(JSON of the line's other fields, prev_sha included). The first
// line has prev_sha null. state.json.history_head must equal the last sha,
// state.json.history_seq the last seq (= the line count; Track S2 N14: a
// truncated tail with a copied-back sha is caught) and state.json.state the
// `to` of the last transition line; verifyChain() checks all three plus every
// link and every sha.
// Track S D1 — verifyIntegrity() is the ONE check every command runs first
// (state.load, appendEvent): verifyChain plus .maestro/project/phases.json,
// whose sha256 every CLI write records in state.json.phases_sha256 and in the
// data.phases_sha256 of its own history event (lib/core/phases.js save()).
// Limit (references/integrity-limits.md): code that recomputes every hash can
// forge the chain — there is no secret on a local disk.

const fs = require('node:fs');
const path = require('node:path');

const { sha256, appendJsonl, readJsonl, retryBusy, writeAtomic, writeJson } = require('./fsx.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');

const DEFAULT_ACTOR = 'cli';

function gateError(gate, message) {
  const err = new Error(message);
  err.code = 'GATE';
  err.gate = gate;
  return err;
}

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function runtimeError(message) {
  const err = new Error(message);
  err.code = 'RUNTIME';
  return err;
}

// ADR-003 — "no project initialized" is one refusal class wherever it is raised.
function noProjectError(root) {
  return usageError(`maestro: no project initialized at ${root} (run "maestro init")`);
}

function tamper(message) {
  return gateError('TAMPER_DETECTED', `${message}; state.json and history.jsonl disagree`);
}

function lineSha(fields) {
  return sha256(JSON.stringify(fields));
}

// Parsed state.json, or null when it does not exist. Unparseable → tamper.
function readStateFile(root) {
  const file = paths.statePath(root);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw tamper('state.json is not valid JSON');
  }
}

function readHistory(root) {
  try {
    return readJsonl(paths.historyPath(root));
  } catch {
    throw tamper('history.jsonl has a line that is not valid JSON');
  }
}

// Throws TAMPER_DETECTED unless the chain is intact and matches stateObj.
// Returns the history lines.
function verifyChain(root, stateObj) {
  const lines = readHistory(root);
  if (lines.length === 0) throw tamper('history.jsonl is empty or missing');
  let prev = null;
  lines.forEach((line, i) => {
    const { sha, ...fields } = line;
    if (line.seq !== i + 1) throw tamper(`history line ${i + 1} has seq ${line.seq}`);
    if (line.prev_sha !== prev) throw tamper(`history chain broken at line ${i + 1}`);
    if (sha !== lineSha(fields)) throw tamper(`history line ${i + 1} sha does not match its content`);
    prev = sha;
  });
  if (stateObj.history_head !== prev) throw tamper('history_head does not match the last history sha');
  if (stateObj.history_seq !== lines.length) {
    throw tamper(`history_seq ${JSON.stringify(stateObj.history_seq)} does not match the last history seq ${lines.length} (lines removed?)`);
  }
  const lastTransition = [...lines].reverse().find((line) => line.to !== undefined);
  if (!lastTransition || stateObj.state !== lastTransition.to) {
    throw tamper(`state "${stateObj.state}" is not the last recorded transition`);
  }
  // A1-03: the resume target of a suspension is the `from` of the chained
  // transition into suspended, not whatever state.json says.
  if (stateObj.state === 'suspended' && stateObj.previous_state !== lastTransition.from) {
    throw tamper(`previous_state ${JSON.stringify(stateObj.previous_state)} is not the recorded state before suspended (${lastTransition.from})`);
  }
  return lines;
}

const phasesPath = (root) => path.join(paths.projectDir(root), 'phases.json');

// verifyChain plus phases.json: its bytes must hash to state.json.phases_sha256
// (both absent before the first phase write), and that value must be the one
// the last phases.json write recorded in the chain. Returns the history lines.
function verifyIntegrity(root, stateObj) {
  const lines = verifyChain(root, stateObj);
  const file = phasesPath(root);
  const actual = fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
  const recorded = stateObj.phases_sha256 || null;
  const lastWrite = [...lines].reverse().find((l) => l.data && typeof l.data.phases_sha256 === 'string');
  const chained = lastWrite ? lastWrite.data.phases_sha256 : null;
  if (actual !== recorded || recorded !== chained) {
    throw gateError(
      'TAMPER_DETECTED',
      '.maestro/project/phases.json does not match the sha256 recorded by its last CLI write (state.json phases_sha256 and history.jsonl)',
    );
  }
  return lines;
}

const phasesNextPath = (root) => `${phasesPath(root)}.next`;

// What an interrupted CLI write left, or null: 'rollback' when history.jsonl
// holds exactly one valid line past state.json's history_seq that chains onto
// its history_head (the state.json commit never happened); 'rollforward'
// when the committed state.json and its chain record a phases_sha256 that
// phases.json lacks but the staged phases.json.next has (phases.save died
// before its rename).
function interrupted(root) {
  try {
    const stateObj = readStateFile(root);
    if (!stateObj) return null;
    const lines = readHistory(root);
    const last = lines[lines.length - 1];
    if (lines.length === stateObj.history_seq + 1 && last.prev_sha === stateObj.history_head) {
      const { sha, ...fields } = last;
      return sha === lineSha(fields) ? 'rollback' : null;
    }
    // Roll forward only onto a committed head whose chained phases_sha256
    // (the last phases write in history) is the recorded one (N2).
    const recorded = stateObj.phases_sha256;
    const next = phasesNextPath(root);
    if (!recorded || !fs.existsSync(next) || last.sha !== stateObj.history_head || lines.length !== stateObj.history_seq) return null;
    const lastWrite = [...lines].reverse().find((l) => l.data && typeof l.data.phases_sha256 === 'string');
    if (!lastWrite || lastWrite.data.phases_sha256 !== recorded || sha256(fs.readFileSync(next)) !== recorded) return null;
    const file = phasesPath(root);
    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== recorded) return 'rollforward';
  } catch {
    // unreadable: verifyIntegrity reports it
  }
  return null;
}

// A1-09 — the state.json rename is the commit point of every CLI write
// (transition, appendEvent, phases.save). Run before verifyIntegrity: under
// the project lock, a write a dead process left half done is rolled back
// (its uncommitted history line removed) or forward (phases.json.next
// renamed into place), and a RECOVERED event records which. A live writer
// holds the lock, so a reader waits for it instead of judging its writes.
function recover(root) {
  if (!interrupted(root)) return;
  withLock(root, () => {
    const kind = interrupted(root);
    if (kind === 'rollback') {
      const file = paths.historyPath(root);
      const rows = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '');
      const dropped = JSON.parse(rows.pop());
      writeAtomic(file, rows.map((l) => `${l}\n`).join(''));
      appendEvent('RECOVERED', { action: 'rolled_back', seq: dropped.seq, sha: dropped.sha, line: dropped.type || `-> ${dropped.to}` }, { root });
    } else if (kind === 'rollforward') {
      retryBusy(() => fs.renameSync(phasesNextPath(root), phasesPath(root)));
      appendEvent('RECOVERED', { action: 'rolled_forward', file: 'phases.json' }, { root });
    }
  });
}

function appendLine(root, fields) {
  const lines = readHistory(root);
  const last = lines[lines.length - 1];
  const base = { seq: lines.length + 1, ts: new Date().toISOString(), ...fields };
  base.prev_sha = last ? last.sha : null;
  const line = { ...base, sha: lineSha(base) };
  appendJsonl(paths.historyPath(root), line);
  return line;
}

// Appends one transition line; the caller verified the chain and writes
// state.json with the returned sha as history_head.
function appendTransition(root, { from, to, actor = DEFAULT_ACTOR, reason }) {
  return appendLine(root, { from, to, actor, reason });
}

// Non-transition event (e.g. HOOK_ARCHIVE_FAILED) in the same chain. Verifies
// integrity first and moves state.json.history_head to the new line; `patch`
// fields are written into state.json in the same write. Runs under the
// project lock (lib/core/lock.js) so concurrent appends do not race.
function appendEvent(type, data, { root = paths.projectRoot(), actor = DEFAULT_ACTOR, patch = {} } = {}) {
  return withLock(root, () => {
    recover(root);
    const state = readStateFile(root);
    if (!state) throw noProjectError(root);
    verifyIntegrity(root, state);
    const line = appendLine(root, { type, data, actor });
    writeJson(paths.statePath(root), { ...state, ...patch, history_head: line.sha, history_seq: line.seq });
    return line;
  });
}

module.exports = {
  DEFAULT_ACTOR,
  gateError,
  usageError,
  runtimeError,
  noProjectError,
  readStateFile,
  readHistory,
  verifyChain,
  phasesPath,
  phasesNextPath,
  verifyIntegrity,
  recover,
  appendTransition,
  appendEvent,
};
