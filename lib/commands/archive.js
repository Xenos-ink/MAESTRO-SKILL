'use strict';

// P8 — `maestro archive [--reason compact|checkpoint|final]` (master mission
// §6.8). Default reason: checkpoint. Exit 0 prints exactly one line naming the
// archive path and its sha256; on any failure exit 1 with ARCHIVE_FAILED and
// the reason on stderr (the HOOK_ARCHIVE_FAILED history event is appended by
// lib/core/archive.js).

const archive = require('../core/archive.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const USAGE = `usage: maestro archive [--reason ${archive.KINDS.join('|')}]`;

function run(ctx) {
  const args = ctx.rest || [];
  let kind = 'checkpoint';
  if (args.length === 2 && args[0] === '--reason' && archive.KINDS.includes(args[1])) kind = args[1];
  else if (args.length !== 0) throw state.usageError(USAGE);

  const root = paths.projectRoot();
  state.load(root); // not initialized → usage; TAMPER_DETECTED → exit 3
  const result = archive.writeArchive(root, kind);
  if (!result.ok) {
    process.stderr.write(`ARCHIVE_FAILED: ${result.reason}\n`);
    if (result.history_error) process.stderr.write(`maestro: HOOK_ARCHIVE_FAILED not recorded: ${result.history_error}\n`);
    return 1;
  }
  process.stdout.write(`maestro: archived ${result.kind} ${result.path} sha256 ${result.sha256}\n`);
  return 0;
}

module.exports = { name: 'archive', run };
