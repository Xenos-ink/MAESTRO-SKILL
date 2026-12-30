'use strict';

// PHASE-04 — `maestro guard pause|resume|status [--note <text>] [--json]`.
// pause and resume are owner-terminal only (OWNER_TERMINAL_REQUIRED inside an
// agent session) and backed by hash-chained GUARD_PAUSED/GUARD_RESUMED events.
// status is read-only and allowed inside agent sessions.

const fs = require('node:fs');

const guardPause = require('../core/guard-pause.js');
const history = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const cli = require('./shared/cli.js');

const USAGE = 'usage: maestro guard <pause|resume|status> [--note <text>] [--json]';

function ensureProject(root) {
  if (!fs.existsSync(paths.maestroDir(root))) throw history.noProjectError(root);
}

function runPause(rest, json) {
  const { opts, positional } = cli.parseOptions(rest, {
    values: ['note'],
    flags: ['json'],
    command: 'guard pause',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('guard pause', `unexpected argument "${positional[0]}"`, USAGE);
  requireOwnerTerminal('maestro guard pause');
  const root = paths.projectRoot();
  ensureProject(root);
  const res = guardPause.pause(root, { note: opts.note });
  if (json) {
    cli.printJson({
      ok: true,
      paused: true,
      already_paused: Boolean(res.already_paused),
      set_by: res.set_by,
      ts: res.ts,
      note: res.note,
      pause_sha256: res.pause_sha256 || (res.event && res.event.data ? res.event.data.pause_sha256 : null),
      event_seq: res.event ? res.event.seq : null,
    });
  } else if (res.already_paused) {
    process.stdout.write(`maestro: guard is already paused${res.ts ? ` since ${res.ts}` : ''}${res.note ? ` — ${res.note}` : ''}\n`);
  } else {
    process.stdout.write(`maestro: guard paused${res.note ? ` — ${res.note}` : ''}\n`);
  }
  return 0;
}

function runResume(rest, json) {
  const { opts, positional } = cli.parseOptions(rest, {
    values: ['note'],
    flags: ['json'],
    command: 'guard resume',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('guard resume', `unexpected argument "${positional[0]}"`, USAGE);
  requireOwnerTerminal('maestro guard resume');
  const root = paths.projectRoot();
  ensureProject(root);
  const res = guardPause.resume(root, { note: opts.note });
  if (json) {
    cli.printJson({
      ok: true,
      paused: false,
      already_active: Boolean(res.already_active),
      attributed: res.attributed,
      note: res.note,
      event_seq: res.event ? res.event.seq : null,
    });
  } else if (res.already_active) {
    process.stdout.write('maestro: guard is already active\n');
  } else {
    const suffix = res.attributed.length > 0 ? ` (attributed ${res.attributed.length} path(s) to owner)` : '';
    process.stdout.write(`maestro: guard resumed${suffix}\n`);
  }
  return 0;
}

function runStatus(rest, json) {
  const { positional } = cli.parseOptions(rest, {
    flags: ['json'],
    command: 'guard status',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('guard status', `unexpected argument "${positional[0]}"`, USAGE);
  const root = paths.projectRoot();
  ensureProject(root);
  const st = guardPause.status(root);
  if (json) {
    cli.printJson({
      paused: st.paused,
      set_by: st.set_by,
      ts: st.ts,
      note: st.note,
      ignored: st.ignored,
      event_seq: st.event ? st.event.seq : null,
    });
  } else if (st.paused) {
    process.stdout.write(`guard: paused${st.ts ? ` since ${st.ts}` : ''}${st.note ? ` — ${st.note}` : ''}\n`);
  } else {
    process.stdout.write(`guard: active${st.ignored ? ` (${st.ignored})` : ''}\n`);
  }
  return 0;
}

function run(ctx) {
  const rest = ctx.rest || [];
  const sub = rest[0];
  const json = cli.wantsJson(ctx);
  if (sub === 'pause') return runPause(rest.slice(1), json);
  if (sub === 'resume') return runResume(rest.slice(1), json);
  if (sub === 'status') return runStatus(rest.slice(1), json);
  throw cli.usageError('guard', sub ? `unknown subcommand "${sub}"` : 'missing subcommand', USAGE);
}

module.exports = { name: 'guard', run, usage: USAGE };
