'use strict';

// Track A1-04 — one exclusive lock per project around every read-modify-write
// of history.jsonl and state.json (history.appendEvent, state.transition), so
// two maestro processes never append the same seq. The lock is the file
// .maestro/project/.lock, created with 'wx' (fails if it exists) and holding
// "<pid> <token>". A waiter retries with a short sleep and gives up after
// TIMEOUT_MS with LOCK_TIMEOUT. A lock whose pid is no longer running (a
// killed process) or that is older than STALE_MS (pid reused) is removed. A
// create the folder refuses (EPERM/EACCES with no lock file) is rethrown.
// Re-entrant within one process. Node built-ins only.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { sleep, retryBusy } = require('./fsx.js');
const paths = require('./paths.js');

const TIMEOUT_MS = 10000;
const STALE_MS = 60000;

const held = new Set();

const lockPath = (root) => path.join(paths.projectDir(root), '.lock');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // exists, owned by another user
  }
}

// Legacy project-lock reclamation. A token comparison followed by unlink is
// not atomic, so this must never be used for explicit store locks.
function clearIfStale(file) {
  let text;
  let age;
  try {
    text = fs.readFileSync(file, 'utf8');
    age = Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return; // gone or unreadable: the next attempt decides
  }
  const pid = Number.parseInt(text, 10); // NaN while the holder is still writing it
  if (pid > 0 && alive(pid)) {
    if (age < STALE_MS) return;
  } else if (!(pid > 0) && age < STALE_MS) {
    return;
  }
  try {
    // Best-effort check for the legacy project lock.
    if (fs.readFileSync(file, 'utf8') === text) fs.rmSync(file, { force: true });
  } catch {
    // gone or busy: the next attempt decides
  }
}

// Consecutive EPERM/EACCES/EBUSY creates with no lock file present after which
// the folder is taken to refuse the create (read-only, denied ACL) and the
// error is rethrown; fewer only cover Windows' pending-delete window.
const REFUSED_TRIES = 5;

function acquire(file, options = {}) {
  const token = `${process.pid} ${crypto.randomUUID()}`;
  const deadline = Date.now() + TIMEOUT_MS;
  let refused = 0;
  for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
    let failure;
    try {
      const fd = fs.openSync(file, 'wx');
      try {
        fs.writeSync(fd, token);
      } finally {
        fs.closeSync(fd);
      }
      return token;
    } catch (err) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      failure = err;
    }
    refused = failure.code !== 'EEXIST' && !fs.existsSync(file) ? refused + 1 : 0;
    if (refused >= REFUSED_TRIES) throw failure;
    if (options.reclaim !== false) clearIfStale(file);
    if (Date.now() >= deadline) {
      const why =
        failure.code === 'EEXIST'
          ? options.reclaim === false ? `lock file ${file} still exists` : `another maestro command holds ${file}`
          : `could not create ${file} (${failure.code}; check the permissions on that file and folder)`;
      const recovery = options.reclaim === false
        ? 'retry after the holder exits; for an abandoned lock, stop all store users and follow the offline recovery procedure in references/learning.md'
        : 'retry, or delete the file if no maestro command is running';
      const err = new Error(`${why} (waited ${TIMEOUT_MS / 1000} s); ${recovery}`);
      err.code = 'GATE';
      err.gate = 'LOCK_TIMEOUT';
      throw err;
    }
    sleep(wait + Math.floor(Math.random() * wait));
  }
}

function release(file, token) {
  try {
    if (fs.readFileSync(file, 'utf8') === token) retryBusy(() => fs.rmSync(file, { force: true }));
  } catch {
    // Already gone or left behind. Store locks require offline owner recovery.
  }
}

// Runs fn() while holding the project lock; the lock is released on every path.
function withLock(root, fn) {
  const file = path.resolve(lockPath(root));
  // Re-entrant; and no project directory means nothing to guard (fn reports it).
  if (held.has(file) || !fs.existsSync(path.dirname(file))) return fn();
  const token = acquire(file);
  held.add(file);
  try {
    return fn();
  } finally {
    held.delete(file);
    release(file, token);
  }
}

// Runs fn() while holding a lock at an explicit path (a stable per-store lock
// for the two learning stores). The parent directory must already exist: the
// caller creates the validated store directory first and a missing lock
// parent is refused instead of bypassed. Re-entrant within one process.
function withFileLock(file, fn) {
  const abs = path.resolve(file);
  if (held.has(abs)) return fn();
  const parent = path.dirname(abs);
  if (!fs.existsSync(parent)) {
    const err = new Error(`lock directory ${parent} does not exist; create the validated store directory before locking`);
    err.code = 'LOCK_NO_PARENT';
    throw err;
  }
  // No waiter may unlink this file. Even a dead PID cannot make a separate
  // read and unlink atomic against another process acquiring a fresh lock.
  const token = acquire(abs, { reclaim: false });
  held.add(abs);
  try {
    return fn();
  } finally {
    held.delete(abs);
    release(abs, token);
  }
}

module.exports = { TIMEOUT_MS, STALE_MS, lockPath, withLock, withFileLock };
