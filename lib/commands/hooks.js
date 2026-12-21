'use strict';

// P10 — `maestro hooks ...` (hooks/install.js does the work):
//   hooks install [--host <id>] [--dry-run] [--advisory]
//   hooks remove  [--host <id>]
//   hooks status  [--host <id>]          (read-only)
//   hooks restore [--host <id>]
// Host: --host, else env MAESTRO_HOST, else claude-code; any other id exits 2
// with UNSUPPORTED_ENGINE. onDefault (order 30): bare `maestro -h` installs
// for that host.
// P27 — the project registry <MAESTRO_HOME>/projects.json,
// {"projects": [{"root", "hosts": [...]}]}: every successful install records
// the project root with its host (one entry per project, one occurrence per
// host); `hooks remove` drops the host and the entry once no host is left.
// `maestro uninstall` reads it to find every project carrying our hooks.
// F-020: an absent registry is an empty registry, but an unreadable or
// malformed one is reported and never replaced, and the whole
// read-modify-write of the registry runs under one lock.

const fs = require('node:fs');
const path = require('node:path');

const doctor = require('../../hooks/doctor.js');
const installer = require('../../hooks/install.js');
const { writeJson, sleep } = require('../core/fsx.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');

const USAGE = [
  'Usage: maestro hooks install [--host <id>] [--dry-run] [--advisory]',
  '       maestro hooks remove  [--host <id>]',
  '       maestro hooks status  [--host <id>]',
  '       maestro hooks restore [--host <id>]',
  `Hosts: ${installer.HOSTS.join(', ')}`,
].join('\n');

const OPTIONS = {
  install: ['--host', '--dry-run', '--advisory'],
  remove: ['--host'],
  status: ['--host'],
  restore: ['--host'],
};

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function out(text) {
  process.stdout.write(`${text}\n`);
}

function parseOptions(sub, args) {
  const opts = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!OPTIONS[sub].includes(arg)) throw usageError(`maestro hooks ${sub}: unexpected argument "${arg}"\n${USAGE}`);
    if (arg === '--host') {
      if (i + 1 >= args.length) throw usageError(`maestro hooks ${sub}: --host needs a value\n${USAGE}`);
      opts.host = args[(i += 1)];
    } else {
      opts[arg.slice(2)] = true;
    }
  }
  return opts;
}

const registryFile = () => path.join(paths.globalHome(), 'projects.json');
const registryLockFile = () => `${registryFile()}.lock`;

// F-020: one exclusive lock around the WHOLE read-modify-write of the
// registry (the lock file sits next to it), so two concurrent installs cannot
// lose each other's entry. A live lock is waited for (bounded); a lock left
// behind by a dead holder is reported and left in place — removing it is the
// owner's act, because a waiter cannot tell a dead lock from a live one that
// another waiter already replaced.
const LOCK_TIMEOUT_MS = 10000;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // exists, owned by another user
  }
}

// The pid recorded in the lock file: 0 when the holder is not known yet (the
// file was just created and its pid not written yet), null when the lock is
// gone (released while we looked).
function lockHolder(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { pid: 0 };
  }
  const pid = Number.parseInt(String(text).trim(), 10);
  return { pid: Number.isFinite(pid) && pid > 0 ? pid : 0 };
}

function acquireRegistryLock() {
  const file = registryLockFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(file, 'wx');
      try {
        fs.writeSync(fd, `${process.pid}`);
      } finally {
        fs.closeSync(fd);
      }
      return file;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const holder = lockHolder(file);
      // A lock whose holder is dead is stale. It is never removed here: a
      // check-then-delete would take away the fresh lock of a waiter that
      // already took the stale one over.
      if (holder && holder.pid > 0 && !alive(holder.pid)) {
        const stale = new Error(
          `the project registry lock ${file} was left by a dead process (pid ${holder.pid}); remove it yourself when no maestro command is running, then retry`,
        );
        stale.code = 'GATE';
        stale.gate = 'LOCK_STALE';
        throw stale;
      }
      if (Date.now() >= deadline) {
        const err2 = new Error(
          `another maestro command holds the project registry lock ${file}; retry when it finishes`,
        );
        err2.code = 'GATE';
        err2.gate = 'LOCK_TIMEOUT';
        throw err2;
      }
      if (holder === null) continue; // released while we looked: try at once
      sleep(50);
    }
  }
}

