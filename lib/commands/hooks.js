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
// read-modify-write of the registry runs under the project lock
// (lib/core/lock.js), the one core lock (ADR-002).

const fs = require('node:fs');
const path = require('node:path');

const doctor = require('../../hooks/doctor.js');
const installer = require('../../hooks/install.js');
const { writeJson } = require('../core/fsx.js');
const { withLock } = require('../core/lock.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'Usage: maestro hooks install [--host <id>] [--dry-run] [--advisory]',
  '       maestro hooks remove  [--host <id>]',
  '       maestro hooks status  [--host <id>]',
  '       maestro hooks restore [--host <id>]',
  `Hosts: ${installer.HOSTS.join(', ')}`,
].join('\n');

const OPTIONS = {
  install: { values: ['host'], flags: ['dry-run', 'advisory'] },
  remove: { values: ['host'], flags: [] },
  status: { values: ['host'], flags: [] },
  restore: { values: ['host'], flags: [] },
};

function out(text) {
  process.stdout.write(`${text}\n`);
}

function parseOptions(sub, args) {
  const { opts, positional } = cli.parseOptions(args, {
    ...OPTIONS[sub],
    command: `hooks ${sub}`,
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError(`hooks ${sub}`, `unexpected argument "${positional[0]}"`, USAGE);
  return opts;
}

const registryFile = () => path.join(paths.globalHome(), 'projects.json');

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
// (never replaced); the whole read-modify-write runs under the project lock
// (lib/core/lock.js), the one core lock (ADR-002).
function updateRegistry(root, host, add) {
  try {
    withLock(root, () => {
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
    });
  } catch (err) {
    process.stderr.write(`maestro: could not update the project registry ${registryFile()}: ${err.message}\n`);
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
  if (!OPTIONS[sub]) throw cli.usageError('hooks', undefined, USAGE);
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

module.exports = { name: 'hooks', order: 30, run, onDefault, usage: USAGE, readRegistry, registryState, forgetProject };
