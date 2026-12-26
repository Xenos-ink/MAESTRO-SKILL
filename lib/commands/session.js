'use strict';

// P7 — the session record <root>/.maestro/session/current.json (master
// mission §6.2 step 3): {delegation: "cli"|"native", set_by, hooks, ts, ...}.
// onDefault (order 20), run by bare `maestro`: with -d records delegation
// "cli" for the conversation, without -d "native" — except that an agent
// session never overwrites an active owner setting or chat grant.
// D-002: the persistent owner setting lives in
// <root>/.maestro/project/delegation.json and is written only by the CLI from
// the owner's terminal (`maestro -d`, `maestro delegation native`); it applies
// to EVERY session. A chat grant (`set_by: "owner-chat"`, written by the
// UserPromptSubmit hook) is stored per session in
// <root>/.maestro/session/grants.json, so concurrent conversations hold their
// own grants, and it applies only when the caller's session is proven equal to
// the grant's session_id: another proven session is GRANT_OTHER_SESSION, a
// missing or unproven session is GRANT_SESSION_UNVERIFIED (D-003: the CLI
// proves its session with the PreToolUse attestation, lib/core/attest.js).
// Every persistent enable or disable appends a hash-chained DELEGATION_ENABLED
// / DELEGATION_DISABLED history event (setter, time and the setting file's
// sha256), and every chat grant appends DELEGATION_GRANTED (session id and the
// grant body's sha256). effective() honours the setting or a grant only while
// its event matches, so a file written without the CLI turns nothing on and is
// named in `maestro status`. The agent has no visible route to either file:
// the guard classifies both files CLI_ONLY, refuses the hook entry
// (HOOK_ENTRY_INVOKED) and denies any shell command line that runs maestro
// with -d/--delegate/delegation native other than as one static invocation of
// the real CLI (OWNER_ESCAPE); the evaluator, script and computed-word forms
// the scan cannot read are the documented limits
// (references/prevention-layers.md).
// Other keys (e.g. restored_from written by lib/core/archive.js) are kept.
// Nothing is written in a directory without .maestro/ (bare maestro does not
// initialize a project here).
//   maestro session        print the effective record

const fs = require('node:fs');
const path = require('node:path');

const attest = require('../core/attest.js');
const { sha256, writeJson } = require('../core/fsx.js');
const history = require('../core/history.js');
const { requireOwnerTerminal, SESSION_MARKERS } = require('../core/owner.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const currentPath = (root) => path.join(paths.maestroDir(root), 'session', 'current.json');
const settingPath = (root) => paths.delegationSettingPath(root);
// Per-session conversation grants (D-002): {<session_id>: {delegation, set_by,
// session_id, ts}}. Concurrent conversations hold their own grants.
const grantsPath = (root) => path.join(paths.maestroDir(root), 'session', 'grants.json');

// A plain JSON object, or {} for anything else (null, array, scalar).
function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

// The parsed session record, or {} when missing or unreadable.
function read(root) {
  try {
    return parseObject(fs.readFileSync(currentPath(root), 'utf8'));
  } catch {
    return {};
  }
}

// The parsed owner setting, or {} when missing or unreadable.
function readSetting(root) {
  try {
    return parseObject(fs.readFileSync(settingPath(root), 'utf8'));
  } catch {
    return {};
  }
}

const inAgentSession = (env = process.env) =>
  SESSION_MARKERS.some((key) => typeof env[key] === 'string' && env[key] !== '');

const SETTING_IGNORED = 'delegation.json says cli with no matching DELEGATION_ENABLED event; ignored';
const GRANT_IGNORED = 'session record says owner-chat with no matching DELEGATION_GRANTED event; ignored';
// D-002: a valid chat grant exists, but the caller is not the proven session.
const GRANT_OTHER_SESSION = 'GRANT_OTHER_SESSION';
const GRANT_SESSION_UNVERIFIED = 'GRANT_SESSION_UNVERIFIED';

// The parsed per-session grants, or {} when missing or unreadable.
function readGrants(root) {
  try {
    return parseObject(fs.readFileSync(grantsPath(root), 'utf8'));
  } catch {
    return {};
  }
}

// sha256 of the setting file's bytes, or null when it is missing.
function settingHash(root) {
  try {
    return sha256(fs.readFileSync(settingPath(root)));
  } catch {
    return null;
  }
}

// The latest persistent mode change recorded in the hash chain, or null.
function lastModeEvent(root) {
  try {
    return (
      [...history.readHistory(root)].reverse().find((line) => line.type === 'DELEGATION_ENABLED' || line.type === 'DELEGATION_DISABLED') ||
      null
    );
  } catch {
    return null;
  }
}

// The chained enable that authorizes the current delegation.json, or null:
// the latest persistent mode event must be an enable whose recorded sha256 is
// the file's current bytes. A file written without the CLI therefore changes
// nothing (and status reports it).
function trustedSettingEvent(root) {
  if (readSetting(root).delegation !== 'cli') return null;
  const event = lastModeEvent(root);
  if (!event || event.type !== 'DELEGATION_ENABLED') return null;
  const recorded = event.data && event.data.setting_sha256;
  return recorded && recorded === settingHash(root) ? event : null;
}

// True when the persistent owner setting is backed by its chained enable.
const settingEnabled = (root) => Boolean(trustedSettingEvent(root));

// The canonical chat-grant body and its digest. The UserPromptSubmit hook
// writes the body into the conversation record and puts the digest in a
// chained DELEGATION_GRANTED event, so a record no hook wrote is not honoured.
const grantBody = (record) => ({
  delegation: 'cli',
  set_by: 'owner-chat',
  session_id: record.session_id,
  ts: record.ts,
});
const grantSha = (record) => sha256(JSON.stringify(grantBody(record)));

function grantEvent(root, record) {
  try {
    return (
      [...history.readHistory(root)].reverse().find(
        (line) =>
          line.type === 'DELEGATION_GRANTED' &&
          line.data &&
          line.data.session_id === record.session_id &&
          line.data.grant_sha256 === grantSha(record),
      ) || null
    );
  } catch {
    return null;
  }
}

// {session_id: {record, event}} of the per-session chat grants whose body
// matches its chained DELEGATION_GRANTED event.
function validGrants(root) {
  const out = Object.create(null);
  for (const [sessionId, record] of Object.entries(readGrants(root))) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    if (sessionId === '' || record.session_id !== sessionId) continue;
    if (record.delegation !== 'cli' || record.set_by !== 'owner-chat') continue;
    const event = grantEvent(root, record);
    if (event) out[sessionId] = { record, event };
  }
  return out;
}

