'use strict';

// The project's own records, read directly and within bounds.
//
// The monitor never uses the CLI's own loaders (lib/core/state.js,
// lib/core/phases.js, lib/core/setup.js): the first two recover an
// interrupted write and therefore WRITE into the project, and the third
// reads the setup files unbounded and outside the containment gate. The
// monitor is read-only, so it opens the files itself, through safe.js (the
// setup files included), and tolerates a missing, partial or corrupt one.
//
// Every reader returns what it found and pushes a warning into `warnings`
// when a file was there but could not be read whole.
//
// Every read goes through the containment gate of safe.js: a file of the
// project is only opened when it is a regular file that stays inside the
// project after canonical resolution (symlinks and junctions included).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { isRunStale } = require('../core/audit.js');
const safe = require('./safe.js');

const MAX_PHASES = 50;
const MAX_TASKS_PER_PHASE = 50;
const MAX_RUNS = 20;

const maestroDir = (root) => path.join(root, '.maestro');
const projectDir = (root) => path.join(maestroDir(root), 'project');
const sessionDir = (root) => path.join(maestroDir(root), 'session');
const evidenceDir = (root) => path.join(maestroDir(root), 'evidence');
const auditDir = (root) => path.join(maestroDir(root), 'audit');

const statePath = (root) => path.join(projectDir(root), 'state.json');
const phasesPath = (root) => path.join(projectDir(root), 'phases.json');
const planPath = (root) => path.join(projectDir(root), 'PLAN.md');
const goalPath = (root) => path.join(projectDir(root), 'GOAL.md');
const historyPath = (root) => path.join(projectDir(root), 'history.jsonl');
const delegationPath = (root) => path.join(projectDir(root), 'delegation.json');
const effortPath = (root) => path.join(projectDir(root), 'effort.json');
const guardPausePath = (root) => path.join(projectDir(root), 'guard-pause.json');
const sessionPath = (root) => path.join(sessionDir(root), 'current.json');
const activeRunsPath = (root) => path.join(sessionDir(root), 'active-runs.json');
const monitorEventsPath = (root) => path.join(sessionDir(root), 'monitor-events.jsonl');
const changesPath = (root) => path.join(auditDir(root), 'changes.jsonl');

// A directory of MAESTRO's own, with the project records in it.
function isProject(root) {
  return fs.existsSync(statePath(root)) || fs.existsSync(historyPath(root));
}

// .maestro/project/state.json — the mission state and the plan status.
function readState(root, warnings) {
  const read = safe.readProjectJson(root, statePath(root));
  if (read.refused) {
    warnings.push('.maestro/project/state.json is not a file of this project (the mission state is unknown)');
    return null;
  }
  if (read.missing) {
    warnings.push('.maestro/project/state.json is missing (the mission state is unknown)');
    return null;
  }
  if (read.corrupt || !read.value || typeof read.value !== 'object') {
    warnings.push(safe.jsonFileWarning('.maestro/project/state.json', read, 'the mission state'));
    return null;
  }
  return read.value;
}

// .maestro/project/phases.json — {phases, tasks}.
function readPhases(root, warnings) {
  const read = safe.readProjectJson(root, phasesPath(root));
  if (read.refused) {
    warnings.push('.maestro/project/phases.json is not a file of this project (the phases and tasks are unknown)');
    return { phases: {}, tasks: {} };
  }
  if (read.missing) return { phases: {}, tasks: {} };
  if (read.corrupt || !read.value || typeof read.value !== 'object') {
    warnings.push(safe.jsonFileWarning('.maestro/project/phases.json', read, 'the phases and tasks'));
    return { phases: {}, tasks: {} };
  }
  return {
    phases: read.value.phases && typeof read.value.phases === 'object' ? read.value.phases : {},
    tasks: read.value.tasks && typeof read.value.tasks === 'object' ? read.value.tasks : {},
  };
}

