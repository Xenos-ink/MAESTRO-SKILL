'use strict';

// Isolated fixtures for the tests/learning-*.test.js suites (phase 01, task
// p01t1). This module holds NO learning implementation: it only builds
// disposable sandboxes, runs the real CLI as a child process and refuses any
// destructive operation that is not contained in a sandbox it created.
//
// House rules kept (tests/fixtures/README.md and
// .maestro/setup/07-engineering-standards.md, "Testing Strategy"):
//   * every path a fixture creates or removes lives under ONE temporary
//     sandbox root, made with mkdtemp inside the OS temp dir;
//   * a destructive operation is refused unless the target's REAL path
//     (symlinks and junctions resolved) is contained in that root — the
//     refusal happens before anything is touched;
//   * a sandbox carries a sentinel file; cleanup() deletes the root only
//     while the sentinel token still matches, so a fixture can never delete a
//     directory it did not create;
//   * a child process never inherits the agent-session markers, an inherited
//     npm_config_* key (the real global prefix `npm test` exports), a host
//     directory override (CLAUDE_CONFIG_DIR / CODEX_HOME — lib/commands/
//     link.js and uninstall.js resolve host skills folders from them), an
//     ambient MAESTRO_OWNER_TERMINAL escape, an ambient MAESTRO_NPX (the
//     skills-route program lib/commands/update.js:135 prefers over npx), or
//     the real HOME/temp dirs;
//   * every git call — this module's own AND the ones a CLI child makes
//     through lib/core/paths.js:84 — runs with an isolated environment: no
//     inherited GIT_* override (a caller with GIT_DIR set must never make a
//     fixture or the CLI read or write a repository outside the sandbox), no
//     system/global config, no ambient template dir, the sandbox HOME and temp;
//   * an explicit `extra` always wins over every default above, so a test opts
//     back in on purpose and never by accident;
//   * no fixture ever builds a shell command line: sb.spawn passes an argv
//     array to the child, so spaces, quotes and cmd metacharacters in an
//     argument cannot be reinterpreted.
//
// ============================================================================
// API (the contract the later learning suites code against)
// ============================================================================
//
//   const fx = require('./fixtures/learning.js');
//
//   fx.sandbox(label) -> sandbox     one disposable world per test:
//       sb.root      absolute real path of the sandbox root (temp)
//       sb.base      real path of the OS temp dir the root was created in
//       sb.label     the label passed to sandbox()
//       sb.token     the sentinel token of this sandbox
//       sb.sentinel  absolute path of the sentinel file
//       sb.home      MAESTRO_HOME of this sandbox (created)
//       sb.userHome  HOME / USERPROFILE of every child (created)
//       sb.tmp       TEMP / TMP / TMPDIR of every child (created)
//       sb.prefix    npm_config_prefix (created) — never the real global npm
//       sb.cache     npm_config_cache (created)
//       sb.cleaned   true once cleanup() removed the root
//
//     sb.env(extra = {}, { home = sb.home } = {})
//         The child environment of sb.run AND sb.spawn: process.env minus the
//         session markers, minus every inherited npm_config_* key, minus the
//         host directory overrides CLAUDE_CONFIG_DIR / CODEX_HOME, minus every
//         inherited GIT_* key and minus an ambient MAESTRO_NPX, plus the
//         sandbox HOME / USERPROFILE / MAESTRO_HOME / TEMP / TMP / TMPDIR /
//         npm prefix and cache, the isolated git settings
//         (GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL, GIT_TEMPLATE_DIR,
//         GIT_TERMINAL_PROMPT) and a blanked MAESTRO_OWNER_TERMINAL. `extra`
//         wins on top of all of it (a test sets an owner escape, a session
//         marker, a host override, a GIT_DIR or the fake MAESTRO_NPX of
//         sb.fakeNpx on purpose); `home` points the env at another
//         MAESTRO_HOME (see sb.newHome).
//
//     sb.newHome(label) -> absolute path
//         A second, independent MAESTRO_HOME inside the sandbox (the two
//         independent global stores of SC-01). The real path is checked for
//         containment BEFORE the directory is created, so a label with `..`
//         segments or one that walks through a junction pointing out of the
//         sandbox is refused with LEARNING_FIXTURE_NOT_CONTAINED and nothing
//         is created.
//
//     sb.project(name) -> absolute path
//         An isolated git project inside the sandbox. Sibling projects share
//         sb.home through sb.env(); nothing else is shared. `git init` runs
//         with the isolated git environment described above.
//
//     sb.path(...segments) -> absolute path
//         A path inside the sandbox; refused when it would escape the root.
//         Nothing is created.
//
//     sb.write(relPath, content) -> absolute path
//     sb.read(relPath) -> string
//         Contained file write / read (the write creates parent folders).
//
//     sb.run(args, { cwd = sb.root, env, bin, json = false, input = '',
//                    timeout = 120000 } = {})
//         Runs the REAL CLI as a child process: `node <bin> [--json] ...args`
//         with no shell, bin defaulting to this repository's bin/maestro.js.
//         `env` is merged over sb.env(). Returns
//         { status, signal, stdout, stderr, json, parseError, spawnError }:
//         stdout/stderr are the RAW strings; `json` is the parsed stdout
//         document when json:true (the CLI prints exactly one document —
//         lib/commands/shared/cli.js printJson), otherwise null; parseError
//         explains an unparsable stdout and is never thrown. status is null
//         when the child was killed by a signal (a timeout).
//         `--json` is prepended as a GLOBAL flag: lib/cli/args.js only parses
//         it before the command, and a command that does not read it from its
//         own rest is a usage error otherwise.
//
//     sb.spawn(program, args, { cwd = sb.root, env, input = '', timeout })
//         Runs an arbitrary program as a child process with the same result
//         shape (a fake npx wrapper, a probe script). NEVER through a shell:
//         the arguments reach the child as an argv array, so spaces, quotes
//         and cmd metacharacters survive untouched. A wrapper created by
//         sb.fakeNpx is executed as `node <fixture> ...args`; any other
//         .cmd/.bat program on Windows is refused with
//         LEARNING_FIXTURE_SHELL instead of being handed to cmd.exe.
//
//     sb.fakeSkill({ name = 'skill', source = fx.REPO_ROOT } = {}) ->
//         { dir, bin, version }
//         The fake INSTALL: every git-tracked file of `source` copied to
//         <root>/install/<name> (the tests/update.test.js copyTrackedFiles
//         pattern) PLUS the non-ignored untracked files of its working tree,
//         so a feature that is not committed yet is part of the fake install
//         too. Host configuration folders (.claude, .codex, .kimi-code, …)
//         and node_modules are never copied; a symlink is never followed.
//         `source` defaults to this repository.
//     sb.bumpVersion(skill, version) -> version
//         The fake UPDATE source change: writes <skill>/VERSION.
//     sb.fakeNpx({ exit, name = 'npx' } = {}) -> { program, out, fixture, env }
//         The fake skills-CLI program: a platform wrapper around the
//         read-only fixture tests/fixtures/fake-npx/argv-record.js, written
//         to <root>/fake-<name>/ after a containment check. It records its
//         argv as JSON at `out` and exits `exit` (default 0). `env` carries
//         MAESTRO_NPX / FAKE_NPX_OUT / FAKE_NPX_EXIT for sb.run() — always
//         passed as an explicit `extra`, because the default child env never
//         carries an ambient MAESTRO_NPX; `name` keeps two fakes apart.
//         `program` is the wrapper the PRODUCT runs (MAESTRO_NPX); sb.spawn
//         runs the same wrapper shell-free.
//
//     sb.hostSkillsDir() -> absolute path      <userHome>/.claude/skills
//     sb.hostLink(skill) -> absolute path      <hostSkillsDir>/maestro -> skill
//     sb.linkSkills(skill) -> results[]        in-process relink through
//     sb.unlinkSkills(skill) -> results[]      lib/commands/link.js (the
//     sb.skillsState(skill) -> states[]        tests/skills-link.test.js
//         pattern) with HOME/USERPROFILE at sb.userHome — no npm, no network.
//
//     sb.remove(target, { allowRoot = false } = {}) -> absolute path
//         The contained destructive operation: refuses (code
//         LEARNING_FIXTURE_NOT_CONTAINED) unless the target's real path is
//         strictly inside sb.root (or is sb.root with allowRoot:true), then
//         removes it recursively. The root itself is NEVER removed directly:
//         with allowRoot:true the call routes through cleanup(), so the
//         sentinel and the temp-dir containment are verified first and a
//         tampered or missing sentinel refuses with
//         LEARNING_FIXTURE_SENTINEL_MISMATCH / _SENTINEL_MISSING.
//
//     sb.cleanup() -> boolean
//         Verifies the sentinel, re-checks that the root is strictly inside
//         the OS temp dir, removes the whole sandbox and returns true; a
//         second call returns false. A tampered or missing sentinel refuses
//         with LEARNING_FIXTURE_SENTINEL_MISMATCH / _SENTINEL_MISSING and
//         deletes nothing. Sandboxes that are never cleaned up are removed by
//         the process-exit hook below.
//
//   fx.assertContained(root, target, { allowRoot }) -> real target path
//   fx.isContained(root, target, { allowRoot }) -> boolean
//   fx.parseJson(text) -> { json, parseError }
//   fx.cleanupAll() -> number of sandboxes removed
//   fx.SESSION_MARKERS  the agent-session markers stripped from every child
//   fx.REPO_ROOT        this repository's root
//
// ASSUMPTIONS (stated per the Karpathy rules):
//   A1: the sentinel lives at the sandbox root and is verified by token, not
//       by path shape — a directory that merely looks temporary is never
//       deleted.
//   A2: `sb.run` reports a signal-killed child as status null with `signal`
//       set and any spawn failure in `spawnError`, instead of the
//       tests/helpers.js "status 1 plus a stderr sentence" shape: a learning
//       suite must be able to tell a timeout from an exit code.
//   A3: a fake skill copy keeps every tracked file (the install a user gets)
//       plus the non-ignored untracked files of the working tree, minus host
//       configuration; suites that need a project cwd pass one of
//       sb.project().
//   A4: relink runs in-process through lib/commands/link.js (no npm), because
//       `maestro link` needs a real npm and the phase forbids live installs.
//   A5: sb.spawn refuses a .cmd/.bat program it did not create instead of
//       building a cmd.exe command line — a fixture may never turn an
//       argument into a command.

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const REPO_BIN = path.join(REPO_ROOT, 'bin', 'maestro.js');
const isWindows = process.platform === 'win32';

