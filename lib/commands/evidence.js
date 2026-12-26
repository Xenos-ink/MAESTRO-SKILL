'use strict';

// P4 — `maestro evidence record <task-id> --file <f> --as <name>` and
// `maestro evidence show <task-id> [--full]` (master mission §6.4 partial
// retrieval: at most 20 lines plus file paths; --full at most 200 lines).

const fs = require('node:fs');
const path = require('node:path');

const evidence = require('../core/evidence.js');
const cli = require('./shared/cli.js');
const paths = require('../core/paths.js');
const phases = require('../core/phases.js');
const state = require('../core/state.js');

const USAGE = [
  'usage: maestro evidence record <task-id> --file <f> --as <name>',
  '       maestro evidence show <task-id> [--full]',
].join('\n');

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  const { opts, positional } = cli.parseOptions(args, {
    values: ['file', 'as'],
    flags: ['full'],
    command: 'evidence',
    usage: USAGE,
  });
  if (positional.length !== 1) throw cli.usageError('evidence', undefined, USAGE);
  state.load(root); // TAMPER_DETECTED before anything else
  const task = phases.getTask(phases.load(root), positional[0]);

  if (sub === 'record' && opts.file && opts.as && !opts.full) {
    const file = path.resolve(opts.file);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw cli.usageError('evidence record', `--file ${opts.file}: no such file`);
    const rec = evidence.record(root, task, file, opts.as);
    process.stdout.write(`maestro: evidence "${opts.as}" recorded at ${rec.path} (sha256 ${rec.sha256})\n`);
    return 0;
  }
  if (sub === 'show' && !opts.file && !opts.as) {
    process.stdout.write(`${evidence.showLines(root, task, { full: Boolean(opts.full) }).join('\n')}\n`);
    return 0;
  }
  throw cli.usageError('evidence', undefined, USAGE);
}

module.exports = { name: 'evidence', run, usage: USAGE };
