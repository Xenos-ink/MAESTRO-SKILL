'use strict';

// P9 acceptance tests (part 2) — lifecycle hook events (master mission §6.7,
// phase P9 "Tests first" plus the §6.7 event table and host matrix). Written
// test-first: hooks/core/events/{session_start,pre_compact,stop,session_end}.js
// do not exist yet. The landed dispatcher (hooks/core/maestro-hook.js) exits 0
// silently for an event without a handler, so today every archive-file,
// current.json and stdout-content assertion below fails for exactly that
// reason. Two tests (outside-project silence, MAESTRO_HOOK_DISABLE) would pass
// vacuously today, so each carries an in-project CONTRAST assertion on the
// same event that must fail until the handler exists and runs.
//
// Fixed contract under test:
//
//   Entry point:  spawnSync(process.execPath,
//                   [<repo>/hooks/core/maestro-hook.js,
//                    '--host', <host>, '--event', <normalized event>],
//                   { input: <JSON payload on stdin>, cwd: <project root>,
//                     env })  — MAESTRO_HOME is set by withHome().
//   Lifecycle payloads are inline here (allowedPaths forbids new fixture
//   files). Shapes follow tests/fixtures/payloads/README.md: snake_case JSON
//   on stdin { hook_event_name, session_id, cwd, ... } — VERIFIED for
//   claude-code, ASSUMPTION (same shape) for the other hosts:
//     session_start { source }        source: 'compact' | 'startup' | 'resume';
//                                     kimi/codex payloads carry NO source field
//     pre_compact    { trigger }      trigger: 'manual'
//     stop           { stop_hook_active }  boolean
//     session_end    { reason }       reason: 'clear'
//
//   Event behaviour (§6.7 table):
//     session_start  source=compact → restore + inject the 9-item summary
//                    (bounded, < 2000 chars) + references; startup/resume →
//                    status, next action, and every ARCHIVE_FAILED since the
//                    last restore. Hosts without a compact source (kimi VERIFIED,
//                    codex ASSUMPTION) restore on session_start when the newest
//                    archive is newer than the last restored_from recorded in
//                    .maestro/session/current.json — and must not repeat until
//                    a newer archive appears.
//     pre_compact    write the 9-item archive (kind 'compact') under
//                    .maestro/archive/compact/, verify its hashes; on failure
//                    report the reason on stderr with a non-zero exit and
//                    append a HOOK_ARCHIVE_FAILED event to
//                    .maestro/project/history.jsonl (landed §6.8 protocol,
//                    fault injection MAESTRO_FAULT=archive-write).
//     stop           rolling checkpoint (same 9-item archive, kind
//                    'checkpoint'); respects stop_hook_active=true (no
//                    archive, exit 0) and NEVER asks to continue (no
//                    decision:"block" / permissionDecision:"deny" anywhere).
//     session_end    close the session record (.maestro/session/current.json)
//                    and write a final checkpoint archive (kind 'checkpoint').
//
//   Output contract per host (landed hooks/core/emit.js):
//     context      claude-code, codex  exit 0 + stdout JSON
//                    {"hookSpecificOutput":{"hookEventName":"SessionStart",
//                     "additionalContext":"<text>"}}
//                  zcode              exit 0 + stdout JSON with ONLY the key
//                                     "additionalContext"
//                  kimi-code, opencode exit 0 + the plain text on stdout
//     success (pre_compact/stop/session_end) exit 0; a fault exits NON-ZERO
//     with the reason on stderr (§6.7 pre_compact row). No lifecycle event
//     ever emits a deny/block decision.
//
//   Host matrix encoded (§6.7; V = verified, A = assumption):
//     claude-code  pre_compact, session_start (compact + startup), stop,
//                  session_end — all VERIFIED wired
//     zcode        session_start (compact VERIFIED), stop (VERIFIED);
//                  NO PreCompact and NO SessionEnd (VERIFIED) — not tested here
//     kimi-code    pre_compact, session_start (no compact source VERIFIED →
//                  newer-archive restore), stop, session_end
//     codex        pre_compact, session_start (source ASSUMPTION →
//                  newer-archive restore "as with kimi"), stop, session_end
//     opencode     guard + audit only — none of these events; not tested here
//
//   Archive format (landed lib/core/archive.js, §6.8): JSON file
//     {schema:'maestro-archive.v1', kind, ts, items:{'1'..'9'},
//      item_sha:{'1'..'9'}, sha256}
//     item_sha[k] = sha256(JSON.stringify(items[k]));
//     sha256      = sha256(JSON.stringify(archive minus its own sha256 field));
//     compact | checkpoint kinds live under .maestro/archive/compact/.
//   A successful archive appends {type:'ARCHIVED', kind, path, sha256} to
//   .maestro/audit/audit.jsonl (§6.8 step 3). Restore records
//   restored_from:{path, sha256, ts} into .maestro/session/current.json and
//   brings wiped session notes back into
//   .maestro/session/default/notes.jsonl (landed P3 memory layout).
//
//   Code words: ARCHIVE_FAILED (stderr of a failed archive run),
//   HOOK_ARCHIVE_FAILED (history event type), MAESTRO_HOOK_DISABLE (kill
//   switch, logged to .maestro/audit/guard.log), NO_ARCHIVE (unused here).
//
//   CLI contract used to prepare projects (landed phases): tests drive the
//   CLI only through runCli(); exit 0 ok · 1 runtime failure · 2 usage · 3
//   gate refusal with the code word on stderr. Lifecycle walks use P2
//   commands only: `maestro init`, write .maestro/project/GOAL.md, then
//   `maestro state transition <to> --reason x`; session notes via P3
//   `maestro memory set <key> <value> --scope session`; archives via P8
//   `maestro archive --reason compact` (one stdout line carrying the archive
//   sha256). All state lives in temp dirs with a temp MAESTRO_HOME.
//
//   ASSUMPTIONS (design silent → simplest choice, recorded for the HANDOFF):
//     - "closes the session record" = .maestro/session/current.json exists
//       after session_end with closed === true.
//     - the session_end "final checkpoint" is a kind-'checkpoint' archive
//       (not kind 'final', which would move the whole mission).
//     - the stop "evidence reminder" channel is not pinned (design silent).
//     - a faulted pre_compact exits non-zero (§6.7 says non-zero; §6.8's
//       exit 1 for the CLI is not pinned onto the hook).

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

