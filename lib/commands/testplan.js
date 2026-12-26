'use strict';

// P10 — `maestro testplan check <file>` (D-006). Stateless: validates a
// TEST-PLAN.md only and never reads mission state (the `findings check`
// pattern). Exit 0 on a good plan; exit 3 TESTPLAN_INVALID for a scenario
// missing a field, with a category outside Automated/UI/Manual, or with a
// non-specific expected result.

const fs = require('node:fs');
const path = require('node:path');

const cli = require('./shared/cli.js');
const testplan = require('../core/testplan.js');

const USAGE = 'usage: maestro testplan check <file>';

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub !== 'check') throw cli.usageError('testplan', undefined, USAGE);
  if (args.length !== 1 || args[0].startsWith('--')) throw cli.usageError('testplan', undefined, USAGE);
  const file = path.resolve(args[0]);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw cli.usageError('testplan check', `${args[0]}: no such file`);
  }
  testplan.validate(file);
  process.stdout.write(`maestro: testplan ok (${args[0]})\n`);
  return 0;
}

module.exports = { name: 'testplan', run, usage: USAGE };
