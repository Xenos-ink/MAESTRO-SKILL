'use strict';

// Native tool activity for the project monitor (feature 0.9.5).
//
// The monitor reads .maestro/session/monitor-events.jsonl: one line per
// delivered tool call of a native agent (the main agent and its subagents).
// A line holds allowlisted metadata only:
//
//   {ts, host, actor, stage, tool, paths, ok}
//     ts     the ISO time of the event
//     host   the host the call came from
//     actor  the guard's own actor label: main | subagent:<agent id>
//     stage  start (the call was delivered) | finish (the call ended)
//     tool   the tool name
//     paths  the project-relative target paths (never one outside the project)
//     ok     the call succeeded
//
// A CLI implementer (actor cli:<engine>:<run_id>) is never recorded here: the
// active-run record and the dispatch record of the run are its truth, and a
// native event would overwrite the run's status in the monitor.
//
// The recorder is best effort and never changes a hook's decision: it writes
// only inside an initialized project, never into a mission nobody touched,
// keeps the log bounded, and swallows every failure. The identity of an event
// always comes from the guard's own resolution: an actor that is not resolved
// is never guessed.
//
// The log stays inside its bound: a log that cannot be inspected, read or
// reduced is left as it is and the append is refused, so it never grows
// without end. A linked, hard-linked or otherwise foreign path is never
// written and never rewritten.
//
// The appends are serialized across processes: the whole stat/rotate/append
// of the log happens under one exclusive lock (the file <log>.lock, next to
// the log, created with 'wx'), so two hooks that fire at the same time never
// write the log at the same time and the bound holds. The wait is bounded: a
// hook never blocks on another hook, and a lock that is still there when the
// bound is reached makes the event drop. An existing lock is never taken over
// or removed, not even the residue of a dead holder; only the lock this
// process took is released once, and a path that is not a lock file of this
// shape (a link, a foreign file) is never written and never removed.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const audit = require('../../../lib/core/audit.js');
const { sleep, writeAtomic } = require('../../../lib/core/fsx.js');
const paths = require('../../../lib/core/paths.js');
const state = require('../../../lib/core/state.js');
const guard = require('../guard.js');

// The log is rotated above this size: the newest lines are kept, the file
// never grows without bound.
const MAX_BYTES = 512 * 1024;
const KEEP_LINES = 200;
const TAIL_BYTES = 128 * 1024;
const MAX_PATHS = 8;
const MAX_TOOL = 60;
const MAX_AGENT_ID = 64;

// The lock that serializes the appends of the log across processes: the file
// <log>.lock, next to the log inside the project, created exclusively ('wx')
// so only one holder has it at a time. It holds "<pid> <token>": the pid
// tells a live holder from a dead one, the token tells ours from another's.
//
// The wait is bounded: a hook never blocks on another hook. An existing lock
// is never removed, whether its holder is alive or gone: it keeps the log,
// and contention makes the event drop. A path that is not a lock file of this
// shape is never written and never removed.
const LOCK_TIMEOUT_MS = 250;
const LOCK_STALE_MS = 30000;
const LOCK_CONTENT = /^[0-9]{1,10} [0-9a-f]{32}$/;

// The hosts MAESTRO installs hooks for.
const HOSTS = new Set(['claude-code', 'codex', 'kimi-code', 'zcode', 'opencode', 'antigravity']);

// The name of the monitor's event log.
const EVENTS_FILE = 'monitor-events.jsonl';

// The files `maestro init` creates: a mission that holds nothing else is one
// nobody touched (the same rule as lib/commands/mission.js isUntouched), and
// the monitor's own log must not turn such a mission into a touched one.
const INIT_FILES = new Set([
  'project/state.json',
  'project/history.jsonl',
  'project/audit-ignore',
  'project/delegation.json',
  'project/effort.json',
  'audit/snapshot.json',
  'audit/guard.log',
  'session/current.json',
]);

// The files the monitor itself writes: the lock of the log is the monitor's
// own residue, never the work of the mission. A leftover lock must not turn a
// mission nobody touched into a touched one.
const MONITOR_FILES = new Set([`session/${path.basename(EVENTS_FILE)}.lock`]);

// The path of the monitor's event log.
const eventsPath = (root) => path.join(paths.maestroDir(root), 'session', EVENTS_FILE);

