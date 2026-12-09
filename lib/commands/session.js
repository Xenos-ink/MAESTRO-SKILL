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

// The host's id of the conversation this process runs in, from the
// environment the host gives the agent's shell (Claude Code
// CLAUDE_CODE_SESSION_ID, Codex CODEX_THREAD_ID, Kimi KIMI_SESSION_ID, Z Code
// ZCODE_SESSION), or null outside an agent session (the owner's terminal).
function hostSessionId(env = process.env) {
  for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'KIMI_SESSION_ID', 'ZCODE_SESSION']) {
    if (typeof env[key] === 'string' && env[key] !== '') return env[key];
  }
  return null;
}

// -d belongs to one conversation, while the record is one file per project
// folder. True when the record says "cli" AND it was set by this
// conversation: `sessionId` (from the hook payload or hostSessionId) must
// equal the record's delegation_session (written with the mode), or, for a
// record written before 0.8.1, its session_id (written at session start). A
// parallel or older conversation's -d is never taken for this one's. Without
// a sessionId (the owner's terminal) the record alone decides.
function delegationEnabled(root, sessionId = null) {
  const rec = read(root);
  if (rec.delegation !== 'cli') return false;
  if (!sessionId) return true;
  const owner = rec.delegation_session || rec.session_id || null;
  return owner === sessionId;
}

// Writes the mode for one conversation (null: the owner's terminal), keeping
// the other keys of the record.
function recordMode(root, { delegation, sessionId = null, hooks }) {
  const rec = read(root);
  writeJson(currentPath(root), {
    ...rec,
    delegation,
    delegation_session: sessionId,
    ...(hooks === undefined ? {} : { hooks }),
    ts: new Date().toISOString(),
  });
}

function onDefault(ctx) {
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) return undefined;
  const flags = ctx.flags || {};
  recordMode(root, { delegation: flags.delegate ? 'cli' : 'native', sessionId: hostSessionId(), hooks: Boolean(flags.hooks) });
  return undefined;
}

function run(ctx) {
  if ((ctx.rest || []).length) throw state.usageError('usage: maestro session');
  process.stdout.write(`${JSON.stringify(read(paths.projectRoot()), null, 2)}\n`);
  return 0;
}

module.exports = { name: 'session', order: 20, run, onDefault, currentPath, read, delegationEnabled, hostSessionId, recordMode };