const ITEM_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const LIFECYCLE_EVENTS = ['session_start', 'pre_compact', 'stop', 'session_end'];
const EVENT_NAMES = {
  session_start: 'SessionStart',
  pre_compact: 'PreCompact',
  stop: 'Stop',
  session_end: 'SessionEnd',
};

// Hosts per event, from the §6.7 host matrix.
const PRE_COMPACT_HOSTS = ['claude-code', 'kimi-code', 'codex'];
const STOP_HOSTS = ['claude-code', 'zcode', 'kimi-code', 'codex'];
const SESSION_END_HOSTS = ['claude-code', 'kimi-code', 'codex'];

const COMPACT_MARKER = 'p9ea-compact-marker: the summary must come from the archive';
const KIMI_MARKER = 'p9ea-kimi-marker: the newer-archive restore must not repeat';
const CODEX_MARKER = 'p9ea-codex-marker: newer archive wins, as with kimi';

// --- helpers ---------------------------------------------------------------

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// Spawn the hook entry point with spawnSync, no shell; the JSON payload goes
// to stdin (same pattern as tests/guard.test.js).
function runHook(host, event, payload, { cwd, env } = {}) {
  const result = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', host, '--event', event],
    {
      cwd,
      env: env === undefined ? process.env : { ...process.env, ...env },
      input: JSON.stringify(payload),
      encoding: 'utf8',
    },
  );
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

let sessionSeq = 0;
function mkPayload(event, proj, extra = {}) {
  sessionSeq += 1;
  return {
    hook_event_name: EVENT_NAMES[event],
    session_id: `sess-p9ea-hooks-${sessionSeq}`,
    cwd: proj,
    ...extra,
  };
}

function setupProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  return proj;
}

