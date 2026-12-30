'use strict';

// PHASE-03 — `maestro run cleanup`: remove stale entries (dead PID or expired
// expires_at) from .maestro/session/active-runs.json under the project lock.
// Live runs are never removed.

const audit = require('../core/audit.js');
const paths = require('../core/paths.js');
const cli = require('./shared/cli.js');

const USAGE = 'usage: maestro run cleanup [--json]';

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub !== 'cleanup') {
    throw cli.usageError('run', sub ? `unknown subcommand "${sub}"` : undefined, USAGE);
  }
  const { opts, positional } = cli.parseOptions(args, {
    flags: ['json'],
    command: 'run cleanup',
    usage: USAGE,
  });
  if (positional.length > 0) {
    throw cli.usageError('run cleanup', `unexpected argument "${positional[0]}"`, USAGE);
  }
  const json = Boolean(opts.json || (ctx.flags && ctx.flags.json));
  const root = paths.projectRoot();
  const { live, removed } = audit.pruneStaleActiveRuns(root);
  if (json) {
    cli.printJson({
      ok: true,
      removed: removed.length,
      remaining: live.length,
      removed_run_ids: removed.map((r) => (r && typeof r.run_id === 'string' ? r.run_id : null)),
      live_run_ids: live.map((r) => (r && typeof r.run_id === 'string' ? r.run_id : null)),
    });
  } else {
    process.stdout.write(
      `maestro: removed ${removed.length} stale run(s); ${live.length} live run(s) remaining\n`,
    );
  }
  return 0;
}

module.exports = { name: 'run', run, usage: USAGE };
