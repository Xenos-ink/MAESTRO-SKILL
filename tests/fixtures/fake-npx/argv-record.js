'use strict';

// Fake `npx` program for tests/update.test.js (the `maestro update`
// skills-CLI route). MAESTRO_NPX points at a platform wrapper the test
// generates in its temp dir (fake-npx.cmd on Windows, an exec-bit shell
// script elsewhere) that execs this file with the original argv untouched.
// This script records {schema, argv, cwd} as JSON to the path in env
// FAKE_NPX_OUT and exits 0 without touching anything else — the update run
// then continues to its later steps as if `npx skills update` had succeeded.
// Setting FAKE_NPX_EXIT=<n> exits with that code instead (tests/uninstall.
// test.js uses 1 to make `maestro uninstall` step 3 fail) — the argv is still
// recorded first.
// House rules (tests/fixtures/README.md): a fixture is a read-only input;
// the only write goes to FAKE_NPX_OUT, which always lives in a temp dir.

const fs = require('node:fs');
const path = require('node:path');

const out = process.env.FAKE_NPX_OUT;
if (!out) {
  process.stderr.write('fake-npx: FAKE_NPX_OUT is not set\n');
  process.exit(1);
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(
  out,
  `${JSON.stringify(
    { schema: 'fake-npx.argv.v1', argv: process.argv.slice(2), cwd: process.cwd() },
    null,
    2,
  )}\n`,
);

const exitCode = Number.parseInt(process.env.FAKE_NPX_EXIT || '0', 10);
process.exit(Number.isInteger(exitCode) ? exitCode : 0);
