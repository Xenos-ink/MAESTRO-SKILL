'use strict';

// Fake npm/npx program for tests/acceptance/r1802-p05-install.test.js.
// The temp skill copy's lib/core/run.js (stub-run.js) and the platform wrapper
// made for MAESTRO_NPX execute this script with the original argv. Each call
// appends one JSON line {program, argv, cwd} to FAKE_PROGRAM_OUT and exits with
// FAKE_PROGRAM_EXIT (integer, default 0). No real npm/npx is ever launched.

const fs = require('node:fs');
const path = require('node:path');

const out = process.env.FAKE_PROGRAM_OUT;
if (!out) {
  process.stderr.write('fake-program: FAKE_PROGRAM_OUT is not set\n');
  process.exit(1);
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.appendFileSync(
  out,
  `${JSON.stringify({
    schema: 'r1802-p01t4.fake-program.v1',
    program: process.env.FAKE_PROGRAM_NAME || path.basename(process.argv[1] || 'fake-program'),
    argv: process.argv.slice(2),
    cwd: process.cwd(),
  })}\n`,
);

const exitCode = Number.parseInt(process.env.FAKE_PROGRAM_EXIT || '0', 10);
process.exit(Number.isInteger(exitCode) ? exitCode : 0);