// Walk the P2 lifecycle to `planning`: GOAL.md first, then the legal
// initialized -> goal_defined -> analyzing -> planning transitions.
function walkToPlanning(proj, env) {
  const goal = path.join(proj, '.maestro', 'project', 'GOAL.md');
  fs.writeFileSync(goal, [
    '# Goal',
    '## Request', 'Survive a compaction with the 9-item archive.',
    '## Intent', '- Literal ask: survive a compaction.',
    '## End result', 'The session survives compaction.',
    '## Problem', 'Compaction loses the session state.',
    '## What exists now', 'A repository with hooks.',
    '## Constraints', '- Node >= 18; no new dependencies.',
    '## Must not be touched', '- package.json',
    '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  ].join('\n'));
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    const res = runCli(['state', 'transition', to, '--reason', `walk to ${to}`], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `walk to ${to} failed: ${res.stderr}`);
  }
}

function addSessionNote(proj, env, marker) {
  const res = runCli(['memory', 'set', 'p9_hook_marker', marker, '--scope', 'session'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `memory set --scope session failed: ${res.stderr}`);
}

// Writes a compact archive with the landed P8 CLI (host-independent, so the
// session_start tests below fail only for session_start reasons).
function makeCompactArchive(proj, env, label) {
  const r = runCli(['archive', '--reason', 'compact'], { cwd: proj, env });
  assert.strictEqual(r.status, 0, `${label}: maestro archive --reason compact must exit 0 — stderr: ${r.stderr.trim()}`);
  const match = /([0-9a-f]{64})/.exec(r.stdout);
  assert.ok(match, `${label}: the stdout line carries the archive sha256 — stdout: ${r.stdout.trim()}`);
  const hits = archiveJsonFiles(proj).filter((file) => JSON.parse(fs.readFileSync(file, 'utf8')).sha256 === match[1]);
  assert.strictEqual(hits.length, 1, `${label}: exactly one archive file carries the printed sha256`);
  return { file: hits[0], sha256: match[1] };
}

function wipeSession(proj) {
  fs.rmSync(path.join(proj, '.maestro', 'session'), { recursive: true, force: true });
  assert.ok(!fs.existsSync(currentJsonPath(proj)), 'the session record is really gone before session_start');
  assert.ok(!fs.existsSync(notesPath(proj)), 'the session notes are really gone before session_start');
}

const sessionDir = (proj) => path.join(proj, '.maestro', 'session');
const currentJsonPath = (proj) => path.join(sessionDir(proj), 'current.json');
const notesPath = (proj) => path.join(sessionDir(proj), 'default', 'notes.jsonl');
const archiveRoot = (proj) => path.join(proj, '.maestro', 'archive');
const compactDir = (proj) => path.join(archiveRoot(proj), 'compact');
const historyPath = (proj) => path.join(proj, '.maestro', 'project', 'history.jsonl');
const guardLogPath = (proj) => path.join(proj, '.maestro', 'audit', 'guard.log');

// Every FILE under dir (recursive); [] when dir does not exist.
function filesUnder(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function archiveJsonFiles(proj) {
  return filesUnder(compactDir(proj)).filter((file) => file.endsWith('.json'));
}

function readJsonl(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function historyLines(proj) {
  try {
    return readJsonl(historyPath(proj));
  } catch {
    return [];
  }
}

function sessionCurrent(proj) {
  try {
    return JSON.parse(fs.readFileSync(currentJsonPath(proj), 'utf8'));
  } catch {
    return null;
  }
}

function guardLogText(proj) {
  try {
    return fs.readFileSync(guardLogPath(proj), 'utf8');
  } catch {
    return '';
  }
}

// True when needle appears anywhere inside the parsed JSON value (the §6.8
// item shapes pin content, not exact key names — same approach as P8).
function containsValue(value, needle) {
  if (value === needle) return true;
  if (Array.isArray(value)) return value.some((item) => containsValue(item, needle));
  if (value && typeof value === 'object') {
    return Object.values(value).some((item) => containsValue(item, needle));
  }
  return false;
}

// Parses a hook's stdout as JSON or fails the test naming what arrived.
function parseJsonOut(res, label) {
  try {
    return JSON.parse(res.stdout);
  } catch (err) {
    assert.fail(`${label}: stdout must be JSON — got ${JSON.stringify(res.stdout)} (${err.message})`);
  }
}

// Re-parses an archive file and recomputes every hash (§6.8 definitions).
function verifiedArchive(file, label) {
  const archive = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(archive.schema, 'maestro-archive.v1', `${label}: schema is maestro-archive.v1`);
  assert.ok(!Number.isNaN(Date.parse(archive.ts)), `${label}: ts parses as a date — ${archive.ts}`);
  assert.deepStrictEqual(Object.keys(archive.items).sort(), ITEM_KEYS, `${label}: items carry exactly the keys 1..9`);
  assert.deepStrictEqual(Object.keys(archive.item_sha).sort(), ITEM_KEYS, `${label}: item_sha carries exactly the keys 1..9`);
  const { sha256: recorded, ...rest } = archive;
  assert.strictEqual(
    recorded,
    sha256Hex(JSON.stringify(rest)),
    `${label}: sha256 recomputes over the archive minus its own sha256 field`,
  );
  for (const key of ITEM_KEYS) {
    assert.strictEqual(
      archive.item_sha[key],
      sha256Hex(JSON.stringify(archive.items[key])),
      `${label}: item_sha[${key}] recomputes over item ${key}`,
    );
  }
  return archive;
}

// A lifecycle event must never emit a deny/block decision: that is how a Stop
// hook would force the host to continue. claude-code/codex: no deny JSON on
// stdout; the exit-2 hosts: nothing on stderr.
function assertNeverBlocks(host, res, label) {
  if (host === 'claude-code' || host === 'codex') {
    const out = res.stdout.trim();
    if (out.startsWith('{')) {
      const parsed = JSON.parse(out);
      const denied =
        parsed.decision === 'block' ||
        (parsed.hookSpecificOutput &&
          (parsed.hookSpecificOutput.permissionDecision === 'deny' ||
            parsed.hookSpecificOutput.permissionDecision === 'block'));
      assert.ok(!denied, `${label}: must never carry a deny/block decision — stdout: ${res.stdout}`);
    }
  } else {
    assert.strictEqual(res.stderr, '', `${label}: nothing on stderr`);
  }
}

// --- pre_compact ------------------------------------------------------------

test('pre_compact writes a verified archive and exits 0', () => {
  withHome((home, env) => {
    for (const host of PRE_COMPACT_HOSTS) {
      const proj = setupProject(env);
      walkToPlanning(proj, env);
      addSessionNote(proj, env, `p9 pre_compact keeps this note (${host})`);
      const before = archiveJsonFiles(proj);

      const res = runHook(host, 'pre_compact', mkPayload('pre_compact', proj, { trigger: 'manual' }), {
        cwd: proj,
        env,
      });
      assert.strictEqual(res.status, 0, `${host}: pre_compact success exits 0 — stderr: ${res.stderr.trim()}`);

      const added = archiveJsonFiles(proj).filter((file) => !before.includes(file));
      assert.strictEqual(added.length, 1, `${host}: exactly one new file under .maestro/archive/compact/`);
      const archive = verifiedArchive(added[0], `${host}: the new archive`);
      assert.strictEqual(archive.kind, 'compact', `${host}: PreCompact writes a compact-kind archive`);
      assert.ok(
        containsValue(archive.items['8'], `p9 pre_compact keeps this note (${host})`),
        `${host}: item 8 snapshots the session notes`,
      );
      const archivedLine = readJsonl(path.join(proj, '.maestro', 'audit', 'audit.jsonl')).find(
        (line) => line.type === 'ARCHIVED' && line.sha256 === archive.sha256,
      );
      assert.ok(archivedLine, `${host}: the ARCHIVED audit line is appended only after verification (§6.8 step 3)`);
    }
  });
});

test('pre_compact with a fault → non-zero + stderr reason', () => {
  withHome((home, env) => {
    for (const host of PRE_COMPACT_HOSTS) {
      const proj = setupProject(env);
      walkToPlanning(proj, env);
      const beforeAll = filesUnder(archiveRoot(proj));

      const res = runHook(host, 'pre_compact', mkPayload('pre_compact', proj, { trigger: 'manual' }), {
        cwd: proj,
        env: { ...env, MAESTRO_FAULT: 'archive-write' },
      });
      assert.notStrictEqual(
        res.status,
        0,
        `${host}: a faulted pre_compact must exit non-zero — stdout: ${JSON.stringify(res.stdout)}`,
      );
      assert.ok(res.stderr.trim().length > 0, `${host}: the failure reason goes to stderr`);
      assert.strictEqual(
        filesUnder(archiveRoot(proj)).length,
        beforeAll.length,
        `${host}: no archive and no .tmp left after the fault (found: ${filesUnder(archiveRoot(proj)).join(', ')})`,
      );
      const line = historyLines(proj).find((entry) => entry.type === 'HOOK_ARCHIVE_FAILED');
      assert.ok(line, `${host}: a HOOK_ARCHIVE_FAILED event is recorded in history.jsonl`);
      assert.ok(
        typeof line.data === 'object' && line.data !== null && typeof line.data.reason === 'string' && line.data.reason.length > 0,
        `${host}: the HOOK_ARCHIVE_FAILED event carries a reason — ${JSON.stringify(line)}`,
      );
      assert.strictEqual(
        runCli(['status'], { cwd: proj, env }).status,
        0,
        `${host}: the history chain still verifies after the failure`,
      );
    }
  });
});

// --- session_start ----------------------------------------------------------

test('session_start source=compact emits the 9-item restore within the host contract (zcode: JSON with only additionalContext)', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    walkToPlanning(proj, env);
    addSessionNote(proj, env, COMPACT_MARKER);
    const { sha256: sha } = makeCompactArchive(proj, env, 'archive for the compact restore');
    wipeSession(proj);

    // claude-code: hookSpecificOutput.additionalContext, bounded under 2000.
    const cc = runHook('claude-code', 'session_start', mkPayload('session_start', proj, { source: 'compact' }), {
      cwd: proj,
      env,
    });
    assert.strictEqual(cc.status, 0, `claude-code: session_start compact exits 0 — stderr: ${cc.stderr.trim()}`);
    const ccOut = parseJsonOut(cc, 'claude-code session_start compact');
    const ccHso = ccOut.hookSpecificOutput || {};
    assert.strictEqual(ccHso.hookEventName, 'SessionStart', `claude-code: hookEventName — stdout: ${cc.stdout}`);
    const text = ccHso.additionalContext;
    assert.ok(typeof text === 'string' && text.length > 0, 'claude-code: additionalContext carries the restore');
    assert.ok(text.length < 2000, `claude-code: the restore summary stays under 2000 characters — got ${text.length}`);
    assert.ok(text.includes('planning'), `claude-code: names the restored state — ${text}`);
    assert.ok(text.includes('questions_open'), `claude-code: names the next action — ${text}`);
    assert.ok(text.includes(COMPACT_MARKER), `claude-code: carries the restored session memory (item 8) — ${text}`);
    const current = sessionCurrent(proj);
    assert.ok(current && current.restored_from, 'claude-code: restore records restored_from in .maestro/session/current.json');
    assert.strictEqual(current.restored_from.sha256, sha, 'claude-code: restored_from names the archive restored');
    assert.ok(
      fs.existsSync(notesPath(proj)) && fs.readFileSync(notesPath(proj), 'utf8').includes(COMPACT_MARKER),
      'claude-code: the wiped session notes come back from archive item 8',
    );

    // zcode: strict JSON, ONLY the key additionalContext.
    const zc = runHook('zcode', 'session_start', mkPayload('session_start', proj, { source: 'compact' }), {
      cwd: proj,
      env,
    });
    assert.strictEqual(zc.status, 0, `zcode: session_start compact exits 0 — stderr: ${zc.stderr.trim()}`);
    const zcOut = parseJsonOut(zc, 'zcode session_start compact');
    assert.deepStrictEqual(
      Object.keys(zcOut),
      ['additionalContext'],
      `zcode: stdout carries ONLY the key additionalContext — stdout: ${zc.stdout}`,
    );
    const zcText = zcOut.additionalContext;
    assert.ok(typeof zcText === 'string' && zcText.length > 0, 'zcode: additionalContext carries the restore');
    assert.ok(zcText.length < 2000, `zcode: the restore summary stays under 2000 characters — got ${zcText.length}`);
    assert.ok(zcText.includes('planning'), `zcode: names the restored state — ${zcText}`);
    assert.ok(zcText.includes(COMPACT_MARKER), `zcode: carries the restored session memory — ${zcText}`);
  });
});

test('kimi session_start with a newer archive restores', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    walkToPlanning(proj, env);
    addSessionNote(proj, env, KIMI_MARKER);
    const { sha256: sha } = makeCompactArchive(proj, env, 'archive for the kimi restore');
    wipeSession(proj);

    // Kimi has no compact source (VERIFIED host fact): the payload carries NO
    // source field, and restore fires when the newest archive is newer than
    // the last restored_from.
    const first = runHook('kimi-code', 'session_start', mkPayload('session_start', proj), { cwd: proj, env });
    assert.strictEqual(first.status, 0, `kimi-code: session_start exits 0 — stderr: ${first.stderr.trim()}`);
    assert.ok(first.stdout.includes(KIMI_MARKER), `kimi-code: the restore is injected on stdout — stdout: ${JSON.stringify(first.stdout)}`);
    assert.ok(first.stdout.includes('planning'), `kimi-code: the restore names the state — ${first.stdout}`);
    assert.ok(
      !first.stdout.trim().startsWith('{'),
      `kimi-code: kimi gets plain text, not a JSON envelope — stdout: ${JSON.stringify(first.stdout)}`,
    );
    const current = sessionCurrent(proj);
    assert.ok(current && current.restored_from, 'kimi-code: restore records restored_from in .maestro/session/current.json');
    assert.strictEqual(current.restored_from.sha256, sha, 'kimi-code: restored_from names the archive restored');
    assert.ok(
      fs.existsSync(notesPath(proj)) && fs.readFileSync(notesPath(proj), 'utf8').includes(KIMI_MARKER),
      'kimi-code: the wiped session notes come back from archive item 8',
    );
    const restoredAfterFirst = JSON.parse(JSON.stringify(current.restored_from));

    // Second session_start with no newer archive: the restore must not repeat.
    const second = runHook('kimi-code', 'session_start', mkPayload('session_start', proj), { cwd: proj, env });
    assert.strictEqual(second.status, 0, `kimi-code: second session_start exits 0 — stderr: ${second.stderr.trim()}`);
    assert.ok(
      !second.stdout.includes(KIMI_MARKER),
      `kimi-code: the restore does not repeat on the second session_start — stdout: ${JSON.stringify(second.stdout)}`,
    );
    assert.ok(
      second.stdout.includes('planning'),
      `kimi-code: the second session_start still prints the status — ${second.stdout}`,
    );
    const current2 = sessionCurrent(proj);
    assert.deepStrictEqual(
      current2 && current2.restored_from,
      restoredAfterFirst,
      'kimi-code: restored_from is untouched by the second session_start',
    );
  });
});

