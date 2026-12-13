'use strict';

// Runs every tests/*.test.js and tests/acceptance/*.test.js file with the
// node:test runner, in sorted order, with output inherited, and exits with the
// child's exit code. Explicit file paths are passed (rather than a directory)
// so the behaviour is the same on Node 18 through 24, where directory
// discovery differs. The script stays standalone: tests/acceptance copies it
// into a temp tree and runs it there.
//
// The tests must never touch the real global npm folder. `npm test` exports
// npm_config_prefix (and other npm_config_* keys) pointing at the user's real
// global prefix, and a test that deletes the key from its own env object
// still inherits it from process.env. So every npm_config_* key is removed
// here, before any test starts, and the real global maestro link is compared
// before and after the run: a change fails the run loudly.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const testsDir = path.join(repoRoot, 'tests');
const acceptanceDir = path.join(testsDir, 'acceptance');

const testFiles = (dir) =>
  fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.test.js'))
    .sort()
    .map((name) => path.join(dir, name));

const files = [
  ...testFiles(testsDir),
  ...(fs.existsSync(acceptanceDir) ? testFiles(acceptanceDir) : []),
];

if (files.length === 0) {
  console.log('run-tests: no test files found (tests/*.test.js, tests/acceptance/*.test.js); nothing to run.');
  process.exit(0);
}

const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (!/^npm_config_/i.test(key)) env[key] = value;
}

// The real global prefix as the user's npm sees it (from the original env).
function realGlobalLink() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = spawnSync(npm, ['prefix', '-g'], { encoding: 'utf8', shell: process.platform === 'win32', env: process.env });
  const prefix = res.status === 0 ? res.stdout.trim() : '';
  if (!prefix || prefix.includes('*')) return null;
  const pkg = path.join(prefix, ...(process.platform === 'win32' ? [] : ['lib']), 'node_modules', 'maestro-skill');
  try {
    return { pkg, target: fs.readlinkSync(pkg) };
  } catch {
    return { pkg, target: fs.existsSync(pkg) ? '(not a link)' : '(absent)' };
  }
}

const before = realGlobalLink();

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: repoRoot,
  stdio: 'inherit',
  env,
});

if (result.error) {
  console.error(`run-tests: failed to start node --test: ${result.error.message}`);
  process.exit(1);
}

if (result.status === null) {
  console.error('run-tests: test runner was killed by a signal.');
  process.exit(1);
}

const after = realGlobalLink();
if (before && after && before.target !== after.target) {
  console.error(
    `run-tests: a test changed the REAL global maestro link ${before.pkg}: ${before.target} -> ${after.target}. ` +
      'Tests must use a temp npm prefix. Repair: node <skill folder>/bin/maestro.js link',
  );
  process.exit(1);
}

process.exit(result.status);
