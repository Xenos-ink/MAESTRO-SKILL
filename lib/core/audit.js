'use strict';

// P9 — attribution audit (master mission §6.9 layer 3).
// <root>/.maestro/audit/changes.jsonl, one line per mutating tool call:
//   {ts, tool, paths, actor, ok, sha256}
//   paths   relative to the project root, forward slashes
//   actor   'main' | 'subagent:<agent_id>' | 'cli:<key>:<run-id>'
//   sha256  {<path>: sha256 of its content right after the call | null when
//           absent} — attribution is by CONTENT (Track S D9)
// verify() collects every changed path outside .maestro/ and .git/ —
// committed since the baseline recorded at `maestro init` (D7), the working
// tree (`git status`), and git-ignored/excluded files modified since that
// baseline (D8) — and reports each one whose current content sha256 matches
// no sha256 a non-main audit line recorded for it (UNATTRIBUTED, or MAIN_WRITE
// when only an actor `main` line records it — Track S2 N13), plus every
// index entry flagged skip-worktree/assume-unchanged (HIDDEN_FROM_GIT, N4).
// assertClean() is the audit gate of `phase close` and executing ->
// final_audit (AUDIT_NOT_CLEAN, N11).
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

const { appendJsonl, sha256, writeJson } = require('./fsx.js');
const history = require('./history.js');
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

// Adds the run record for `token`; only sha256(token) is written.
function addActiveRun(root, token, record) {
  writeJson(activeRunsPath(root), [...readActiveRuns(root), { token_sha256: sha256(token), ...record }]);
}

function removeActiveRun(root, token) {
  const hash = sha256(token);
  writeJson(activeRunsPath(root), readActiveRuns(root).filter((run) => run.token_sha256 !== hash));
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

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (res.error || res.status !== 0) {
    const why = res.error ? res.error.message : (res.stderr || '').trim();
    throw new Error(`audit verify: git ${args[0]} failed in ${cwd}: ${why}`);
  }
  return res.stdout;
}

function gitHead(root) {
  const res = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return !res.error && res.status === 0 ? res.stdout.trim() : null;
}

// The D7 baseline `maestro init` records in state.json (audit_baseline):
// {head: HEAD commit or null (no commit yet / no git), ts}.
function baselineNow(root) {
  return { head: gitHead(root), ts: new Date().toISOString() };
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
  const ignored = git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], root).split('\0');
  for (const rel of underRoot(prefix, ignored)) {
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
  const changed = gitChangedPaths(root, baseline);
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
  return { changed, unattributed, mainWrites, hidden: gitHiddenPaths(root) };
}

// The report lines of a verify() result: UNATTRIBUTED / MAIN_WRITE /
// HIDDEN_FROM_GIT <path>, one per finding ([] when clean).
function findings(result) {
  return [
    ...result.unattributed.map((rel) => `UNATTRIBUTED ${rel}`),
    ...result.mainWrites.map((rel) => `MAIN_WRITE ${rel}`),
    ...result.hidden.map((rel) => `HIDDEN_FROM_GIT ${rel}`),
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
  appendChange,
  readChanges,
  baselineNow,
  gitChangedPaths,
  gitHiddenPaths,
  verify,
  findings,
  assertClean,
  activeRunsPath,
  readActiveRuns,
  addActiveRun,
  removeActiveRun,
  findActiveRun,
};
