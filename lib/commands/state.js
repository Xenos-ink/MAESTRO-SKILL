'use strict';

// P2 — `maestro state show` and `maestro state transition <to> --reason <text>`.
// Both verify the history chain first (TAMPER_DETECTED, exit 3).

const paths = require('../core/paths.js');
const state = require('../core/state.js');

const USAGE = 'usage: maestro state show | maestro state transition <to> --reason <text>';

function parseTransition(args) {
  let to = null;
  let reason = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--reason') {
      reason = args[++i];
    } else if (to === null && !args[i].startsWith('-')) {
      to = args[i];
    } else {
      throw state.usageError(`maestro state transition: unexpected argument "${args[i]}"; ${USAGE}`);
    }
  }
  if (!to || !reason || !reason.trim()) {
    throw state.usageError(`maestro state transition: <to> and --reason <text> are required; ${USAGE}`);
  }
  return { to, reason };
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  const { state: current } = state.load(root); // TAMPER_DETECTED before anything else

  if (sub === 'show' && args.length === 0) {
    process.stdout.write(`${JSON.stringify(current, null, 2)}\n`);
    return 0;
  }
  if (sub === 'transition') {
    const { to, reason } = parseTransition(args);
    const next = state.transition(root, to, reason);
    process.stdout.write(`maestro: state ${next.state}\n`);
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'state', run };
