'use strict';

// P4 — `maestro review diff <task-id>`, `maestro review verify <task-id>`,
// `maestro review independent <task-id> --reviewer <id> --report <file>`,
// `maestro review phase <NN> --reviewer <id> --report <file>`,
// `maestro review group <name> --reviewer <id> --report <file>`
// (master mission §7/P4). The CLI runs git diff and the verification
// commands itself; the implementer's self-report is never used.

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const phases = require('../core/phases.js');
const review = require('../core/review.js');
const { gateError } = require('../core/history.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro review diff <task-id> [--against-head]',
  '       maestro review verify <task-id>',
  '       maestro review gate <task-id> [--against-head]',
  '       maestro review request <task-id>',
  '       maestro review independent <task-id> --reviewer <id> --report <file>',
  '       maestro review phase <NN> --reviewer <id> --report <file>',
  '       maestro review group <name> --reviewer <id> --report <file>',
].join('\n');

function validateReviewReportArgs(command, opts, positional) {
  if (positional.length !== 1 || !opts.reviewer || !opts.reviewer.trim() || !opts.report) {
    throw cli.usageError(command, undefined, USAGE);
  }
  const report = path.resolve(opts.report);
  if (!fs.existsSync(report) || !fs.statSync(report).isFile() || fs.readFileSync(report, 'utf8').trim() === '') {
    throw cli.usageError(command, `--report ${opts.report} must be an existing, non-empty file`);
  }
  return report;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();

  if (sub === 'diff') {
    const { opts, positional } = cli.parseOptions(args, { flags: ['against-head'], command: 'review diff', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('review diff', undefined, USAGE);
    const rec = review.diff(root, positional[0], { againstHead: Boolean(opts['against-head']) });
    process.stdout.write(`maestro: ${rec.path} recorded (sha256 ${rec.sha256})\n`);
    return 0;
  }
  if (sub === 'verify') {
    const { positional } = cli.parseOptions(args, { command: 'review verify', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('review verify', undefined, USAGE);
    const rec = review.verify(root, positional[0]);
    if (rec.overall !== 0) {
      for (const f of rec.failures) {
        process.stderr.write(`VERIFY_FAILED: exit ${f.code} ${f.command}\n`);
        if (f.stderrTail) process.stderr.write(`${f.stderrTail}\n`);
      }
      throw gateError('VERIFY_FAILED', `verification failed for task ${positional[0]}; see ${rec.path}`);
    }
    process.stdout.write(`maestro: ${rec.exits.length} verification command(s) passed; ${rec.path} recorded\n`);
    return 0;
  }
  if (sub === 'request') {
    const { positional } = cli.parseOptions(args, { command: 'review request', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('review request', undefined, USAGE);
    const rec = review.request(root, positional[0]);
    process.stdout.write(`maestro: use the independent review brief ${rec.brief}\n`);
    process.stdout.write(`then: maestro review independent ${positional[0]} --reviewer <id> --report ${rec.report}\n`);
    return 0;
  }
  if (sub === 'gate') {
    const { opts, positional } = cli.parseOptions(args, { flags: ['against-head'], command: 'review gate', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('review gate', undefined, USAGE);
    const res = review.gate(root, positional[0], { againstHead: Boolean(opts['against-head']) });
    process.stdout.write(`maestro: ${res.diff.path} recorded (sha256 ${res.diff.sha256})\n`);
    if (res.verify.overall !== 0) {
      for (const f of res.verify.failures) {
        process.stderr.write(`VERIFY_FAILED: exit ${f.code} ${f.command}\n`);
        if (f.stderrTail) process.stderr.write(`${f.stderrTail}\n`);
      }
      throw gateError('VERIFY_FAILED', `verification failed for task ${positional[0]}; see ${res.verify.path}`);
    }
    process.stdout.write(`maestro: ${res.verify.exits.length} verification command(s) passed; ${res.verify.path} recorded\n`);
    return 0;
  }
  if (sub === 'independent') {
    const { opts, positional } = cli.parseOptions(args, { values: ['reviewer', 'report'], command: 'review independent', usage: USAGE });
    const report = validateReviewReportArgs('review independent', opts, positional);
    const rec = review.independent(root, positional[0], opts.reviewer, report);
    process.stdout.write(`maestro: independent review by ${rec.reviewer} recorded (${rec.path})\n`);
    return 0;
  }
  if (sub === 'phase') {
    const { opts, positional } = cli.parseOptions(args, { values: ['reviewer', 'report'], command: 'review phase', usage: USAGE });
    const report = validateReviewReportArgs('review phase', opts, positional);
    if (!phases.PHASE_ID.test(positional[0])) {
      throw cli.usageError('review phase', `phase id "${positional[0]}" must be digits (e.g. 01)`, USAGE);
    }
    const rec = review.reviewPhase(root, positional[0], opts.reviewer, report);
    process.stdout.write(`maestro: phase ${positional[0]} review by ${rec.reviewer} recorded (${rec.path})\n`);
    return 0;
  }
  if (sub === 'group') {
    const { opts, positional } = cli.parseOptions(args, { values: ['reviewer', 'report'], command: 'review group', usage: USAGE });
    const report = validateReviewReportArgs('review group', opts, positional);
    const rec = review.reviewGroup(root, positional[0], opts.reviewer, report);
    process.stdout.write(`maestro: group ${positional[0]} review by ${rec.reviewer} recorded (${rec.path})\n`);
    return 0;
  }
  throw cli.usageError('review', undefined, USAGE);
}

module.exports = { name: 'review', run, usage: USAGE };
