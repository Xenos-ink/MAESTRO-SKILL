'use strict';

// P7 — the session record <root>/.maestro/session/current.json (master
// mission §6.2 step 3): {delegation: "cli"|"native", hooks, ts, ...}.
// onDefault (order 20), run by bare `maestro`: records delegation "cli" when
// -d was given, else "native". Other keys (e.g. restored_from written by
// lib/core/archive.js) are kept. Nothing is written in a directory without
// .maestro/ (bare maestro does not initialize a project here).
//   maestro session        print the session record

const fs = require('node:fs');
const path = require('node:path');

const { writeJson } = require('../core/fsx.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const currentPath = (root) => path.join(paths.maestroDir(root), 'session', 'current.json');

// The parsed session record, or {} when missing or unreadable.
function read(root) {
  try {
    return JSON.parse(fs.readFileSync(currentPath(root), 'utf8'));
  } catch {
    return {};
  }
}

// True when the recorded session enabled CLI delegation (bare `maestro -d`).
function delegationEnabled(root) {
  return read(root).delegation === 'cli';
}

function onDefault(ctx) {
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) return undefined;
  const flags = ctx.flags || {};
  writeJson(currentPath(root), {
    ...read(root),
    delegation: flags.delegate ? 'cli' : 'native',
    hooks: Boolean(flags.hooks),
    ts: new Date().toISOString(),
  });
  return undefined;
}

function run(ctx) {
  if ((ctx.rest || []).length) throw state.usageError('usage: maestro session');
  process.stdout.write(`${JSON.stringify(read(paths.projectRoot()), null, 2)}\n`);
  return 0;
}

module.exports = { name: 'session', order: 20, run, onDefault, currentPath, read, delegationEnabled };