// A tool name: only the characters a monitor may show, bounded.
function safeTool(value) {
  const text = typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.:-]/g, '') : '';
  return text.slice(0, MAX_TOOL) || 'tool';
}

// The host: a host MAESTRO installs hooks for, or nothing else. The host id
// reaches the hook as an argument, so only the known ids are published.
function safeHost(value) {
  if (typeof value !== 'string') return 'unknown';
  const text = value.trim().toLowerCase();
  return HOSTS.has(text) ? text : 'unknown';
}

// The actor label: the guard's own label, and only the native ones. A CLI
// implementer is the run record's truth, not a native event, and an unknown
// label is never guessed.
function safeActor(actor) {
  if (typeof actor !== 'string' || actor === '') return null;
  if (actor === 'main') return 'main';
  if (!actor.startsWith('subagent:')) return null;
  const id = actor.slice('subagent:'.length).replace(/[^A-Za-z0-9._-]/g, '').slice(0, MAX_AGENT_ID);
  return id === '' ? null : `subagent:${id}`;
}

// The absolute target paths of a tool call; [] when the call names none.
function targetPaths(payload, root) {
  try {
    return guard.targetPaths(payload, root);
  } catch {
    return [];
  }
}

// The project-relative target paths: only the targets that stay inside the
// project after canonical resolution (a symlink or a junction out of the
// project is out, and a target outside the project is never published).
function projectPaths(root, targets) {
  const out = [];
  if (!Array.isArray(targets)) return out;
  const base = audit.canonical(root);
  for (const target of targets) {
    if (typeof target !== 'string' || target === '') continue;
    const abs = audit.canonical(path.resolve(root, target));
    const rel = path.relative(base, abs);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const shown = rel.split(path.sep).join('/');
    if (!out.includes(shown)) out.push(shown);
    if (out.length >= MAX_PATHS) break;
  }
  return out;
}

// A directory of the project: a real directory, never a link out of it.
function realDir(dir) {
  try {
    const stat = fs.lstatSync(dir);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

// True when the mission holds something beyond what `maestro init` creates.
// The project-level folders (PROJECT_DIRS: setup, review, test) are not mission
// content: a real directory of one of those names does not count.
function hasContent(root) {
  const dir = paths.maestroDir(root);
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return true; // a folder that cannot be read: nothing is known, so nothing is empty
    }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (child === 'shelves') continue;
      if (!rel && entry.isDirectory() && paths.PROJECT_DIRS.includes(entry.name)) continue;
      if (!rel && entry.isDirectory() && paths.LAYOUT_DIRS.includes(entry.name)) {
        if (walk(child)) return true;
        continue;
      }
      if (entry.isFile() && (INIT_FILES.has(child) || MONITOR_FILES.has(child))) continue;
      return true;
    }
    return false;
  };
  return walk('');
}

// A mission nobody touched: the initial state and a .maestro/ that holds
// nothing beyond the init layout. Such a mission stays untouched: the
// monitor's log must not be the first thing that touches it.
function isPristine(root) {
  let current = null;
  try {
    current = JSON.parse(fs.readFileSync(paths.statePath(root), 'utf8'));
  } catch {
    return true; // an unreadable state: nothing is known, so nothing is touched
  }
  if (!current || typeof current.state !== 'string') return true;
  if (current.state !== state.INITIAL) return false;
  return !hasContent(root);
}

// The tail of a file as text, and whether the read started inside a line.
function readTail(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    if (length <= 0) return { text: '', truncated: start > 0 };
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, start);
    return { text: buffer.toString('utf8', 0, read), truncated: start > 0 };
  } catch {
    return null;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // already closed
    }
  }
}

// The state of the log file: {exists, size, unsafe}. `unsafe` is true when
// the path is not a plain file of this project (a link, a directory, a file
// with more than one hard link): such a path is never written and never
// rewritten. null when the file cannot be inspected at all.
function logStat(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    // The log does not exist yet: its first line creates it.
    if (err && err.code === 'ENOENT') return { exists: false, size: 0, unsafe: false };
    return null;
  }
  return { exists: true, size: stat.size, unsafe: !stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 };
}

// The separator a new line needs: a torn last line gets its newline first.
// null when the log cannot be read.
function separator(file) {
  const tail = readTail(file, 1);
  if (!tail) return null;
  return tail.text && !tail.text.endsWith('\n') ? '\n' : '';
}

