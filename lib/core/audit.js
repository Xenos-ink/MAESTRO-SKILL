'use strict';

// P9 — attribution audit (master mission §6.9 layer 3).
// <root>/.maestro/audit/changes.jsonl, one line per mutating tool call:
//   {ts, tool, paths, actor, ok, sha256}
//   paths   relative to the project root, forward slashes
//   actor   'main' | 'subagent:<agent_id>' | 'cli:<key>:<run-id>' | 'owner' (audit attribute)
//   sha256  {<path>: sha256 of its content right after the call | null when
//           absent} — attribution is by CONTENT (Track S D9)
// verify() collects every changed path outside .maestro/ and .git/ —
// committed since the baseline recorded at `maestro init` (D7), the working
// tree (`git status`), and git-ignored/excluded files modified since that
// baseline (D8) — and reports each one whose current content sha256 matches
// no sha256 a non-main audit line recorded for it (UNATTRIBUTED, or MAIN_WRITE
// when only an actor `main` line records it — Track S2 N13), plus every
// index entry flagged skip-worktree/assume-unchanged (HIDDEN_FROM_GIT, N4).
// Round 3 (R1/R2): the primary check is a CONTENT snapshot of the tree taken
// at the baseline (.maestro/audit/snapshot.json), compared with the current
// tree without asking git; the git view is secondary and runs hardened
// (gitSpawn: no replace refs, no fsmonitor, no hooks, no system config).
// assertClean() is the audit gate of `phase close`, executing -> final_audit,
// `audit final`, final_audit -> reporting and reporting -> archived
// (AUDIT_NOT_CLEAN, N11, R5).
//
// Executor identity (P12, Track S D11): <root>/.maestro/session/active-runs.json
// is a JSON array of the CLI runs alive right now,
//   [{token_sha256, run_id, engine, task_id, phase, started_at}]
// written only by `maestro delegate` (lib/delegation/dispatch.js) around the
// relay child, which inherits MAESTRO_EXECUTOR_TOKEN=<token>. Only the
// token's sha256 is stored; the hooks compare sha256(env token) with it to
// attribute a call to cli:<engine>:<run_id>.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { appendJsonl, sha256, writeAtomic, writeJson } = require('./fsx.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');

// Ignored files whose mtime is at most this much older than the baseline
// still count (coarse filesystem timestamps).
const MTIME_SLACK_MS = 2000;

const changesPath = (root) => path.join(paths.maestroDir(root), 'audit', 'changes.jsonl');
const activeRunsPath = (root) => path.join(paths.maestroDir(root), 'session', 'active-runs.json');

// The active run records; [] when the file is absent, unreadable or not an array.
function readActiveRuns(root) {
  try {
    const runs = JSON.parse(fs.readFileSync(activeRunsPath(root), 'utf8'));
    return Array.isArray(runs) ? runs : [];
  } catch {
    return [];
  }
}

// True when `pid` is a positive integer referencing a running process.
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

// A run record is stale when it has a positive integer `pid` that is no
// longer alive, or a valid `expires_at` timestamp that is <= now. Legacy
// records without `pid` and `expires_at` stay treated as live unless expired.
function isRunStale(run, now = Date.now()) {
  if (!run || typeof run !== 'object') return true;
  if (Number.isInteger(run.pid) && run.pid > 0 && !isProcessAlive(run.pid)) return true;
  if (typeof run.expires_at === 'string' && run.expires_at !== '') {
    const expiresMs = Date.parse(run.expires_at);
    if (!Number.isNaN(expiresMs) && expiresMs <= now) return true;
  }
  return false;
}

// Adds the run record for `token`; only sha256(token) is written.
function addActiveRun(root, token, record) {
  withLock(root, () => {
    writeJson(activeRunsPath(root), [...readActiveRuns(root), { token_sha256: sha256(token), ...record }]);
  });
}

function removeActiveRun(root, token) {
  const hash = sha256(token);
  withLock(root, () => {
    writeJson(activeRunsPath(root), readActiveRuns(root).filter((run) => Boolean(run) && run.token_sha256 !== hash));
  });
}

