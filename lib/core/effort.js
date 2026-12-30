'use strict';

// PHASE-02 — MAESTRO Effort configuration, precedence, and hash-chained
// verification (ADR-012, ADR-002, ADR-010).
//
// Levels: low | medium (default) | high | max
// Precedence: verified .maestro/project/effort.json > global config.json effort > 'medium'.
// Trust model mirrors delegation.json and guard-pause.json:
//   project/effort.json is honoured only when state.json exists, the JSON is
//   valid with a valid level, and the latest EFFORT_CHANGED event in
//   history.jsonl has data.effort_sha256 matching sha256 of the file's exact
//   bytes on disk. Otherwise the file is ignored, flagged via `ignored`, and
//   resolution falls back to global effort or 'medium'.

const fs = require('node:fs');
const path = require('node:path');

const { configPath, readConfig, sha256, writeAtomic, writeJson } = require('./fsx.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');
const state = require('./state.js');

const LEVELS = ['low', 'medium', 'high', 'max'];
const DEFAULT_EFFORT = 'medium';
const IGNORED_MSG = 'effort.json does not match a chained EFFORT_CHANGED event; ignored';

const effortPath = (root) => path.join(paths.projectDir(root), 'effort.json');

function isValidLevel(level) {
  return typeof level === 'string' && LEVELS.includes(level);
}

function assertValidLevel(level, command = 'effort') {
  if (!isValidLevel(level)) {
    throw history.usageError(
      `maestro: usage: ${command}: invalid effort level "${level}" (expected one of: ${LEVELS.join(', ')})`,
    );
  }
}

function normalizeNote(note) {
  if (typeof note !== 'string') return null;
  const trimmed = note.trim();
  return trimmed === '' ? null : trimmed;
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function readGlobalEffort() {
  const cfg = readConfig();
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  return isValidLevel(cfg.effort) ? cfg.effort : null;
}

function setGlobalEffort(level) {
  assertValidLevel(level, 'effort');
  const existing = readConfig();
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const next = { ...base, effort: level };
  const file = configPath();
  writeJson(file, next);
  return {
    effort: level,
    scope: 'global',
    path: file,
  };
}

function lastEffortEvent(root) {
  try {
    return [...history.readHistory(root)].reverse().find((line) => line.type === 'EFFORT_CHANGED') || null;
  } catch {
    return null;
  }
}

function setProjectEffort(root, level, opts = {}) {
  assertValidLevel(level, 'effort');
  if (!fs.existsSync(paths.maestroDir(root))) throw history.noProjectError(root);
  return withLock(root, () => {
    state.load(root);
    const ts = new Date().toISOString();
    const noteText = normalizeNote(opts.note);
    const setBy = typeof opts.setBy === 'string' && opts.setBy ? opts.setBy : 'owner-terminal';
    const record = {
      effort: level,
      set_by: setBy,
      ts,
      ...(noteText !== null ? { note: noteText } : {}),
    };
    const text = `${JSON.stringify(record, null, 2)}\n`;
    const effortSha = sha256(text);
    const event = history.appendEvent(
      'EFFORT_CHANGED',
      {
        effort: level,
        effort_sha256: effortSha,
        set_by: setBy,
        ts,
        ...(noteText !== null ? { note: noteText } : {}),
        ...(opts.carriedBy ? { carried_by: opts.carriedBy } : {}),
      },
      { root, actor: setBy },
    );
    const file = effortPath(root);
    writeAtomic(file, text);
    return {
      effort: level,
      source: 'project',
      scope: 'project',
      set_by: setBy,
      ts,
      note: noteText,
      effort_sha256: effortSha,
      event,
      ignored: null,
      path: file,
    };
  });
}

// Inspects project/effort.json directly even when state.json is absent so an
// unbacked or tampered file is flagged in `ignored` and falls back to global
// effort or 'medium'.
function status(root) {
  const globalEffort = readGlobalEffort();
  const fallbackEffort = globalEffort || DEFAULT_EFFORT;
  const fallbackSource = globalEffort ? 'global' : 'default';

  const fallback = (ignored) => ({
    effort: fallbackEffort,
    source: fallbackSource,
    global: globalEffort,
    project: null,
    set_by: null,
    ts: null,
    note: null,
    event: null,
    ignored,
  });

  if (!root) return fallback(null);
  const file = effortPath(root);
  if (!fs.existsSync(file)) return fallback(null);

  let rawBytes;
  try {
    rawBytes = fs.readFileSync(file);
  } catch {
    return fallback(IGNORED_MSG);
  }

  const record = parseObject(rawBytes.toString('utf8'));
  if (!record || !isValidLevel(record.effort)) return fallback(IGNORED_MSG);

  if (!fs.existsSync(paths.statePath(root))) return fallback(IGNORED_MSG);

  const event = lastEffortEvent(root);
  const fileSha = sha256(rawBytes);
  const recorded = event && event.data && typeof event.data.effort_sha256 === 'string' ? event.data.effort_sha256 : null;
  if (
    !event ||
    event.type !== 'EFFORT_CHANGED' ||
    !recorded ||
    recorded !== fileSha ||
    (event.data && event.data.effort !== undefined && event.data.effort !== record.effort)
  ) {
    return fallback(IGNORED_MSG);
  }

  const note =
    typeof record.note === 'string'
      ? record.note
      : event.data && typeof event.data.note === 'string'
        ? event.data.note
        : null;

  return {
    effort: record.effort,
    source: 'project',
    global: globalEffort,
    project: record.effort,
    set_by: typeof record.set_by === 'string' ? record.set_by : event.actor || 'owner-terminal',
    ts: typeof record.ts === 'string' ? record.ts : event.ts || null,
    note,
    event,
    ignored: null,
  };
}

function effective(root) {
  return status(root).effort;
}

module.exports = {
  LEVELS,
  DEFAULT_EFFORT,
  effortPath,
  readGlobalEffort,
  setGlobalEffort,
  setProjectEffort,
  status,
  effective,
};
