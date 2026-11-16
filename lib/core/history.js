'use strict';

// P2 — append-only, hash-chained history (master mission §6.3).
// <root>/.maestro/project/history.jsonl, one JSON object per line:
//   transition: {seq, ts, from, to, actor, reason, prev_sha, sha}
//   event:      {seq, ts, type, data, actor, prev_sha, sha}
// sha = sha256(JSON of the line's other fields, prev_sha included). The first
// line has prev_sha null. state.json.history_head must equal the last sha and
// state.json.state the `to` of the last transition line; verifyChain() checks
// both plus every link and every sha.

const fs = require('node:fs');

const { sha256, appendJsonl, readJsonl, writeJson } = require('./fsx.js');
const paths = require('./paths.js');

const DEFAULT_ACTOR = 'cli';

function gateError(gate, message) {
  const err = new Error(message);
  err.code = 'GATE';
  err.gate = gate;
  return err;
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
  const lastTransition = [...lines].reverse().find((line) => line.to !== undefined);
  if (!lastTransition || stateObj.state !== lastTransition.to) {
    throw tamper(`state "${stateObj.state}" is not the last recorded transition`);
  }
  return lines;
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
// the chain first and moves state.json.history_head to the new line.
function appendEvent(type, data, { root = paths.projectRoot(), actor = DEFAULT_ACTOR } = {}) {
  const state = readStateFile(root);
  if (!state) throw new Error(`no maestro project at ${root} (run "maestro init")`);
  verifyChain(root, state);
  const line = appendLine(root, { type, data, actor });
  writeJson(paths.statePath(root), { ...state, history_head: line.sha });
  return line;
}

module.exports = {
  DEFAULT_ACTOR,
  gateError,
  readStateFile,
  readHistory,
  verifyChain,
  appendTransition,
  appendEvent,
};