test('codex session_start with a newer archive restores (host matrix: newer-archive check as with kimi)', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    walkToPlanning(proj, env);
    addSessionNote(proj, env, CODEX_MARKER);
    const { sha256: sha } = makeCompactArchive(proj, env, 'archive for the codex restore');
    wipeSession(proj);

    const res = runHook('codex', 'session_start', mkPayload('session_start', proj), { cwd: proj, env });
    assert.strictEqual(res.status, 0, `codex: session_start exits 0 — stderr: ${res.stderr.trim()}`);
    const out = parseJsonOut(res, 'codex session_start');
    const hso = out.hookSpecificOutput || {};
    assert.strictEqual(hso.hookEventName, 'SessionStart', `codex: hookEventName — stdout: ${res.stdout}`);
    assert.ok(
      typeof hso.additionalContext === 'string' && hso.additionalContext.includes(CODEX_MARKER),
      `codex: additionalContext carries the restored session memory — stdout: ${res.stdout}`,
    );
    const current = sessionCurrent(proj);
    assert.ok(current && current.restored_from, 'codex: restore records restored_from');
    assert.strictEqual(current.restored_from.sha256, sha, 'codex: restored_from names the archive restored');
  });
});

test('session_start startup prints status and next action, and reports an ARCHIVE_FAILED since the last restore', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    walkToPlanning(proj, env);

    // The landed P8 CLI is the known way to record an ARCHIVE_FAILED event:
    // a faulted archive run appends HOOK_ARCHIVE_FAILED to the history chain.
    const fault = runCli(['archive', '--reason', 'compact'], { cwd: proj, env: { ...env, MAESTRO_FAULT: 'archive-write' } });
    assert.strictEqual(fault.status, 1, `the faulted CLI archive exits 1 — stderr: ${fault.stderr.trim()}`);
    assert.ok(
      historyLines(proj).some((line) => line.type === 'HOOK_ARCHIVE_FAILED'),
      'HOOK_ARCHIVE_FAILED is in the history before session_start',
    );

    const res = runHook('claude-code', 'session_start', mkPayload('session_start', proj, { source: 'startup' }), {
      cwd: proj,
      env,
    });
    assert.strictEqual(res.status, 0, `claude-code: session_start startup exits 0 — stderr: ${res.stderr.trim()}`);
    const out = parseJsonOut(res, 'claude-code session_start startup');
    const hso = out.hookSpecificOutput || {};
    assert.strictEqual(hso.hookEventName, 'SessionStart', `claude-code: hookEventName — stdout: ${res.stdout}`);
    const text = hso.additionalContext;
    assert.ok(typeof text === 'string' && text.length > 0, 'claude-code: additionalContext carries the status');
    assert.ok(text.includes('planning'), `claude-code: the status names the current state — ${text}`);
    assert.ok(text.includes('questions_open'), `claude-code: the status names the next action — ${text}`);
    assert.ok(text.includes('ARCHIVE_FAILED'), `claude-code: reports the ARCHIVE_FAILED since the last restore — ${text}`);
  });
});

