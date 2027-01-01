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
// Project-level folders (D-001): the companion skills' outputs plus the two
// learning stores' project folder. They belong to the project, never to a
// mission: shelve/resume never move them and they are not mission content.
const LEARNING_DIR_NAME = 'learning';
const PROJECT_DIRS = ['setup', 'review', 'test', LEARNING_DIR_NAME];
// Private folders (D-002): `maestro init` lists each as `.maestro/<dir>/` in
// `.git/info/exclude`; `.maestro/setup/` is the only shareable folder.
// learning is project-level (D-001), never mission layout, and private.
const EXCLUDED_DIRS = ['evidence', 'session', 'archive', 'host', 'shelves', 'review', 'test', 'project', 'audit', 'learning'];

// One ownership test for shelf paths (D-001): a project-level folder name
// matches PROJECT_DIRS case-insensitively on every platform, so a case alias
// such as "Learning" is classified like the canonical "learning".
const PROJECT_DIR_KEYS = new Set(PROJECT_DIRS.map((dir) => dir.toLowerCase()));
function isProjectLevelDir(name) {
  return typeof name === 'string' && PROJECT_DIR_KEYS.has(name.toLowerCase());
}
// Canonical learning-store folder name: "learning" and a case alias such as
// "Learning" classify the same on every platform.
function isLearningDir(name) {
  return typeof name === 'string' && name.toLowerCase() === LEARNING_DIR_NAME;
}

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

// An existing path segment under the project root must be a real directory,
// and the leaf a plain, singly-linked file ("file") or a real directory
// ("dir"): a symlink, junction, hard link or non-directory could redirect a
// write, move, restore or archive access into a learning store or outside the
// project. Missing segments are fine: they are created later as plain folders
// or files. Returns an error message, or null when the path is safe.
function unsafePath(root, target, leaf = 'file') {
  const rootAbs = path.resolve(root);
  const abs = path.resolve(target);
  const rel = path.relative(rootAbs, abs);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return `${target} is outside the project`;
  }
  let current = rootAbs;
  const parts = rel.split(path.sep);
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    let st;
    try {
      st = fs.lstatSync(current);
    } catch (err) {
      if (err.code === 'ENOENT') return null; // created later as plain folders/files
      return `${current} could not be read (${err.message})`;
    }
    if (st.isSymbolicLink()) return `${current} is a symlink or junction`;
    if (i === parts.length - 1) {
      if (leaf === 'file') {
        if (!st.isFile()) return `${current} is not a plain file`;
        if (st.nlink > 1) return `${current} has ${st.nlink} hard links`;
      } else if (!st.isDirectory()) {
        return `${current} is not a directory`;
      }
    } else if (!st.isDirectory()) {
      return `${current} is not a directory`;
    }
  }
  return null;
}

function isFsRoot(dir) {
  const resolved = path.resolve(dir);
  return path.parse(resolved).root === resolved;
}

function isHomeOrRoot(dir) {
  return isFsRoot(dir) || homeDirs().includes(norm(dir));
}

