'use strict';

// P8 — `maestro archive [--reason compact|checkpoint|final]` (master mission
// §6.8). Default reason: checkpoint. Exit 0 prints exactly one line naming the
// archive path and its sha256; on any failure exit 3 with the gate
// ARCHIVE_FAILED and the reason on stderr (the HOOK_ARCHIVE_FAILED history
// event is appended by lib/core/archive.js).
// P12 — `--reason final` is allowed only in state reporting: (1) it checks
// reporting -> archived (state.checkTransition: REPORT_MISSING gate,
// lib/core/gates-final.js) without moving; (2) writes and verifies the final
// archive (item 2 therefore snapshots reporting); (3) only then performs the
// transition, whose history line names the archive path and sha256. A failed
// archive exits 3 with the mission still in reporting, so it can be re-run.
// In any other state it exits 3 ILLEGAL_TRANSITION and writes nothing.

const archive = require('../core/archive.js');
const { gateError } = require('../core/history.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const USAGE = `usage: maestro archive [--reason ${archive.KINDS.join('|')}]`;

function run(ctx) {
  const { opts, positional } = cli.parseOptions(ctx.rest || [], {
    values: ['reason'],
    command: 'archive',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('archive', `unexpected argument "${positional[0]}"`, USAGE);
  let kind = 'checkpoint';
  if (opts.reason !== undefined) {
    if (!archive.KINDS.includes(opts.reason)) {
      throw cli.usageError('archive', `unknown reason "${opts.reason}" (expected ${archive.KINDS.join('|')})`, USAGE);
    }
    kind = opts.reason;
  }

  const root = paths.projectRoot();
  const { state: current } = state.load(root); // not initialized → usage; TAMPER_DETECTED → exit 3
  if (kind === 'final') {
    if (current.state !== 'reporting') {
      throw gateError('ILLEGAL_TRANSITION', `archive --reason final runs only in state reporting (now ${current.state})`);
    }
    state.checkTransition(root, 'archived');
  }
  const result = archive.writeArchive(root, kind);
  if (!result.ok) {
    if (result.history_error) process.stderr.write(`maestro: HOOK_ARCHIVE_FAILED not recorded: ${result.history_error}\n`);
    throw gateError('ARCHIVE_FAILED', result.reason);
  }
  if (kind === 'final') {
    state.transition(root, 'archived', `maestro archive --reason final: ${result.path} sha256 ${result.sha256}`);
  }
  process.stdout.write(`maestro: archived ${result.kind} ${result.path} sha256 ${result.sha256}\n`);
  return 0;
}

module.exports = { name: 'archive', run, usage: USAGE };
