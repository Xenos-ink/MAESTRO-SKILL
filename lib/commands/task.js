'use strict';

// P4 — `maestro task add <NN> <task-id> --contract <file>`,
// `maestro task accept <task-id>`, `maestro task rework <task-id> --reason <r>`
// (master mission §6.3 task states, §7/P4); Track S2 N11 —
// `maestro task returned <task-id> --report <file>`, the native-route return
// of a task `maestro delegate` delegated (lib/core/phases.js returnTask);
// phase 08 (D-008) — `maestro task recontract <task-id> --contract <file>
// --by owner --note <text>` (lib/core/phases.js recontractTask).

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const phases = require('../core/phases.js');
const review = require('../core/review.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro task add <NN> <task-id> --contract <file>',
  '       maestro task returned <task-id> --report <file>',
  '       maestro task accept <task-id>',
  '       maestro task rework <task-id> --reason <r>',
  '       maestro task recontract <task-id> --contract <file> --by owner --note "<owner words>"',
].join('\n');

// Paths of this round's review records are captured and saved together with
// the move to rework by phases.reworkTask (one save, A1-09; P7).

// An id from argv is checked before any lookup: it must match the pattern of
// the store and must not name a member of Object.prototype, so it can never
// reach the prototype chain (F-018).
const RESERVED_IDS = ['__proto__', 'constructor', 'prototype'];

function taskId(value) {
  if (!phases.TASK_ID.test(value)) throw cli.usageError('task', `task id "${value}" must be letters, digits, _ or -`);
  if (RESERVED_IDS.includes(value)) throw cli.usageError('task', `task id "${value}" is reserved (it names a JavaScript prototype member)`);
  return value;
}

function phaseId(value) {
  if (!phases.PHASE_ID.test(value)) throw cli.usageError('task add', `phase id "${value}" must be digits (e.g. 01)`);
  return value;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();

  if (sub === 'add') {
    const { opts, positional } = cli.parseOptions(args, { values: ['contract'], command: 'task add', usage: USAGE });
    if (positional.length !== 2 || !opts.contract) throw cli.usageError('task add', undefined, USAGE);
    const file = path.resolve(opts.contract);
    if (!fs.existsSync(file)) throw cli.usageError('task add', `--contract ${opts.contract}: no such file`);
    const task = phases.addTask(root, phaseId(positional[0]), taskId(positional[1]), file);
    process.stdout.write(`maestro: task ${positional[1]} added to phase ${positional[0]} (status open, ${task.contract.path})\n`);
    return 0;
  }
  if (sub === 'recontract') {
    const { opts, positional } = cli.parseOptions(args, { values: ['contract', 'by', 'note'], command: 'task recontract', usage: USAGE });
    if (positional.length !== 1 || !opts.contract || opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
      throw cli.usageError('task recontract', '<task-id>, --contract <file>, --by owner and a non-empty --note are required', USAGE);
    }
    const file = path.resolve(opts.contract);
    if (!fs.existsSync(file)) throw cli.usageError('task recontract', `--contract ${opts.contract}: no such file`);
    const { revision, changed, archived } = phases.recontractTask(root, taskId(positional[0]), file, opts.note);
    process.stdout.write(
      `maestro: task ${positional[0]} contract replaced (revision ${revision}; changed: ${changed.join(', ')}; previous kept as ${archived.path}). Review records cleared: run maestro review diff|verify|independent ${positional[0]} again, then task accept.\n`,
    );
    return 0;
  }
  if (sub === 'returned') {
    const { opts, positional } = cli.parseOptions(args, { values: ['report'], command: 'task returned', usage: USAGE });
    if (positional.length !== 1 || !opts.report) throw cli.usageError('task returned', undefined, USAGE);
    const file = path.resolve(opts.report);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw cli.usageError('task returned', `--report ${opts.report}: no such file`);
    const task = phases.returnTask(root, taskId(positional[0]), file);
    process.stdout.write(
      `maestro: task ${positional[0]} returned (native route, report ${task.returned.report.path}); next: maestro review diff|verify|independent ${positional[0]}\n`,
    );
    return 0;
  }
  if (sub === 'accept') {
    const { positional } = cli.parseOptions(args, { command: 'task accept', usage: USAGE });
    if (positional.length !== 1) throw cli.usageError('task accept', undefined, USAGE);
    review.accept(root, taskId(positional[0]));
    process.stdout.write(`maestro: task ${positional[0]} accepted\n`);
    return 0;
  }
  if (sub === 'rework') {
    const { opts, positional } = cli.parseOptions(args, { values: ['reason'], command: 'task rework', usage: USAGE });
    if (positional.length !== 1 || !opts.reason || !opts.reason.trim()) throw cli.usageError('task rework', undefined, USAGE);
    phases.reworkTask(root, taskId(positional[0]), opts.reason);
    process.stdout.write(`maestro: task ${positional[0]} sent to rework; review it again before accepting\n`);
    return 0;
  }
  throw cli.usageError('task', undefined, USAGE);
}

module.exports = { name: 'task', run, usage: USAGE };
