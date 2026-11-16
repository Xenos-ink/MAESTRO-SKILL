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
function mkProject() {
  const dir = makeTempDir('project');
  const init = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' });
  if (init.status !== 0) {
    const reason = init.error ? init.error.message : init.stderr;
    throw new Error(`mkProject: git init failed (exit ${init.status}): ${reason}`);
  }
  return dir;
}

// Run fn(home, env) with a fresh temp dir as MAESTRO_HOME; returns fn's value.
function withHome(fn) {
  const home = makeTempDir('home');
  const env = { ...process.env, MAESTRO_HOME: home };
  return fn(home, env);
}

// Spawn `node <repo>/bin/maestro.js ...args` with spawnSync and no shell.
// Returns {status, stdout, stderr} (strings). With bin/maestro.js missing,
// node itself exits non-zero, so a missing bin is reported as a failure.
function runCli(args, { cwd, env, input } = {}) {
  const bin = path.join(repoRoot, 'bin', 'maestro.js');
  const result = spawnSync(
    process.execPath,
    [bin, ...args],
    {
      cwd,
      env: env === undefined ? process.env : { ...process.env, ...env },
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
