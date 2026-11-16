'use strict';

// P4 — `maestro evidence record <task-id> --file <f> --as <name>` and
// `maestro evidence show <task-id> [--full]` (master mission §6.4 partial
// retrieval: at most 20 lines plus file paths; --full at most 200 lines).

const fs = require('node:fs');
const path = require('node:path');

const evidence = require('../core/evidence.js');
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
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--full') opts.full = true;
    else if ((args[i] === '--file' || args[i] === '--as') && i + 1 < args.length) opts[args[i].slice(2)] = args[++i];
    else if (args[i].startsWith('--')) throw state.usageError(`maestro evidence: unexpected argument "${args[i]}"\n${USAGE}`);
    else positional.push(args[i]);
  }
  if (positional.length !== 1) throw state.usageError(USAGE);
  state.load(root); // TAMPER_DETECTED before anything else
  const task = phases.getTask(phases.load(root), positional[0]);

  if (sub === 'record' && opts.file && opts.as && !opts.full) {
    const file = path.resolve(opts.file);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw state.usageError(`maestro evidence record: --file ${opts.file}: no such file`);
    const rec = evidence.record(root, task, file, opts.as);
    process.stdout.write(`maestro: evidence "${opts.as}" recorded at ${rec.path} (sha256 ${rec.sha256})\n`);
    return 0;
  }
  if (sub === 'show' && !opts.file && !opts.as) {
    process.stdout.write(`${evidence.showLines(root, task, { full: Boolean(opts.full) }).join('\n')}\n`);
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'evidence', run };