// The log is bounded: the newest lines are kept and the rest is dropped. The
// file itself is rewritten atomically. The result says whether the log is
// bounded now: a failure (an unreadable tail, a refused write, a path that is
// not a plain file) leaves the log as it is, and the append is refused so the
// log never grows past its bound.
function rotate(file, needed = 0) {
  const stat = logStat(file);
  if (!stat || !stat.exists || stat.unsafe) return false;
  if (stat.size + needed <= MAX_BYTES) return true; // the log is already bounded
  const tail = readTail(file, TAIL_BYTES);
  if (!tail) return false; // the tail cannot be read: the log is left as it is
  const lines = tail.text.split('\n').filter((line) => line.trim() !== '');
  if (tail.truncated && lines.length) lines.shift(); // the first line of the tail may be torn
  const kept = lines.slice(-KEEP_LINES);
  try {
    writeAtomic(file, kept.length ? `${kept.join('\n')}\n` : '');
    return true;
  } catch {
    return false; // the log stays as it is
  }
}

// Appends one line to the log of the project. The file lives inside the
// project and is never a link out of it. The append is refused, and nothing is
// written, when the log cannot be inspected, read or reduced: the log stays
// within its bound instead of growing without end. The one exception is the
// log that does not exist yet: its first line creates it.
//
// The whole read-modify-write happens under the lock of the log: two hooks
// that fire at the same time never write the log at the same time, so the
// size bound holds and no line is torn.
function append(root, line) {
  const file = eventsPath(root);
  if (!realDir(paths.maestroDir(root))) return false;
  if (!realDir(path.dirname(file))) return false;
  const record = `${JSON.stringify(line)}\n`;
  const recordBytes = Buffer.byteLength(record, 'utf8');

  const lock = lockPath(file);
  const token = acquireLock(lock);
  if (!token) return false; // another holder has the log: the event is dropped
  try {
    return appendLocked(file, record, recordBytes);
  } finally {
    releaseLock(lock, token);
  }
}

// The append itself, under the lock of the log.
function appendLocked(file, record, recordBytes) {
  let stat = logStat(file);
  if (!stat || (stat.exists && stat.unsafe)) return false;

  // The bound counts the whole new record and the separator it needs.
  if (stat.exists && stat.size + 1 + recordBytes > MAX_BYTES) {
    if (!rotate(file, 1 + recordBytes)) return false;
    const after = logStat(file);
    if (!after || !after.exists || after.unsafe) return false;
    stat = after;
  }

  // The separator: a torn last line gets its newline before the new one.
  let prefix = '';
  if (stat.exists) {
    const sep = separator(file);
    if (sep === null) return false; // the log cannot be read: the append is refused
    prefix = sep;
  }
  if (stat.size + Buffer.byteLength(prefix) + recordBytes > MAX_BYTES) return false;

  fs.appendFileSync(file, `${prefix}${record}`, 'utf8');
  return true;
}

// The lock file of the log: it sits next to the log, inside the project.
const lockPath = (file) => `${file}.lock`;

// Is the process of that pid still running?
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // it exists, owned by another user
  }
}

// The state of the lock file:
//   'held'    a live holder has it: it is waited for, never removed,
//   'stale'   the holder is gone: the residue is preserved, never removed,
//   'foreign' not a lock file of this shape, or a link: never touched,
//   'gone'    there is no lock file.
function lockState(lock) {
  let stat;
  let text;
  try {
    stat = fs.lstatSync(lock);
    text = fs.readFileSync(lock, 'utf8');
  } catch {
    return { state: 'gone', text: '' };
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) return { state: 'foreign', text: '' };
  const age = Date.now() - stat.mtimeMs;
  if (!LOCK_CONTENT.test(text)) {
    // An empty file is a holder that created the lock and has not written its
    // token yet: it is never removed, and it is not called stale before it is
    // old.
    if (text !== '') return { state: 'foreign', text };
    return age >= LOCK_STALE_MS ? { state: 'stale', text } : { state: 'held', text };
  }
  const pid = Number.parseInt(text.slice(0, text.indexOf(' ')), 10);
  if (pid > 0 && !alive(pid)) return { state: 'stale', text };
  return { state: 'held', text };
}

