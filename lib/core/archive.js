'use strict';

// P8 — the verified 9-item archive and restore (master mission §6.8).
//
// Archive file (JSON, compact serialization):
//   {schema:'maestro-archive.v1', kind, ts, items:{'1'..'9'}, item_sha:{'1'..'9'}, sha256}
//   item_sha[k] = sha256(JSON.stringify(items[k]))
//   sha256      = sha256(JSON.stringify(archive minus its own sha256 field))
// Locations (file name <stamp>-<kind>-<rand>.json, so names sort by time):
//   compact | checkpoint  .maestro/archive/compact/
//   final                 .maestro/archive/missions/<id>/ ; the compact trail
//                         of the mission moves to missions/<id>/compact/
//
// Write protocol: build the object; write <file>.tmp, fsync, rename; re-read
// and recompute every hash; only then append ARCHIVED to
// .maestro/audit/audit.jsonl. On any failure the tmp (and any renamed file) is
// removed and a HOOK_ARCHIVE_FAILED event is appended to the history chain.
// Fault injection for tests: MAESTRO_FAULT=archive-write|archive-verify.
//
// Restore uses an archive only when it verifies (else ARCHIVE_CORRUPT) and its
// sha256 has an ARCHIVED record in audit.jsonl (else ARCHIVE_UNRECORDED).
//
// Both entry points return structured results and never throw, because the
// hooks (pre_compact, stop, session_start, session_end) call them directly.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const evidence = require('./evidence.js');
const { sha256, retryBusy, appendJsonl, readJsonlTolerant, writeJson } = require('./fsx.js');
const guardPause = require('./guard-pause.js');
const history = require('./history.js');
const memory = require('./memory.js');
const paths = require('./paths.js');
const phases = require('./phases.js');
const questions = require('./questions.js');
const state = require('./state.js');

const SCHEMA = 'maestro-archive.v1';
const KINDS = ['compact', 'checkpoint', 'final'];
const ITEM_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const DECISION_TAIL = 20;
const IN_FLIGHT = ['delegated', 'returned'];

const archiveDir = (root) => path.join(paths.maestroDir(root), 'archive');
const compactDir = (root) => path.join(archiveDir(root), 'compact');
const missionsDir = (root) => path.join(archiveDir(root), 'missions');
const auditPath = (root) => path.join(paths.maestroDir(root), 'audit', 'audit.jsonl');
const currentPath = (root) => path.join(paths.maestroDir(root), 'session', 'current.json');

// --- the nine items -----------------------------------------------------------

function fileSha(file) {
  return fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
}

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(abs));
    else if (entry.isFile()) out.push(abs);
  }
  return out.sort();
}

// Last history event of type TASK_STATUS moving a task to `to`, or null.
function lastTaskEvent(lines, to) {
  const hit = [...lines].reverse().find((l) => l.type === 'TASK_STATUS' && l.data && l.data.to === to);
  return hit ? hit.data : null;
}

function tornWarnings(root, file, torn) {
  const rel = evidence.rel(root, file);
  return torn.map((bad) => `skipped invalid JSON in line ${bad.line} of ${rel}: ${bad.reason}`);
}

// The session notes are agent-writable, so one torn or hand-edited line must
// not block every archive (F-017): an invalid line is skipped and recorded as
// a warning naming the file and the line number. History and state reads stay
// strict (they are the integrity chain).
function readNotes(root, file) {
  const { records, torn } = readJsonlTolerant(file);
  return { notes: records, warnings: tornWarnings(root, file, torn) };
}

