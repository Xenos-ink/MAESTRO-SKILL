'use strict';

// P4 — `maestro phase new <NN> --file <PHASE.md>`, `maestro phase start <NN>`,
// `maestro phase evidence <NN> --verify-log <f> --report <f>`,
// `maestro phase close <NN>` (master mission §6.3, §7/P4).

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const phases = require('../core/phases.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');
const { phasesDir } = require('../core/gates-plan.js');
const { guidance, queryFile } = require('../core/learning-workflow.js');

function phaseGuidance(root, id, stage) {
  const file = path.join(phasesDir(root), `PHASE-${id}.md`);
  guidance(root, stage, queryFile(file), [path.relative(root, file)]);
}

const USAGE = [
  'usage: maestro phase new <NN> --file <PHASE.md> [--group <name>]',
  '       maestro phase revise <NN> --file <PHASE.md> [--group <name>]',
  '       maestro phase start <NN>',
  '       maestro phase retest <NN> --by owner --note "<owner words>"',
  '       maestro phase evidence <NN> --verify-log <f> --report <f>',
  '       maestro phase rework <NN> --reason "<why>"',
  '       maestro phase close <NN>',
].join('\n');

// Absolute path of an existing file argument (relative to the CLI cwd).
function existingFile(value, flag) {
  const abs = path.resolve(value);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw cli.usageError('phase', `${flag} ${value}: no such file`);
  return abs;
}

// A phase id from argv is checked before any lookup: it must be digits, so a
// name of a JavaScript prototype member ("__proto__", "constructor") is a
// usage error and never reaches the store (F-018).
function phaseId(value) {
  if (!phases.PHASE_ID.test(value)) throw cli.usageError('phase', `phase id "${value}" must be digits (e.g. 01)`);
  return value;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();

  if (sub === 'new') {
    const { opts, positional } = cli.parseOptions(args, { values: ['file', 'group'], command: 'phase new', usage: USAGE });
    if (positional.length !== 1 || !opts.file) throw cli.usageError('phase new', undefined, USAGE);
    if (opts.group !== undefined && !opts.group.trim()) throw cli.usageError('phase new', '--group must be non-empty', USAGE);
    const phase = phases.newPhase(
      root,
      phaseId(positional[0]),
      existingFile(opts.file, '--file'),
      opts.group !== undefined ? { group: opts.group } : undefined,
    );
    const groupNote = phase.review_group ? `, group ${phase.review_group}` : '';
    process.stdout.write(`maestro: phase ${positional[0]} registered (${phase.file}, status pending${groupNote})\n`);
    return 0;
  }
  if (sub === 'revise') {
    const { opts, positional } = cli.parseOptions(args, { values: ['file', 'group'], command: 'phase revise', usage: USAGE });
    if (positional.length !== 1 || !opts.file) throw cli.usageError('phase revise', undefined, USAGE);
    if (opts.group !== undefined && !opts.group.trim()) throw cli.usageError('phase revise', '--group must be non-empty', USAGE);
    phases.revisePhase(
      root,
      phaseId(positional[0]),
      existingFile(opts.file, '--file'),
      opts.group !== undefined ? { group: opts.group } : undefined,
    );
    process.stdout.write(`maestro: phase ${positional[0]} revised (status pending)\n`);
    return 0;
  }
  if (sub === 'retest') {
    const { opts, positional } = cli.parseOptions(args, { values: ['by', 'note'], command: 'phase retest', usage: USAGE });
    if (positional.length !== 1 || opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
      throw cli.usageError('phase retest', '<NN>, --by owner and a non-empty --note are required', USAGE);
    }
    const { changed } = phases.retestPhase(root, phaseId(positional[0]), opts.note);
    process.stdout.write(`maestro: phase ${positional[0]} acceptance tests re-hashed (${changed.length ? `changed: ${changed.join(', ')}` : 'none had changed'})\n`);
    return 0;
  }
  if (sub === 'start') {
    const { positional } = cli.parseOptions(args, { command: 'phase start', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('phase start', undefined, USAGE);
    const id = phaseId(positional[0]);
    phaseGuidance(root, id, 'phase');
    const phase = phases.startPhase(root, id);
    process.stdout.write(`maestro: phase ${positional[0]} in_progress (${Object.keys(phase.tests).length} acceptance test(s) hashed)\n`);
    return 0;
  }
  if (sub === 'evidence') {
    const { opts, positional } = cli.parseOptions(args, { values: ['verify-log', 'report'], command: 'phase evidence', usage: USAGE });
    if (positional.length !== 1 || !opts['verify-log'] || !opts.report) throw cli.usageError('phase evidence', undefined, USAGE);
    const id = phaseId(positional[0]);
    phaseGuidance(root, id, 'verification');
    const phase = phases.recordPhaseEvidence(
      root,
      id,
      existingFile(opts['verify-log'], '--verify-log'),
      existingFile(opts.report, '--report'),
    );
    process.stdout.write(
      `maestro: phase ${positional[0]} evidence_collected (${phase.evidence.verify_log.path}, ${phase.evidence.report.path})\n`,
    );
    return 0;
  }
  if (sub === 'rework') {
    const { opts, positional } = cli.parseOptions(args, { values: ['reason'], command: 'phase rework', usage: USAGE });
    if (positional.length !== 1 || !opts.reason || !opts.reason.trim()) {
      throw cli.usageError('phase rework', '<NN> and a non-empty --reason are required', USAGE);
    }
    phases.reworkPhase(root, phaseId(positional[0]), opts.reason.trim());
    process.stdout.write(`maestro: phase ${positional[0]} rework\n`);
    return 0;
  }
  if (sub === 'close') {
    const { positional } = cli.parseOptions(args, { command: 'phase close', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('phase close', undefined, USAGE);
    const phase = phases.closePhase(root, phaseId(positional[0]));
    process.stdout.write(`maestro: phase ${positional[0]} ${phase.status}\n`);
    return 0;
  }
  throw cli.usageError('phase', undefined, USAGE);
}

module.exports = { name: 'phase', run, usage: USAGE };
