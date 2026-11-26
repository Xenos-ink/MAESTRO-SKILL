'use strict';

// P3 — `maestro plan submit`, `maestro plan approve --by owner --note "<owner
// words>"`, `maestro plan freeze` (master mission §6.3).

const paths = require('../core/paths.js');
const plan = require('../core/plan.js');
const state = require('../core/state.js');

const USAGE = [
  'usage: maestro plan submit',
  '       maestro plan approve --by owner --note "<owner words>"',
  '       maestro plan freeze',
  '       maestro plan revise --by owner --note "<owner words>"',
].join('\n');

function parseApprove(args) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--by' || args[i] === '--note') && i + 1 < args.length) opts[args[i].slice(2)] = args[++i];
    else throw state.usageError(`maestro plan approve: unexpected argument "${args[i]}"\n${USAGE}`);
  }
  if (opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
    throw state.usageError(`maestro plan approve: --by owner and a non-empty --note are required\n${USAGE}`);
  }
  return opts;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();

  if (sub === 'submit' && args.length === 0) {
    const { open } = plan.submit(root);
    process.stdout.write(`maestro: plan submitted for review (${open.length} open question(s))\n`);
    return 0;
  }
  if (sub === 'approve') {
    const { note } = parseApprove(args);
    plan.approve(root, note);
    process.stdout.write('maestro: plan approved (state plan_approved)\n');
    return 0;
  }
  if (sub === 'revise') {
    const { note } = parseApprove(args);
    const { revision, archive } = plan.revise(root, note);
    process.stdout.write(
      `maestro: plan reopened as revision ${revision} (state planning, plan draft); the frozen plan is archived in ${archive}. Edit PLAN.md, revise or add phases, then submit, discuss and approve again.\n`,
    );
    return 0;
  }
  if (sub === 'freeze' && args.length === 0) {
    const next = plan.freeze(root);
    process.stdout.write(`maestro: plan frozen (PLAN.md sha256 ${next.frozen.plan_sha256})\n`);
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'plan', run };