// --- stop --------------------------------------------------------------------

test('stop writes a checkpoint archive and never asks to continue', () => {
  withHome((home, env) => {
    for (const host of STOP_HOSTS) {
      const proj = setupProject(env);
      walkToPlanning(proj, env);
      const before = archiveJsonFiles(proj);

      const run1 = runHook(host, 'stop', mkPayload('stop', proj, { stop_hook_active: false }), { cwd: proj, env });
      assert.strictEqual(run1.status, 0, `${host}: stop exits 0 — stderr: ${run1.stderr.trim()}`);
      assertNeverBlocks(host, run1, `${host}: stop must never ask to continue`);
      const after = archiveJsonFiles(proj);
      const added = after.filter((file) => !before.includes(file));
      assert.strictEqual(added.length, 1, `${host}: stop writes exactly one checkpoint archive`);
      const archive = verifiedArchive(added[0], `${host}: the stop checkpoint`);
      assert.strictEqual(archive.kind, 'checkpoint', `${host}: the stop archive has kind checkpoint`);

      const run2 = runHook(host, 'stop', mkPayload('stop', proj, { stop_hook_active: true }), { cwd: proj, env });
      assert.strictEqual(run2.status, 0, `${host}: stop with stop_hook_active true exits 0`);
      assertNeverBlocks(host, run2, `${host}: stop_hook_active true must not block`);
      assert.strictEqual(
        archiveJsonFiles(proj).length,
        after.length,
        `${host}: stop_hook_active true writes no archive`,
      );
    }
  });
});