// Removes stale active-run records under the project lock; writes only when at
// least one stale record was removed.
function pruneStaleActiveRuns(root) {
  return withLock(root, () => {
    const now = Date.now();
    const live = [];
    const removed = [];
    for (const run of readActiveRuns(root)) {
      if (isRunStale(run, now)) removed.push(run);
      else live.push(run);
    }
    if (removed.length > 0) writeJson(activeRunsPath(root), live);
    return { live, removed };
  });
}

// Prunes stale runs under the project lock and throws RUN_IN_FLIGHT if any
// live run remains (scoped to opts.taskId when provided).
function assertNoLiveRun(root, opts = {}) {
  const taskId = opts && typeof opts.taskId === 'string' && opts.taskId !== '' ? opts.taskId : null;
  return withLock(root, () => {
    const { live, removed } = pruneStaleActiveRuns(root);
    const matching = taskId ? live.filter((run) => run && run.task_id === taskId) : live;
    if (matching.length > 0) {
      const ids = matching.map((r) => (r && r.run_id ? r.run_id : 'unknown')).join(', ');
      const scope = taskId ? ` for task ${taskId}` : '';
      throw history.gateError(
        'RUN_IN_FLIGHT',
        `${matching.length} CLI run(s) in flight${scope} (${ids}); wait for them to return first`,
      );
    }
    return { live, removed };
  });
}

// The active run whose token_sha256 is sha256(token), or null.
function findActiveRun(root, token) {
  if (typeof token !== 'string' || token === '') return null;
  const hash = sha256(token);
  return readActiveRuns(root).find((run) => run && run.token_sha256 === hash) || null;
}

// Real path of the deepest existing ancestor plus the non-existent rest, so
// short (8.3) names, symlinks and case differences compare equal.
function canonical(p) {
  const resolved = path.resolve(p);
  const rest = [];
  let cur = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

// `abs` relative to the project root with forward slashes ('.' for the root
// itself); a path outside the root stays absolute (forward slashes).
function projectRelative(root, abs) {
  const target = canonical(abs);
  const rel = path.relative(canonical(root), target);
  if (rel === '') return '.';
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return target.split(path.sep).join('/');
  }
  return rel.split(path.sep).join('/');
}

// sha256 of a file's content, or null when it is absent or not a file.
function contentSha(abs) {
  try {
    return sha256(fs.readFileSync(abs));
  } catch {
    return null;
  }
}

// Appends one attribution line; relayRootOverride (a delegate run under an
// honored MAESTRO_RELAY_ROOT) is recorded as relay_root_override.
function appendChange(root, { tool, paths: changed, actor, ok, relayRootOverride }) {
  const shas = {};
  for (const p of changed) shas[p] = contentSha(path.resolve(root, p));
  const line = { ts: new Date().toISOString(), tool, paths: changed, actor, ok, sha256: shas };
  if (relayRootOverride) line.relay_root_override = relayRootOverride;
  appendJsonl(changesPath(root), line);
  return line;
}