function releaseRegistryLock(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // gone, or left behind: a later waiter reports it as stale
  }
}

// F-020: what is wrong with one registry row, or null when the row is a
// project entry (a root path and a list of host ids).
function entryProblem(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'it is not an entry';
  if (typeof entry.root !== 'string' || entry.root === '') return 'its root is not a path';
  if (!Array.isArray(entry.hosts)) return 'its hosts is not a list';
  if (!entry.hosts.every((h) => typeof h === 'string')) return 'its hosts holds a value that is not a host id';
  return null;
}

// F-020: the registry's state. 'absent' is an empty registry (normal);
// 'unreadable' (it cannot be read) and 'malformed' (it is not a registry, or
// it holds a row that is not a project entry) are reported and never
// replaced. {state, file, entries, reason}.
function registryState() {
  const file = registryFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { state: 'absent', file, entries: [] };
    return { state: 'unreadable', file, entries: [], reason: err.message };
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return { state: 'malformed', file, entries: [], reason: err.message, text };
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.projects)) {
    return { state: 'malformed', file, entries: [], reason: 'it is not a project registry', text };
  }
  const list = doc.projects;
  // Every row is checked before anything is written: one row that is not a
  // project entry makes the whole registry malformed, so a later update can
  // never drop the rows it does not understand.
  for (let i = 0; i < list.length; i += 1) {
    const problem = entryProblem(list[i]);
    if (problem) {
      return {
        state: 'malformed',
        file,
        entries: [],
        reason: `entry ${i + 1} is not a project entry (${problem})`,
        text,
      };
    }
  }
  return { state: 'ok', file, text, entries: list };
}

// The registry's well-formed entries; [] when the file is absent, and [] when
// it cannot be read (the state is reported by registryState).
function readRegistry() {
  return registryState().entries;
}

// A copy of the registry's exact bytes; an older backup is never overwritten.
function backupRegistry(file) {
  let target = `${file}.bak`;
  let n = 1;
  while (fs.existsSync(target)) {
    target = `${file}.bak.${n}`;
    n += 1;
  }
  fs.copyFileSync(file, target);
  return target;
}

// Adds (add=true) or drops host for the project at root. A registry failure
// never changes the outcome of the hooks command; it is reported on stderr.
// F-020: an unreadable or malformed registry is reported and left unchanged
// (never replaced); the whole read-modify-write runs under the lock.
function updateRegistry(root, host, add) {
  let lock;
  try {
    lock = acquireRegistryLock();
  } catch (err) {
    process.stderr.write(`maestro: could not update the project registry ${registryFile()}: ${err.message}\n`);
    return;
  }
  try {
    const state = registryState();
    if (state.state !== 'absent' && state.state !== 'ok') {
      let backup = null;
      try {
        backup = backupRegistry(state.file);
      } catch {
        // the bytes could not be copied; the file is left unchanged anyway
      }
      const where = backup ? `its bytes are kept at ${backup}` : 'its bytes are left in place';
      process.stderr.write(
        `maestro: the project registry ${state.file} is ${state.state} (${state.reason}); it was left unchanged and ${where}\n`,
      );
      return;
    }
    const projects = state.entries;
    let entry = projects.find((p) => paths.norm(p.root) === paths.norm(root));
    if (!entry && !add) return;
    if (!entry) {
      entry = { root: path.resolve(root), hosts: [] };
      projects.push(entry);
    }
    entry.hosts = entry.hosts.filter((h) => h !== host);
    if (add) entry.hosts.push(host);
    // Every row that was there is kept as it was; only the entry that lost its
    // last host is dropped.
    const kept = projects.filter((p) => p !== entry || entry.hosts.length > 0);
    writeJson(registryFile(), { projects: kept });
  } catch (err) {
    process.stderr.write(`maestro: could not update the project registry ${registryFile()}: ${err.message}\n`);
  } finally {
    releaseRegistryLock(lock);
  }
}