// --- session_end --------------------------------------------------------------

test('session_end closes the session record and writes a final checkpoint', () => {
  withHome((home, env) => {
    for (const host of SESSION_END_HOSTS) {
      const proj = setupProject(env);
      walkToPlanning(proj, env);
      const before = archiveJsonFiles(proj);

      const res = runHook(host, 'session_end', mkPayload('session_end', proj, { reason: 'clear' }), { cwd: proj, env });
      assert.strictEqual(res.status, 0, `${host}: session_end exits 0 — stderr: ${res.stderr.trim()}`);

      const current = sessionCurrent(proj);
      assert.ok(current, `${host}: session_end leaves the session record .maestro/session/current.json`);
      assert.strictEqual(current.closed, true, `${host}: the session record is closed [ASSUMPTION: key "closed"]`);

      const added = archiveJsonFiles(proj).filter((file) => !before.includes(file));
      assert.strictEqual(added.length, 1, `${host}: session_end writes exactly one final checkpoint`);
      const archive = verifiedArchive(added[0], `${host}: the final checkpoint`);
      assert.strictEqual(
        archive.kind,
        'checkpoint',
        `${host}: the final checkpoint is a checkpoint-kind archive [ASSUMPTION: not kind "final"]`,
      );
    }
  });
});

// --- fail-open outside a project ---------------------------------------------

