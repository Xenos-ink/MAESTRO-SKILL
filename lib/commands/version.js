'use strict';

// P25 — `maestro version` (and the `--version` flag, lib/cli/main.js): prints
// `maestro <VERSION>` from the VERSION file of the running checkout. Not gated.

const { readVersion } = require('./link.js');

function versionLine() {
  return `maestro ${readVersion()}`;
}

function run() {
  process.stdout.write(`${versionLine()}\n`);
  return 0;
}

module.exports = { name: 'version', run, versionLine };