// {delegation: 'cli'|'native', setBy: 'owner-terminal'|'owner-chat'|null,
// event, ignored}. The owner's persistent setting wins only with its chained
// enable and applies to EVERY session. Else a chat grant (owner-chat,
// DELEGATION_GRANTED) applies only when `sessionId` is proven equal to the
// grant's session_id: another proven session is GRANT_OTHER_SESSION, a missing
// or unproven session is GRANT_SESSION_UNVERIFIED. Anything else is native;
// `ignored` names a forged setting or record.
function effective(root, sessionId) {
  const setting = readSetting(root);
  const enable = trustedSettingEvent(root);
  if (enable) return { delegation: 'cli', setBy: 'owner-terminal', event: enable, ignored: null };
  const grants = validGrants(root);
  if (Object.keys(grants).length > 0) {
    if (typeof sessionId !== 'string' || sessionId === '') {
      return { delegation: 'native', setBy: null, event: null, ignored: GRANT_SESSION_UNVERIFIED };
    }
    const grant = Object.prototype.hasOwnProperty.call(grants, sessionId) ? grants[sessionId] : null;
    if (grant) return { delegation: 'cli', setBy: 'owner-chat', event: grant.event, ignored: null };
    return { delegation: 'native', setBy: null, event: null, ignored: GRANT_OTHER_SESSION };
  }
  const record = read(root);
  if (record.delegation === 'cli' && record.set_by === 'owner-chat') {
    return { delegation: 'native', setBy: null, event: null, ignored: GRANT_IGNORED };
  }
  return {
    delegation: 'native',
    setBy: null,
    event: null,
    ignored: setting.delegation === 'cli' ? SETTING_IGNORED : null,
  };
}

// True when the effective mode is CLI delegation (for `sessionId` when given).
function delegationEnabled(root, sessionId) {
  return effective(root, sessionId).delegation === 'cli';
}

// One hash-chained history line per persistent mode change: the setter, time
// and sha256 of the written setting file make an enable the owner did not
// make visible (and unusable). Skipped only for a partial <root>/.maestro/
// without a history chain. `carriedBy` marks an event minted by a mission
// shelve/resume rather than the owner's `-d`.
function recordModeChange(root, type, setBy, ts, carriedBy) {
  if (!fs.existsSync(paths.statePath(root))) return;
  const digest = settingHash(root);
  history.appendEvent(
    type,
    {
      delegation: type === 'DELEGATION_ENABLED' ? 'cli' : 'native',
      set_by: setBy,
      ts,
      ...(digest ? { setting_sha256: digest } : {}),
      ...(carriedBy ? { carried_by: carriedBy } : {}),
    },
    { root, actor: setBy },
  );
}

// The owner's terminal turned CLI delegation on (`maestro -d`).
function enableOwner(root, carriedBy) {
  const ts = new Date().toISOString();
  writeJson(settingPath(root), { delegation: 'cli', set_by: 'owner-terminal', ts });
  recordModeChange(root, 'DELEGATION_ENABLED', 'owner-terminal', ts, carriedBy);
}

