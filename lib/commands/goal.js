'use strict';

// P3/P4 — `maestro goal check <file>` (D-001): validates a GOAL.md and traces
// every success criterion to a non-accepted phase's `## Goal criteria`.
// Unlike `questions check`, the file path is an argument, so the check works
// before the goal is installed as .maestro/project/GOAL.md.

const fs = require('node:fs');
const path = require('node:path');

const goal = require('../core/goal.js');
const cli = require('./shared/cli.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');
const { guidance, queryFile } = require('../core/learning-workflow.js');

const USAGE = 'usage: maestro goal check <file>';

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub !== 'check' || args.length !== 1 || args[0].startsWith('--')) throw cli.usageError('goal', undefined, USAGE);
  const root = paths.projectRoot();
  state.load(root); // TAMPER_DETECTED before anything else
  const file = path.resolve(args[0]);
  if (!fs.existsSync(file)) throw cli.usageError('goal check', `${args[0]}: no such file`);
  guidance(root, 'goal', queryFile(file), [args[0]]);
  goal.check(root, file);
  process.stdout.write(`maestro: goal ok (${args[0]})\n`);
  return 0;
}

module.exports = { name: 'goal', run, usage: USAGE };
