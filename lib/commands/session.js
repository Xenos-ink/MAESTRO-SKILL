'use strict';

// P7 — the session record <root>/.maestro/session/current.json (master
// mission §6.2 step 3): {delegation: "cli"|"native", set_by, hooks, ts, ...}.
// onDefault (order 20), run by bare `maestro`: with -d records delegation
// "cli" for the conversation, without -d "native" — except that an agent
// session never overwrites an active owner setting or chat grant.
// ADR-009 (D-001): CLI delegation is controlled solely from the owner's
// terminal. The persistent owner setting lives in
// <root>/.maestro/project/delegation.json and is written only by the CLI from
// the owner's terminal (`maestro -d`, `maestro delegation native`); it applies
// to EVERY session.
// Every persistent enable or disable appends a hash-chained DELEGATION_ENABLED
// / DELEGATION_DISABLED history event (setter, time and the setting file's
// sha256). effective() honours the setting only while its event matches, so a
// file written without the CLI turns nothing on and is named in
// `maestro status`. The agent has no visible route to the file: the guard
// classifies it CLI_ONLY, refuses the hook entry (HOOK_ENTRY_INVOKED) and
// denies any shell command line that runs maestro with -d/--delegate/delegation
// native other than as one static invocation of the real CLI (OWNER_ESCAPE);
// the evaluator, script and computed-word forms the scan cannot read are the
// documented limits (references/prevention-layers.md).
// Other keys (e.g. restored_from written by lib/core/archive.js) are kept.
// Nothing is written in a directory without .maestro/ (bare maestro does not
// initialize a project here).
//   maestro session        print the effective record

const fs = require('node:fs');

const { sha256 } = require('../core/fsx.js');
const history = require('../core/history.js');
const { requireOwnerTerminal, SESSION_MARKERS } = require('../core/owner.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const currentPath = (root) => paths.sessionRecordPath(root);
const settingPath = (root) => paths.delegationSettingPath(root);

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

// {delegation: 'cli'|'native', setBy: 'owner-terminal'|null, event, ignored}.
// Only the owner's persistent setting with its chained DELEGATION_ENABLED
// event turns CLI delegation on; anything else is native. Extra arguments are
// ignored for backwards compatibility with callers that passed a sessionId.
function effective(root) {
  const setting = readSetting(root);
  const enable = trustedSettingEvent(root);
  if (enable) return { delegation: 'cli', setBy: 'owner-terminal', event: enable, ignored: null };
  return {
    delegation: 'native',
    setBy: null,
    event: null,
    ignored: setting.delegation === 'cli' ? SETTING_IGNORED : null,
  };
}

// True when the effective mode is CLI delegation.
function delegationEnabled(root) {
  return effective(root).delegation === 'cli';
}

// The owner's terminal turned CLI delegation on (`maestro -d`). The core
// writer (state.writeDelegationSetting, ADR-002) appends the chained
// DELEGATION_ENABLED event under the project lock and writes the setting; a
// command that cannot record its event writes no setting.
function enableOwner(root, carriedBy) {
  state.writeDelegationSetting(
    root,
    { delegation: 'cli', set_by: 'owner-terminal', ts: new Date().toISOString() },
    carriedBy,
  );
}

// The owner's terminal turned it off (`maestro delegation native`): the
// setting and the conversation record both go back to native.
function disableOwner(root) {
  const ts = new Date().toISOString();
  state.writeDelegationSetting(root, { delegation: 'native', set_by: 'owner-terminal', ts });
  const record = read(root);
  delete record.set_by;
  state.writeSessionRecord(root, { ...record, delegation: 'native', ts });
}

function onDefault(ctx) {
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) return undefined;
  const flags = ctx.flags || {};
  const agent = inAgentSession();
  // ADR-009 (D-001): `-d` persists the owner setting only from the owner's
  // terminal. An agent without an active owner setting is refused before
  // anything is written. A forged setting file does not count as "already on".
  if (flags.delegate && !settingEnabled(root)) {
    requireOwnerTerminal('maestro -d');
    enableOwner(root);
  }
  const mode = effective(root);
  if (flags.delegate) {
    const current = read(root);
    state.writeSessionRecord(root, {
      ...current,
      delegation: 'cli',
      set_by: mode.setBy || 'owner-terminal',
      hooks: Boolean(flags.hooks),
      ts: current.ts || new Date().toISOString(),
    });
  } else if (!agent || mode.delegation !== 'cli') {
    // An owner's terminal keeps recording "native" (as before); an agent's
    // bare `maestro` never resets an owner setting.
    const record = read(root);
    delete record.set_by;
    state.writeSessionRecord(root, {
      ...record,
      delegation: 'native',
      hooks: Boolean(flags.hooks),
      ts: new Date().toISOString(),
    });
  }
  return undefined;
}

function run(ctx) {
  if ((ctx.rest || []).length) throw cli.usageError('session', `unexpected argument "${ctx.rest[0]}"`, 'usage: maestro session');
  const root = paths.projectRoot();
  const mode = effective(root);
  const current = read(root);
  const record = { ...current, delegation: mode.delegation };
  if (mode.setBy) record.set_by = mode.setBy;
  else delete record.set_by;
  // When and how -d was turned on: the hash-chained event that authorizes it.
  if (mode.setBy) record.set_at = mode.event ? mode.event.ts : null;
  else delete record.set_at;
  if (mode.ignored) record.ignored = mode.ignored;
  else delete record.ignored;
  cli.printJson(record);
  return 0;
}

module.exports = {
  name: 'session',
  order: 20,
  usage: 'usage: maestro session',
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
  lastModeEvent,
  inAgentSession,
};
