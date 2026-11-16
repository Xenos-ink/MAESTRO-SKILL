'use strict';

// Runs every tests/*.test.js file with the node:test runner, in sorted order,
// with output inherited, and exits with the child's exit code. Explicit file
// paths are passed (rather than a directory) so the behaviour is the same on
// Node 18 through 24, where directory discovery differs.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const testsDir = path.join(repoRoot, 'tests');

const files = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => path.join(testsDir, name));

if (files.length === 0) {
  console.log('run-tests: no test files found (tests/*.test.js); nothing to run.');
  process.exit(0);
}

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: repoRoot,
  stdio: 'inherit',
});

if (result.error) {
  console.error(`run-tests: failed to start node --test: ${result.error.message}`);
  process.exit(1);
}

if (result.status === null) {
  console.error('run-tests: test runner was killed by a signal.');
  process.exit(1);
}

process.exit(result.status);
