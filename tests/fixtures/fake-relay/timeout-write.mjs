#!/usr/bin/env node
// Fake relay: the implementer writes src/partial.js and then the run times
// out — result.json with status "timeout", exit 1. Used by
// tests/revise-audit.test.js to prove the files a non-completed run changed
// are still attributed to that run.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const cd = flagValue('--cd');
const outDir = flagValue('--out-dir');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.join(cd, 'src'), { recursive: true });
fs.writeFileSync(path.join(cd, 'src', 'partial.js'), "module.exports = 'written before the timeout';\n");
fs.writeFileSync(path.join(outDir, 'stderr.txt'), 'fake-relay: timed out\n');
fs.writeFileSync(
  path.join(outDir, 'result.json'),
  `${JSON.stringify({ schema: 'delegate-relay.result.v1', tool: 'fake', status: 'timeout', exitCode: null, signal: 'SIGTERM', touchedFiles: [], stderrTail: ['fake-relay: timed out'] }, null, 2)}\n`,
);
process.exit(1);