// The dispatch.json of CLI run `runId` under .maestro/evidence/ (any depth),
// or null.
function findRun(root, runId) {
  const walk = (dir, depth) => {
    if (depth > 6 || !fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(dir, entry.name);
      const file = path.join(sub, 'dispatch.json');
      if (fs.existsSync(file)) {
        try {
          const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (rec && rec.run_id === runId && typeof rec.actor === 'string') return rec;
        } catch {
          // unreadable record: not this run
        }
      }
      const found = walk(sub, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(path.join(paths.maestroDir(root), 'evidence'), 0);
}

// Missing paths that legitimately existed as a file in the baseline snapshot
// (.maestro/audit/snapshot.json), in git HEAD (as a blob), or as a deleted
// entry in `git status --porcelain`.
function knownDeletedPaths(root, missing) {
  const known = new Set();
  let snapFiles = null;
  try {
    const doc = JSON.parse(fs.readFileSync(snapshotPath(root), 'utf8'));
    if (doc && doc.files && typeof doc.files === 'object') {
      snapFiles = new Set(Object.keys(doc.files).map(fold));
    }
  } catch {
    // missing or unreadable snapshot: fall back to git
  }
  const prefRes = gitSpawn(['rev-parse', '--show-prefix'], root, { encoding: 'utf8' });
  const prefix = !prefRes.error && prefRes.status === 0 ? prefRes.stdout.trim() : null;
  for (const rel of missing) {
    if (snapFiles && snapFiles.has(fold(rel))) {
      known.add(rel);
      continue;
    }
    if (prefix !== null) {
      const inHead = gitSpawn(['cat-file', '-t', `HEAD:${prefix}${rel}`], root, { encoding: 'utf8' });
      if (!inHead.error && inHead.status === 0 && inHead.stdout.trim() === 'blob') {
        known.add(rel);
        continue;
      }
      const status = gitSpawn(['status', '--porcelain', '-z', '--', `:(literal)${rel}`], root, { encoding: 'utf8' });
      if (!status.error && status.status === 0) {
        const target = fold(`${prefix}${rel}`);
        const fields = status.stdout.split('\0');
        for (let i = 0; i < fields.length; i++) {
          const entry = fields[i];
          if (entry.length < 4) continue;
          const st = entry.slice(0, 2);
          const entryPath = fold(entry.slice(3));
          if (st[0] === 'R' || st[0] === 'C') i++;
          if (entryPath === target && (st[0] === 'D' || st[1] === 'D')) {
            known.add(rel);
            break;
          }
        }
      }
    }
  }
  return known;
}

// Owner command `maestro audit attribute`: records the current content of
// `rels` as written by past CLI run `runId` (a run that recorded none, for
// example one that timed out before 0.5.0), or, without a run id, by the
// owner (actor `owner`). A deleted file present in the baseline snapshot or
// git HEAD/index is recorded with sha256 null. A run id must name an existing
// run. A path the main agent wrote (an actor `main` line) is never reassigned
// (MAIN_WRITE); paths must be project files outside .maestro/. Logged with the
// owner's words. Only the current content (sha256) is recorded: a later change
// to the file needs its own attribution, so monitoring of later edits stays on.
function attributeToRun(root, rels, runId, note) {
  let actor = 'owner';
  if (runId !== undefined) {
    const run = findRun(root, runId);
    if (!run) throw history.gateError('RUN_NOT_FOUND', `no CLI run ${runId} under .maestro/evidence/ (dispatch.json)`);
    actor = run.actor;
  }
  const norm = rels.map((p) => projectRelative(root, path.resolve(root, p)));
  const bad = norm.filter((p) => p === '.' || p === '.maestro' || p.startsWith('.maestro/') || path.isAbsolute(p) || /^[A-Za-z]:/.test(p));
  if (bad.length) throw history.gateError('INVALID_PATH', `not a project file outside .maestro/: ${bad.join(', ')}`);
  const missing = norm.filter((p) => !fs.existsSync(path.resolve(root, p)));
  if (missing.length) {
    const deleted = knownDeletedPaths(root, missing);
    const unknown = missing.filter((p) => !deleted.has(p));
    if (unknown.length) throw history.gateError('INVALID_PATH', `no such file: ${unknown.join(', ')}`);
  }
  const changes = readChanges(root);
  const main = norm.filter((p) => changes.some((l) => l.actor === 'main' && Array.isArray(l.paths) && l.paths.includes(p)));
  if (main.length) {
    throw history.gateError('MAIN_WRITE', `${main.join(', ')} was written by the main agent; an owner attribution never reassigns it`);
  }
  const line = appendChange(root, { tool: 'owner-attribute', paths: norm, actor, ok: runId === undefined });
  history.appendEvent('AUDIT_ATTRIBUTED', { paths: norm, run_id: runId || null, actor, note }, { root, actor: 'owner' });
  return line;
}

// Parsed lines of changes.jsonl; a torn or corrupt line is skipped so one bad
// append can never block verification forever.
function readChanges(root) {
  const file = changesPath(root);
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    if (raw.trim() === '') continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      // skipped
    }
  }
  return out;
}

const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

// Round 3 (R1/R2): git must not be talked out of seeing a change. Every git
// call of the audit and the review runs with replace refs ignored, no
// fsmonitor, no untracked cache, no hooks, no system config, and no config
// injected through GIT_CONFIG* environment variables.
const GIT_HARDENING = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=/dev/null'];

function hardenedGitEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) if (!/^GIT_CONFIG/i.test(key)) out[key] = value;
  out.GIT_NO_REPLACE_OBJECTS = '1';
  out.GIT_CONFIG_NOSYSTEM = '1';
  return out;
}

