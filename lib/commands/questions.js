'use strict';

// P3 — `maestro questions add --file <md>`, `maestro questions check`,
// `maestro questions answer <Q-NN> --choice A|B|C|custom [--text <t>]`,
// `maestro questions none --reason <text>` (no decision needs the owner).

const path = require('node:path');

const paths = require('../core/paths.js');
const questions = require('../core/questions.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro questions add --file <md>',
  '       maestro questions check',
  '       maestro questions answer <Q-NN> --choice A|B|C|custom [--text <t>]',
  '       maestro questions none --reason <text>',
].join('\n');

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  state.load(root); // TAMPER_DETECTED before anything else

  if (sub === 'add') {
    const { opts, positional } = cli.parseOptions(args, { values: ['file'], command: 'questions add', usage: USAGE });
    if (!opts.file || positional.length) throw cli.usageError('questions add', undefined, USAGE);
    const { added, skipped } = questions.add(root, path.resolve(opts.file));
    process.stdout.write(`maestro: questions added: ${added.join(', ') || 'none'}`);
    process.stdout.write(skipped.length ? `; already open: ${skipped.join(', ')}\n` : '\n');
    return 0;
  }
  if (sub === 'check') {
    if (args.length) throw cli.usageError('questions check', undefined, USAGE);
    const { blocks } = questions.check(root);
    const open = blocks.filter((b) => b.status === 'open').length;
    process.stdout.write(`maestro: QUESTIONS.md ok (${blocks.length} question(s), ${open} open)\n`);
    return 0;
  }
  if (sub === 'none') {
    const { opts, positional } = cli.parseOptions(args, { values: ['reason'], command: 'questions none', usage: USAGE });
    if (positional.length || !(opts.reason && opts.reason.trim())) throw cli.usageError('questions none', undefined, USAGE);
    const decision = questions.none(root, opts.reason.trim());
    process.stdout.write(`maestro: no decision needs the owner (${decision.id}); QUESTIONS.md has 0 open questions\n`);
    return 0;
  }
  if (sub === 'answer') {
    const { opts, positional } = cli.parseOptions(args, { values: ['choice', 'text'], command: 'questions answer', usage: USAGE });
    if (positional.length !== 1 || !opts.choice) throw cli.usageError('questions answer', undefined, USAGE);
    const choice = opts.choice.toLowerCase() === 'custom' ? 'custom' : opts.choice.toUpperCase();
    if (!['A', 'B', 'C', 'custom'].includes(choice)) throw cli.usageError('questions answer', undefined, USAGE);
    if (choice === 'custom' && !(opts.text && opts.text.trim())) {
      throw cli.usageError('questions answer', '--choice custom needs --text <t>');
    }
    const decision = questions.answer(root, positional[0], choice, opts.text);
    process.stdout.write(`maestro: ${positional[0]} resolved (${decision.id}: ${decision.decision})\n`);
    return 0;
  }
  throw cli.usageError('questions', undefined, USAGE);
}

module.exports = { name: 'questions', run, usage: USAGE };
