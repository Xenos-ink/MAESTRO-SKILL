'use strict';

// P29 — `maestro mission shelve|resume|list`: put the whole current mission
// aside (as if `maestro init` had just been run) and bring a shelved mission
// back exactly as it was, shelving the mission that is active at that moment.
//
//   maestro mission shelve <name> --by owner --note "<owner words>"
//   maestro mission resume <name> --by owner --note "<owner words>" [--shelve-as <other>]
//   maestro mission list
//
// shelve and resume are the owner's act: inside an agent session they refuse
// OWNER_TERMINAL_REQUIRED (lib/core/owner.js). Both refuse RUN_IN_FLIGHT while
// a CLI run is alive, and a shelf that already exists (SHELF_EXISTS) or is
// missing (SHELF_NOT_FOUND). A resume verifies every file of the shelf against
// its manifest before it moves anything (TAMPER_DETECTED): nothing changes
// when it refuses.
//
// The shelf lives in .maestro/shelves/<name>/: manifest.json plus the whole
// .maestro/ of the shelved mission (mission/). The guard denies every write
// under .maestro/shelves/ (CLI_ONLY_DIRS).

const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const { sha256, writeJson } = require('../core/fsx.js');
const history = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const shelf = require('../core/shelf.js');
const state = require('../core/state.js');
const session = require('./session.js');
const { initialize } = require('./init.js');

const USAGE = [
  'usage: maestro mission shelve <name> --by owner --note "<owner words>"',
  '       maestro mission resume <name> --by owner --note "<owner words>" [--shelve-as <other>]',
  '       maestro mission list',
].join('\n');

const out = (text) => process.stdout.write(`${text}\n`);

const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

// The first non-empty line of a file, or null when it has none.
function firstLine(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() !== '') return line.trim();
  }
  return null;
}

// The owner's audit-ignore (configuration, not mission state): it comes back
// with the fresh mission.
function readAuditIgnore(root) {
  try {
    return fs.readFileSync(audit.auditIgnorePath(root), 'utf8');
  } catch {
    return null;
  }
}

// auto-<UTC yyyymmddThhmmss>
function utcStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

// The arguments of shelve and resume: the shelf name, --by owner, --note and
// (resume only) --shelve-as.
function parseArgs(sub, args) {
  const opts = { name: null, by: null, note: null, shelveAs: null };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const key = arg === '--by' ? 'by' : arg === '--note' ? 'note' : arg === '--shelve-as' ? 'shelveAs' : null;
    if (key === null) {
      if (arg.startsWith('--') || opts.name !== null) {
        throw state.usageError(`maestro mission ${sub}: unexpected argument "${arg}"\n${USAGE}`);
      }
      opts.name = arg;
      continue;
    }
    if (key === 'shelveAs' && sub !== 'resume') {
      throw state.usageError(`maestro mission ${sub}: --shelve-as is only for resume\n${USAGE}`);
    }
    if (i + 1 >= args.length) throw state.usageError(`maestro mission ${sub}: ${arg} needs a value\n${USAGE}`);
    if (opts[key] !== null) throw state.usageError(`maestro mission ${sub}: ${arg} twice\n${USAGE}`);
    opts[key] = args[(i += 1)];
  }
  if (opts.name === null) throw state.usageError(`maestro mission ${sub}: <name> is required\n${USAGE}`);
  if (!shelf.isValidName(opts.name)) {
    throw state.usageError(
      `maestro mission ${sub}: "${opts.name}" is not a valid shelf name (letters, digits, dot, dash and underscore, 1 to 64 characters)\n${USAGE}`,
    );
  }
  if (opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
    throw state.usageError(`maestro mission ${sub}: --by owner and a non-empty --note are required\n${USAGE}`);
  }
  if (opts.shelveAs !== null && !shelf.isValidName(opts.shelveAs)) {
    throw state.usageError(`maestro mission ${sub}: --shelve-as "${opts.shelveAs}" is not a valid shelf name\n${USAGE}`);
  }
  return opts;
}

// Refused while a CLI run is alive: the mission moves under the run.
function assertNoRunInFlight(root) {
  const runs = audit.readActiveRuns(root);
  if (runs.length > 0) {
    throw history.gateError(
      'RUN_IN_FLIGHT',
      `${runs.length} CLI run(s) are alive (.maestro/session/active-runs.json); nothing changed`,
    );
  }
}

