'use strict';

// P3 — `maestro memory set <key> <value> [--scope s]`,
// `maestro memory get <key> [--scope s]`,
// `maestro memory promote <key> --from <scope> --to <scope>`.
// Scopes: global (MAESTRO_HOME) | project | session; default project.

const memory = require('../core/memory.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const USAGE = [
  'usage: maestro memory set <key> <value> [--scope global|project|session]',
  '       maestro memory get <key> [--scope global|project|session]',
  '       maestro memory promote <key> --from <scope> --to <scope>',
].join('\n');

function parse(args, allowed) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (name === null) positional.push(args[i]);
    else if (allowed.includes(name) && i + 1 < args.length) opts[name] = args[++i];
    else throw state.usageError(`maestro memory: unexpected argument "${args[i]}"\n${USAGE}`);
  }
  return { opts, positional };
}

function checkScope(scope) {
  if (!memory.SCOPES.includes(scope)) {
    throw state.usageError(`maestro memory: unknown scope "${scope}" (expected ${memory.SCOPES.join('|')})`);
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
    const { opts, positional } = parse(args, ['scope']);
    const scope = checkScope(opts.scope || 'project');
    const expected = sub === 'set' ? 2 : 1;
    if (positional.length !== expected) throw state.usageError(USAGE);
    const root = projectRoot(scope !== 'global');
    const [key, value] = positional;
    if (sub === 'set') {
      memory.set(scope, root, key, value);
      process.stdout.write(`maestro: memory ${scope} ${key} set\n`);
      return 0;
    }
    const stored = memory.get(scope, root, key);
    if (stored === undefined) throw new Error(`memory key "${key}" is not set in scope ${scope}`);
    process.stdout.write(`${stored}\n`);
    return 0;
  }
  if (sub === 'promote') {
    const { opts, positional } = parse(args, ['from', 'to']);
    if (positional.length !== 1 || !opts.from || !opts.to) throw state.usageError(USAGE);
    const from = checkScope(opts.from);
    const to = checkScope(opts.to);
    if (from === to) throw state.usageError('maestro memory promote: --from and --to must differ');
    const decision = memory.promote(projectRoot(true), positional[0], from, to);
    process.stdout.write(`maestro: memory ${positional[0]} promoted ${from} -> ${to} (${decision.id})\n`);
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'memory', run };
