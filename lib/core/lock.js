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

// Removes the lock file when it was left by a dead or too-old holder.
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
  if (age < STALE_MS && (!(pid > 0) || alive(pid))) return;
  try {
    // Re-read: remove only the lock that was judged stale, not a new holder's.
    if (fs.readFileSync(file, 'utf8') === text) fs.rmSync(file, { force: true });
  } catch {
    // gone or busy: the next attempt decides
  }
}

// Consecutive EPERM/EACCES/EBUSY creates with no lock file present after which
// the folder is taken to refuse the create (read-only, denied ACL) and the
// error is rethrown; fewer only cover Windows' pending-delete window.
const REFUSED_TRIES = 5;

function acquire(file) {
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
    clearIfStale(file);
    if (Date.now() >= deadline) {
      const why =
        failure.code === 'EEXIST'
          ? `another maestro command holds ${file}`
          : `could not create ${file} (${failure.code}; check the permissions on that file and folder)`;
      const err = new Error(`${why} (waited ${TIMEOUT_MS / 1000} s); retry, or delete the file if no maestro command is running`);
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
    // already gone, or left behind: a later waiter clears it as stale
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

module.exports = { TIMEOUT_MS, STALE_MS, lockPath, withLock };
