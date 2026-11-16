#!/usr/bin/env node
// Fake relay: writes result.json with status "failed" plus a stderrTail, then
// exits 1 (the real relay mirrors the implementer's failure). Same CLI as
// ok.mjs. Used by tests/dispatch.test.js to prove failures are surfaced, not
// swallowed: maestro must exit 1 and print the status word, the stderrTail
// lines and the run path.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const outDir = flagValue('--out-dir');
const TAIL = [
  'fake-relay: the implementer failed while running the brief',
  'fake-relay: simulated failure line 7',
];

fs.mkdirSync(outDir, { recursive: true });
for (const line of TAIL) process.stderr.write(`${line}\n`);
fs.writeFileSync(path.join(outDir, 'stderr.txt'), `${TAIL.join('\n')}\n`);
fs.writeFileSync(
  path.join(outDir, 'result.json'),
  `${JSON.stringify(
    {
      schema: 'delegate-relay.result.v1',
      tool: 'fake',
      status: 'failed',
      exitCode: 1,
      signal: null,
      touchedFiles: [],
      stderrTail: TAIL,
    },
    null,
    2,
  )}\n`,
);
process.exit(1);