// The in-session env markers of lib/commands/hooks.js (SESSION_MARKERS
// there, the OWNER_TERMINAL_REQUIRED gate). tests/helpers.js owns the list
// and keeps it private; this file may not edit helpers.js, so the list is
// repeated here exactly as tests/update.test.js and tests/uninstall.test.js
// repeat it.
const SESSION_MARKERS = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
]);

// `npm test` exports npm_config_* keys pointing at the user's REAL global
// prefix (scripts/run-tests.js:14), so every inherited one is dropped before
// a child runs.
const NPM_ENV_KEY = /^npm_config_/i;

// Host directory overrides lib/commands/link.js and lib/commands/uninstall.js
// read to find host skills folders: an inherited one points a child at the
// real host configuration even when HOME is isolated, so it is stripped.
const HOST_DIR_OVERRIDES = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME']);

// Every inherited GIT_* key is dropped from a child. lib/core/paths.js:84
// spawns git with the CHILD's own environment and lib/commands/init.js:23-32
// appends to the exclude file that call resolves, so an ambient GIT_DIR /
// GIT_WORK_TREE / GIT_INDEX_FILE would make a CLI child read and WRITE a
// repository outside the sandbox.
const GIT_ENV_KEY = /^GIT_/i;

// The ambient skills-CLI program of the host: lib/commands/update.js:135
// prefers env MAESTRO_NPX over `npx`, so an inherited value would run a host
// program with the test's own arguments. A fake npx stays opt-in through the
// `env` of sb.fakeNpx().
const AMBIENT_CHILD_KEYS = new Set(['MAESTRO_NPX']);

