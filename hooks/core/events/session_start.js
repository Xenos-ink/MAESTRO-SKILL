'use strict';

// P9 — session_start (§6.7):
//   source=compact → restore the newest valid archive (§6.8) and inject a
//     bounded (< 2000 chars) summary of the nine items plus file references.
//   hosts without a compact source (including older Codex payloads) → the same restore when
//     the newest archive is newer than the last restored_from in
//     .maestro/session/current.json; never twice for the same archive.
//   otherwise (startup/resume) → status, next action, and every
//     HOOK_ARCHIVE_FAILED recorded since the last restore.
// The session record is (re)opened: closed: false. A new conversation
// (source startup or clear) starts with delegation "native": a chat grant
// belongs to the session that received it (per-session grants, D-002), so an
// older conversation's grant never carries over; compact and resume keep the
// mode of their proven session_id. The host of the session is recorded too,
// so the project monitor can name it. Errors fail open.

const fs = require('node:fs');
const path = require('node:path');

const archive = require('../../../lib/core/archive.js');
const { writeJson } = require('../../../lib/core/fsx.js');
const history = require('../../../lib/core/history.js');
const paths = require('../../../lib/core/paths.js');
const conflicts = require('../../../lib/core/conflicts.js');
const session = require('../../../lib/commands/session.js');
const setup = require('../../../lib/core/setup.js');
const monitor = require('./monitor_activity.js');

const NO_COMPACT_SOURCE_HOSTS = ['kimi-code', 'antigravity'];
const MAX_CONTEXT = 1990;
const MAX_LINE = 300;
const MAX_NOTE = 200;
const MAX_FAILURES = 3;

const currentPath = (root) => path.join(paths.maestroDir(root), 'session', 'current.json');

function readCurrent(root) {
  try {
    return JSON.parse(fs.readFileSync(currentPath(root), 'utf8'));
  } catch {
    return {};
  }
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const list = (arr) => (Array.isArray(arr) && arr.length ? arr.join(', ') : 'none');

// Basename of the newest archive file (compact/ and missions/<id>/, the same
// set archive.restoreLatest picks from), or null. Names sort by time.
function newestArchiveName(root) {
  const dir = path.join(paths.maestroDir(root), 'archive');
  const jsonIn = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.endsWith('.json')) : []);
  const names = jsonIn(path.join(dir, 'compact'));
  const missions = path.join(dir, 'missions');
  if (fs.existsSync(missions)) {
    for (const entry of fs.readdirSync(missions, { withFileTypes: true })) {
      if (entry.isDirectory()) names.push(...jsonIn(path.join(missions, entry.name)));
    }
  }
  return names.sort().pop() || null;
}

function hasNewerArchive(root, restoredFrom) {
  const newest = newestArchiveName(root);
  if (!newest) return false;
  if (!restoredFrom || typeof restoredFrom.path !== 'string') return true;
  return newest > path.basename(restoredFrom.path);
}

// HOOK_ARCHIVE_FAILED history events after the last restore.
function failuresSince(root, restoredFrom) {
  const since = restoredFrom && restoredFrom.ts ? restoredFrom.ts : '';
  const hits = history.readHistory(root).filter((l) => l.type === 'HOOK_ARCHIVE_FAILED' && l.ts > since);
  if (!hits.length) return [];
  const shown = hits.slice(-MAX_FAILURES).map((l) => {
    const d = l.data || {};
    return clip(`HOOK_ARCHIVE_FAILED ${l.ts} kind=${d.kind || '?'}: ${d.reason || 'no reason'}`, MAX_LINE);
  });
  return [`ARCHIVE_FAILED since the last restore: ${hits.length}`, ...shown];
}

function statusLines(items) {
  const i2 = items['2'] || {};
  const i9 = items['9'] || {};
  return [
    `state: ${i2.state} (plan: ${i2.plan})`,
    `next action: ${list(i9.next_transitions)}`,
    `blockers: ${clip(list(i9.blockers), MAX_LINE)}`,
  ];
}

// One concise architecture status line (D-003/D-004, ADR-008): configured
// state with version/mode/policy when a manifest exists, missing state
// otherwise, plus the setup version state (outdated/newer/invalid).
function architectureLine(root) {
  try {
    const manifest = setup.readManifest(root);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return 'architecture: not configured (missing .maestro/setup/) — run `maestro setup init --mode greenfield|brownfield`';
    }
    const parts = [
      `v${manifest.version || '?'}`,
      manifest.mode || 'unknown mode',
      `status ${manifest.status || '?'}`,
      `policy ${setup.getPolicy(root)}`,
      `protection ${setup.getProtection(root) ? 'on' : 'off'}`,
    ];
    return clip(
      `architecture: configured at .maestro/setup/ (${parts.join(', ')})${setup.setupVersionNote(setup.setupVersionState(root))} — run \`maestro setup discover\``,
      MAX_LINE,
    );
  } catch {
    return 'architecture: not configured (missing .maestro/setup/)';
  }
}

function noteText(note) {
  if (note && typeof note === 'object' && 'key' in note) {
    const value = typeof note.value === 'string' ? note.value : JSON.stringify(note.value);
    return clip(`${note.key}=${value}`, MAX_NOTE);
  }
  return clip(JSON.stringify(note), MAX_NOTE);
}