// spawnSync of `git <hardening> <args>` (options passed through).
function gitSpawn(args, cwd, options = {}) {
  return spawnSync(paths.gitExecutable(), [...GIT_HARDENING, ...args], { maxBuffer: 256 * 1024 * 1024, ...options, cwd, env: hardenedGitEnv() });
}

function git(args, cwd) {
  const res = gitSpawn(args, cwd, { encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    const why = res.error ? res.error.message : (res.stderr || '').trim();
    throw new Error(`audit verify: git ${args[0]} failed in ${cwd}: ${why}`);
  }
  return res.stdout;
}

function gitHead(root) {
  const res = gitSpawn(['rev-parse', '--verify', '-q', 'HEAD'], root, { encoding: 'utf8' });
  return !res.error && res.status === 0 ? res.stdout.trim() : null;
}

// --- content snapshot (round 3, R1/R2) ------------------------------------------
// .maestro/audit/snapshot.json, written by `maestro init` with the baseline:
//   {schema, ts, files: {<rel>: sha256 | {size, mtimeMs}}}
// every file under the project root except .git/ (any depth), the root's
// .maestro/ and the .maestro/project/audit-ignore entries (default
// node_modules/). A file over BIG_FILE bytes is recorded by size and mtime
// instead of its content. state.json's audit_baseline.snapshot_sha256 pins
// the file. verify() compares it with the current tree, independently of git.

const BIG_FILE = 20 * 1024 * 1024;
const DEFAULT_IGNORE = ['node_modules/'];

const snapshotPath = (root) => path.join(paths.maestroDir(root), 'audit', 'snapshot.json');
const auditIgnorePath = (root) => path.join(paths.projectDir(root), 'audit-ignore');

// The audit-ignore entries (blank lines and # comments skipped); the default
// when the file is absent.
function auditIgnore(root) {
  let text;
  try {
    text = fs.readFileSync(auditIgnorePath(root), 'utf8');
  } catch {
    return DEFAULT_IGNORE;
  }
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
}

// An entry without an inner slash (node_modules/) names a file or directory
// at any depth; one with an inner slash (vendor/big/) is anchored at the root.
function ignoredBy(rel, entries) {
  const r = fold(rel);
  return entries.some((entry) => {
    const e = fold(entry.replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, ''));
    if (e === '') return false;
    if (!e.includes('/')) return r.split('/').includes(e);
    return r === e || r.startsWith(`${e}/`);
  });
}

function fingerprint(abs, st) {
  if (st.size > BIG_FILE) return { size: st.size, mtimeMs: st.mtimeMs };
  return sha256(fs.readFileSync(abs));
}

// {<rel>: fingerprint} of the current tree under `root`.
function treeFiles(root, ignore) {
  const files = {};
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(rel ? path.join(root, rel) : root, { withFileTypes: true });
    } catch {
      return; // vanished or unreadable directory
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (fold(ent.name) === '.git' || (!rel && fold(ent.name) === '.maestro') || ignoredBy(child, ignore)) continue;
      const abs = path.join(root, child);
      try {
        if (ent.isSymbolicLink()) files[child] = sha256(`symlink:${fs.readlinkSync(abs)}`);
        else if (ent.isDirectory()) walk(child);
        else if (ent.isFile()) files[child] = fingerprint(abs, fs.statSync(abs));
      } catch {
        // vanished between listing and reading
      }
    }
  };
  walk('');
  return files;
}

const sameFingerprint = (a, b) =>
  typeof a === 'string' || typeof b === 'string' ? a === b : Boolean(a && b) && a.size === b.size && a.mtimeMs === b.mtimeMs;

// Writes the snapshot; returns its sha256 (pinned in audit_baseline).
function writeSnapshot(root) {
  const doc = { schema: 'maestro-audit-snapshot.v1', ts: new Date().toISOString(), files: treeFiles(root, auditIgnore(root)) };
  const text = `${JSON.stringify(doc)}\n`;
  writeAtomic(snapshotPath(root), text);
  return sha256(text);
}