// Untracked working-tree folders that are never part of a fake install: host
// configuration and dependencies.
const NON_INSTALL_PREFIXES = [
  '.git/',
  '.claude/',
  '.codex/',
  '.kimi-code/',
  '.zcode/',
  '.opencode/',
  '.cursor/',
  '.agents/',
  'node_modules/',
];

const isInstallable = (rel) =>
  !NON_INSTALL_PREFIXES.some((prefix) => rel === prefix.slice(0, -1) || rel.startsWith(prefix));

// The fake npx wrappers this process created, by absolute program path, so
// sb.spawn runs the argv-recording fixture directly instead of a .cmd.
const wrappers = new Map();

const SENTINEL_NAME = 'learning-fixture-sentinel.json';
const SENTINEL_SCHEMA = 'learning-fixture.sandbox.v1';

const DEFAULT_TIMEOUT_MS = 120_000;

const live = new Set();

function fixtureError(code, message) {
  const err = new Error(`learning-fixture: ${message}`);
  err.code = code;
  return err;
}

// ---------------------------------------------------------------------------
// containment
// ---------------------------------------------------------------------------

// A component that does not exist yet must be a PLAIN name. Windows rewrites
// a component with a trailing dot or space ("fake-.." becomes "fake-"), so a
// name the OS would rewrite cannot be classified by walking the filesystem,
// and neither can a name with a drive/stream colon. Unclassifiable is refused.
function isPlainComponent(part) {
  return part !== '.' && part !== '..' && !/[. ]$/.test(part) && !part.includes(':');
}

