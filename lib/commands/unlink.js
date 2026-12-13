'use strict';

// P25 — `maestro unlink`: undo `maestro link` (`npm unlink -g maestro-skill`,
// the package.json name). Honours npm's environment like `link`.

const { unlink } = require('./link.js');

function run(ctx) {
  if ((ctx.rest || []).length > 0) {
    const err = new Error('Usage: maestro unlink');
    err.code = 'USAGE';
    throw err;
  }
  const res = unlink();
  if (!res.ok) throw new Error(`unlink failed: ${res.detail}`);
  process.stdout.write(`maestro: unlinked — ${res.detail}\n`);
  for (const skill of res.skills || []) {
    if (skill.state === 'removed') process.stdout.write(`maestro: ${skill.name} unlinked (${skill.path})\n`);
    else if (skill.state === 'kept') process.stdout.write(`maestro: kept ${skill.name} (${skill.path}): ${skill.detail}\n`);
    else process.stderr.write(`maestro: warning: could not unlink ${skill.name} at ${skill.path} (${skill.detail})\n`);
  }
  return 0;
}

module.exports = { name: 'unlink', run };