// The manifest of a shelved mission: what it was and every file it held.
function buildManifest(root, name, note, stateObj, goalFirst, gitHead) {
  return {
    schema: shelf.SCHEMA,
    name,
    note,
    ts: new Date().toISOString(),
    state: stateObj.state,
    plan: stateObj.plan,
    goal_first_line: goalFirst,
    git_head: gitHead,
    files: shelf.fileHashes(shelf.missionDir(root, name)),
  };
}

// A mission nobody touched: the initial state and a history that holds only
// the genesis line and the mission events.
function isUntouched(loaded) {
  if (loaded.state.state !== state.INITIAL) return false;
  for (const line of loaded.lines) {
    if (line.to !== undefined) {
      if (line.to !== state.INITIAL) return false;
      continue;
    }
    if (line.type !== 'MISSION_SHELVED' && line.type !== 'MISSION_RESUMED') return false;
  }
  return true;
}

// {<path>: Set<sha256>} of the outgoing mission's non-main audit lines. Only
// those may be carried over: a main write is never an attribution.
function nonMainAttributions(lines) {
  const map = new Map();
  for (const line of lines) {
    if (!Array.isArray(line.paths) || !line.sha256 || typeof line.sha256 !== 'object') continue;
    if (line.actor === 'main') continue;
    for (const p of line.paths) {
      const sha = line.sha256[p];
      if (sha === undefined) continue;
      const key = fold(p);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(sha);
    }
  }
  return map;
}

// The paths the restored mission cannot attribute, but the outgoing mission
// did attribute to a non-main actor: they are carried over. Everything else
// stays unattributed (the owner decides with `maestro audit attribute`).
function carryOver(root, baseline, attributions) {
  let result;
  try {
    result = audit.verify(root, baseline);
  } catch {
    return []; // the audit could not run: nothing is carried over
  }
  const carried = [];
  for (const rel of result.unattributed) {
    const shas = attributions.get(fold(rel));
    if (!shas) continue;
    const sha = audit.contentSha(path.join(root, rel));
    if (sha && shas.has(sha)) carried.push(rel);
  }
  return carried;
}

// The delegation mode belongs to the conversation, not to a mission: shelve
// and resume keep the mode as it is now, never reset it to native and never
// bring back the shelved mission's. Phase 05 (D-002) makes a mode count only
// through the owner setting with its chained DELEGATION_ENABLED or the chat
// grant with its chained DELEGATION_GRANTED, so the snapshot records the
// effective mode before the .maestro/ move and re-records that same mode after
// it; the authority is carried across, not reset.
function snapshotMode(root) {
  const mode = session.effective(root);
  const rec = session.read(root);
  return {
    delegation: mode.delegation,
    setBy: mode.setBy,
    sessionId: rec.session_id || null,
    hooks: Boolean(rec.hooks),
  };
}

function restoreMode(root, mode, carriedBy) {
  if (mode.setBy === 'owner-terminal') {
    session.enableOwner(root, carriedBy);
    writeJson(session.currentPath(root), {
      ...session.read(root),
      delegation: 'cli',
      set_by: 'owner-terminal',
      hooks: mode.hooks,
      ts: new Date().toISOString(),
    });
  } else if (mode.setBy === 'owner-chat' && mode.sessionId) {
    // grantChat writes the record and appends the chained grant it is trusted
    // by; its digest covers delegation, set_by, session_id and ts only, so the
    // hooks flag may be aligned afterwards without breaking the grant.
    session.grantChat(root, mode.sessionId, carriedBy);
    const rec = session.read(root);
    if (Boolean(rec.hooks) !== mode.hooks) writeJson(session.currentPath(root), { ...rec, hooks: mode.hooks });
  } else {
    // A restored mission may carry a cli setting the conversation did not have.
    if (session.settingEnabled(root)) session.disableOwner(root);
    else {
      const next = { ...session.read(root), delegation: 'native', hooks: mode.hooks, ts: new Date().toISOString() };
      delete next.set_by;
      writeJson(session.currentPath(root), next);
    }
  }
}

