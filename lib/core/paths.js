'use strict';

// P2 — path resolution (master mission §6.2, §6.4).
//   project root: nearest ancestor with .maestro/, else git toplevel, else cwd
//                 (the hooks use the outermost such ancestor, hookProjectRoot)
//   global home:  MAESTRO_HOME, else ~/.maestro

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LAYOUT_DIRS = ['project', 'session', 'evidence', 'archive', 'audit', 'host'];
const EXCLUDED_DIRS = ['evidence', 'session', 'archive', 'host'];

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

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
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

// Nearest (or, with `outermost`, the farthest) ancestor that has .maestro/.
// The home directory (whose .maestro is the global store) and the global home
// itself never count as a project.
function findMaestroAncestor(cwd, { outermost = false } = {}) {
  const home = norm(globalHome());
  let dir = path.resolve(cwd);
  let found = null;
  for (;;) {
    const candidate = path.join(dir, '.maestro');
    if (!isHomeOrRoot(dir) && norm(candidate) !== home && isDir(candidate)) {
      if (!outermost) return dir;
      found = dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return found;
    dir = parent;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function projectRoot(cwd = process.cwd()) {
  return findMaestroAncestor(cwd) || gitToplevel(cwd) || path.resolve(cwd);
}

// The hooks' project root (round 3 R8): the OUTERMOST ancestor with
// .maestro/, so a nested <dir>/.maestro/ (or a cwd inside one) never becomes
// the .maestro/ boundary; it is product code of the enclosing project.
function hookProjectRoot(cwd = process.cwd()) {
  return findMaestroAncestor(cwd, { outermost: true }) || gitToplevel(cwd) || path.resolve(cwd);
}

const maestroDir = (root) => path.join(root, '.maestro');
const projectDir = (root) => path.join(root, '.maestro', 'project');
const statePath = (root) => path.join(projectDir(root), 'state.json');
const historyPath = (root) => path.join(projectDir(root), 'history.jsonl');
const goalPath = (root) => path.join(projectDir(root), 'GOAL.md');

module.exports = {
  LAYOUT_DIRS,
  EXCLUDED_DIRS,
  globalHome,
  isHomeOrRoot,
  gitToplevel,
  gitExcludePath,
  projectRoot,
  hookProjectRoot,
  maestroDir,
  projectDir,
  statePath,
  historyPath,
  goalPath,
};