function restoreLines(res) {
  const it = res.items;
  const i1 = it['1'] || {};
  const i3 = it['3'] || {};
  const i4 = it['4'] || {};
  const i5 = Array.isArray(it['5']) ? it['5'] : [];
  const i6 = it['6'] || {};
  const i7 = Array.isArray(it['7']) ? it['7'] : [];
  const i8 = it['8'] || {};
  const i9 = it['9'] || {};
  const notes = Array.isArray(i8.notes) ? i8.notes : [];
  const lastDecision = i5.length ? i5[i5.length - 1] : null;
  const inFlight = Array.isArray(i6.in_flight) ? i6.in_flight.map((f) => `${f.task}(${f.status})`) : [];
  const lines = [
    `MAESTRO restored after compaction from ${res.restored_from} (sha256 ${res.sha256}, ${res.kind}, ${res.ts})`,
    `1 goal: ${i1.path} (sha256 ${i1.sha256 ? i1.sha256.slice(0, 12) : 'missing'})`,
    `2 lifecycle: ${statusLines(it)[0]}`,
    `3 phase/task: phase=${i3.current_phase || 'none'} task=${i3.current_task || 'none'} last completed=${i3.last_completed_task || 'none'}`,
    `4 questions: open=${list(i4.open)} resolved=${(i4.resolved || []).length} (${i4.path})`,
    `5 decisions: ${i5.length} recent${lastDecision ? `, last ${lastDecision.id}: ${lastDecision.decision}` : ''}`,
    `6 in-flight delegations: ${list(inFlight)}`,
    `7 evidence: ${i7.length} file(s) under .maestro/evidence/`,
    `8 session memory (${i8.path}): ${notes.length ? notes.slice(-5).map(noteText).join(' | ') : 'none'}`,
    `9 next action: ${list(i9.next_transitions)}; blockers: ${list(i9.blockers)}`,
  ].map((l) => clip(String(l), l.startsWith('8 ') ? 4 * MAX_NOTE : MAX_LINE));
  if (res.skipped && res.skipped.length) lines.push(clip(`skipped invalid archive(s): ${res.skipped.map((s) => s.path).join(', ')}`, MAX_LINE));
  lines.push(`full details: maestro status; archive file: ${res.restored_from}`);
  return lines;
}

function run(ctx) {
  const root = ctx.root();
  if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
  const payload = ctx.payload || {};
  const before = readCurrent(root);
  const lastRestore = before.restored_from || null;

  // Codex and Claude both identify a native compaction. Do not replay a
  // checkpoint on normal startup, resume, or a fork with an explicit source.
  const fallback = NO_COMPACT_SOURCE_HOSTS.includes(ctx.host) || (ctx.host === 'codex' && !payload.source);
  const wantRestore = payload.source === 'compact' || (fallback && hasNewerArchive(root, lastRestore));

  let lines;
  if (wantRestore) {
    const res = archive.restoreLatest(root);
    lines = res.ok
      ? restoreLines(res)
      : [`MAESTRO restore failed (${res.code}): ${clip(res.reason, MAX_LINE)}`, ...statusLines(archive.buildItems(root))];
  } else {
    lines = [`MAESTRO status`, ...statusLines(archive.buildItems(root))];
  }
  lines.push(architectureLine(root));
  lines.push(...failuresSince(root, lastRestore));
  try {
    for (const l of conflicts.lines(conflicts.check(root))) {
      lines.push(clip(`WARNING: ${l} Tell the user before planning any delegation.`, MAX_LINE * 2));
    }
  } catch {
    // a conflict check never blocks the session
  }
  const fresh = payload.source === 'startup' || payload.source === 'clear';
  // Only the trusted owner setting or the chat grant its chained event
  // authorizes counts. A chat grant belongs to the conversation that received
  // it (per-session grants): a fresh conversation or another session id gets
  // native (GRANT_OTHER_SESSION); a resume of the granted session keeps it;
  // an unidentified session is GRANT_SESSION_UNVERIFIED. The owner's project
  // setting always applies.
  const sessionId = typeof payload.session_id === 'string' && payload.session_id !== '' ? payload.session_id : null;
  // A fresh conversation reusing an old session_id does not inherit it.
  if (fresh) session.clearGrant(root, sessionId);
  const mode = session.effective(root, sessionId || undefined);
  const ownerOn = mode.setBy === 'owner-terminal';
  const chatOn = mode.setBy === 'owner-chat' && sessionId !== null;
  const delegation = ownerOn || (!fresh && chatOn) ? 'cli' : 'native';
  const grantReason =
    mode.ignored === 'GRANT_OTHER_SESSION' || mode.ignored === 'GRANT_SESSION_UNVERIFIED' ? ` (${mode.ignored})` : '';
  lines.push(
    delegation === 'cli'
      ? 'delegation: cli (the owner turned -d on: a /maestro -d grant in this conversation or the project setting); heavy tasks may go to a CLI implementer through maestro delegate. maestro session shows the mode.'
      : `delegation: native subagents only (no -d in this conversation yet)${grantReason}. Never launch an engine CLI, a relay or another delegation skill; the guard denies it (CLI_DELEGATION_DISABLED). Only the owner turns it on: /maestro -d in the chat (the hook records the grant) or \`maestro -d\` in their own terminal; you never add -d yourself. maestro session shows the mode.`,
  );

  // Re-read after a possible restore so restored_from written by it survives.
  const record = { ...readCurrent(root), delegation };
  if (ownerOn) record.set_by = 'owner-terminal';
  else if (chatOn && delegation === 'cli') record.set_by = 'owner-chat';
  else if (delegation === 'native') delete record.set_by;
  // The host of this session, when the host names one: the monitor shows it.
  // An unknown host never overwrites the host a previous session recorded.
  const host = monitor.safeHost(ctx.host);
  if (host !== 'unknown') record.host = host;
  writeJson(currentPath(root), {
    ...record,
    session_id: payload.session_id || null,
    started_at: new Date().toISOString(),
    closed: false,
  });

  return { decision: 'context', event: ctx.event, context: clip(lines.join('\n'), MAX_CONTEXT) };
}

module.exports = { run };
