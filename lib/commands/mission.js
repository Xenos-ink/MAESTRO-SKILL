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
// .maestro/ of the shelved mission (mission/), except the project-level folders
// (PROJECT_DIRS: setup, review, test), which stay in place across shelve and
// resume. The guard denies every write under .maestro/shelves/ (CLI_ONLY_DIRS).

const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const attest = require('../core/attest.js');
const { sha256 } = require('../core/fsx.js');
const history = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const shelf = require('../core/shelf.js');
const state = require('../core/state.js');
const session = require('./session.js');
const { initialize } = require('./init.js');
const cli = require('./shared/cli.js');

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
  const { opts, positional } = cli.parseOptions(args, {
    values: ['by', 'note', 'shelve-as'],
    command: `mission ${sub}`,
    usage: USAGE,
  });
  if (positional.length !== 1) {
    throw cli.usageError(`mission ${sub}`, `${positional.length ? `unexpected argument "${positional[1]}"` : '<name> is required'}`, USAGE);
  }
  const name = positional[0];
  if (opts['shelve-as'] !== undefined && sub !== 'resume') {
    throw cli.usageError(`mission ${sub}`, '--shelve-as is only for resume', USAGE);
  }
  if (!shelf.isValidName(name)) {
    throw cli.usageError(
      `mission ${sub}`,
      `"${name}" is not a valid shelf name (letters, digits, dot, dash and underscore, 1 to 64 characters)`,
      USAGE,
    );
  }
  if (opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
    throw cli.usageError(`mission ${sub}`, '--by owner and a non-empty --note are required', USAGE);
  }
  if (opts['shelve-as'] !== undefined && !shelf.isValidName(opts['shelve-as'])) {
    throw cli.usageError(`mission ${sub}`, `--shelve-as "${opts['shelve-as']}" is not a valid shelf name`, USAGE);
  }
  return { name, by: opts.by, note: opts.note, shelveAs: opts['shelve-as'] };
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

// The files `maestro init` creates and the ones the mission commands write
// themselves (the conversation record, the owner's audit-ignore and delegation
// setting): every other entry under .maestro/ is mission content — a drafted
// GOAL.md, questions, notes, memory, briefs, evidence — and must be shelved,
// never deleted (F-008). audit/guard.log is MAESTRO's own bookkeeping (the
// owner-terminal escape writes it before the mission is judged), so a truly
// fresh mission is still discarded.
const INIT_FILES = new Set([
  'project/state.json',
  'project/history.jsonl',
  'project/audit-ignore',
  'project/delegation.json',
  'audit/snapshot.json',
  'audit/guard.log',
  'session/current.json',
  'session/grants.json',
]);

// The entries of a folder that the init layout does not hold: the mission
// holds more than `maestro init` made. An init file only counts as such when
// it is a file: a folder named like one is mission content. The project-level
// folders (PROJECT_DIRS: setup, review, test) are not mission content: a real
// directory of one of those names is skipped, while a file or a link of that
// name stays extra. A folder that cannot be read is an error, never an empty
// folder: a mission whose scan failed is not judged untouched, and nothing is
// moved or deleted (C-5).
function beyondInit(dir) {
  const extra = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch (err) {
      // the scan failed (the folder vanished, the folder cannot be read):
      // nothing is known, so nothing is judged empty
      throw new Error(`${path.join(dir, rel)} could not be read (${err.message})`);
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (child === 'shelves') continue;
      if (!rel && ent.isDirectory() && paths.PROJECT_DIRS.includes(ent.name)) continue;
      // Short-lived session attestations are bookkeeping, not mission content.
      if (child === 'session/attestations') continue;
      if (!rel && ent.isDirectory() && paths.LAYOUT_DIRS.includes(ent.name)) {
        walk(child);
        continue;
      }
      if (ent.isFile() && INIT_FILES.has(child)) continue;
      extra.push(child);
    }
  };
  walk('');
  return extra;
}