// `maestro mission shelve <name>`: the whole mission goes to
// .maestro/shelves/<name>/ and a fresh mission starts, exactly like
// `maestro init` makes one.
function doShelve(root, name, note) {
  requireOwnerTerminal(`maestro mission shelve ${name}`);
  assertNoRunInFlight(root);
  if (fs.existsSync(shelf.shelfDir(root, name))) {
    throw history.gateError('SHELF_EXISTS', `the shelf ${name} already exists (.maestro/shelves/${name}); nothing changed`);
  }
  const { state: current } = state.load(root); // TAMPER_DETECTED before anything moves
  const goalFirst = firstLine(paths.goalPath(root));
  const gitHead = audit.gitHead(root);
  const ignore = readAuditIgnore(root);
  const mode = snapshotMode(root);

  shelf.moveOut(root, name);
  const manifest = buildManifest(root, name, note, current, goalFirst, gitHead);
  shelf.writeManifest(root, name, manifest);
  const manifestSha = sha256(fs.readFileSync(shelf.manifestPath(root, name)));

  // The fresh mission: the layout, the initial state with a new audit
  // baseline, the genesis history line and the exclude lines. The owner's
  // audit-ignore comes back; everything else starts new.
  initialize(root, {
    carry: ignore === null ? [] : [{ file: audit.auditIgnorePath(root), content: ignore }],
  });
  restoreMode(root, mode, 'mission shelve');
  history.appendEvent(
    'MISSION_SHELVED',
    { name, note, previous_state: current.state, manifest_sha256: manifestSha },
    { root, actor: 'owner' },
  );

  out(`maestro: shelved ${name} (state ${current.state}); fresh mission initialized`);
  return 0;
}

// `maestro mission resume <name>`: the shelf comes back exactly as it was.
// The mission that is active now is shelved first (under --shelve-as, or
// auto-<UTC stamp>), unless it is a fresh one nobody touched: that one is
// discarded.
function doResume(root, name, note, shelveAs) {
  requireOwnerTerminal(`maestro mission resume ${name}`);
  assertNoRunInFlight(root);
  if (!fs.existsSync(shelf.shelfDir(root, name))) {
    throw history.gateError('SHELF_NOT_FOUND', `no shelf ${name} under .maestro/shelves/; nothing changed`);
  }
  const check = shelf.verify(root, name);
  if (!check.ok) {
    throw history.gateError(
      'TAMPER_DETECTED',
      `the shelf ${name} does not match its manifest: ${check.reason}; nothing changed`,
    );
  }
  const outgoingName = shelveAs || `auto-${utcStamp()}`;
  if (fs.existsSync(shelf.shelfDir(root, outgoingName))) {
    throw history.gateError('SHELF_EXISTS', `the shelf ${outgoingName} already exists; nothing changed`);
  }

  const current = state.load(root); // TAMPER_DETECTED
  const untouched = isUntouched(current);
  const attributions = nonMainAttributions(audit.readChanges(root));
  const mode = snapshotMode(root);

  if (untouched) {
    shelf.discardCurrent(root);
  } else {
    const goalFirst = firstLine(paths.goalPath(root));
    const gitHead = audit.gitHead(root);
    shelf.moveOut(root, outgoingName);
    shelf.writeManifest(root, outgoingName, buildManifest(root, outgoingName, note, current.state, goalFirst, gitHead));
  }

  shelf.moveIn(root, name);
  // The conversation's mode stays; the rest of the restored record comes back.
  restoreMode(root, mode, 'mission resume');

  // Audit continuity: what the outgoing mission attributed is carried over
  // into the restored mission.
  const restored = state.load(root);
  const attributed = carryOver(root, restored.state.audit_baseline, attributions);
  if (attributed.length > 0) {
    audit.appendChange(root, {
      tool: 'mission-resume',
      paths: attributed,
      actor: `mission:${outgoingName}`,
      ok: true,
    });
  }
  history.appendEvent(
    'MISSION_RESUMED',
    { name, note, shelved_as: untouched ? null : outgoingName, attributed },
    { root, actor: 'owner' },
  );

  const what = untouched ? 'the fresh mission was discarded' : `the current mission became ${outgoingName}`;
  out(`maestro: resumed ${name} (state ${restored.state.state}, plan ${restored.state.plan}); ${what}; ${attributed.length} path(s) carried over`);
  return 0;
}

// `maestro mission list`: one line per shelf. Allowed anywhere, also inside
// an agent session.
function doList(root) {
  const shelves = shelf.list(root);
  if (shelves.length === 0) {
    out('maestro: no shelved missions');
    return 0;
  }
  for (const item of shelves) {
    const m = item.manifest || {};
    out([item.name, m.state || 'unknown', m.ts || 'unknown', m.goal_first_line || '', m.note || ''].join(' | '));
  }
  return 0;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  if (sub === 'list') {
    if (args.length > 0) throw state.usageError(`maestro mission list: unexpected argument "${args[0]}"\n${USAGE}`);
    return doList(root);
  }
  if (sub !== 'shelve' && sub !== 'resume') throw state.usageError(USAGE);
  const opts = parseArgs(sub, args);
  if (sub === 'shelve') return doShelve(root, opts.name, opts.note);
  return doResume(root, opts.name, opts.note, opts.shelveAs);
}

module.exports = { name: 'mission', run };