// A filesystem root or the user's own home directory (HOME, USERPROFILE or
// os.homedir()), excluding MAESTRO_HOME: the global learning home is
// <MAESTRO_HOME>/learning, so MAESTRO_HOME itself is a valid input but the
// user's home and a filesystem root are never valid store roots.
function isUserHomeOrRoot(dir) {
  const resolved = path.resolve(dir);
  if (isFsRoot(resolved)) return true;
  const homes = [os.homedir(), process.env.HOME, process.env.USERPROFILE].filter(Boolean).map(norm);
  return homes.includes(norm(dir));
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

// True when `dir` or an ancestor holds a `.git` entry (a directory, or a file
// for a worktree or submodule). Tells a confirmed non-repository from a
// repository whose Git discovery itself failed.
function hasGitMarker(dir) {
  let current = path.resolve(dir);
  for (;;) {
    try {
      fs.lstatSync(path.join(current, '.git'));
      return true;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return true;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

// Absolute path of the repository's info/exclude file, or null outside git.
// A `.git` marker at cwd or an ancestor with a failing `git rev-parse` (missing
// Git, ownership refusal) is a discovery failure, not a non-repository, so it
// throws instead of reporting "outside git".
function gitExcludePath(cwd) {
  const res = spawnSync(gitExecutable(), ['rev-parse', '--git-path', 'info/exclude'], {
    cwd,
    encoding: 'utf8',
  });
  const rel = res.error || res.status !== 0 ? null : res.stdout.trim();
  if (rel) return path.resolve(cwd, rel);
  if (hasGitMarker(cwd)) {
    const detail = res.error ? res.error.message : String(res.stderr || '').trim();
    throw new Error(
      `cannot locate .git/info/exclude for the Git repository at ${cwd} (git rev-parse ${res.error ? 'failed' : `exited ${res.status}`}${detail ? `: ${detail}` : ''}); refusing to treat it as outside Git`,
    );
  }
  return null;
}

// An existing parent of the exclude file must be a real directory: a symlink,
// junction or file in its place is refused rather than followed, so a hostile
// repository cannot redirect the write outside itself.
function requireRealParent(dir, file) {
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (!st.isDirectory()) {
    throw new Error(`${dir} is a symlink, junction or not a directory; refusing to update ${file}`);
  }
}

// Adds the private `.maestro/<dir>/` lines missing from `.git/info/exclude`.
// Shared by `maestro init` and the first project learning write: idempotent,
// every unrelated line is kept verbatim and the Git index is never touched, so
// a learning file the owner already tracks stays tracked. Refuses symlinked or
// junctioned parents and a hard-linked exclude file. Returns the added lines,
// or null outside a Git repository (throws when a `.git` marker exists but the
// repository's exclude file cannot be located).
function ensureGitExcludes(root) {
  const file = gitExcludePath(root);
  if (!file) return null;
  const info = path.dirname(file);
  requireRealParent(info, file);
  requireRealParent(path.dirname(info), file);
  let existing = '';
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) {
      throw new Error(`${file} is a symlink, junction or not a plain file; refusing to update ${file}`);
    }
    if (st.nlink > 1) {
      throw new Error(`${file} has ${st.nlink} hard links; refusing to update ${file}`);
    }
    existing = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = EXCLUDED_DIRS.map((dir) => `.maestro/${dir}/`).filter((line) => !present.has(line));
  if (missing.length === 0) return [];
  const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
  fs.mkdirSync(info, { recursive: true });
  fs.appendFileSync(file, `${sep}${missing.join('\n')}\n`);
  return missing;
}

// Precondition before a project learning write (phase 03+ calls this): the
// project store must be effectively ignored by Git and hold no tracked files.
// Reuses ensureGitExcludes so an older project gets the missing lines, then
// asks Git itself whether the `.maestro/learning/` directory itself (with its
// trailing slash) is really ignored: a .gitignore rule or later exclude
// negation can undo the line, and a rule that ignores only one child path does
// not ignore the store; the presence of the line alone proves nothing. The
// index is never changed: a learning file the owner already tracks is refused,
// not untracked. Outside a Git repository (no `.git` marker at root or an
// ancestor) there is nothing to isolate and the check passes; a repository
// whose Git state cannot be read is refused (ensureGitExcludes throws). Returns
// true when the store may be written; throws Error otherwise.
function assertProjectLearningWritable(root) {
  if (ensureGitExcludes(root) === null) return true;
  const store = '.maestro/learning/';
  const ignored = spawnSync(gitExecutable(), ['check-ignore', '--no-index', '--', store], {
    cwd: root,
    encoding: 'utf8',
  });
  if (ignored.error || ignored.status !== 0) {
    const detail = ignored.error ? ignored.error.message : ignored.stderr.trim();
    throw new Error(
      `${store} is not effectively ignored by Git in ${root} (git check-ignore --no-index exited ${ignored.status}${detail ? `: ${detail}` : ''}); refusing to write the project learning store`,
    );
  }
  const tracked = spawnSync(gitExecutable(), ['ls-files', '-z', '--', '.maestro/learning'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (tracked.error || tracked.status !== 0) {
    const detail = tracked.error ? tracked.error.message : tracked.stderr.trim();
    throw new Error(
      `cannot verify tracked files under .maestro/learning in ${root} (git ls-files exited ${tracked.status}${detail ? `: ${detail}` : ''}); refusing to write the project learning store`,
    );
  }
  const files = tracked.stdout.split('\0').filter(Boolean);
  if (files.length > 0) {
    const shown = files.slice(0, 3).join(', ') + (files.length > 3 ? `, ... (${files.length} total)` : '');
    throw new Error(
      `.maestro/learning/ has tracked Git files (${shown}); refusing to write the project learning store; untrack them deliberately before writing`,
    );
  }
  return true;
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

// The two independent learning stores (D-001): project <root>/.maestro/learning
// and global <MAESTRO_HOME>/learning. Path builders only: reading a store
// never creates it.
const learningDir = (root) => path.join(maestroDir(root), 'learning');
const globalLearningDir = (home = globalHome()) => path.join(home, 'learning');

module.exports = {
  LAYOUT_DIRS,
  PROJECT_DIRS,
  EXCLUDED_DIRS,
  isProjectLevelDir,
  isLearningDir,
  globalHome,
  norm,
  isHomeOrRoot,
  isUserHomeOrRoot,
  unsafePath,
  gitExecutable,
  gitToplevel,
  gitExcludePath,
  ensureGitExcludes,
  assertProjectLearningWritable,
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
  learningDir,
  globalLearningDir,
};
