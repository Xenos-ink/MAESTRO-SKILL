'use strict';

// P3 — `maestro memory set <key> <value> [--scope s]`,
// `maestro memory get <key> [--scope s]`,
// `maestro memory promote <key> --from <scope> --to <scope>`.
// Scopes: global (MAESTRO_HOME) | project | session; default project.

const memory = require('../core/memory.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro memory set <key> <value> [--scope global|project|session]',
  '       maestro memory get <key> [--scope global|project|session]',
  '       maestro memory promote <key> --from <scope> --to <scope>',
].join('\n');

function checkScope(scope) {
  if (!memory.SCOPES.includes(scope)) {
    throw cli.usageError('memory', `unknown scope "${scope}" (expected ${memory.SCOPES.join('|')})`);
  }
  return scope;
}

// Project and session scopes (and every promotion, which logs a decision)
// need an initialized, untampered project.
function projectRoot(needsProject) {
  const root = paths.projectRoot();
  if (needsProject) state.load(root);
  return root;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub === 'set' || sub === 'get') {
    const { opts, positional } = cli.parseOptions(args, { values: ['scope'], command: 'memory', usage: USAGE });
    const scope = checkScope(opts.scope || 'project');
    const expected = sub === 'set' ? 2 : 1;
    if (positional.length !== expected) throw cli.usageError('memory', undefined, USAGE);
    const root = projectRoot(scope !== 'global');
    const [key, value] = positional;
    if (sub === 'set') {
      memory.set(scope, root, key, value);
      process.stdout.write(`maestro: memory ${scope} ${key} set\n`);
      return 0;
    }
    const warnings = [];
    const stored = memory.get(scope, root, key, { warnings });
    for (const w of warnings) process.stderr.write(`maestro: warning: ${w}\n`);
    if (stored === undefined) throw new Error(`memory key "${key}" is not set in scope ${scope}`);
    process.stdout.write(`${stored}\n`);
    return 0;
  }
  if (sub === 'promote') {
    const { opts, positional } = cli.parseOptions(args, { values: ['from', 'to'], command: 'memory', usage: USAGE });
    if (positional.length !== 1 || !opts.from || !opts.to) throw cli.usageError('memory promote', undefined, USAGE);
    const from = checkScope(opts.from);
    const to = checkScope(opts.to);
    if (from === to) throw cli.usageError('memory promote', '--from and --to must differ');
    const warnings = [];
    let decision;
    try {
      decision = memory.promote(projectRoot(true), positional[0], from, to, { warnings });
    } finally {
      for (const w of warnings) process.stderr.write(`maestro: warning: ${w}\n`);
    }
    process.stdout.write(`maestro: memory ${positional[0]} promoted ${from} -> ${to} (${decision.id})\n`);
    return 0;
  }
  throw cli.usageError('memory', undefined, USAGE);
}

module.exports = { name: 'memory', run, usage: USAGE };