// {changed, invalid}: the paths new, modified or deleted since the snapshot
// (the current audit-ignore applies to both sides); invalid when the baseline
// pins a snapshot that is missing or no longer matches its sha256. A baseline
// without snapshot_sha256 (a project initialized before round 3) has none.
function snapshotChanges(root, baseline) {
  if (!baseline || typeof baseline.snapshot_sha256 !== 'string') return { changed: [], invalid: false };
  let text;
  try {
    text = fs.readFileSync(snapshotPath(root), 'utf8');
  } catch {
    return { changed: [], invalid: true };
  }
  if (sha256(text) !== baseline.snapshot_sha256) return { changed: [], invalid: true };
  const before = JSON.parse(text).files || {};
  const ignore = auditIgnore(root);
  const now = treeFiles(root, ignore);
  const changed = [];
  for (const [rel, fp] of Object.entries(now)) if (!sameFingerprint(before[rel], fp)) changed.push(rel);
  for (const rel of Object.keys(before)) if (!(rel in now) && !ignoredBy(rel, ignore)) changed.push(rel);
  return { changed, invalid: false };
}

// The D7 baseline `maestro init` records in state.json (audit_baseline):
// {head: HEAD commit or null (no commit yet / no git), ts, snapshot_sha256}.
function baselineNow(root) {
  const head = gitHead(root);
  const ts = new Date().toISOString();
  return { head, ts, snapshot_sha256: writeSnapshot(root) };
}

const outside = (rel) => rel === '.maestro' || rel.startsWith('.maestro/') || rel === '.git' || rel.startsWith('.git/');

// Repo paths (git -z output) under the project prefix, project-relative,
// without .maestro/ and .git/.
function underRoot(prefix, repoPaths) {
  return repoPaths
    .filter((p) => p !== '' && p.startsWith(prefix))
    .map((p) => p.slice(prefix.length))
    .filter((rel) => rel !== '' && !outside(rel));
}

// Changed paths since `baseline` ({head, ts}), relative to the project root,
// excluding .maestro/, .git/ and anything outside the root:
//   committed   `git diff <baseline.head> HEAD` (every file of HEAD when the
//               baseline has no commit)
//   working     `git status --porcelain` (untracked files included)
//   ignored     git-ignored/excluded files modified since baseline.ts
function gitChangedPaths(root, baseline = { head: null, ts: null }) {
  const prefix = git(['rev-parse', '--show-prefix'], root).trim();
  // Refresh the index stat data first (best effort: a held index lock only
  // means `git status` below compares the stat data itself).
  gitSpawn(['update-index', '-q', '--refresh'], root, { encoding: 'utf8' });
  const changed = new Set();
  const head = gitHead(root);
  if (head && head !== baseline.head) {
    const out = baseline.head
      ? git(['diff', '--name-only', '--no-renames', '-z', baseline.head, head], root)
      : git(['ls-tree', '-r', '--name-only', '-z', head], root);
    for (const rel of underRoot(prefix, out.split('\0'))) changed.add(rel);
  }
  const fields = git(['status', '--porcelain', '-z', '--untracked-files=all'], root).split('\0');
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    if (status[0] === 'R' || status[0] === 'C') i++; // -z: the source path follows
    for (const rel of underRoot(prefix, [entry.slice(3)])) changed.add(rel);
  }
  const since = baseline.ts ? Date.parse(baseline.ts) - MTIME_SLACK_MS : -Infinity;
  // Git-ignored files (build output such as bin/, XppMetadata/, .vs/) are
  // skipped when audit-ignore lists them. Tracked and untracked-not-ignored
  // changes above are never filtered, so a product edit cannot be hidden.
  const skip = auditIgnore(root);
  const ignored = git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], root).split('\0');
  for (const rel of underRoot(prefix, ignored)) {
    if (ignoredBy(rel, skip)) continue;
    try {
      if (fs.statSync(path.join(root, rel)).mtimeMs >= since) changed.add(rel);
    } catch {
      // vanished between listing and stat
    }
  }
  return [...changed].sort();
}

