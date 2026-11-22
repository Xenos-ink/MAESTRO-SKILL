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
  return 0;
}

module.exports = { name: 'unlink', run };
