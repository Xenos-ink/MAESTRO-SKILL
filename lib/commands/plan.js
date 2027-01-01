'use strict';

// P3 — `maestro plan submit`, `maestro plan approve --by owner --note "<owner
// words>"`, `maestro plan freeze` (master mission §6.3).

const paths = require('../core/paths.js');
const plan = require('../core/plan.js');
const cli = require('./shared/cli.js');
const { planPath } = require('../core/gates-plan.js');
const { guidance, queryFile } = require('../core/learning-workflow.js');

const USAGE = [
  'usage: maestro plan submit',
  '       maestro plan approve --by owner --note "<owner words>"',
  '       maestro plan freeze',
  '       maestro plan revise --by owner --note "<owner words>"',
].join('\n');

function parseApprove(args) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['by', 'note'],
    command: 'plan approve',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('plan approve', `unexpected argument "${positional[0]}"`, USAGE);
  if (opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
    throw cli.usageError('plan approve', '--by owner and a non-empty --note are required', USAGE);
  }
  return opts;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();

  if (sub === 'submit' && args.length === 0) {
    guidance(root, 'planning', queryFile(planPath(root)), ['.maestro/project/PLAN.md']);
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
  throw cli.usageError('plan', undefined, USAGE);
}

module.exports = { name: 'plan', run, usage: USAGE };
