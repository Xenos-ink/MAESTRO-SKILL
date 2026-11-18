'use strict';

// P9 — attribution audit (master mission §6.9 layer 3).
// <root>/.maestro/audit/changes.jsonl, one line per mutating tool call:
//   {ts, tool, paths, actor, ok}
//   paths  relative to the project root, forward slashes (matched against
//          `git status --porcelain`)
//   actor  'main' | 'subagent:<agent_id>' | 'cli:<key>:<run-id>'
// verify() compares `git status --porcelain` (minus .maestro/) with the
// attributed paths and returns the unattributed ones.
//
// Executor identity (P12): <root>/.maestro/session/active-runs.json is a JSON
// array of the CLI runs alive right now,
//   [{token, run_id, engine, task_id, phase, started_at}]
// written only by `maestro delegate` (lib/delegation/dispatch.js) around the
// relay child, which inherits MAESTRO_EXECUTOR_TOKEN=<token>. The hooks match
// that env var against it to attribute a call to cli:<engine>:<run_id>.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { appendJsonl, writeJson } = require('./fsx.js');
const paths = require('./paths.js');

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

function addActiveRun(root, record) {
  writeJson(activeRunsPath(root), [...readActiveRuns(root), record]);
}

function removeActiveRun(root, token) {
  writeJson(activeRunsPath(root), readActiveRuns(root).filter((run) => run.token !== token));
}

// The active run whose token is `token`, or null.
function findActiveRun(root, token) {
  if (typeof token !== 'string' || token === '') return null;
  return readActiveRuns(root).find((run) => run && run.token === token) || null;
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

function appendChange(root, { tool, paths: changed, actor, ok }) {
  const line = { ts: new Date().toISOString(), tool, paths: changed, actor, ok };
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
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    const why = res.error ? res.error.message : (res.stderr || '').trim();
    throw new Error(`audit verify: git ${args[0]} failed in ${cwd}: ${why}`);
  }
  return res.stdout;
}

// Changed paths from `git status --porcelain`, relative to the project root,
// excluding .maestro/ and anything outside the root.
function gitChangedPaths(root) {
  const prefix = git(['rev-parse', '--show-prefix'], root).trim();
  const fields = git(['status', '--porcelain', '-z', '--untracked-files=all'], root).split('\0');
  const changed = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const repoPath = entry.slice(3);
    if (status[0] === 'R' || status[0] === 'C') i++; // -z: the source path follows
    if (!repoPath.startsWith(prefix)) continue;
    const rel = repoPath.slice(prefix.length);
    if (rel === '.maestro' || rel.startsWith('.maestro/')) continue;
    changed.push(rel);
  }
  return changed;
}

function verify(root) {
  const attributed = new Set();
  for (const line of readChanges(root)) {
    if (Array.isArray(line.paths)) for (const p of line.paths) attributed.add(fold(String(p)));
  }
  const changed = gitChangedPaths(root);
  const unattributed = changed.filter((rel) => !attributed.has(fold(rel)));
  return { changed, unattributed };
}

module.exports = {
  changesPath,
  canonical,
  projectRelative,
  appendChange,
  readChanges,
  gitChangedPaths,
  verify,
  activeRunsPath,
  readActiveRuns,
  addActiveRun,
  removeActiveRun,
  findActiveRun,
};
