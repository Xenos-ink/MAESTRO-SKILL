'use strict';

// P9 — pre_compact: write the verified 9-item archive (kind 'compact', §6.7,
// §6.8). The one lifecycle event that fails loudly: on any failure exit 1
// with ARCHIVE_FAILED and the reason on stderr (archive.js has already
// appended HOOK_ARCHIVE_FAILED to the history chain). Outside a maestro
// project it is a silent no-op.

const fs = require('node:fs');

const archive = require('../../../lib/core/archive.js');
const paths = require('../../../lib/core/paths.js');

function run(ctx) {
  let root;
  try {
    root = ctx.root();
    if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
    const res = archive.writeArchive(root, 'compact');
    if (res.ok) return { decision: 'allow' };
    const extra = res.history_error ? ` (HOOK_ARCHIVE_FAILED not recorded: ${res.history_error})` : '';
    return { decision: 'fail', reason: `ARCHIVE_FAILED: pre_compact archive not written: ${res.reason}${extra}` };
  } catch (err) {
    return { decision: 'fail', reason: `ARCHIVE_FAILED: pre_compact error: ${err.message}` };
  }
}

module.exports = { run };