test('every lifecycle event exits 0 silently outside a maestro project (no .maestro/)', () => {
  withHome((home, env) => {
    const bare = mkProject(); // git repo, NO maestro init -> project root without .maestro/

    // CONTRAST (non-vacuity): inside a project each handler exists and runs.
    // Today (no handlers) every assertion in this block fails.
    const proj = setupProject(env);
    const ccStart = runHook('claude-code', 'session_start', mkPayload('session_start', proj, { source: 'startup' }), {
      cwd: proj,
      env,
    });
    assert.ok(
      ccStart.status === 0 && ccStart.stdout.trim() !== '',
      'contrast: inside a project session_start prints its status (stdout empty = handler missing)',
    );
    const beforeCompact = archiveJsonFiles(proj);
    runHook('claude-code', 'pre_compact', mkPayload('pre_compact', proj, { trigger: 'manual' }), { cwd: proj, env });
    assert.ok(
      archiveJsonFiles(proj).length > beforeCompact.length,
      'contrast: inside a project pre_compact writes an archive (no file = handler missing)',
    );
    const beforeStop = archiveJsonFiles(proj);
    runHook('claude-code', 'stop', mkPayload('stop', proj, { stop_hook_active: false }), { cwd: proj, env });
    assert.ok(
      archiveJsonFiles(proj).length > beforeStop.length,
      'contrast: inside a project stop writes a checkpoint (no file = handler missing)',
    );
    runHook('claude-code', 'session_end', mkPayload('session_end', proj, { reason: 'clear' }), { cwd: proj, env });
    assert.ok(sessionCurrent(proj) !== null, 'contrast: inside a project session_end writes the session record');

    // The actual assertions: the same events outside a maestro project are
    // silent no-ops and never create .maestro/.
    for (const event of LIFECYCLE_EVENTS) {
      const res = runHook('claude-code', event, mkPayload(event, bare, {}), { cwd: bare, env });
      assert.strictEqual(res.status, 0, `${event}: exits 0 outside a maestro project`);
      assert.strictEqual(res.stdout, '', `${event}: prints nothing outside a maestro project — stdout: ${JSON.stringify(res.stdout)}`);
      assert.strictEqual(res.stderr, '', `${event}: prints nothing on stderr outside a maestro project`);
      assert.ok(
        !fs.existsSync(path.join(bare, '.maestro')),
        `${event}: does not create .maestro/ outside a maestro project`,
      );
    }
  });
});

// --- kill switch ---------------------------------------------------------------