const recordProject = (root, host) => updateRegistry(root, host, true);
const forgetProject = (root, host) => updateRegistry(root, host, false);

function doInstall(host, { dryRun = false, advisory = false } = {}) {
  const res = installer.install(paths.projectRoot(), host, { dryRun, advisory });
  if (!dryRun) recordProject(paths.projectRoot(), host);
  if (dryRun) {
    out(`maestro: dry run — nothing written. ${host} would ${res.changed ? 'write' : 'leave unchanged'} ${res.config}`);
    if (res.backedUp) out(`maestro: dry run — the original would be backed up to ${res.backup}`);
    out(res.content.replace(/\n$/, ''));
  } else {
    out(`maestro: hooks ${res.changed ? 'installed' : 'already up to date'} for ${host} (${res.config})`);
    if (res.backedUp) out(`maestro: original config backed up to ${res.backup}`);
    if (advisory) out('maestro: advisory mode recorded for the guard');
    if (host === 'opencode') out('maestro: the OpenCode plugin is EXPERIMENTAL (guard + audit only; restore is manual)');
  }
  if (host === 'codex') {
    if (!dryRun) {
      const fact = doctor.inspect(paths.projectRoot(), host, { runtime: true });
      out(`codex hooks: ${fact.detail || fact.state}`);
      if (fact.runtime === 'trusted') return 0;
    }
    installer.CODEX_STEPS.forEach((line) => out(line));
  }
  if (host === 'kimi-code') out(`maestro: ${installer.KIMI_WARNING}`);
  return 0;
}

// Round 3 R4: removing or weakening the hooks is the owner's act. Inside an
// agent session (any non-empty marker of lib/core/owner.js; the non-Claude
// ones are best effort) `hooks remove`, `hooks restore` and `hooks install
// --advisory` refuse OWNER_TERMINAL_REQUIRED, however the command line was
// spelled. MAESTRO_OWNER_TERMINAL=1 is the owner escape, logged to guard.log.
function assertOwnerTerminal(sub, opts, env = process.env) {
  if (!(sub === 'remove' || sub === 'restore' || (sub === 'install' && opts.advisory))) return;
  requireOwnerTerminal(`maestro hooks ${sub}${opts.advisory ? ' --advisory' : ''}`, env);
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (!OPTIONS[sub]) throw usageError(USAGE);
  const opts = parseOptions(sub, args);
  const host = installer.resolveHost(opts.host); // usage errors first (exit 2)
  assertOwnerTerminal(sub, opts);
  if (sub === 'install') return doInstall(host, { dryRun: opts['dry-run'], advisory: opts.advisory });
  if (sub === 'status') {
    const fact = doctor.inspect(paths.projectRoot(), host, { runtime: true });
    out(`${host}: ${fact.state} (${fact.config})${fact.detail ? ` — ${fact.detail}` : ''}`);
    return 0;
  }
  if (sub === 'remove') {
    const res = installer.remove(paths.projectRoot(), host);
    forgetProject(paths.projectRoot(), host);
    out(`maestro: ${res.changed ? 'removed our hooks' : 'no hooks of ours'} for ${host} (${res.config}); foreign entries untouched`);
    return 0;
  }
  const res = installer.restore(paths.projectRoot(), host);
  out(`maestro: restored ${res.config} for ${host} from ${res.backup}`);
  return 0;
}

// Bare `maestro -h`: install for the selected host.
function onDefault(ctx) {
  if (!ctx.flags || !ctx.flags.hooks) return undefined;
  doInstall(installer.resolveHost(ctx.flags.host));
  return undefined;
}

module.exports = { name: 'hooks', order: 30, run, onDefault, readRegistry, registryState, forgetProject };
