'use strict';

// Test harness helpers shared by every test file in tests/.
// Rules (see tests/fixtures/README.md): tests run only in temp dirs with a
// temporary MAESTRO_HOME — never the real home directory, never a real agent
// CLI, never the network.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

const tempDirs = [];

process.on('exit', () => {
  cleanupAll();
});

function cleanupAll() {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A locked temp dir must not crash the test process at exit.
    }
  }
}

function makeTempDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-${label}-`));
  tempDirs.push(dir);
  return dir;
}

// Fresh empty temp dir with `git init`. Throws if git is missing or fails so
// tests fail with a clear cause instead of a confusing downstream error.
// git runs with the scrubbed child env so an ambient GIT_DIR cannot redirect
// the init away from the temp dir.
function mkProject() {
  const dir = makeTempDir('project');
  const init = spawnSync('git', ['init'], { cwd: dir, env: scrubbedEnv(process.env), encoding: 'utf8' });
  if (init.status !== 0) {
    const reason = init.error ? init.error.message : init.stderr;
    throw new Error(`mkProject: git init failed (exit ${init.status}): ${reason}`);
  }
  return dir;
}

// The in-session env markers of lib/commands/hooks.js (SESSION_MARKERS
// there): the CLI refuses `hooks remove`, `hooks restore` and `hooks install
// --advisory` when any is non-empty (OWNER_TERMINAL_REQUIRED). The suite is
// often run from inside an agent session, so withHome and runCli strip them
// from the child environment by default; an explicit value set on top of the
// env they hand out still wins (tests/hardening3.test.js sets CLAUDECODE=1
// on purpose).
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

// Ambient escape variables a child must never inherit: the owner, main-write
// and hook kill-switch escapes, plus every GIT_* override (GIT_DIR,
// GIT_WORK_TREE, GIT_INDEX_FILE, ...) which would point a child at the
// caller's repository instead of the temp project.
const SCRUBBED_KEYS = new Set([
  'MAESTRO_OWNER_TERMINAL',
  'MAESTRO_ALLOW_MAIN_WRITE',
  'MAESTRO_HOOK_DISABLE',
]);
const GIT_ENV_KEY = /^GIT_/i;

// env minus every session marker, escape variable and GIT_* key (case-
// insensitive: Windows env names are).
function scrubbedEnv(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (SESSION_MARKERS.has(upper) || SCRUBBED_KEYS.has(upper) || GIT_ENV_KEY.test(key)) continue;
    out[key] = value;
  }
  return out;
}

// Run fn(home, env) with a fresh temp dir as MAESTRO_HOME; returns fn's value.
// env is process.env minus the session markers, escapes and GIT_* keys, plus
// MAESTRO_HOME.
function withHome(fn) {
  const home = makeTempDir('home');
  const env = { ...scrubbedEnv(process.env), MAESTRO_HOME: home };
  return fn(home, env);
}

// Spawn `node <repo>/bin/maestro.js ...args` with spawnSync and no shell.
// The child env is process.env scrubbed (session markers, MAESTRO owner/write/
// hook escapes and every GIT_* key) and overridden by env.
// Returns {status, stdout, stderr} (strings). With bin/maestro.js missing,
// node itself exits non-zero, so a missing bin is reported as a failure.
function runCli(args, { cwd, env, input } = {}) {
  const bin = path.join(repoRoot, 'bin', 'maestro.js');
  const result = spawnSync(
    process.execPath,
    [bin, ...args],
    {
      cwd,
      env: { ...scrubbedEnv(process.env), ...env },
      input,
      encoding: 'utf8',
    },
  );
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runCli: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

module.exports = { mkProject, withHome, runCli, cleanupAll };
