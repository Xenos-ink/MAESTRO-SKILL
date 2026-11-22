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

const fs = require('node:fs');
const path = require('node:path');

const doctor = require('../../hooks/doctor.js');
const installer = require('../../hooks/install.js');
const { appendJsonl, writeJson } = require('../core/fsx.js');
const { gateError } = require('../core/history.js');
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

// The registry's well-formed entries; [] when the file is absent or unreadable.
function readRegistry() {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(registryFile(), 'utf8'));
  } catch {
    return [];
  }
  const list = doc && Array.isArray(doc.projects) ? doc.projects : [];
  return list.filter((p) => p && typeof p.root === 'string' && Array.isArray(p.hosts));
}

// Adds (add=true) or drops host for the project at root. A registry failure
// never changes the outcome of the hooks command; it is reported on stderr.
function updateRegistry(root, host, add) {
  try {
    const projects = readRegistry();
    let entry = projects.find((p) => paths.norm(p.root) === paths.norm(root));
    if (!entry && !add) return;
    if (!entry) {
      entry = { root: path.resolve(root), hosts: [] };
      projects.push(entry);
    }
    entry.hosts = entry.hosts.filter((h) => h !== host);
    if (add) entry.hosts.push(host);
    const kept = projects.filter((p) => p.hosts.length > 0);
    writeJson(registryFile(), { projects: kept });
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
  if (host === 'codex') installer.CODEX_STEPS.forEach((line) => out(line));
  if (host === 'kimi-code') out(`maestro: ${installer.KIMI_WARNING}`);
  return 0;
}

// Round 3 R4: removing or weakening the hooks is the owner's act. Inside an
// agent session (any non-empty marker below; the non-Claude ones are best
// effort) `hooks remove`, `hooks restore` and `hooks install --advisory`
// refuse OWNER_TERMINAL_REQUIRED, however the command line was spelled.
// MAESTRO_OWNER_TERMINAL=1 is the owner escape, logged to guard.log.
const SESSION_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
];

function assertOwnerTerminal(sub, opts, env = process.env) {
  if (!(sub === 'remove' || sub === 'restore' || (sub === 'install' && opts.advisory))) return;
  requireOwnerTerminal(`maestro hooks ${sub}${opts.advisory ? ' --advisory' : ''}`, env);
}

// The owner-terminal rule itself, shared with `maestro update` (P25): refuse
// `what` inside an agent session unless MAESTRO_OWNER_TERMINAL=1.
function requireOwnerTerminal(what, env = process.env) {
  const markers = SESSION_MARKERS.filter((key) => typeof env[key] === 'string' && env[key] !== '');
  if (markers.length === 0) return;
  if (env.MAESTRO_OWNER_TERMINAL === '1') {
    try {
      const dir = paths.maestroDir(paths.projectRoot());
      if (!fs.existsSync(dir)) return; // no project: nothing to log into
      appendJsonl(path.join(dir, 'audit', 'guard.log'), {
        ts: new Date().toISOString(),
        decision: 'allow',
        code: 'MAESTRO_OWNER_TERMINAL',
        command: what,
        markers,
      });
    } catch {
      // logging must never change the outcome
    }
    return;
  }
  throw gateError(
    'OWNER_TERMINAL_REQUIRED',
    `${what} runs only from the owner's own terminal, not inside an agent session (${markers.join(', ')} set); the owner may set MAESTRO_OWNER_TERMINAL=1`,
  );
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (!OPTIONS[sub]) throw usageError(USAGE);
  const opts = parseOptions(sub, args);
  const host = installer.resolveHost(opts.host); // usage errors first (exit 2)
  assertOwnerTerminal(sub, opts);
  if (sub === 'install') return doInstall(host, { dryRun: opts['dry-run'], advisory: opts.advisory });
  if (sub === 'status') {
    const fact = doctor.inspect(paths.projectRoot(), host);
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

// Bare `maestro -h`: install for the detected host.
function onDefault(ctx) {
  if (!ctx.flags || !ctx.flags.hooks) return undefined;
  doInstall(installer.resolveHost());
  return undefined;
}

module.exports = { name: 'hooks', order: 30, run, onDefault, requireOwnerTerminal, readRegistry, forgetProject };