// A mission nobody touched: the initial state, a history that holds only the
// genesis line and the mission events, and a .maestro/ that holds nothing
// beyond what `maestro init` creates.
function isUntouched(root, loaded) {
  if (loaded.state.state !== state.INITIAL) return false;
  for (const line of loaded.lines) {
    if (line.to !== undefined) {
      if (line.to !== state.INITIAL) return false;
      continue;
    }
    if (line.type !== 'MISSION_SHELVED' && line.type !== 'MISSION_RESUMED') return false;
  }
  return beyondInit(paths.maestroDir(root)).length === 0;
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
  const rec = session.read(root);
  // The open conversation record names the session whose grant is current;
  // an attested caller (if any) proves its own.
  const sessionId =
    attest.claimForCli(root, 'mission') ||
    (typeof rec.session_id === 'string' && rec.session_id !== '' ? rec.session_id : undefined);
  const mode = session.effective(root, sessionId);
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
    state.writeSessionRecord(root, {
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
    if (Boolean(rec.hooks) !== mode.hooks) state.writeSessionRecord(root, { ...rec, hooks: mode.hooks });
  } else {
    // A restored mission may carry a cli setting the conversation did not have.
    if (session.settingEnabled(root)) session.disableOwner(root);
    else {
      const next = { ...session.read(root), delegation: 'native', hooks: mode.hooks, ts: new Date().toISOString() };
      delete next.set_by;
      state.writeSessionRecord(root, next);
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
  let manifest;
  try {
    manifest = buildManifest(root, name, note, current, goalFirst, gitHead);
    shelf.writeManifest(root, name, manifest);
  } catch (err) {
    // The manifest of the mission could not be built or written: the mission
    // is put back where it came from, so the project is as it was before this
    // command (M-5).
    const back = putOutgoingBack(root, name, false);
    throw new Error(`maestro: mission shelve ${name} failed: ${err.message}; ${back}`);
  }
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

// Puts the outgoing mission back after the incoming move failed: the project
// must be as it was before the command. The mission is in the aside shelf; it
// comes back from there exactly as it was (its files, its history and its
// audit baseline), and the shelf is removed only when every entry was moved
// back and the shelf was read completely. What could not be put back is named.
function putOutgoingBack(root, asideName, untouched) {
  const what = untouched ? 'the fresh mission' : 'the current mission';
  const back = shelf.restoreInto(root, asideName);
  if (back.error) {
    return `${what} could not be put back: .maestro/shelves/${asideName}/mission could not be read (${back.error.message}); it is kept there`;
  }
  if (back.left.length > 0) {
    return `${what} could not be put back: ${back.left.join(', ')} stay in .maestro/shelves/${asideName}/mission`;
  }
  try {
    shelf.removeShelf(root, asideName);
  } catch (err) {
    return `${what} was put back, but the shelf ${asideName} could not be removed (${err.message})`;
  }
  return `${what} was put back, nothing changed`;
}

// Discards the fresh mission that was set aside: the staged tree is checked
// against the init layout before anything is removed (C-5). A file that was
// written after the mission was judged untouched — or a tree that cannot be
// read — keeps the shelf, and the file is named. Only the verified init files
// are removed, and the layout folders are removed when they are empty: a file
// saved while the mission is discarded survives. Returns null when the mission
// was discarded, the warning to report when it was kept.
function discardFresh(root, asideName) {
  const where = `.maestro/shelves/${asideName}/mission`;
  let extra;
  try {
    extra = beyondInit(shelf.missionDir(root, asideName));
  } catch (err) {
    return `the fresh mission was not discarded: ${err.message}; it is in ${where}`;
  }
  if (extra.length > 0) {
    const verb = extra.length === 1 ? 'is' : 'are';
    return `the fresh mission was not discarded: ${extra.join(', ')} ${verb} not part of the init layout; it is in ${where}`;
  }
  const kept = shelf.discardStaged(root, asideName, INIT_FILES);
  if (kept.length > 0) {
    const verb = kept.length === 1 ? 'stays' : 'stay';
    return `the fresh mission was not discarded: ${kept.join(', ')} ${verb} in ${where}`;
  }
  try {
    shelf.removeShelf(root, asideName);
  } catch (err) {
    return `the fresh mission was not discarded: ${err.message}; it is in ${where}`;
  }
  return null;
}

// `maestro mission resume <name>`: the shelf comes back exactly as it was.
// The mission that is active now is set aside first (under --shelve-as, or
// auto-<UTC stamp>), unless it is a fresh one nobody touched — the initial
// state and a .maestro/ that holds nothing beyond the init layout: that one
// is set aside too and discarded once the shelf is back. A mission holding
// drafted files is shelved, never deleted. The outgoing mission is put back
// only when the incoming move was rolled back completely: with entries of it
// still active in .maestro/ nothing is moved over them.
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
  const stamp = utcStamp();
  const outgoingName = shelveAs || `auto-${stamp}`;
  if (fs.existsSync(shelf.shelfDir(root, outgoingName))) {
    throw history.gateError('SHELF_EXISTS', `the shelf ${outgoingName} already exists; nothing changed`);
  }

  const current = state.load(root); // TAMPER_DETECTED
  let untouched;
  try {
    untouched = isUntouched(root, current);
  } catch (err) {
    throw new Error(
      `maestro: mission resume ${name} failed: ${err.message}; nothing changed`,
    );
  }
  const attributions = nonMainAttributions(audit.readChanges(root));
  const mode = snapshotMode(root);

  // A fresh mission is set aside in a shelf of its own: it is discarded only
  // when the incoming move succeeds, and put back unchanged when it fails.
  const asideName = untouched ? `fresh-${stamp}` : outgoingName;
  if (fs.existsSync(shelf.shelfDir(root, asideName))) {
    throw history.gateError('SHELF_EXISTS', `the shelf ${asideName} already exists; nothing changed`);
  }

  const goalFirst = firstLine(paths.goalPath(root));
  const gitHead = audit.gitHead(root);
  shelf.moveOut(root, asideName);
  try {
    shelf.writeManifest(root, asideName, buildManifest(root, asideName, note, current.state, goalFirst, gitHead));
  } catch (err) {
    // The manifest of the outgoing mission could not be built or written: it
    // is put back, so the project is as it was before this command and the
    // incoming mission is not moved over it (M-5).
    const back = putOutgoingBack(root, asideName, untouched);
    throw new Error(
      `maestro: mission resume ${name} failed: ${err.message}; ${back}; the mission ${name} is still in .maestro/shelves/${name}/mission`,
    );
  }

  try {
    shelf.moveIn(root, name);
  } catch (err) {
    // The mission that was to come back did not. The outgoing mission is put
    // back, so the project is as it was before this command — but only when
    // the incoming move was rolled back completely. With entries of it still
    // active in .maestro/ the outgoing mission is not moved over them: both
    // sets of files stay where they are and are named.
    if (err.rollback === 'partial') {
      const active = err.stranded.map((s) => `${s.name} (${s.where})`).join(', ');
      const shelved = err.shelved.map((s) => s.name).join(', ');
      throw new Error(
        `maestro: mission resume ${name} failed: ${err.message}; ${shelved} stay in .maestro/shelves/${name}/mission and ${active} stay active in .maestro/; ` +
          `the current mission stays in .maestro/shelves/${asideName}/mission; nothing was deleted`,
      );
    }
    const back = putOutgoingBack(root, asideName, untouched);
    throw new Error(
      `maestro: mission resume ${name} failed: ${err.message}; ${back}; the mission ${name} is still in .maestro/shelves/${name}/mission`,
    );
  }

  // The mission is back in .maestro/. The shelf that held it is removed and a
  // fresh mission is discarded: both are clean-up steps after a completed
  // move. A failure there is reported, but the mission stays where it
  // belongs and the outgoing mission is not moved back over it.
  const warnings = [];
  try {
    shelf.removeShelf(root, name);
  } catch (err) {
    warnings.push(`the shelf ${name} could not be removed (${err.message})`);
  }
  // A fresh mission is discarded only when the staged tree holds nothing but
  // the init layout: a file that was written after the mission was judged
  // untouched keeps the shelf, and it is named (C-5).
  let freshDiscarded = false;
  if (untouched) {
    const kept = discardFresh(root, asideName);
    if (kept) warnings.push(kept);
    else freshDiscarded = true;
  }
  for (const warning of warnings) process.stderr.write(`maestro: warning: ${warning}\n`);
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
    {
      name,
      note,
      shelved_as: untouched ? (freshDiscarded ? null : asideName) : outgoingName,
      attributed,
    },
    { root, actor: 'owner' },
  );

  const what = untouched
    ? freshDiscarded
      ? 'the fresh mission was discarded'
      : `the fresh mission was kept in .maestro/shelves/${asideName}`
    : `the current mission became ${outgoingName}`;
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
    if (args.length > 0) throw cli.usageError('mission list', `unexpected argument "${args[0]}"`, USAGE);
    return doList(root);
  }
  if (sub !== 'shelve' && sub !== 'resume') throw cli.usageError('mission', undefined, USAGE);
  const opts = parseArgs(sub, args);
  if (sub === 'shelve') return doShelve(root, opts.name, opts.note);
  return doResume(root, opts.name, opts.note, opts.shelveAs);
}

module.exports = { name: 'mission', run, usage: USAGE };