function buildItems(root) {
  const { state: current, lines } = state.load(root);
  const store = phases.load(root);
  const taskIds = Object.keys(store.tasks).sort();
  const phaseIds = Object.keys(store.phases).sort();

  const goalFile = paths.goalPath(root);
  const item1 = { name: path.basename(goalFile), path: evidence.rel(root, goalFile), sha256: fileSha(goalFile) };

  const item2 = { state: current.state, plan: current.plan, history_head: current.history_head };

  const currentPhase = phaseIds.find((id) => store.phases[id].status !== 'accepted') || null;
  const currentTask = taskIds.find((id) => store.tasks[id].phase === currentPhase && store.tasks[id].status !== 'accepted') || null;
  const lastAccepted = lastTaskEvent(lines, 'accepted');
  const item3 = {
    phases: Object.fromEntries(phaseIds.map((id) => [id, store.phases[id].status])),
    tasks: Object.fromEntries(taskIds.map((id) => [id, { phase: store.tasks[id].phase, status: store.tasks[id].status }])),
    current_phase: currentPhase,
    current_task: currentTask,
    last_completed_task: lastAccepted ? lastAccepted.task : null,
  };

  const qFile = questions.questionsPath(root);
  const blocks = fs.existsSync(qFile) ? questions.parse(fs.readFileSync(qFile, 'utf8')).blocks : [];
  const item4 = {
    path: evidence.rel(root, qFile),
    sha256: fileSha(qFile),
    open: blocks.filter((b) => b.status !== 'resolved').map((b) => b.id),
    resolved: blocks.filter((b) => b.status === 'resolved').map((b) => b.id),
  };

  const item5 = memory.readDecisions(root).slice(-DECISION_TAIL);

  const lastDelegated = lastTaskEvent(lines, 'delegated');
  const item6 = {
    in_flight: taskIds
      .filter((id) => IN_FLIGHT.includes(store.tasks[id].status))
      .map((id) => {
        const task = store.tasks[id];
        const runDir = path.join(evidence.taskDir(root, task.phase, id), 'run');
        return {
          task: id,
          phase: task.phase,
          status: task.status,
          implementer: task.implementer || null,
          contract: task.contract ? task.contract.path : null,
          run: fs.existsSync(runDir) ? evidence.rel(root, runDir) : null,
        };
      }),
    last_delegated: lastDelegated
      ? { task: lastDelegated.task, implementer: (store.tasks[lastDelegated.task] || {}).implementer || null }
      : null,
  };

  const item7 = filesUnder(path.join(paths.maestroDir(root), 'evidence')).map((abs) => evidence.rel(root, abs));

  const notesFile = memory.scopeFile('session', root);
  const { notes, warnings } = readNotes(root, notesFile);
  const item8 = { path: evidence.rel(root, notesFile), notes, warnings };

  const blockers = [];
  if (item4.open.length) blockers.push(`open question(s): ${item4.open.join(', ')}`);
  for (const id of taskIds) {
    const verify = (store.tasks[id].review || {}).verify;
    if (verify && verify.overall !== 0) blockers.push(`task ${id}: verify failed (${verify.path})`);
  }
  const item9 = {
    next_transitions: state.allowedNext(current),
    open_questions: item4.open,
    phases_not_accepted: phaseIds.filter((id) => store.phases[id].status !== 'accepted'),
    tasks_not_accepted: taskIds.filter((id) => store.tasks[id].status !== 'accepted'),
    blockers,
  };

  return { 1: item1, 2: item2, 3: item3, 4: item4, 5: item5, 6: item6, 7: item7, 8: item8, 9: item9 };
}

// --- hashing and validation ---------------------------------------------------

function seal(kind, items) {
  const itemSha = {};
  for (const key of ITEM_KEYS) itemSha[key] = sha256(JSON.stringify(items[key]));
  const body = { schema: SCHEMA, kind, ts: new Date().toISOString(), items, item_sha: itemSha };
  return { ...body, sha256: sha256(JSON.stringify(body)) };
}

// Reason the parsed archive does not verify, or null when every hash matches.
function problem(archive) {
  if (!archive || typeof archive !== 'object') return 'not a JSON object';
  if (archive.schema !== SCHEMA) return `schema is not ${SCHEMA}`;
  const keys = (obj) => (obj && typeof obj === 'object' ? Object.keys(obj).sort().join(',') : '');
  if (keys(archive.items) !== ITEM_KEYS.join(',')) return 'items must carry exactly the keys 1..9';
  if (keys(archive.item_sha) !== ITEM_KEYS.join(',')) return 'item_sha must carry exactly the keys 1..9';
  for (const key of ITEM_KEYS) {
    if (archive.item_sha[key] !== sha256(JSON.stringify(archive.items[key]))) return `item_sha[${key}] does not match item ${key}`;
  }
  const { sha256: recorded, ...rest } = archive;
  if (recorded !== sha256(JSON.stringify(rest))) return 'sha256 does not match the archive content';
  return null;
}

// {archive} when file parses and verifies, else {reason}.
function readVerified(file) {
  let archive;
  try {
    archive = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { reason: `unreadable or not JSON (${err.message})` };
  }
  const why = problem(archive);
  return why ? { reason: why } : { archive };
}

// --- write --------------------------------------------------------------------

function stampOf(ts) {
  return ts.replace(/[:.]/g, '-');
}

