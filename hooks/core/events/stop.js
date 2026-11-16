'use strict';

// P9 — stop: rolling checkpoint (the 9-item archive, kind 'checkpoint',
// §6.7). Respects stop_hook_active (no archive) and never asks the host to
// continue: the verdict is always allow. A failed checkpoint is recorded by
// archive.js (HOOK_ARCHIVE_FAILED) and reported by the next session_start.

const fs = require('node:fs');

const archive = require('../../../lib/core/archive.js');
const paths = require('../../../lib/core/paths.js');

function run(ctx) {
  const { payload } = ctx;
  if (payload && payload.stop_hook_active === true) return { decision: 'allow' };
  const root = ctx.root();
  if (fs.existsSync(paths.statePath(root))) archive.writeArchive(root, 'checkpoint');
  return { decision: 'allow' };
}

module.exports = { run };