// .maestro/session/current.json — the live session (host, mode, start).
// The session id is read but never published: it binds delegation grants.
function readSession(root, warnings) {
  const read = safe.readProjectJson(root, sessionPath(root));
  if (read.refused) {
    warnings.push('.maestro/session/current.json is not a file of this project (the host is unknown)');
    return null;
  }
  if (read.missing) return null;
  if (read.corrupt || !read.value || typeof read.value !== 'object') {
    warnings.push(safe.jsonFileWarning('.maestro/session/current.json', read, 'the host'));
    return null;
  }
  const value = read.value;
  return {
    host: typeof value.host === 'string' && value.host.trim() !== '' ? value.host : null,
    delegation: typeof value.delegation === 'string' ? value.delegation : null,
    startedAt: typeof value.started_at === 'string' ? value.started_at : null,
    closed: value.closed === true,
  };
}

// The effective delegation mode: the live session first, then the owner's
// persistent setting, then the hash-chained event that turned it on.
function readDelegation(root, warnings, session) {
  if (session && session.delegation) return session.delegation;
  const read = safe.readProjectJson(root, delegationPath(root));
  if (!read.missing && !read.corrupt && read.value && typeof read.value.delegation === 'string') {
    return read.value.delegation;
  }
  if (read.corrupt) warnings.push(safe.jsonFileWarning('.maestro/project/delegation.json', read, 'the delegation mode'));
  const { records } = safe.readProjectJsonl(root, historyPath(root), { maxLines: safe.MAX_LIST });
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const line = records[i];
    if (line && line.type === 'DELEGATION_ENABLED') return 'cli';
    if (line && line.type === 'DELEGATION_DISABLED') return 'native';
  }
  return 'native';
}

// .maestro/project/effort.json — read-only check matching lib/core/effort.js
// without loading CLI state or effort loaders (ADR-004, deviation 23).
// Bounded to project files only (never reads MAESTRO_HOME/config.json).
const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'max']);
const EFFORT_DEFAULT = 'medium';
const EFFORT_IGNORED_MSG = 'effort.json does not match a chained EFFORT_CHANGED event; ignored';

function readEffort(root, warnings, historyRecords) {
  const fallback = (ignored) => ({
    effort: EFFORT_DEFAULT,
    source: 'default',
    set_by: null,
    ts: null,
    note: null,
    ignored,
  });
  const file = effortPath(root);
  const gate = safe.projectFile(root, file);
  if (gate.status === safe.FILE_MISSING) return fallback(null);
  if (gate.status !== safe.FILE_OK) {
    warnings.push('.maestro/project/effort.json is not a file of this project (the effort level is unknown)');
    return fallback(null);
  }
  let size = 0;
  try {
    size = fs.statSync(gate.path).size;
  } catch {
    return fallback(EFFORT_IGNORED_MSG);
  }
  if (size > safe.MAX_FILE_BYTES) {
    warnings.push(safe.jsonFileWarning('.maestro/project/effort.json', { corrupt: false, truncated: true }, 'the effort level'));
    return fallback(EFFORT_IGNORED_MSG);
  }
  const text = safe.readText(gate.path, safe.MAX_FILE_BYTES);
  if (text === null) return fallback(EFFORT_IGNORED_MSG);
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    warnings.push(safe.jsonFileWarning('.maestro/project/effort.json', { corrupt: true, truncated: false }, 'the effort level'));
    return fallback(EFFORT_IGNORED_MSG);
  }
  if (!record || typeof record !== 'object' || Array.isArray(record) || !EFFORT_LEVELS.has(record.effort)) {
    return fallback(EFFORT_IGNORED_MSG);
  }
  if (safe.projectFile(root, statePath(root)).status !== safe.FILE_OK) {
    return fallback(EFFORT_IGNORED_MSG);
  }
  const sha = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  const records = Array.isArray(historyRecords)
    ? historyRecords
    : safe.readProjectJsonl(root, historyPath(root), { maxLines: safe.MAX_LIST }).records;
  let event = null;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const line = records[i];
    if (line && line.type === 'EFFORT_CHANGED') {
      event = line;
      break;
    }
  }
  const recorded = event && event.data && typeof event.data.effort_sha256 === 'string' ? event.data.effort_sha256 : null;
  if (
    event &&
    event.type === 'EFFORT_CHANGED' &&
    recorded === sha &&
    (event.data.effort === undefined || event.data.effort === record.effort)
  ) {
    const note =
      typeof record.note === 'string'
        ? record.note
        : event.data && typeof event.data.note === 'string'
          ? event.data.note
          : null;
    return {
      effort: record.effort,
      source: 'project',
      set_by: typeof record.set_by === 'string' ? record.set_by : event.actor || 'owner-terminal',
      ts: typeof record.ts === 'string' ? record.ts : event.ts || null,
      note,
      ignored: null,
    };
  }
  return fallback(EFFORT_IGNORED_MSG);
}

