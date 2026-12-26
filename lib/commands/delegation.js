'use strict';

// D-002 — `maestro delegation native`: turn the owner's persistent CLI
// delegation setting off. The owner's terminal only (OWNER_TERMINAL_REQUIRED
// inside an agent session); it writes <root>/.maestro/project/delegation.json
// and resets the session record to native. The agent has no command that
// turns -d on: only `maestro -d` from the owner's terminal (and the
// UserPromptSubmit grant) do.

const fs = require('node:fs');

const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const cli = require('./shared/cli.js');
const session = require('./session.js');

const USAGE = 'usage: maestro delegation native';

function run(ctx) {
  const rest = ctx.rest || [];
  if (rest.length !== 1 || rest[0] !== 'native') throw cli.usageError('delegation', undefined, USAGE);
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) throw cli.usageError('delegation', `no project initialized at ${root} (run "maestro init")`);
  requireOwnerTerminal('maestro delegation native');
  session.disableOwner(root);
  process.stdout.write('maestro: CLI delegation is off; heavy tasks run on native subagents.\n');
  return 0;
}

module.exports = { name: 'delegation', run, usage: USAGE };
