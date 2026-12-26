'use strict';

// P25 — `maestro unlink`: undo `maestro link` (`npm unlink -g maestro-skill`,
// the package.json name). Honours npm's environment like `link`.

const { requireOwnerTerminal } = require('../core/owner.js');
const { unlink } = require('./link.js');
const cli = require('./shared/cli.js');

// Every bundled-skill link this run touched, one line each: the removed ones
// on stdout, the kept and the failed ones named too.
function reportSkills(skills) {
  for (const skill of skills || []) {
    if (skill.state === 'removed') process.stdout.write(`maestro: ${skill.name} unlinked (${skill.path})\n`);
    else if (skill.state === 'kept') process.stdout.write(`maestro: kept ${skill.name} (${skill.path}): ${skill.detail}\n`);
    else process.stderr.write(`maestro: warning: could not unlink ${skill.name} at ${skill.path} (${skill.detail})\n`);
  }
}

function run(ctx) {
  requireOwnerTerminal('maestro unlink');
  const rest = ctx.rest || [];
  if (rest.length > 0) throw cli.usageError('unlink', `unexpected argument "${rest[0]}"`, 'Usage: maestro unlink');
  const res = unlink();
  // F-022: the bundled-skill links are removed before npm runs, so a failing
  // npm must not hide the links that are already gone.
  if (!res.ok) {
    reportSkills(res.skills);
    throw new Error(`unlink failed: ${res.detail}`);
  }
  process.stdout.write(`maestro: unlinked — ${res.detail}\n`);
  reportSkills(res.skills);
  return 0;
}

module.exports = { name: 'unlink', run, usage: 'Usage: maestro unlink' };
