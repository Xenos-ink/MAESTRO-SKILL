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

// --- learning-store references and safe restore fields ------------------------

const NOTE_FIELDS = ['ts', 'key', 'value'];

// Resolve the existing part of a path (following links) and append the rest,
// so a hostile archive path through a symlink or junction is compared by its
// real destination.
function realish(abs) {
  const resolved = path.resolve(abs);
  let current = resolved;
  const tail = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return resolved;
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

const slashKey = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

const withinLexical = (candidate, base) => {
  const c = slashKey(candidate);
  const b = slashKey(base);
  return c === b || c.startsWith(`${b}/`);
};

const learningDirs = (root) => [paths.learningDir(root), paths.globalLearningDir()];

// A remote (UNC or device) path is never resolved against the filesystem: a
// text mentioning the store is already caught lexically, and arbitrary remote
// text must not trigger a network lookup.
const isRemotePath = (value) => /^[\\/]{2}/.test(value);

// A local path worth resolving on disk: no whitespace, not a remote path and
// not a URL with a scheme (a Windows drive letter is not a URL). Bare prose
// and ordinary ids (for example PL-...) are never probed on disk.
const isLocalPath = (text) => {
  if (text === '' || text.length > 4096 || /\s/.test(text) || isRemotePath(text)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z]:[\\/]/i.test(text)) return false;
  const slashes = text.replace(/\\/g, '/');
  return path.isAbsolute(slashes) || slashes.includes('/');
};

// True when `value` resolves (lexically or through an existing link) into the
// project or global learning store, including case aliases and dot segments.
// Filesystem resolution follows links only for a local path-like value inside
// the project or the Maestro home; prose, URLs, remote paths and paths outside
// both trees are never probed.
function resolvesToLearningStore(root, value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!isLocalPath(text)) return false;
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, text.replace(/\\/g, '/'));
  const rel = path.relative(rootAbs, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    const parts = rel.split(path.sep);
    if (parts.length >= 2 && parts[0].toLowerCase() === '.maestro' && paths.isLearningDir(parts[1])) return true;
  }
  const stores = learningDirs(root);
  for (const store of stores) {
    if (withinLexical(abs, store)) return true;
  }
  const home = path.resolve(paths.globalHome());
  if (!withinLexical(abs, rootAbs) && !withinLexical(abs, home)) return false;
  const real = realish(abs);
  for (const store of stores) {
    if (withinLexical(real, store) || withinLexical(real, realish(store))) return true;
  }
  return false;
}