// The real path of `target`, walked component by component: an existing
// component is resolved with realpath (so a symlink or junction is followed),
// a plain component that does not exist yet is kept as a tail, and `..` moves
// to the parent of the RESOLVED path. A lexical path.resolve would collapse
// `..` before the junction is seen, which would classify
// <root>/junction/../x as inside the sandbox while the filesystem resolves it
// outside. Returns null when the path cannot be classified (an unreadable
// component or a name the OS would rewrite) — containment then fails closed.
function realPathOf(target) {
  const raw = String(target);
  const abs = path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw);
  const { root } = path.parse(abs);
  const parts = abs.slice(root.length).split(/[\\/]+/).filter((part) => part !== '' && part !== '.');
  let current = root;
  const tail = [];
  for (const part of parts) {
    if (part === '..') {
      if (tail.length > 0) tail.pop();
      else current = path.dirname(current);
      continue;
    }
    if (tail.length > 0) {
      if (!isPlainComponent(part)) return null;
      tail.push(part);
      continue;
    }
    try {
      current = fs.realpathSync.native(path.join(current, part));
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return null;
      if (!isPlainComponent(part)) return null;
      tail.push(part);
    }
  }
  return tail.length > 0 ? path.join(current, ...tail) : current;
}

const fold = (p) => (isWindows ? p.toLowerCase() : p);

// path.join collapses `..` lexically, which hides a junction in the middle of
// a name: <root>/homes/out/../sub resolves OUTSIDE the sandbox when
// <root>/homes/out is a junction, while the joined string looks contained.
// The raw join keeps every segment for realPathOf to walk physically.
function joinRaw(base, ...segments) {
  const parts = segments.filter((segment) => segment !== undefined && segment !== null && segment !== '');
  if (parts.length === 0) return base;
  return `${String(base).replace(/[\\/]+$/, '')}${path.sep}${parts.map(String).join(path.sep)}`;
}

