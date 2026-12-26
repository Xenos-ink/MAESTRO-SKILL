'use strict';

// P4 — `maestro contract check <file> [--tier light|specialized|heavy]`
// (master mission §6.5, §6.6, §6.10). Stateless: validates the document only
// and never reads mission state.

const fs = require('node:fs');
const path = require('node:path');

const contract = require('../core/contract.js');
const cli = require('./shared/cli.js');

const USAGE = 'usage: maestro contract check <file> [--tier light|specialized|heavy]';

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub !== 'check') throw cli.usageError('contract', undefined, USAGE);
  const { opts, positional } = cli.parseOptions(args, {
    values: ['tier'],
    command: 'contract check',
    usage: USAGE,
  });
  const tier = opts.tier;
  if (positional.length !== 1) throw cli.usageError('contract check', undefined, USAGE);
  if (tier !== undefined && !contract.TIERS.includes(tier)) {
    throw cli.usageError('contract check', `unknown tier "${tier}"`, USAGE);
  }
  const file = path.resolve(positional[0]);
  if (!fs.existsSync(file)) throw cli.usageError('contract check', `${positional[0]}: no such file`);
  contract.validate(contract.readContract(file), tier);
  process.stdout.write(`maestro: contract ok (${positional[0]}${tier ? `, tier ${tier}` : ''})\n`);
  return 0;
}

module.exports = { name: 'contract', run, usage: USAGE };
