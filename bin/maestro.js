#!/usr/bin/env node
'use strict';

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';

const { run } = require('../lib/cli/main.js');

// A reader that closes early (`maestro | head -1`) is not an error: on EPIPE
// stop writing and let the process end with the command's own exit code.
// Any other stream error is rethrown.
function onStreamError(err) {
  if (err && err.code === 'EPIPE') return;
  throw err;
}
process.stdout.on('error', onStreamError);
process.stderr.on('error', onStreamError);

process.exitCode = run(process.argv.slice(2));
