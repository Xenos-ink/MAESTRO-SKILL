'use strict';

// P8 — `maestro archive [--reason compact|checkpoint|final]` (master mission
// §6.8). Default reason: checkpoint. Exit 0 prints exactly one line naming the
// archive path and its sha256; on any failure exit 1 with ARCHIVE_FAILED and
// the reason on stderr (the HOOK_ARCHIVE_FAILED history event is appended by
// lib/core/archive.js).
// P12 — `--reason final` is allowed only in state reporting: (1) it checks
// reporting -> archived (state.checkTransition: REPORT_MISSING gate,
// lib/core/gates-final.js) without moving; (2) writes and verifies the final
// archive (item 2 therefore snapshots reporting); (3) only then performs the
// transition, whose history line names the archive path and sha256. A failed
// archive exits 1 with the mission still in reporting, so it can be re-run.
// In any other state it exits 3 ILLEGAL_TRANSITION and writes nothing.

const archive = require('../core/archive.js');
const { gateError } = require('../core/history.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const USAGE = `usage: maestro archive [--reason ${archive.KINDS.join('|')}]`;

function run(ctx) {
  const args = ctx.rest || [];
  let kind = 'checkpoint';
  if (args.length === 2 && args[0] === '--reason' && archive.KINDS.includes(args[1])) kind = args[1];
  else if (args.length !== 0) throw state.usageError(USAGE);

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
    process.stderr.write(`ARCHIVE_FAILED: ${result.reason}\n`);
    if (result.history_error) process.stderr.write(`maestro: HOOK_ARCHIVE_FAILED not recorded: ${result.history_error}\n`);
    return 1;
  }
  if (kind === 'final') {
    state.transition(root, 'archived', `maestro archive --reason final: ${result.path} sha256 ${result.sha256}`);
  }
  process.stdout.write(`maestro: archived ${result.kind} ${result.path} sha256 ${result.sha256}\n`);
  return 0;
}

module.exports = { name: 'archive', run };