// .maestro/project/guard-pause.json — read-only check matching
// lib/core/guard-pause.js without loading CLI state loaders (deviation 23).
const GUARD_IGNORED_MSG = 'guard-pause.json says paused with no matching GUARD_PAUSED event; ignored';

function readGuardPause(root, warnings, historyRecords) {
  const inactive = { paused: false, set_by: null, ts: null, note: null, ignored: null };
  const file = guardPausePath(root);
  const gate = safe.projectFile(root, file);
  if (gate.status === safe.FILE_MISSING) return inactive;
  if (gate.status !== safe.FILE_OK) {
    warnings.push('.maestro/project/guard-pause.json is not a file of this project (the guard status is unknown)');
    return inactive;
  }
  let size = 0;
  try {
    size = fs.statSync(gate.path).size;
  } catch {
    return inactive;
  }
  if (size > safe.MAX_FILE_BYTES) {
    warnings.push(safe.jsonFileWarning('.maestro/project/guard-pause.json', { corrupt: false, truncated: true }, 'the guard status'));
    return inactive;
  }
  const text = safe.readText(gate.path, safe.MAX_FILE_BYTES);
  if (text === null) return inactive;
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    warnings.push(safe.jsonFileWarning('.maestro/project/guard-pause.json', { corrupt: true, truncated: false }, 'the guard status'));
    return inactive;
  }
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.paused !== true) {
    return inactive;
  }
  const sha = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  const records = Array.isArray(historyRecords)
    ? historyRecords
    : safe.readProjectJsonl(root, historyPath(root), { maxLines: safe.MAX_LIST }).records;
  let event = null;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const line = records[i];
    if (line && (line.type === 'GUARD_PAUSED' || line.type === 'GUARD_RESUMED')) {
      event = line;
      break;
    }
  }
  const recorded = event && event.data && typeof event.data.pause_sha256 === 'string' ? event.data.pause_sha256 : null;
  if (event && event.type === 'GUARD_PAUSED' && recorded === sha) {
    const note =
      typeof record.note === 'string'
        ? record.note
        : event.data && typeof event.data.note === 'string'
          ? event.data.note
          : null;
    return {
      paused: true,
      set_by: typeof record.set_by === 'string' ? record.set_by : event.actor || 'owner-terminal',
      ts: typeof record.ts === 'string' ? record.ts : event.ts || null,
      note,
      ignored: null,
    };
  }
  return { ...inactive, ignored: GUARD_IGNORED_MSG };
}

// .maestro/session/active-runs.json — the CLI runs recorded right now. Each
// entry is annotated with read-only `stale` classification (never writes disk).
// The executor token hash is dropped by the caller, never published.
function readActiveRuns(root, warnings) {
  const read = safe.readProjectJson(root, activeRunsPath(root));
  if (read.refused) {
    warnings.push('.maestro/session/active-runs.json is not a file of this project (no active run is listed)');
    return [];
  }
  if (read.missing) return [];
  if (read.corrupt || !Array.isArray(read.value)) {
    warnings.push(safe.jsonFileWarning('.maestro/session/active-runs.json', read, 'no active run is listed'));
    return [];
  }
  const now = Date.now();
  return read.value
    .filter((run) => run && typeof run === 'object')
    .map((run) => ({ ...run, stale: isRunStale(run, now) }));
}

