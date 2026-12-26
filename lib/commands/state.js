'use strict';

// P2 — `maestro state show` and `maestro state transition <to> --reason <text>`.
// Both verify the history chain first (TAMPER_DETECTED, exit 3).

const paths = require('../core/paths.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const USAGE = 'usage: maestro state show | maestro state transition <to> --reason <text>';

function parseTransition(args) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['reason'],
    command: 'state transition',
    usage: USAGE,
  });
  if (positional.length !== 1) {
    throw cli.usageError('state transition', `unexpected argument "${positional[1] || positional[0] || ''}"; ${USAGE}`);
  }
  const to = positional[0];
  if (!opts.reason || !opts.reason.trim()) {
    throw cli.usageError('state transition', `<to> and --reason <text> are required; ${USAGE}`);
  }
  return { to, reason: opts.reason };
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  const { state: current } = state.load(root); // TAMPER_DETECTED before anything else

  if (sub === 'show' && args.length === 0) {
    cli.printJson(current);
    return 0;
  }
  if (sub === 'transition') {
    const { to, reason } = parseTransition(args);
    const next = state.transition(root, to, reason);
    process.stdout.write(`maestro: state ${next.state}\n`);
    return 0;
  }
  throw cli.usageError('state', undefined, USAGE);
}

module.exports = { name: 'state', run, usage: USAGE };
