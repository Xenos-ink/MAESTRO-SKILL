'use strict';

// PHASE-02 — `maestro effort [status|<low|medium|high|max>] [--global] [--note <text>] [--json]`.
// Read-only forms (`maestro effort`, `maestro effort status`) work anywhere,
// including inside agent sessions and outside a project. Mutating forms require
// the owner's terminal (OWNER_TERMINAL_REQUIRED exit 3).

const fs = require('node:fs');

const effort = require('../core/effort.js');
const history = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro effort [status] [--json]',
  '       maestro effort <low|medium|high|max> [--note <text>] [--json]',
  '       maestro effort <low|medium|high|max> --global [--json]',
].join('\n');

function printStatus(root, json) {
  const st = effort.status(root);
  if (json) {
    cli.printJson({
      effort: st.effort,
      source: st.source,
      global: st.global,
      project: st.project,
      set_by: st.set_by,
      ts: st.ts,
      note: st.note,
      ignored: st.ignored,
      event_seq: st.event ? st.event.seq : null,
    });
  } else {
    const extras = [];
    if (st.set_by && st.source === 'project') extras.push(`set by ${st.set_by}${st.ts ? ` at ${st.ts}` : ''}`);
    if (st.note) extras.push(`note: ${st.note}`);
    if (st.ignored) extras.push(st.ignored);
    process.stdout.write(`effort: ${st.effort} (${st.source})${extras.length ? ` — ${extras.join('; ')}` : ''}\n`);
  }
  return 0;
}

function run(ctx) {
  const rest = (ctx && ctx.rest) || [];
  const { opts, positional } = cli.parseOptions(rest, {
    values: ['note'],
    flags: ['global', 'json'],
    command: 'effort',
    usage: USAGE,
  });
  const json = cli.wantsJson(ctx) || Boolean(opts.json);

  if (positional.length > 1) {
    throw cli.usageError('effort', `unexpected argument "${positional[1]}"`, USAGE);
  }

  const target = positional[0];
  if (!target || target === 'status') {
    if (opts.global) throw cli.usageError('effort', '--global requires an effort level', USAGE);
    if (opts.note !== undefined) throw cli.usageError('effort', '--note requires an effort level', USAGE);
    return printStatus(paths.projectRoot(), json);
  }

  if (!effort.LEVELS.includes(target)) {
    throw cli.usageError(
      'effort',
      `invalid effort level "${target}" (expected one of: ${effort.LEVELS.join(', ')})`,
      USAGE,
    );
  }

  if (opts.global) {
    if (opts.note !== undefined) {
      throw cli.usageError('effort', '--note cannot be used with --global', USAGE);
    }
    requireOwnerTerminal('maestro effort --global');
    const res = effort.setGlobalEffort(target);
    if (json) {
      cli.printJson({
        ok: true,
        effort: res.effort,
        scope: 'global',
        path: res.path,
      });
    } else {
      process.stdout.write(`maestro: global effort set to ${res.effort}\n`);
    }
    return 0;
  }

  requireOwnerTerminal('maestro effort');
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) throw history.noProjectError(root);
  const res = effort.setProjectEffort(root, target, { note: opts.note });
  if (json) {
    cli.printJson({
      ok: true,
      effort: res.effort,
      scope: 'project',
      set_by: res.set_by,
      ts: res.ts,
      note: res.note,
      effort_sha256: res.effort_sha256,
      event_seq: res.event ? res.event.seq : null,
    });
  } else {
    process.stdout.write(`maestro: effort set to ${res.effort}${res.note ? ` — ${res.note}` : ''}\n`);
  }
  return 0;
}

module.exports = { name: 'effort', run, usage: USAGE };
