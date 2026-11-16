'use strict';

// P3 — `maestro questions add --file <md>`, `maestro questions check`,
// `maestro questions answer <Q-NN> --choice A|B|C|custom [--text <t>]`.

const path = require('node:path');

const paths = require('../core/paths.js');
const questions = require('../core/questions.js');
const state = require('../core/state.js');

const USAGE = [
  'usage: maestro questions add --file <md>',
  '       maestro questions check',
  '       maestro questions answer <Q-NN> --choice A|B|C|custom [--text <t>]',
].join('\n');

function parse(args, allowed) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (name === null) positional.push(args[i]);
    else if (allowed.includes(name) && i + 1 < args.length) opts[name] = args[++i];
    else throw state.usageError(`maestro questions: unexpected argument "${args[i]}"\n${USAGE}`);
  }
  return { opts, positional };
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  state.load(root); // TAMPER_DETECTED before anything else

  if (sub === 'add') {
    const { opts, positional } = parse(args, ['file']);
    if (!opts.file || positional.length) throw state.usageError(USAGE);
    const { added, skipped } = questions.add(root, path.resolve(opts.file));
    process.stdout.write(`maestro: questions added: ${added.join(', ') || 'none'}`);
    process.stdout.write(skipped.length ? `; already open: ${skipped.join(', ')}\n` : '\n');
    return 0;
  }
  if (sub === 'check') {
    if (args.length) throw state.usageError(USAGE);
    const { blocks } = questions.check(root);
    const open = blocks.filter((b) => b.status === 'open').length;
    process.stdout.write(`maestro: QUESTIONS.md ok (${blocks.length} question(s), ${open} open)\n`);
    return 0;
  }
  if (sub === 'answer') {
    const { opts, positional } = parse(args, ['choice', 'text']);
    if (positional.length !== 1 || !opts.choice) throw state.usageError(USAGE);
    const choice = opts.choice.toLowerCase() === 'custom' ? 'custom' : opts.choice.toUpperCase();
    if (!['A', 'B', 'C', 'custom'].includes(choice)) throw state.usageError(USAGE);
    if (choice === 'custom' && !(opts.text && opts.text.trim())) {
      throw state.usageError('maestro questions answer: --choice custom needs --text <t>');
    }
    const decision = questions.answer(root, positional[0], choice, opts.text);
    process.stdout.write(`maestro: ${positional[0]} resolved (${decision.id}: ${decision.decision})\n`);
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'questions', run };