function writeFileSynced(file, text) {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Moves the mission's compact/checkpoint trail into missionDir/compact/.
function moveCompactTrail(root, missionDir) {
  const src = compactDir(root);
  if (!fs.existsSync(src)) return;
  const names = fs.readdirSync(src).filter((n) => n.endsWith('.json'));
  if (!names.length) return;
  const dest = path.join(missionDir, 'compact');
  fs.mkdirSync(dest, { recursive: true });
  for (const name of names) fs.renameSync(path.join(src, name), path.join(dest, name));
}

function recordFailure(root, kind, reason) {
  try {
    history.appendEvent('HOOK_ARCHIVE_FAILED', { kind, reason }, { root });
    return null;
  } catch (err) {
    return err.message;
  }
}

// Writes and verifies one archive. Returns
//   {ok:true, kind, file, path (project-relative), sha256}
//   {ok:false, kind, reason, history_error?}
function writeArchive(root, kind) {
  const fault = process.env.MAESTRO_FAULT || '';
  let tmp = null;
  let file = null;
  try {
    if (!KINDS.includes(kind)) throw new Error(`unknown archive kind "${kind}" (expected ${KINDS.join('|')})`);
    if (kind === 'final') guardPause.assertNotPaused(root, 'archive --reason final');
    const archive = seal(kind, buildItems(root));
    const name = `${stampOf(archive.ts)}-${kind}-${crypto.randomBytes(3).toString('hex')}.json`;
    const dir = kind === 'final' ? path.join(missionsDir(root), `M-${stampOf(archive.ts)}-${crypto.randomBytes(3).toString('hex')}`) : compactDir(root);
    file = path.join(dir, name);
    tmp = `${file}.tmp`;

    fs.mkdirSync(dir, { recursive: true });
    if (fault === 'archive-write') throw new Error('injected fault: archive-write (the tmp write failed)');
    writeFileSynced(tmp, JSON.stringify(archive));
    fs.renameSync(tmp, file);

    const reread = readVerified(file);
    if (fault === 'archive-verify' && reread.archive) reread.reason = 'injected fault: archive-verify (re-read hash mismatch)';
    if (!reread.reason && reread.archive.sha256 !== archive.sha256) reread.reason = 're-read sha256 differs from the written archive';
    if (reread.reason) throw new Error(`verification failed for ${evidence.rel(root, file)}: ${reread.reason}`);

    if (kind === 'final') moveCompactTrail(root, dir);
    const rel = evidence.rel(root, file);
    appendJsonl(auditPath(root), { ts: new Date().toISOString(), type: 'ARCHIVED', kind, path: rel, sha256: archive.sha256 });
    return { ok: true, kind, file, path: rel, sha256: archive.sha256 };
  } catch (err) {
    for (const leftover of [tmp, file]) if (leftover) fs.rmSync(leftover, { force: true });
    if (file) removeEmptyMissionDir(root, path.dirname(file));
    const reason = err.gate ? `${err.gate}: ${err.message}` : err.message;
    const historyError = recordFailure(root, kind, reason);
    return historyError ? { ok: false, kind, reason, history_error: historyError } : { ok: false, kind, reason };
  }
}

// A failed final archive leaves no empty missions/<id>/ behind.
function removeEmptyMissionDir(root, dir) {
  if (path.dirname(dir) !== missionsDir(root)) return;
  try {
    fs.rmdirSync(dir);
  } catch {
    // not empty or already gone
  }
}

// --- restore ------------------------------------------------------------------

// Archive files, newest first: compact/*.json and missions/<id>/*.json.
function candidates(root) {
  const list = [];
  const jsonIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => path.join(dir, n)) : []);
  list.push(...jsonIn(compactDir(root)));
  if (fs.existsSync(missionsDir(root))) {
    for (const entry of fs.readdirSync(missionsDir(root), { withFileTypes: true })) {
      if (entry.isDirectory()) list.push(...jsonIn(path.join(missionsDir(root), entry.name)));
    }
  }
  return list.sort((a, b) => path.basename(b).localeCompare(path.basename(a)));
}

function moveCorruptNotesAside(root, file) {
  const dir = path.dirname(file);
  const base = path.basename(file);
  const stamp = stampOf(new Date().toISOString());
  let target = path.join(dir, `${base}.corrupt-${stamp}`);
  if (fs.existsSync(target)) {
    target = path.join(dir, `${base}.corrupt-${stamp}-${crypto.randomBytes(3).toString('hex')}`);
  }
  retryBusy(() => fs.renameSync(file, target));
  return evidence.rel(root, target);
}

