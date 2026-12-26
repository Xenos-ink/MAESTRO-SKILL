'use strict';

// P3 — external memory and the decision log (master mission §6.4: four
// memory types × three scopes). The key/value scopes of `maestro memory`:
//   global  (User Preferences): <MAESTRO_HOME>/preferences.json — never in a project
//   project (Project memory):   <root>/.maestro/project/memory.json
//   session (Session memory):   <root>/.maestro/session/<session-id>/notes.jsonl
// global and project are flat JSON objects {key: value}; session notes are
// JSONL lines {ts, key, value}, the last line for a key wins. The fourth type,
// Execution Evidence (.maestro/evidence/), is written by the P4 commands.
// Promotion moves a key between scopes and appends a DECISION line to
// .maestro/project/decisions.jsonl: {id, question_id?, decision, rationale, ts}.

const fs = require('node:fs');
const path = require('node:path');

const { writeJson, writeAtomic, appendJsonl, readJsonl } = require('./fsx.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');
const state = require('./state.js');

const SCOPES = ['global', 'project', 'session'];

// The names of the members of Object.prototype: as a key they would reach the
// prototype chain instead of the store, so they are refused (F-018).
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'];

function checkKey(key) {
  if (RESERVED_KEYS.includes(key)) {
    throw state.usageError(`maestro memory: "${key}" is reserved and cannot be a memory key`);
  }
  return key;
}

// No session-start command exists yet, so every session uses this id until
// the phase that writes .maestro/session/current.json assigns real ones.
const SESSION_ID = 'default';

function scopeFile(scope, root) {
  if (scope === 'global') return path.join(paths.globalHome(), 'preferences.json');
  if (scope === 'project') return path.join(paths.projectDir(root), 'memory.json');
  if (scope === 'session') return path.join(paths.maestroDir(root), 'session', SESSION_ID, 'notes.jsonl');
  throw new Error(`unknown memory scope "${scope}" (expected ${SCOPES.join('|')})`);
}

function readObject(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

function set(scope, root, key, value) {
  checkKey(key);
  const file = scopeFile(scope, root);
  if (scope === 'session') {
    appendJsonl(file, { ts: new Date().toISOString(), key, value });
    return;
  }
  const entries = readObject(file);
  entries[key] = value;
  writeJson(file, entries);
}

// The stored value, or undefined when the key is absent.
function get(scope, root, key) {
  checkKey(key);
  const file = scopeFile(scope, root);
  if (scope === 'session') {
    const hit = readJsonl(file).filter((note) => note.key === key).pop();
    return hit ? hit.value : undefined;
  }
  const entries = readObject(file);
  return Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
}

function remove(scope, root, key) {
  const file = scopeFile(scope, root);
  if (scope === 'session') {
    const kept = readJsonl(file).filter((note) => note.key !== key);
    writeAtomic(file, kept.map((note) => `${JSON.stringify(note)}\n`).join(''));
    return;
  }
  const entries = readObject(file);
  delete entries[key];
  writeJson(file, entries);
}

const decisionsPath = (root) => path.join(paths.projectDir(root), 'decisions.jsonl');

function readDecisions(root) {
  return readJsonl(decisionsPath(root));
}

// Appends {id, question_id?, decision, rationale, ts}; ids run D-001, D-002, …
// Minted under the project lock (lib/core/lock.js) so concurrent runs never
// write the same id.
function appendDecision(root, { questionId, decision, rationale }) {
  return withLock(root, () => {
    const id = `D-${String(readDecisions(root).length + 1).padStart(3, '0')}`;
    const line = { id };
    if (questionId) line.question_id = questionId;
    Object.assign(line, { decision, rationale, ts: new Date().toISOString() });
    appendJsonl(decisionsPath(root), line);
    return line;
  });
}

// Moves key from one scope to another and logs the move. Returns the decision.
function promote(root, key, from, to) {
  const value = get(from, root, key);
  if (value === undefined) throw new Error(`memory key "${key}" is not set in scope ${from}`);
  set(to, root, key, value);
  remove(from, root, key);
  return appendDecision(root, {
    decision: `memory promote "${key}": ${from} -> ${to}`,
    rationale: `memory key "${key}" promoted from ${from} scope to ${to} scope`,
  });
}

module.exports = { SCOPES, scopeFile, get, set, promote, decisionsPath, readDecisions, appendDecision };
