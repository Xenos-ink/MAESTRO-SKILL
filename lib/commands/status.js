'use strict';

// P2 — `maestro status`: at most 20 lines — state, plan, last transition,
// next allowed transitions, and the number of shelved missions (P29) when
// there is at least one. Verifies the history chain first.

const paths = require('../core/paths.js');
const shelf = require('../core/shelf.js');
const state = require('../core/state.js');

const MAX_LINES = 20;

function run() {
  const root = paths.projectRoot();
  const { state: current, lines } = state.load(root);
  const last = [...lines].reverse().find((line) => line.to !== undefined);
  const suspendedFrom = current.state === state.SUSPENDED ? ` (from ${current.previous_state})` : '';
  const next = state.allowedNext(current);

  const out = [
    `root: ${root}`,
    `state: ${current.state}${suspendedFrom}`,
    `plan: ${current.plan}`,
    `last transition: ${last.from || '(none)'} -> ${last.to} at ${last.ts} by ${last.actor}: ${last.reason}`,
    `next allowed: ${next.length ? next.join(', ') : '(none; terminal)'}`,
  ];
  const shelves = shelf.list(root).length;
  if (shelves > 0) out.push(`shelved: ${shelves} (maestro mission list)`);
  process.stdout.write(`${out.slice(0, MAX_LINES).join('\n')}\n`);
  return 0;
}

module.exports = { name: 'status', run };