// The owner's terminal turned it off (`maestro delegation native`): the
// setting and the conversation record both go back to native.
function disableOwner(root) {
  const ts = new Date().toISOString();
  writeJson(settingPath(root), { delegation: 'native', set_by: 'owner-terminal', ts });
  recordModeChange(root, 'DELEGATION_DISABLED', 'owner-terminal', ts);
  // The owner turned CLI delegation off: the per-session chat grants go too.
  if (fs.existsSync(grantsPath(root))) writeJson(grantsPath(root), {});
  const record = read(root);
  delete record.set_by;
  writeJson(currentPath(root), { ...record, delegation: 'native', ts });
}

// The chat grant: the hook writes the per-session grant entry (grants.json)
// plus the conversation record mirror, and appends the chained
// DELEGATION_GRANTED event the grant is trusted by. The event is written
// first; if the chain is unavailable no record is written. `carriedBy` marks
// an event minted by a mission shelve/resume, which re-records the same grant
// it carried across.
function grantChat(root, sessionId, carriedBy) {
  if (typeof sessionId !== 'string' || sessionId === '') return null;
  const record = read(root);
  const body = {
    delegation: 'cli',
    set_by: 'owner-chat',
    session_id: sessionId,
    ts: new Date().toISOString(),
  };
  if (fs.existsSync(paths.statePath(root))) {
    history.appendEvent(
      'DELEGATION_GRANTED',
      {
        session_id: sessionId,
        grant_sha256: sha256(JSON.stringify(body)),
        ...(carriedBy ? { carried_by: carriedBy } : {}),
      },
      { root, actor: 'owner-chat' },
    );
  }
  writeJson(grantsPath(root), { ...readGrants(root), [sessionId]: body });
  writeJson(currentPath(root), { ...record, ...body });
  return body;
}

// Drop one session's chat grant: a reused session_id starting or clearing a
// conversation does not carry the old grant. Its DELEGATION_GRANTED event
// stays in the chain but no longer authorizes anything.
function clearGrant(root, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return;
  const grants = readGrants(root);
  if (!Object.prototype.hasOwnProperty.call(grants, sessionId)) return;
  delete grants[sessionId];
  writeJson(grantsPath(root), grants);
}

function onDefault(ctx) {
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) return undefined;
  const flags = ctx.flags || {};
  const agent = inAgentSession();
  const sessionId = attest.claimForCli(root, 'default');
  // D-002: `-d` persists the owner setting whenever it comes from the owner's
  // terminal and the trusted setting is not already on — also while a chat
  // grant is active (a per-conversation grant is not the persistent setting).
  // An agent whose proven session holds a grant stays a no-op (no escalation);
  // an agent without one is refused before anything is written. A forged
  // setting file does not count as "already on".
  if (flags.delegate && !settingEnabled(root) && (!agent || !delegationEnabled(root, sessionId))) {
    requireOwnerTerminal('maestro -d');
    enableOwner(root);
  }
  const mode = effective(root, sessionId);
  const grantOnly = mode.ignored === GRANT_OTHER_SESSION || mode.ignored === GRANT_SESSION_UNVERIFIED;
  if (flags.delegate) {
    const current = read(root);
    // A chat grant is trusted by the digest of its recorded body, so a bare
    // `-d` in a granted conversation keeps that body's `ts` intact.
    writeJson(currentPath(root), {
      ...current,
      delegation: 'cli',
      set_by: mode.setBy || 'owner-terminal',
      hooks: Boolean(flags.hooks),
      ts: current.ts || new Date().toISOString(),
    });
  } else if (!grantOnly && mode.setBy !== 'owner-chat' && (!agent || mode.delegation !== 'cli')) {
    // An owner's terminal keeps recording "native" (as before); an agent's
    // bare `maestro` never resets an owner setting or an active chat grant.
    // With a valid chat grant that does not belong to this (unproven or other)
    // session the record is left untouched, so the grant's conversation keeps
    // it: the per-session grants live in grants.json.
    const record = read(root);
    delete record.set_by;
    writeJson(currentPath(root), {
      ...record,
      delegation: 'native',
      hooks: Boolean(flags.hooks),
      ts: new Date().toISOString(),
    });
  }
  return undefined;
}

function run(ctx) {
  if ((ctx.rest || []).length) throw state.usageError('usage: maestro session');
  const root = paths.projectRoot();
  const sessionId = attest.claimForCli(root, 'session');
  const mode = effective(root, sessionId);
  const current = read(root);
  const record = { ...current, delegation: mode.delegation };
  if (mode.setBy) record.set_by = mode.setBy;
  else delete record.set_by;
  // When and how -d was turned on: the hash-chained event that authorizes it.
  if (mode.setBy) record.set_at = mode.event ? mode.event.ts : null;
  else delete record.set_at;
  if (mode.ignored) record.ignored = mode.ignored;
  else delete record.ignored;
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
  return 0;
}

module.exports = {
  name: 'session',
  order: 20,
  run,
  onDefault,
  currentPath,
  settingPath,
  read,
  readSetting,
  effective,
  delegationEnabled,
  settingEnabled,
  enableOwner,
  disableOwner,
  grantChat,
  clearGrant,
  lastModeEvent,
  inAgentSession,
};