// Acquires the lock of the log. Returns the token of the holder, or null when
// the lock could not be taken: a holder has it and the bounded wait is over
// (an existing lock is never removed), the path is not a lock file (it is
// never touched), or the file system refuses the create.
function acquireLock(lock) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  // The poll is short: the critical section is short too, and a waiter that
  // notices the lock late makes the next one late as well.
  for (let wait = 1; ; wait = Math.min(wait * 2, 8)) {
    try {
      const fd = fs.openSync(lock, 'wx');
      const token = `${process.pid} ${crypto.randomBytes(16).toString('hex')}`;
      try {
        fs.writeSync(fd, token);
      } finally {
        fs.closeSync(fd);
      }
      return token;
    } catch (err) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) return null;
      const state = lockState(lock);
      // A path that is not a lock file of this shape, or a link, is never
      // written and never removed: the append is refused.
      if (state.state === 'foreign') return null;
      // The folder refuses the create and there is no lock file: nothing can
      // be appended, and no lock can be taken.
      if (state.state === 'gone' && err.code !== 'EEXIST' && err.code !== 'EBUSY') return null;
      // The contention is bounded and the event is dropped: an existing lock
      // (a live holder or the residue of a dead one) is never removed.
      if (state.state === 'stale' || Date.now() >= deadline) return null;
      sleep(wait);
    }
  }
}

// Releases the lock, and only the lock this process took: the file is removed
// once, and only when it still holds our own token.
function releaseLock(lock, token) {
  try {
    if (fs.readFileSync(lock, 'utf8') === token) {
      fs.rmSync(lock, { force: true });
    }
  } catch {
    // already gone, or taken by another holder: nothing to release
  }
}

// Records one native tool event. Returns true when a line was written.
function record(root, event) {
  try {
    // Only an initialized project: the hook never makes a directory a project.
    if (!fs.existsSync(paths.statePath(root))) return false;
    const actor = safeActor(event && event.actor);
    if (!actor) return false;
    if (isPristine(root)) return false;
    const line = {
      ts: new Date().toISOString(),
      host: safeHost(event.host),
      actor,
      stage: event.stage === 'start' ? 'start' : 'finish',
      tool: safeTool(event.tool),
      paths: projectPaths(root, event.paths),
      ok: event.ok === true,
    };
    return append(root, line);
  } catch {
    return false; // telemetry never changes the outcome of the tool call
  }
}

// The actor of a call the guard does not classify (a read): only a native
// subagent is recorded, and only when the host delivered its agent id. A main
// read is skipped, and a CLI implementer stays the truth of its run record.
// The resolution is best effort: it never changes the verdict of the call.
function readActor(ctx) {
  const payload = ctx && ctx.payload;
  if (!payload || typeof payload !== 'object') return null;
  const id = typeof payload.agent_id === 'string' ? payload.agent_id : '';
  if (id === '') return null; // a main read and a CLI read leave no event
  try {
    const actor = guard.resolveActor(payload, ctx.root(), (ctx && ctx.env) || {});
    return actor && actor.kind === 'subagent' ? actor.label : null;
  } catch {
    return null;
  }
}

// The entry point of the event handlers: the native activity of a delivered
// tool call. The actor always comes from the caller's guard resolution; an
// event without one is never recorded. Every failure is swallowed: the
// telemetry never changes the outcome of the tool call.
function run(ctx, options = {}) {
  try {
    const payload = ctx.payload;
    if (!payload || typeof payload !== 'object') return { decision: 'allow' };
    const root = ctx.root();
    record(root, {
      host: ctx.host,
      actor: options.actor,
      stage: options.stage,
      tool: payload.tool_name,
      paths: options.paths !== undefined ? options.paths : targetPaths(payload, root),
      ok: options.ok === undefined ? true : options.ok === true,
    });
  } catch {
    // telemetry never changes the outcome of the tool call
  }
  return { decision: 'allow' };
}

module.exports = {
  MAX_BYTES,
  KEEP_LINES,
  LOCK_TIMEOUT_MS,
  LOCK_STALE_MS,
  EVENTS_REL: '.maestro/session/monitor-events.jsonl',
  eventsPath,
  lockPath,
  safeTool,
  safeHost,
  safeActor,
  targetPaths,
  projectPaths,
  isPristine,
  logStat,
  lockState,
  acquireLock,
  releaseLock,
  rotate,
  readActor,
  record,
  run,
};
