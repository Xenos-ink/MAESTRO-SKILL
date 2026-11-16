'use strict';

// P9 — session_end: close the session record (.maestro/session/current.json,
// closed: true) and write a final checkpoint (kind 'checkpoint', §6.7). Never
// prints; errors fail open.

const fs = require('node:fs');
const path = require('node:path');

const archive = require('../../../lib/core/archive.js');
const { writeJson } = require('../../../lib/core/fsx.js');
const paths = require('../../../lib/core/paths.js');

function run(ctx) {
  const root = ctx.root();
  if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
  const payload = ctx.payload || {};
  const file = path.join(paths.maestroDir(root), 'session', 'current.json');
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // missing or unreadable: start a fresh record
  }
  writeJson(file, {
    ...current,
    session_id: payload.session_id || current.session_id || null,
    closed: true,
    closed_at: new Date().toISOString(),
    close_reason: payload.reason || null,
  });
  archive.writeArchive(root, 'checkpoint');
  return { decision: 'allow' };
}

module.exports = { run };
