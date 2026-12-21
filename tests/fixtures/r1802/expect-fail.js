'use strict';

// Proves a test file fails on the current code: runs `node --test <file>` and
// exits 0 only when that child run exits non-zero. Prints the child's exit
// code. Node built-ins only.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');

const file = process.argv[2];
if (!file) {
  process.stderr.write('usage: node tests/fixtures/r1802/expect-fail.js <test file>\n');
  process.exit(2);
}
if (!fs.existsSync(file)) {
  process.stderr.write(`expect-fail: file not found: ${file}\n`);
  process.exit(2);
}
const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
if (check.error || check.status !== 0) {
  process.stderr.write(
    `expect-fail: syntax check failed for ${file}: ${check.error ? check.error.message : check.stderr}\n`,
  );
  process.exit(2);
}

const res = spawnSync(process.execPath, ['--test', file], { stdio: 'inherit' });
if (res.error) {
  process.stderr.write(`expect-fail: spawn failed: ${res.error.message}\n`);
  process.exit(1);
}
if (res.status === null) {
  process.stderr.write(`expect-fail: child terminated by signal ${res.signal}\n`);
  process.exit(1);
}
process.stdout.write(`child exit code: ${res.status}\n`);
process.exit(res.status !== 0 ? 0 : 1);
