'use strict';

// P4 — `maestro contract check <file> [--tier light|specialized|heavy]`
// (master mission §6.5, §6.6, §6.10). Stateless: validates the document only
// and never reads mission state.

const fs = require('node:fs');
const path = require('node:path');

const contract = require('../core/contract.js');
const state = require('../core/state.js');

const USAGE = 'usage: maestro contract check <file> [--tier light|specialized|heavy]';

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub !== 'check') throw state.usageError(USAGE);
  let tier;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tier' && i + 1 < args.length) tier = args[++i];
    else if (args[i].startsWith('--')) throw state.usageError(`maestro contract: unexpected argument "${args[i]}"\n${USAGE}`);
    else positional.push(args[i]);
  }
  if (positional.length !== 1) throw state.usageError(USAGE);
  if (tier !== undefined && !contract.TIERS.includes(tier)) {
    throw state.usageError(`maestro contract check: unknown tier "${tier}"\n${USAGE}`);
  }
  const file = path.resolve(positional[0]);
  if (!fs.existsSync(file)) throw state.usageError(`maestro contract check: ${positional[0]}: no such file`);
  contract.validate(contract.readContract(file), tier);
  process.stdout.write(`maestro: contract ok (${positional[0]}${tier ? `, tier ${tier}` : ''})\n`);
  return 0;
}

module.exports = { name: 'contract', run };
