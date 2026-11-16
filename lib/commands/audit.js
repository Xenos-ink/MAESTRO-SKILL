'use strict';

// P9 — `maestro audit` prints the last attribution lines (at most 20);
// `maestro audit verify` lists every changed path in `git status --porcelain`
// (outside .maestro/) that no audit line attributes, one `UNATTRIBUTED <path>`
// per line, and exits 1 when there is any, 0 otherwise. Both verify the
// history chain first (TAMPER_DETECTED, exit 3).

const audit = require('../core/audit.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const USAGE = 'usage: maestro audit | maestro audit verify';
const MAX_LINES = 20;

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  state.load(root);

  if (sub === undefined) {
    const lines = audit.readChanges(root).slice(-MAX_LINES);
    const out = lines.map((l) => `${l.ts} ${l.actor} ${l.tool} ok=${l.ok} ${(l.paths || []).join(' ')}`);
    process.stdout.write(`${out.length ? out.join('\n') : 'maestro: no audit lines yet'}\n`);
    return 0;
  }
  if (sub === 'verify' && args.length === 0) {
    const { changed, unattributed } = audit.verify(root);
    if (unattributed.length === 0) {
      process.stdout.write(`maestro: audit verify: ${changed.length} changed path(s), all attributed\n`);
      return 0;
    }
    const out = unattributed.map((rel) => `UNATTRIBUTED ${rel}`);
    out.push(`maestro: audit verify: ${unattributed.length} of ${changed.length} changed path(s) have no attribution`);
    process.stdout.write(`${out.join('\n')}\n`);
    return 1;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'audit', run };