// True when a text mentions a learning-store path: a .maestro/learning token
// (any separators, case alias or dot segments) or the absolute project/global
// store path. Ordinary summaries and lesson ids (for example PL-...) do not
// match.
function mentionsLearningPath(root, text) {
  if (typeof text !== 'string' || text === '') return false;
  const tokenRe = /\.maestro[\\/]+[^\s"'`()\[\]{},;:]+/gi;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    const raw = match[0].replace(/[.]+$/, '');
    const norm = path.posix.normalize(raw.replace(/\\/g, '/'));
    const parts = norm.split('/');
    if (parts.length >= 2 && parts[0].toLowerCase() === '.maestro' && paths.isLearningDir(parts[1])) return true;
  }
  const hay = text.replace(/\\/g, '/').toLowerCase();
  for (const store of learningDirs(root)) {
    for (const variant of [path.resolve(store), realish(store)]) {
      const needle = variant.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (!needle) continue;
      let at = hay.indexOf(needle);
      while (at !== -1) {
        const next = hay[at + needle.length];
        if (next === undefined || /[\/\s"'`()\[\]{},;:]/.test(next)) return true;
        at = hay.indexOf(needle, at + 1);
      }
    }
  }
  return false;
}

function referencesLearningStore(root, value) {
  if (typeof value !== 'string' || value === '') return false;
  if (mentionsLearningPath(root, value)) return true;
  if (resolvesToLearningStore(root, value)) return true;
  for (const token of value.split(/\s+/)) {
    const cleaned = token.replace(/^["'`(\[{,;:]+/, '').replace(/[)"'`\]},;:.]+$/, '');
    if (cleaned && /[\\/]/.test(cleaned) && resolvesToLearningStore(root, cleaned)) return true;
  }
  return false;
}

function containsLearningRef(root, value, depth = 0) {
  if (depth > 8) return true;
  if (typeof value === 'string') return referencesLearningStore(root, value);
  if (Array.isArray(value)) return value.some((item) => containsLearningRef(root, item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(
      ([key, item]) => referencesLearningStore(root, key) || containsLearningRef(root, item, depth + 1),
    );
  }
  return false;
}

// A session note keeps only its existing fields (ts, key, value); a note that
// references a learning-store path is excluded. Lesson ids and ordinary
// summaries stay intact.
function sanitizeNote(root, note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return null;
  const out = {};
  for (const field of NOTE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(note, field)) out[field] = note[field];
  }
  if (!Object.prototype.hasOwnProperty.call(out, 'key') && !Object.prototype.hasOwnProperty.call(out, 'value')) return null;
  if (containsLearningRef(root, out)) return null;
  return out;
}

function sanitizeNotes(root, notes) {
  if (!Array.isArray(notes)) return [];
  const out = [];
  for (const note of notes) {
    const clean = sanitizeNote(root, note);
    if (clean) out.push(clean);
  }
  return out;
}

// The nine items with the learning payload removed from the restorable fields:
// item 7 keeps only safe evidence path strings and item 8 keeps only its
// existing session fields, with safe notes and warnings. All nine keys stay.
function sanitizeItems(root, items) {
  const source = items && typeof items === 'object' && !Array.isArray(items) ? items : {};
  const item7 = Array.isArray(source['7'])
    ? source['7'].filter((entry) => typeof entry === 'string' && !referencesLearningStore(root, entry))
    : [];
  const raw8 = source['8'] && typeof source['8'] === 'object' && !Array.isArray(source['8']) ? source['8'] : {};
  const item8 = {
    path: evidence.rel(root, memory.scopeFile('session', root)),
    notes: sanitizeNotes(root, raw8.notes),
    warnings: Array.isArray(raw8.warnings)
      ? raw8.warnings.filter((w) => typeof w === 'string' && !referencesLearningStore(root, w))
      : [],
  };
  return { ...source, 7: item7, 8: item8 };
}

// An existing path segment under the project root must be a real directory,
// and the leaf a plain, singly-linked file ("file") or a real directory
// ("dir"): a symlink, junction, hard link or non-directory could redirect a
// write, restore or archive move into a learning store or outside the project.
// A missing segment is fine: it is created later as a plain folder or file.
// (The shared validator lives in lib/core/paths.js.)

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
  const notesSource = paths.unsafePath(root, notesFile, 'file');
  if (notesSource) throw new Error(`unsafe session notes source: ${notesSource}`);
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

  return sanitizeItems(root, { 1: item1, 2: item2, 3: item3, 4: item4, 5: item5, 6: item6, 7: item7, 8: item8, 9: item9 });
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

// The compact trail entries that would move into missionDir/compact/: every
// *.json entry (and its destination) must be a plain, singly-linked file with
// no collision. Every entry is checked before anything is moved or an archive
// is published: a link or hard link could move learning payload into the
// archive. Returns the entries to move; throws on the first unsafe path.
function compactTrailPlan(root, missionDir) {
  const src = compactDir(root);
  const unsafe = paths.unsafePath(root, src, 'dir') || paths.unsafePath(root, missionDir, 'dir');
  if (unsafe) throw new Error(`unsafe compact trail path: ${unsafe}`);
  if (!fs.existsSync(src)) return { src, dest: null, names: [] };
  const names = fs.readdirSync(src).filter((n) => n.endsWith('.json'));
  if (!names.length) return { src, dest: null, names: [] };
  const dest = path.join(missionDir, 'compact');
  const destUnsafe = paths.unsafePath(root, dest, 'dir');
  if (destUnsafe) throw new Error(`unsafe compact trail destination: ${destUnsafe}`);
  for (const name of names) {
    const source = path.join(src, name);
    const badSource = paths.unsafePath(root, source, 'file');
    if (badSource) throw new Error(`unsafe compact trail entry: ${badSource}`);
    const target = path.join(dest, name);
    const badTarget = paths.unsafePath(root, target, 'file');
    if (badTarget) throw new Error(`unsafe compact trail destination entry: ${badTarget}`);
    if (fs.existsSync(target)) {
      throw new Error(`compact trail destination collision: ${evidence.rel(root, target)}`);
    }
  }
  return { src, dest, names };
}

// Moves the mission's compact/checkpoint trail into missionDir/compact/.
// Every source and destination entry is preflighted before any move: a link,
// hard-linked file, non-regular entry or destination collision refuses the
// whole trail.
function moveCompactTrail(root, missionDir) {
  const { src, dest, names } = compactTrailPlan(root, missionDir);
  if (!names.length) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const name of names) fs.renameSync(path.join(src, name), path.join(dest, name));
}

function recordFailure(root, kind, reason) {
  try {
    const unsafe =
      paths.unsafePath(root, paths.historyPath(root), 'file') ||
      paths.unsafePath(root, paths.statePath(root), 'file');
    if (unsafe) throw new Error(`unsafe failure history path: ${unsafe}`);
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
    const unsafeAudit = paths.unsafePath(root, auditPath(root), 'file');
    if (unsafeAudit) throw new Error(`unsafe audit path: ${unsafeAudit}`);
    const archive = seal(kind, buildItems(root));
    const name = `${stampOf(archive.ts)}-${kind}-${crypto.randomBytes(3).toString('hex')}.json`;
    const base = kind === 'final' ? missionsDir(root) : compactDir(root);
    const dir = kind === 'final' ? path.join(base, `M-${stampOf(archive.ts)}-${crypto.randomBytes(3).toString('hex')}`) : base;
    const unsafe = paths.unsafePath(root, dir, 'dir') || (kind === 'final' ? paths.unsafePath(root, compactDir(root), 'dir') : null);
    if (unsafe) throw new Error(`unsafe archive path: ${unsafe}`);
    if (kind === 'final') compactTrailPlan(root, dir);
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
    let reason = err.gate ? `${err.gate}: ${err.message}` : err.message;
    for (const leftover of [tmp, file]) {
      if (!leftover) continue;
      try {
        fs.rmSync(leftover, { force: true });
      } catch (cleanupErr) {
        reason = `${reason}; cleanup failed (${cleanupErr.message})`;
      }
    }
    if (file) {
      try {
        removeEmptyMissionDir(root, path.dirname(file));
      } catch (cleanupErr) {
        reason = `${reason}; cleanup failed (${cleanupErr.message})`;
      }
    }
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
      const unsafe = [memory.scopeFile('session', root), currentPath(root)]
        .map((target) => paths.unsafePath(root, target, 'file'))
        .find(Boolean);
      if (unsafe) {
        return { ok: false, code: 'RESTORE_FAILED', reason: `unsafe restore destination: ${unsafe}`, skipped, warnings };
      }
      const items = sanitizeItems(root, archive.items);
      const notesResult = restoreSessionNotes(root, items['8']);
      recordRestored(root, rel, archive.sha256, sessionId);
      return {
        ok: true,
        items,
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