// Session notes come back from item 8 when the session memory was missing or
// empty, or held only torn lines (kept aside as notes.jsonl.corrupt-<stamp>).
// A file with >=1 valid note is left untouched so newer notes are never lost.
function restoreSessionNotes(root, item8) {
  const file = memory.scopeFile('session', root);
  const notes = item8 && Array.isArray(item8.notes) ? item8.notes : [];
  let records = [];
  let torn = [];
  try {
    ({ records, torn } = readJsonlTolerant(file));
  } catch (err) {
    return { restored: false, warnings: [`could not read ${evidence.rel(root, file)}: ${err.message}`] };
  }
  if (records.length > 0) {
    return { restored: false, warnings: tornWarnings(root, file, torn) };
  }
  const warnings = [];
  if (torn.length > 0) {
    const kept = moveCorruptNotesAside(root, file);
    warnings.push(`moved corrupt-only ${evidence.rel(root, file)} (${torn.length} invalid line(s)) to ${kept}`);
  }
  if (!notes.length) return { restored: false, warnings };
  for (const note of notes) appendJsonl(file, note);
  return { restored: true, warnings };
}

function recordRestored(root, rel, sha, sessionId = null) {
  const file = currentPath(root);
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // missing or unreadable: start a fresh record
  }
  const rf = { path: rel, sha256: sha, ts: new Date().toISOString() };
  if (typeof sessionId === 'string' && sessionId !== '') rf.session_id = sessionId;
  writeJson(file, { ...current, restored_from: rf });
}

// sha256 values of the ARCHIVED records the CLI appended to audit.jsonl, and a
// warning for every torn line the tolerant reader skipped: one bad line must
// not hide every archive (deviation 18).
function recordedAudit(root) {
  const shas = new Set();
  const warnings = [];
  const file = auditPath(root);
  let read = { records: [], torn: [] };
  try {
    read = readJsonlTolerant(file);
  } catch {
    // an unreadable audit log records nothing
  }
  for (const line of read.records) if (line && line.type === 'ARCHIVED' && typeof line.sha256 === 'string') shas.add(line.sha256);
  warnings.push(...tornWarnings(root, file, read.torn));
  return { shas, warnings };
}

// Restores from `from` (a file) or the newest valid archive. An archive is
// used only when its hashes verify (else ARCHIVE_CORRUPT) AND its sha256 is
// named by an ARCHIVED record of .maestro/audit/audit.jsonl (else
// ARCHIVE_UNRECORDED, Track S D12). Returns
//   {ok:true, items, restored_from (project-relative path), sha256, kind, ts,
//    session_notes_restored, skipped:[{path, code, reason}], warnings:[text]}
//   {ok:false, code:'NO_ARCHIVE'|'ARCHIVE_CORRUPT'|'ARCHIVE_UNRECORDED', reason, skipped, warnings}
function restoreLatest(root, { from, sessionId } = {}) {
  const skipped = [];
  const list = from ? [path.resolve(from)] : candidates(root);
  const { shas: recorded, warnings } = recordedAudit(root);
  for (const file of list) {
    const rel = evidence.rel(root, file);
    const { archive, reason } = readVerified(file);
    if (reason) {
      skipped.push({ path: rel, code: 'ARCHIVE_CORRUPT', reason });
      continue;
    }
    if (!recorded.has(archive.sha256)) {
      skipped.push({ path: rel, code: 'ARCHIVE_UNRECORDED', reason: `sha256 ${archive.sha256} has no ARCHIVED record in .maestro/audit/audit.jsonl` });
      continue;
    }
    try {
      const notesResult = restoreSessionNotes(root, archive.items['8']);
      recordRestored(root, rel, archive.sha256, sessionId);
      return {
        ok: true,
        items: archive.items,
        restored_from: rel,
        sha256: archive.sha256,
        kind: archive.kind,
        ts: archive.ts,
        session_notes_restored: notesResult.restored,
        skipped,
        warnings: [...warnings, ...notesResult.warnings],
      };
    } catch (err) {
      return { ok: false, code: 'RESTORE_FAILED', reason: err.message, skipped, warnings };
    }
  }
  if (from) return { ok: false, code: skipped[0].code, reason: `${skipped[0].path}: ${skipped[0].reason}`, skipped, warnings };
  return { ok: false, code: 'NO_ARCHIVE', reason: `no valid archive under ${evidence.rel(root, archiveDir(root))}/`, skipped, warnings };
}

module.exports = { SCHEMA, KINDS, ITEM_KEYS, buildItems, problem, writeArchive, restoreLatest };
