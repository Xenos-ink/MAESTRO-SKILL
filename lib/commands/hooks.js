'use strict';

// P10 — `maestro hooks ...` (hooks/install.js does the work):
//   hooks install [--host <id>] [--dry-run] [--advisory]
//   hooks remove  [--host <id>]
//   hooks status  [--host <id>]          (read-only)
//   hooks restore [--host <id>]
// Host: --host, else env MAESTRO_HOST, else claude-code; any other id exits 2
// with UNSUPPORTED_ENGINE. onDefault (order 30): bare `maestro -h` installs
// for that host.

const doctor = require('../../hooks/doctor.js');
const installer = require('../../hooks/install.js');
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

function doInstall(host, { dryRun = false, advisory = false } = {}) {
  const res = installer.install(paths.projectRoot(), host, { dryRun, advisory });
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

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (!OPTIONS[sub]) throw usageError(USAGE);
  const opts = parseOptions(sub, args);
  const host = installer.resolveHost(opts.host);
  if (sub === 'install') return doInstall(host, { dryRun: opts['dry-run'], advisory: opts.advisory });
  if (sub === 'status') {
    const fact = doctor.inspect(paths.projectRoot(), host);
    out(`${host}: ${fact.state} (${fact.config})${fact.detail ? ` — ${fact.detail}` : ''}`);
    return 0;
  }
  if (sub === 'remove') {
    const res = installer.remove(paths.projectRoot(), host);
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

module.exports = { name: 'hooks', order: 30, run, onDefault };
