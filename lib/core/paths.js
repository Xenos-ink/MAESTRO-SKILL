'use strict';

// P2 — path resolution (master mission §6.2, §6.4).
//   project root: nearest ancestor with a project .maestro/ (made by init),
//                 else git toplevel, else cwd — the CLI and the hooks share it
//   global home:  MAESTRO_HOME, else ~/.maestro

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LAYOUT_DIRS = ['project', 'session', 'evidence', 'archive', 'audit', 'host'];
// Project-level folders (D-001): the companion skills' outputs. They belong to
// the project, never to a mission: shelve/resume never move them and they are
// not mission content.
const PROJECT_DIRS = ['setup', 'review', 'test'];
// Private folders (D-002): `maestro init` lists each as `.maestro/<dir>/` in
// `.git/info/exclude`; `.maestro/setup/` is the only shareable folder.
const EXCLUDED_DIRS = ['evidence', 'session', 'archive', 'host', 'shelves', 'review', 'test', 'project', 'audit'];

function globalHome() {
  return process.env.MAESTRO_HOME ? path.resolve(process.env.MAESTRO_HOME) : path.join(os.homedir(), '.maestro');
}

// Comparable form of a path: real path when it exists, case-folded on Windows.
function norm(p) {
  let out = path.resolve(p);
  try {
    out = fs.realpathSync.native(out);
  } catch {
    // Non-existent paths are compared as resolved.
  }
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

// The user's home directory (HOME, USERPROFILE or os.homedir()) and
// MAESTRO_HOME itself.
function homeDirs() {
  const dirs = [os.homedir(), process.env.HOME, process.env.USERPROFILE, process.env.MAESTRO_HOME];
  return dirs.filter(Boolean).map(norm);
}

function isFsRoot(dir) {
  const resolved = path.resolve(dir);
  return path.parse(resolved).root === resolved;
}

function isHomeOrRoot(dir) {
  return isFsRoot(dir) || homeDirs().includes(norm(dir));
}

// F-003: on Windows a git.exe planted in the project directory must not run
// for MAESTRO's own git spawns. Resolve git to an absolute PATH entry that is
// neither the current directory nor one of its ancestors (the project root is
// the cwd or an ancestor of it) and not relative, cached per cwd; plain 'git'
// only when no absolute path is found. Non-Windows: plain 'git'.
const gitExecutableCache = new Map();
function gitExecutable() {
  if (process.platform !== 'win32') return 'git';
  const cwd = process.cwd();
  if (gitExecutableCache.has(cwd)) return gitExecutableCache.get(cwd);
  const excluded = new Set();
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    excluded.add(norm(dir));
    const parent = path.dirname(dir);
    if (parent === dir) break;
  }
  let found = 'git';
  for (const entry of String(process.env.PATH || '').split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!dir || !path.isAbsolute(dir)) continue;
    if (excluded.has(norm(dir))) continue;
    const candidate = path.join(dir, 'git.exe');
    if (isFile(candidate)) {
      found = candidate;
      break;
    }
  }
  gitExecutableCache.set(cwd, found);
  return found;
}

function git(args, cwd) {
  const res = spawnSync(gitExecutable(), args, { cwd, encoding: 'utf8' });
  if (res.error || res.status !== 0) return null;
  return res.stdout.trim() || null;
}

function gitToplevel(cwd) {
  const top = git(['rev-parse', '--show-toplevel'], cwd);
  return top ? path.resolve(top) : null;
}

// Absolute path of the repository's info/exclude file, or null outside git.
function gitExcludePath(cwd) {
  const rel = git(['rev-parse', '--git-path', 'info/exclude'], cwd);
  return rel ? path.resolve(cwd, rel) : null;
}

// A project's .maestro/: one `maestro init` made — it holds
// project/state.json or project/history.jsonl (the latter alone still counts,
// so a deleted state.json is reported TAMPER_DETECTED at its own root). A bare
// or partial <dir>/.maestro/ (round 3 R8: a planted `src/.maestro/`) is not a
// project, so it never becomes the .maestro/ boundary.
function isProjectMaestro(candidate) {
  return ['state.json', 'history.jsonl'].some((f) => isFile(path.join(candidate, 'project', f)));
}

// Nearest ancestor whose .maestro/ is a project's (isProjectMaestro). The
// home directory (whose .maestro is the global store) and the global home
// itself never count as a project.
function findMaestroAncestor(cwd) {
  const home = norm(globalHome());
  let dir = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(dir, '.maestro');
    if (!isHomeOrRoot(dir) && norm(candidate) !== home && isProjectMaestro(candidate)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// The ONE root rule, shared by the CLI and the hooks (audit2 F1): the nearest
// ancestor with a project .maestro/, else the git toplevel, else the cwd. A
// .maestro/ directory strictly between that root and a target is part of the
// target's project-relative path, so the guard classifies it as product.
function projectRoot(cwd = process.cwd()) {
  return findMaestroAncestor(cwd) || gitToplevel(cwd) || path.resolve(cwd);
}

// The hooks' name for the same rule (kept for its callers).
const hookProjectRoot = projectRoot;

const maestroDir = (root) => path.join(root, '.maestro');
const projectDir = (root) => path.join(root, '.maestro', 'project');
const statePath = (root) => path.join(projectDir(root), 'state.json');
const historyPath = (root) => path.join(projectDir(root), 'history.jsonl');
// The live session record, written only by the core (lib/core/state.js).
const sessionRecordPath = (root) => path.join(maestroDir(root), 'session', 'current.json');
const goalPath = (root) => path.join(projectDir(root), 'GOAL.md');
// The owner's persistent CLI-delegation setting (D-002): written only by the
// CLI from the owner's terminal; the agent cannot write it (guard CLI_ONLY).
const delegationSettingPath = (root) => path.join(projectDir(root), 'delegation.json');

// The project's Architectural Source of Truth (D-001, D-004): .maestro/setup/.
const setupDir = (root) => path.join(maestroDir(root), 'setup');
const setupManifestPath = (root) => path.join(setupDir(root), 'manifest.json');
const setupPolicyPath = (root) => path.join(setupDir(root), 'policy.json');
const setupProtectionPath = (root) => path.join(setupDir(root), 'protection.json');
const setupAdrsDir = (root) => path.join(setupDir(root), 'adrs');
// ADR-008 — the document-set version marker and the decision files folder.
const setupVersionPath = (root) => path.join(setupDir(root), 'SETUP-VERSION');
const setupDecisionsDir = (root) => path.join(setupDir(root), 'decisions');

module.exports = {
  LAYOUT_DIRS,
  PROJECT_DIRS,
  EXCLUDED_DIRS,
  globalHome,
  norm,
  isHomeOrRoot,
  gitExecutable,
  gitToplevel,
  gitExcludePath,
  projectRoot,
  hookProjectRoot,
  maestroDir,
  projectDir,
  statePath,
  historyPath,
  sessionRecordPath,
  goalPath,
  delegationSettingPath,
  setupDir,
  setupManifestPath,
  setupPolicyPath,
  setupProtectionPath,
  setupAdrsDir,
  setupVersionPath,
  setupDecisionsDir,
};