// .maestro/audit/changes.jsonl — the recorded edits, one line per call.
function readChanges(root, warnings) {
  const { records, torn, missing, truncated, refused } = safe.readProjectJsonl(root, changesPath(root), {
    maxLines: safe.MAX_LIST,
  });
  if (refused) {
    warnings.push('.maestro/audit/changes.jsonl is not a file of this project (no recorded edit is shown)');
    return [];
  }
  if (truncated) warnings.push('.maestro/audit/changes.jsonl is longer than the read bound (only its tail is shown)');
  if (torn > 0) warnings.push(`.maestro/audit/changes.jsonl has ${torn} unreadable line(s) (the rest is shown)`);
  if (missing) return [];
  return records;
}

// .maestro/project/history.jsonl — the hash-chained transitions.
function readHistory(root, warnings) {
  const { records, torn, missing, truncated, refused } = safe.readProjectJsonl(root, historyPath(root), {
    maxLines: safe.MAX_LIST,
  });
  if (refused) {
    warnings.push('.maestro/project/history.jsonl is not a file of this project (the transitions are unknown)');
    return [];
  }
  if (truncated) warnings.push('.maestro/project/history.jsonl is longer than the read bound (only its tail is shown)');
  if (torn > 0) warnings.push(`.maestro/project/history.jsonl has ${torn} unreadable line(s) (the rest is shown)`);
  if (missing) return [];
  return records;
}

// The run directories of the project: the run directories under
// .maestro/evidence/<phase>/<task>/ (the current `run`, the `run-<id>-previous`
// and `run-<id>-preflight` ones). The newest come first, so the bound keeps
// the runs that matter.
//
// Only the names MAESTRO itself writes are followed, and every directory is
// inside the project: a name with a separator in it is not a directory of a
// task, and a link out of the project is not opened.
const RUN_DIR_RE = /^run(-[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

function findRunDirs(root) {
  const base = evidenceDir(root);
  const out = [];
  let phases;
  try {
    phases = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const phase of phases.slice(0, MAX_PHASES)) {
    if (!phase.isDirectory() || !safe.validId(phase.name)) continue;
    const phaseDir = path.join(base, phase.name);
    let tasks;
    try {
      tasks = fs.readdirSync(phaseDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const task of tasks.slice(0, MAX_TASKS_PER_PHASE)) {
      if (!task.isDirectory() || !safe.validId(task.name)) continue;
      const taskDir = path.join(phaseDir, task.name);
      let runs;
      try {
        runs = fs.readdirSync(taskDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const run of runs) {
        if (!run.isDirectory() || !RUN_DIR_RE.test(run.name)) continue;
        const runDir = path.join(taskDir, run.name);
        let stat;
        try {
          stat = fs.statSync(runDir);
        } catch {
          continue;
        }
        if (!stat.isDirectory()) continue;
        out.push({
          phase: phase.name,
          task: task.name,
          dir: runDir,
          rel: path.relative(root, runDir).split(path.sep).join('/'),
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, MAX_RUNS);
}

// The project-relative path of the run directory a live run writes into
// (.maestro/evidence/<phase>/<task>/run), or null when the phase or the task
// is not a valid identifier.
function currentRunRel(phase, task) {
  if (!safe.validId(phase) || !safe.validId(task)) return null;
  return `.maestro/evidence/${phase}/${task}/run`;
}

module.exports = {
  maestroDir,
  projectDir,
  sessionDir,
  evidenceDir,
  auditDir,
  statePath,
  phasesPath,
  planPath,
  goalPath,
  historyPath,
  delegationPath,
  effortPath,
  guardPausePath,
  sessionPath,
  activeRunsPath,
  monitorEventsPath,
  changesPath,
  isProject,
  readState,
  readPhases,
  readSession,
  readDelegation,
  readEffort,
  readGuardPause,
  readActiveRuns,
  readChanges,
  readHistory,
  findRunDirs,
  currentRunRel,
};