test('MAESTRO_HOOK_DISABLE=1 makes every lifecycle event a silent no-op', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const switched = { ...env, MAESTRO_HOOK_DISABLE: '1' };

    // CONTRAST (non-vacuity): with the switch OFF each event runs.
    const startOff = runHook('claude-code', 'session_start', mkPayload('session_start', proj, { source: 'startup' }), {
      cwd: proj,
      env,
    });
    assert.ok(
      startOff.status === 0 && startOff.stdout.trim() !== '',
      'contrast: session_start prints its status with the switch off (stdout empty = handler missing)',
    );
    const beforeCompact = archiveJsonFiles(proj);
    runHook('claude-code', 'pre_compact', mkPayload('pre_compact', proj, { trigger: 'manual' }), { cwd: proj, env });
    assert.ok(
      archiveJsonFiles(proj).length > beforeCompact.length,
      'contrast: pre_compact archives with the switch off (no file = handler missing)',
    );
    const afterCompact = archiveJsonFiles(proj).length;

    // With the switch ON: silent no-ops, no side effects.
    const startOn = runHook('claude-code', 'session_start', mkPayload('session_start', proj, { source: 'startup' }), {
      cwd: proj,
      env: switched,
    });
    assert.strictEqual(startOn.status, 0, 'session_start exits 0 under the kill switch');
    assert.strictEqual(startOn.stdout, '', `session_start prints nothing under the kill switch — stdout: ${JSON.stringify(startOn.stdout)}`);
    assert.strictEqual(startOn.stderr, '', 'session_start prints nothing on stderr under the kill switch');

    const compactOn = runHook('claude-code', 'pre_compact', mkPayload('pre_compact', proj, { trigger: 'manual' }), {
      cwd: proj,
      env: switched,
    });
    assert.strictEqual(compactOn.status, 0, 'pre_compact exits 0 under the kill switch');
    assert.strictEqual(compactOn.stdout, '', 'pre_compact prints nothing under the kill switch');
    assert.strictEqual(compactOn.stderr, '', 'pre_compact prints nothing on stderr under the kill switch');
    assert.strictEqual(archiveJsonFiles(proj).length, afterCompact, 'pre_compact writes no archive under the kill switch');
    assert.ok(
      guardLogText(proj).includes('MAESTRO_HOOK_DISABLE'),
      'the kill switch leaves a MAESTRO_HOOK_DISABLE line in guard.log (§6.7)',
    );

    const stopOn = runHook('zcode', 'stop', mkPayload('stop', proj, { stop_hook_active: false }), { cwd: proj, env: switched });
    assert.strictEqual(stopOn.status, 0, 'stop exits 0 under the kill switch');
    assert.strictEqual(stopOn.stdout, '', 'stop prints nothing under the kill switch');
    assert.strictEqual(stopOn.stderr, '', 'stop prints nothing on stderr under the kill switch');
    assert.strictEqual(archiveJsonFiles(proj).length, afterCompact, 'stop writes no archive under the kill switch');

    const endOn = runHook('kimi-code', 'session_end', mkPayload('session_end', proj, { reason: 'clear' }), {
      cwd: proj,
      env: switched,
    });
    assert.strictEqual(endOn.status, 0, 'session_end exits 0 under the kill switch');
    assert.strictEqual(endOn.stdout, '', 'session_end prints nothing under the kill switch');
    assert.strictEqual(endOn.stderr, '', 'session_end prints nothing on stderr under the kill switch');
    assert.strictEqual(archiveJsonFiles(proj).length, afterCompact, 'session_end writes no archive under the kill switch');
    const current = sessionCurrent(proj);
    assert.ok(!current || current.closed !== true, 'session_end does not close the session record under the kill switch');
  });
});

test('Codex uses the same native compact archive and restore as Claude, without replaying it on startup or resume', () => {
  withHome((home, env) => {
    const cwd = setupProject(env);
    walkToPlanning(cwd, env);
    addSessionNote(cwd, env, CODEX_MARKER);
    const pre = runHook('codex', 'pre_compact', mkPayload('pre_compact', cwd, { trigger: 'auto' }), { cwd, env });
    assert.strictEqual(pre.status, 0, pre.stderr);
    wipeSession(cwd);
    for (const source of ['startup', 'resume', 'compact']) {
      const response = runHook('codex', 'session_start', mkPayload('session_start', cwd, { source }), { cwd, env });
      const context = parseJsonOut(response, source).hookSpecificOutput.additionalContext;
      assert.ok(context.length < 2000);
      assert.strictEqual(context.includes(CODEX_MARKER), source === 'compact');
      assert.strictEqual(!!sessionCurrent(cwd).restored_from, source === 'compact');
    }
  });
});
