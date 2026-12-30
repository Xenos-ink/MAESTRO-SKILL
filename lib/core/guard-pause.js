'use strict';

// PHASE-04 — owner-terminal guard pause and resume (ADR-010, D-001).
//
// Paths:
//   .maestro/project/guard-pause.json         (CLI_ONLY_FILE)
//   .maestro/audit/guard-pause-snapshot.json  (pre-pause working-tree snapshot)
//
// Trust model mirrors delegation.json:
//   paused is TRUE only when guard-pause.json exists with paused === true AND
//   the latest GUARD_PAUSED / GUARD_RESUMED event in history.jsonl is
//   GUARD_PAUSED whose data.pause_sha256 matches sha256 of the file's exact
//   bytes on disk. A forged or tampered file without a matching chained event
//   is ignored and reported via `ignored` while `paused` stays false.

const fs = require('node:fs');
const path = require('node:path');

const audit = require('./audit.js');
const { sha256, writeAtomic } = require('./fsx.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');
const state = require('./state.js');

const PAUSE_SNAPSHOT_SCHEMA = 'maestro-guard-pause-snapshot.v1';
const IGNORED_MSG = 'guard-pause.json says paused with no matching GUARD_PAUSED event; ignored';

const guardPausePath = (root) => path.join(paths.projectDir(root), 'guard-pause.json');
const pauseSnapshotPath = (root) => path.join(paths.maestroDir(root), 'audit', 'guard-pause-snapshot.json');

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function readRecord(root) {
  try {
    return parseObject(fs.readFileSync(guardPausePath(root), 'utf8'));
  } catch {
    return null;
  }
}

function fileSha(file) {
  try {
    return sha256(fs.readFileSync(file));
  } catch {
    return null;
  }
}

function lastPauseEvent(root) {
  try {
    return (
      [...history.readHistory(root)]
        .reverse()
        .find((line) => line.type === 'GUARD_PAUSED' || line.type === 'GUARD_RESUMED') || null
    );
  } catch {
    return null;
  }
}

// {paused, set_by, ts, note, event, ignored}.
function status(root) {
  const record = readRecord(root);
  if (!record || record.paused !== true) {
    return { paused: false, set_by: null, ts: null, note: null, event: null, ignored: null };
  }
  const event = lastPauseEvent(root);
  const sha = fileSha(guardPausePath(root));
  const recorded = event && event.data && typeof event.data.pause_sha256 === 'string' ? event.data.pause_sha256 : null;
  if (event && event.type === 'GUARD_PAUSED' && sha && recorded === sha) {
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
      event,
      ignored: null,
    };
  }
  return { paused: false, set_by: null, ts: null, note: null, event: null, ignored: IGNORED_MSG };
}

function isPaused(root) {
  return status(root).paused;
}

function assertNotPaused(root, why) {
  const st = status(root);
  if (!st.paused) return;
  const detail = st.note ? ` (${st.note})` : '';
  throw history.gateError(
    'GUARD_PAUSED',
    `${why} refused while guard is paused${detail}; run "maestro guard resume" from the owner's terminal first`,
  );
}

function normalizeNote(note) {
  if (typeof note !== 'string') return null;
  const trimmed = note.trim();
  return trimmed === '' ? null : trimmed;
}

// Diffs the pre-pause snapshot (if present) against the live working tree.
function diffSnapshot(root) {
  const file = pauseSnapshotPath(root);
  if (!fs.existsSync(file)) return [];
  const doc = parseObject(fs.readFileSync(file, 'utf8'));
  const prev = doc && doc.files && typeof doc.files === 'object' ? doc.files : {};
  const ignore = audit.auditIgnore(root);
  const now = audit.treeFiles(root, ignore);
  const changed = [];
  for (const [rel, fp] of Object.entries(now)) {
    if (!audit.sameFingerprint(prev[rel], fp)) changed.push(rel);
  }
  for (const rel of Object.keys(prev)) {
    if (!(rel in now) && !audit.ignoredBy(rel, ignore)) changed.push(rel);
  }
  return changed.sort();
}

function pause(root, { note } = {}) {
  return withLock(root, () => {
    state.load(root);
    audit.assertNoLiveRun(root);
    const current = status(root);
    if (current.paused) {
      return { ...current, already_paused: true };
    }
    const ts = new Date().toISOString();
    const noteText = normalizeNote(note);
    const snapFile = pauseSnapshotPath(root);
    const snapDoc = {
      schema: PAUSE_SNAPSHOT_SCHEMA,
      ts,
      files: audit.treeFiles(root, audit.auditIgnore(root)),
    };
    writeAtomic(snapFile, `${JSON.stringify(snapDoc)}\n`);

    const record = { paused: true, set_by: 'owner-terminal', ts, note: noteText };
    const text = `${JSON.stringify(record, null, 2)}\n`;
    const pauseSha = sha256(text);

    let event;
    try {
      event = history.appendEvent(
        'GUARD_PAUSED',
        { pause_sha256: pauseSha, note: noteText, set_by: 'owner-terminal', ts },
        { root, actor: 'owner-terminal' },
      );
    } catch (err) {
      fs.rmSync(snapFile, { force: true });
      throw err;
    }
    writeAtomic(guardPausePath(root), text);
    return {
      paused: true,
      already_paused: false,
      set_by: 'owner-terminal',
      ts,
      note: noteText,
      pause_sha256: pauseSha,
      event,
      ignored: null,
    };
  });
}

function resume(root, { note } = {}) {
  return withLock(root, () => {
    state.load(root);
    const before = status(root);
    if (!before.paused && !before.ignored) {
      fs.rmSync(pauseSnapshotPath(root), { force: true });
      return { paused: false, already_active: true, attributed: [], note: null, event: null };
    }
    const noteText = normalizeNote(note);
    // Attribute working-tree changes only when resuming a verified pause, so a
    // forged guard-pause.json cannot launder arbitrary edits as owner writes.
    const changed = before.paused ? diffSnapshot(root) : [];
    const event = history.appendEvent(
      'GUARD_RESUMED',
      { note: noteText, attributed: changed },
      { root, actor: 'owner-terminal' },
    );
    if (changed.length > 0) {
      audit.appendChange(root, { tool: 'guard-resume', paths: changed, actor: 'owner', ok: true });
    }
    fs.rmSync(guardPausePath(root), { force: true });
    fs.rmSync(pauseSnapshotPath(root), { force: true });
    return {
      paused: false,
      already_active: false,
      attributed: changed,
      note: noteText,
      event,
    };
  });
}

module.exports = {
  guardPausePath,
  pauseSnapshotPath,
  status,
  isPaused,
  assertNotPaused,
  pause,
  resume,
};
