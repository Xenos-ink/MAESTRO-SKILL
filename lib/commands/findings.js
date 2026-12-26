'use strict';

// P09 — `maestro findings check <dir>` (D-006). Stateless: validates a
// `.maestro/review/<YYYYMMDD-HHMM>/` folder only and never reads mission
// state (the `contract check` pattern). Exit 0 on a good folder; exit 3
// FINDING_INVALID for a finding file missing a section, without a file:line,
// or with a severity outside critical/high/medium/low; exit 3
// FINDINGS_INDEX_MISMATCH when INDEX.md and the F-files disagree.

const fs = require('node:fs');
const path = require('node:path');

const findings = require('../core/findings.js');
const cli = require('./shared/cli.js');

const USAGE = 'usage: maestro findings check <dir>';

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub !== 'check') throw cli.usageError('findings', undefined, USAGE);
  if (args.length !== 1 || args[0].startsWith('--')) throw cli.usageError('findings', undefined, USAGE);
  const dir = path.resolve(args[0]);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw cli.usageError('findings check', `${args[0]}: no such directory`);
  }
  findings.validate(dir);
  process.stdout.write(`maestro: findings ok (${args[0]})\n`);
  return 0;
}

module.exports = { name: 'findings', run, usage: USAGE };