// Track S2 N4: tracked paths under the project (without .maestro/ and .git/)
// whose index entry is flagged skip-worktree (`git ls-files -v` tag S) or
// assume-unchanged (lowercase tag) — git status no longer shows their changes.
function gitHiddenPaths(root) {
  const prefix = git(['rev-parse', '--show-prefix'], root).trim();
  const hidden = [];
  for (const entry of git(['ls-files', '-v', '--full-name', '-z'], root).split('\0')) {
    if (entry.length < 3) continue;
    const tag = entry[0];
    if (tag === 'S' || /[a-z]/.test(tag)) hidden.push(...underRoot(prefix, [entry.slice(2)]));
  }
  return hidden.sort();
}

// {changed, unattributed, mainWrites, hidden}: a changed path is attributed
// only when its current content sha256 (null when deleted) is one a NON-main
// audit line recorded for it. A line by actor `main` is never an attribution
// (Track S2 N13): a changed path whose current content only a main line
// records is a main write, any other unattributed path is unattributed.
// hidden lists the index-flagged paths (gitHiddenPaths).
function verify(root, baseline) {
  const attributed = new Map();
  const byMain = new Map();
  for (const line of readChanges(root)) {
    if (!Array.isArray(line.paths) || !line.sha256 || typeof line.sha256 !== 'object') continue;
    const target = line.actor === 'main' ? byMain : attributed;
    for (const p of line.paths) {
      const key = fold(String(p));
      if (!target.has(key)) target.set(key, new Set());
      if (line.sha256[p] !== undefined) target.get(key).add(line.sha256[p]);
    }
  }
  const snap = snapshotChanges(root, baseline);
  const changed = [...new Set([...gitChangedPaths(root, baseline), ...snap.changed])].sort();
  const unattributed = [];
  const mainWrites = [];
  for (const rel of changed) {
    const sha = contentSha(path.join(root, rel));
    const shas = attributed.get(fold(rel));
    if (shas && shas.has(sha)) continue;
    const mains = byMain.get(fold(rel));
    if (mains && mains.has(sha)) mainWrites.push(rel);
    else unattributed.push(rel);
  }
  return { changed, unattributed, mainWrites, hidden: gitHiddenPaths(root), snapshotInvalid: snap.invalid };
}

// The report lines of a verify() result: UNATTRIBUTED / MAIN_WRITE /
// HIDDEN_FROM_GIT <path>, one per finding, plus SNAPSHOT_INVALID when the
// pinned content snapshot is missing or changed ([] when clean).
function findings(result) {
  return [
    ...result.unattributed.map((rel) => `UNATTRIBUTED ${rel}`),
    ...result.mainWrites.map((rel) => `MAIN_WRITE ${rel}`),
    ...result.hidden.map((rel) => `HIDDEN_FROM_GIT ${rel}`),
    ...(result.snapshotInvalid ? ['SNAPSHOT_INVALID .maestro/audit/snapshot.json'] : []),
  ];
}

// Track S2 N11: the audit gate of `phase close` and executing -> final_audit.
// Runs the same verify() as `maestro audit verify` and refuses
// AUDIT_NOT_CLEAN when it reports anything or cannot run (fail closed).
function assertClean(root, stateObj, why) {
  let found;
  try {
    found = findings(verify(root, stateObj.audit_baseline));
  } catch (err) {
    throw history.gateError('AUDIT_NOT_CLEAN', `${why} needs a clean "maestro audit verify", which could not run: ${err.message}`);
  }
  if (found.length) {
    const shown = found.slice(0, 10).join('; ');
    const more = found.length > 10 ? `; ... ${found.length - 10} more` : '';
    throw history.gateError(
      'AUDIT_NOT_CLEAN',
      `${why} needs a clean "maestro audit verify": ${shown}${more} (every product change must come from a delegated executor)`,
    );
  }
}

module.exports = {
  changesPath,
  canonical,
  projectRelative,
  contentSha,
  gitHead,
  appendChange,
  attributeToRun,
  findRun,
  readChanges,
  baselineNow,
  gitSpawn,
  snapshotPath,
  auditIgnorePath,
  auditIgnore,
  ignoredBy,
  treeFiles,
  sameFingerprint,
  gitChangedPaths,
  gitHiddenPaths,
  verify,
  findings,
  assertClean,
  activeRunsPath,
  readActiveRuns,
  isProcessAlive,
  isRunStale,
  addActiveRun,
  removeActiveRun,
  pruneStaleActiveRuns,
  assertNoLiveRun,
  findActiveRun,
};
