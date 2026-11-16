'use strict';

// P4 — `maestro review diff <task-id>`, `maestro review verify <task-id>`,
// `maestro review independent <task-id> --reviewer <id> --report <file>`
// (master mission §7/P4). The CLI runs git diff and the verification
// commands itself; the implementer's self-report is never used.

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const review = require('../core/review.js');
const state = require('../core/state.js');

const USAGE = [
  'usage: maestro review diff <task-id>',
  '       maestro review verify <task-id>',
  '       maestro review independent <task-id> --reviewer <id> --report <file>',
].join('\n');

function parse(args, allowed) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (name === null) positional.push(args[i]);
    else if (allowed.includes(name) && i + 1 < args.length) opts[name] = args[++i];
    else throw state.usageError(`maestro review: unexpected argument "${args[i]}"\n${USAGE}`);
  }
  return { opts, positional };
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();

  if (sub === 'diff') {
    const { positional } = parse(args, []);
    if (positional.length !== 1) throw state.usageError(USAGE);
    const rec = review.diff(root, positional[0]);
    process.stdout.write(`maestro: ${rec.path} recorded (sha256 ${rec.sha256})\n`);
    return 0;
  }
  if (sub === 'verify') {
    const { positional } = parse(args, []);
    if (positional.length !== 1) throw state.usageError(USAGE);
    const rec = review.verify(root, positional[0]);
    if (rec.overall !== 0) {
      for (const f of rec.failures) {
        process.stderr.write(`VERIFY_FAILED: exit ${f.code} ${f.command}\n`);
        if (f.stderrTail) process.stderr.write(`${f.stderrTail}\n`);
      }
      process.stderr.write(`maestro: verification failed for task ${positional[0]}; see ${rec.path}\n`);
      return 1;
    }
    process.stdout.write(`maestro: ${rec.exits.length} verification command(s) passed; ${rec.path} recorded\n`);
    return 0;
  }
  if (sub === 'independent') {
    const { opts, positional } = parse(args, ['reviewer', 'report']);
    if (positional.length !== 1 || !opts.reviewer || !opts.reviewer.trim() || !opts.report) throw state.usageError(USAGE);
    const report = path.resolve(opts.report);
    if (!fs.existsSync(report) || !fs.statSync(report).isFile() || fs.readFileSync(report, 'utf8').trim() === '') {
      throw state.usageError(`maestro review independent: --report ${opts.report} must be an existing, non-empty file`);
    }
    const rec = review.independent(root, positional[0], opts.reviewer, report);
    process.stdout.write(`maestro: independent review by ${rec.reviewer} recorded (${rec.path})\n`);
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'review', run };