// True when the real path of `target` is strictly inside the real path of
// `root`, or equal to it when allowRoot is true. An unclassifiable path is
// never contained.
function isContained(root, target, { allowRoot = false } = {}) {
  const realRootPath = realPathOf(root);
  const realTargetPath = realPathOf(target);
  if (realRootPath === null || realTargetPath === null) return false;
  const realRoot = fold(realRootPath);
  const realTarget = fold(realTargetPath);
  if (realRoot === realTarget) return allowRoot === true;
  const rel = path.relative(realRoot, realTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  return true;
}

// The real path of `target` when it is contained in `root`; otherwise a
// refusal carrying LEARNING_FIXTURE_NOT_CONTAINED, thrown before any write.
function assertContained(root, target, { allowRoot = false } = {}) {
  const real = realPathOf(target);
  if (real === null || !isContained(root, target, { allowRoot })) {
    throw fixtureError(
      'LEARNING_FIXTURE_NOT_CONTAINED',
      `refusing an operation outside the sandbox: ${path.resolve(target)} is not contained in ${path.resolve(root)}`,
    );
  }
  return real;
}

// ---------------------------------------------------------------------------
// output
// ---------------------------------------------------------------------------

// One JSON document, or an explanation — never a throw (a refusal document is
// printed on stdout by lib/commands/shared/cli.js exitCodeForError, and a
// command that ignores --json prints prose).
function parseJson(text) {
  const raw = String(text === null || text === undefined ? '' : text).trim();
  if (raw === '') return { json: null, parseError: 'empty stdout' };
  try {
    return { json: JSON.parse(raw), parseError: null };
  } catch (err) {
    return { json: null, parseError: err.message };
  }
}

function finalize(result, { json = false } = {}) {
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  const parsed = json ? parseJson(stdout) : { json: null, parseError: null };
  return {
    status: typeof result.status === 'number' ? result.status : null,
    signal: result.signal || null,
    stdout,
    stderr,
    json: parsed.json,
    parseError: parsed.parseError,
    spawnError: result.error ? result.error.message : null,
  };
}

// ---------------------------------------------------------------------------
// sandbox
// ---------------------------------------------------------------------------

const dirOf = (skill) => (typeof skill === 'string' ? skill : skill.dir);

function readSentinel(sb) {
  let raw;
  try {
    raw = fs.readFileSync(sb.sentinel, 'utf8');
  } catch {
    throw fixtureError('LEARNING_FIXTURE_SENTINEL_MISSING', `the sentinel ${sb.sentinel} is missing; refusing to delete ${sb.root}`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    doc = null;
  }
  if (!doc || doc.schema !== SENTINEL_SCHEMA || doc.token !== sb.token) {
    throw fixtureError('LEARNING_FIXTURE_SENTINEL_MISMATCH', `the sentinel ${sb.sentinel} does not belong to this sandbox; refusing to delete ${sb.root}`);
  }
}

function makeDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Every git call of this module runs with the isolated child environment of
// sb.env(): no inherited GIT_* override, no system or global config, no
// ambient template dir, and the sandbox home and temp dirs.
function git(sb, args, { cwd, encoding = 'utf8' } = {}) {
  return spawnSync('git', args, { cwd, env: sb.env(), encoding });
}

// The tracked files plus the non-ignored untracked files of `source`, as
// repository-relative paths (NUL separated, so a path with a space or a
// quote survives), minus the host configuration and dependency folders.
function installFileSet(sb, source) {
  const list = (args) => {
    const res = git(sb, args, { cwd: source, encoding: 'buffer' });
    if (res.error || res.status !== 0) {
      throw fixtureError(
        'LEARNING_FIXTURE_GIT',
        `git ${args[0]} failed in ${source} (status ${res.status}): ${res.error ? res.error.message : res.stderr}`,
      );
    }
    return res.stdout.toString('utf8').split('\0').filter(Boolean);
  };
  const tracked = list(['ls-files', '-z']);
  if (tracked.length === 0) throw fixtureError('LEARNING_FIXTURE_GIT', 'git ls-files listed no files to copy');
  const untracked = list(['ls-files', '-z', '--others', '--exclude-standard']);
  return [...new Set([...tracked, ...untracked])].filter(isInstallable);
}

// One disposable world: a temp root, a temp MAESTRO_HOME, a temp user home,
// a temp prefix/cache and a sentinel.
function sandbox(label = 'learning') {
  const base = realPathOf(os.tmpdir());
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(base, `maestro-${label}-`)));
  const sb = {
    root,
    base,
    label,
    token: crypto.randomUUID(),
    sentinel: path.join(root, SENTINEL_NAME),
    home: makeDir(path.join(root, 'maestro-home')),
    userHome: makeDir(path.join(root, 'user-home')),
    tmp: makeDir(path.join(root, 'tmp')),
    prefix: makeDir(path.join(root, 'npm-prefix')),
    cache: makeDir(path.join(root, 'npm-cache')),
    cleaned: false,
  };
  // The isolated git template dir of every child, created once here so that
  // sb.env() itself never writes anything.
  const gitTemplates = makeDir(path.join(root, 'git-templates'));
  fs.writeFileSync(
    sb.sentinel,
    `${JSON.stringify({ schema: SENTINEL_SCHEMA, token: sb.token, label }, null, 2)}\n`,
  );

  // The child environment of every run: isolated homes, isolated temp, an
  // isolated npm prefix, no session marker, no inherited npm_config_* key, no
  // host directory override, no inherited GIT_* key, no ambient MAESTRO_NPX
  // and no ambient owner escape. The isolated git settings are part of the
  // default because a CLI child runs git itself (lib/core/paths.js:84) with
  // whatever environment it was given. `extra` wins on top of everything.
  sb.env = (extra = {}, { home = sb.home } = {}) => {
    const out = {};
    for (const [key, value] of Object.entries(process.env)) {
      const upper = key.toUpperCase();
      if (SESSION_MARKERS.has(upper)) continue;
      if (HOST_DIR_OVERRIDES.has(upper)) continue;
      if (AMBIENT_CHILD_KEYS.has(upper)) continue;
      if (NPM_ENV_KEY.test(key)) continue;
      if (GIT_ENV_KEY.test(key)) continue;
      out[key] = value;
    }
    Object.assign(out, {
      HOME: sb.userHome,
      USERPROFILE: sb.userHome,
      MAESTRO_HOME: home,
      TEMP: sb.tmp,
      TMP: sb.tmp,
      TMPDIR: sb.tmp,
      npm_config_prefix: sb.prefix,
      npm_config_cache: sb.cache,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
      MAESTRO_OWNER_TERMINAL: '',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: path.join(root, 'no-such-gitconfig'),
      GIT_TEMPLATE_DIR: gitTemplates,
      GIT_TERMINAL_PROMPT: '0',
    });
    return Object.assign(out, extra);
  };

  // A second, independent MAESTRO_HOME (the two global stores of SC-01). The
  // name is checked for containment BEFORE anything is created.
  sb.newHome = (name) => makeDir(assertContained(root, joinRaw(root, 'homes', name)));

  // An isolated git project inside the sandbox; siblings share sb.home only.
  sb.project = (name) => {
    const dir = assertContained(root, joinRaw(root, 'projects', name));
    if (fs.existsSync(dir)) throw fixtureError('LEARNING_FIXTURE_EXISTS', `the project ${dir} already exists`);
    makeDir(path.dirname(dir));
    fs.mkdirSync(dir);
    const init = git(sb, ['init'], { cwd: dir });
    if (init.error || init.status !== 0) {
      const reason = init.error ? init.error.message : init.stderr;
      throw fixtureError('LEARNING_FIXTURE_GIT', `git init failed in ${dir} (exit ${init.status}): ${reason}`);
    }
    return dir;
  };

  sb.path = (...segments) => assertContained(root, joinRaw(root, ...segments));

  sb.write = (relPath, content) => {
    const file = sb.path(...String(relPath).split(/[\\/]/).filter(Boolean));
    makeDir(path.dirname(file));
    fs.writeFileSync(file, content);
    return file;
  };

  sb.read = (relPath) => fs.readFileSync(sb.path(...String(relPath).split(/[\\/]/).filter(Boolean)), 'utf8');

  // The real CLI as a child process. `--json` goes first: lib/cli/args.js
  // only parses it before the command.
  sb.run = (args, { cwd = root, env, bin = REPO_BIN, json = false, input = '', timeout = DEFAULT_TIMEOUT_MS } = {}) => {
    const argv = json ? ['--json', ...args] : [...args];
    const result = spawnSync(process.execPath, [bin, ...argv], {
      cwd,
      env: sb.env(env || {}),
      input,
      encoding: 'utf8',
      timeout,
    });
    return finalize(result, { json });
  };

  // Any other program (a fake npx wrapper, a probe script). NEVER a shell:
  // the arguments reach the child as an argv array.
  sb.spawn = (program, args = [], { cwd = root, env, input = '', timeout = DEFAULT_TIMEOUT_MS } = {}) => {
    const childEnv = sb.env(env || {});
    const fixture = wrappers.get(path.resolve(program));
    if (fixture) {
      const result = spawnSync(process.execPath, [fixture, ...args], {
        cwd,
        env: childEnv,
        input,
        encoding: 'utf8',
        timeout,
      });
      return finalize(result);
    }
    if (isWindows && /\.(cmd|bat)$/i.test(program)) {
      throw fixtureError(
        'LEARNING_FIXTURE_SHELL',
        `sb.spawn never builds a shell command line; ${program} can only be run by the product itself`,
      );
    }
    return finalize(spawnSync(program, args, { cwd, env: childEnv, input, encoding: 'utf8', timeout }));
  };

  // The fake install: every git-tracked file of `source` plus its non-ignored
  // untracked files, copied into the sandbox (tests/update.test.js
  // copyTrackedFiles, widened so a not-yet-committed feature is installed
  // too). Host configuration and dependencies are never copied, a symlink is
  // never followed and every target is checked for containment.
  sb.fakeSkill = ({ name = 'skill', source = REPO_ROOT } = {}) => {
    const dir = assertContained(root, joinRaw(root, 'install', name));
    if (fs.existsSync(dir)) throw fixtureError('LEARNING_FIXTURE_EXISTS', `the fake skill ${dir} already exists`);
    for (const rel of installFileSet(sb, source)) {
      const from = joinRaw(source, rel);
      let stat;
      try {
        stat = fs.lstatSync(from);
      } catch {
        continue; // a tracked file deleted in the working tree is not installed
      }
      if (!stat.isFile()) continue; // a symlink or device is never copied
      const target = assertContained(dir, joinRaw(dir, rel));
      makeDir(path.dirname(target));
      fs.copyFileSync(from, target);
    }
    const version = fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim();
    return { dir, bin: path.join(dir, 'bin', 'maestro.js'), version };
  };

  // The fake update: the source change a later suite pulls or relinks.
  sb.bumpVersion = (skill, version) => {
    const file = assertContained(root, joinRaw(dirOf(skill), 'VERSION'));
    fs.writeFileSync(file, `${version}\n`);
    return version;
  };

  // The fake skills-CLI program around the read-only fixture
  // tests/fixtures/fake-npx/argv-record.js. The directory is checked for
  // containment BEFORE it is created.
  sb.fakeNpx = ({ exit, name = 'npx' } = {}) => {
    const fixture = path.join(__dirname, 'fake-npx', 'argv-record.js');
    const dir = makeDir(assertContained(root, joinRaw(root, `fake-${name}`)));
    const out = path.join(dir, 'argv.json');
    const program = path.join(dir, isWindows ? `fake-${name}.cmd` : `fake-${name}`);
    if (isWindows) {
      fs.writeFileSync(program, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`);
    } else {
      fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
      fs.chmodSync(program, 0o755);
    }
    wrappers.set(path.resolve(program), fixture);
    const env = { MAESTRO_NPX: program, FAKE_NPX_OUT: out };
    if (exit !== undefined) env.FAKE_NPX_EXIT = String(exit);
    return { program, out, fixture, env };
  };

  // Relink support: the owner's host layout plus the in-process link helpers
  // of lib/commands/link.js (tests/skills-link.test.js pattern).
  sb.hostSkillsDir = () => makeDir(path.join(sb.userHome, '.claude', 'skills'));

  sb.hostLink = (skill) => {
    const link = path.join(sb.hostSkillsDir(), 'maestro');
    if (fs.existsSync(link)) throw fixtureError('LEARNING_FIXTURE_EXISTS', `the host link ${link} already exists`);
    fs.symlinkSync(dirOf(skill), link, isWindows ? 'junction' : 'dir');
    return link;
  };

  const hostEnv = () => ({ HOME: sb.userHome, USERPROFILE: sb.userHome });
  const linkModule = () => require(path.join(REPO_ROOT, 'lib', 'commands', 'link.js'));

  sb.linkSkills = (skill) => linkModule().linkSkills(dirOf(skill), hostEnv(), root);
  sb.unlinkSkills = (skill) => linkModule().unlinkSkills(dirOf(skill), hostEnv(), root);
  sb.skillsState = (skill) => linkModule().skillsState(dirOf(skill), hostEnv(), root);

  // The contained destructive operation: refuse first, then remove. The
  // sandbox root itself is never removed here — with allowRoot:true the call
  // routes through cleanup(), which verifies the sentinel and the temp-dir
  // containment first.
  sb.remove = (target, { allowRoot = false } = {}) => {
    const real = assertContained(root, target, { allowRoot });
    if (fold(real) === fold(root)) {
      if (!sb.cleanup()) {
        throw fixtureError('LEARNING_FIXTURE_CLEANED', `the sandbox ${root} was already cleaned up`);
      }
      return real;
    }
    fs.rmSync(real, { recursive: true, force: true });
    return real;
  };

  // Safe cleanup: the sentinel must still be ours and the root must still be
  // strictly inside the OS temp dir, otherwise nothing is deleted.
  sb.cleanup = () => {
    if (sb.cleaned) return false;
    readSentinel(sb);
    assertContained(sb.base, sb.root);
    fs.rmSync(sb.root, { recursive: true, force: true });
    sb.cleaned = true;
    live.delete(sb);
    return true;
  };

  live.add(sb);
  return sb;
}

// Every sandbox still alive (a test that failed before its cleanup).
function cleanupAll() {
  let removed = 0;
  for (const sb of [...live]) {
    try {
      if (sb.cleanup()) removed += 1;
    } catch {
      // An unverified or locked sandbox must never crash the test process —
      // and must never be deleted blindly.
    }
  }
  return removed;
}

process.on('exit', () => {
  cleanupAll();
});

module.exports = {
  sandbox,
  assertContained,
  isContained,
  parseJson,
  cleanupAll,
  SESSION_MARKERS,
  REPO_ROOT,
};
