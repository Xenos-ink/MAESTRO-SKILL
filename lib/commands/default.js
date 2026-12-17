'use strict';

// P6 — bare `maestro` (registry name 'default', used by lib/cli/main.js).
// Runs, in ascending module `order` (then name), every `onDefault(ctx)` hook
// exported by the other command modules, so later phases add steps without
// editing this file; then prints a status of at most 20 lines. A hook may
// return a Promise (the terminal wizard prompt); the next steps wait for it.
// A numeric result completes a standalone action (e.g. -ls) before session setup.
// A hook that throws stops the run with its error's exit code.

const { createRegistry } = require('../cli/registry.js');
const wizard = require('../cli/wizard.js');
const history = require('../core/history.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const MAX_LINES = 20;
const DEFAULT_ORDER = 1000;

function orderOf(mod) {
  return Number.isFinite(mod.order) ? mod.order : DEFAULT_ORDER;
}

function hooks() {
  const registry = createRegistry(__dirname);
  return registry
    .names()
    .map((name) => registry.get(name))
    .filter((mod) => mod.name !== 'default' && typeof mod.onDefault === 'function')
    .sort((a, b) => orderOf(a) - orderOf(b) || a.name.localeCompare(b.name));
}

function printStatus() {
  const root = paths.projectRoot();
  const lines = [`root: ${root}`];
  if (history.readStateFile(root)) {
    const { state: current } = state.load(root);
    const next = state.allowedNext(current);
    lines.push(
      `state: ${current.state}`,
      `plan: ${current.plan}`,
      `next allowed: ${next.length ? next.join(', ') : '(none; terminal)'}`,
    );
  } else {
    lines.push('state: not initialized (run "maestro init")');
  }
  const cfg = wizard.readConfig();
  lines.push(`default cli: ${(cfg && cfg.default_cli) || '(none)'}`);
  process.stdout.write(`${lines.slice(0, MAX_LINES).join('\n')}\n`);
}

function runFrom(list, index, ctx) {
  for (let i = index; i < list.length; i += 1) {
    const result = list[i].onDefault(ctx);
    if (typeof result === 'number') return result;
    if (result && typeof result.then === 'function') return result.then(() => runFrom(list, i + 1, ctx));
  }
  printStatus();
  return 0;
}

function run(ctx) {
  return wizard.settle(runFrom(hooks(), 0, { ...ctx, isTTY: Boolean(process.stdin.isTTY) }));
}

module.exports = { name: 'default', run };
