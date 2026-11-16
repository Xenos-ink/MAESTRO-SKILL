#!/usr/bin/env node
// Fake relay: records its full argv into <out-dir>/argv.json so the tests can
// assert exactly which flags the dispatch passed (the presence of --read-only
// for cli-enforced engines, its absence for kimi, and the required --brief /
// --cd / --out-dir), then completes like ok.mjs without touching any file.
// Same CLI as ok.mjs.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const brief = flagValue('--brief');
const outDir = flagValue('--out-dir');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'argv.json'),
  `${JSON.stringify({ schema: 'fake-relay.argv.v1', argv: process.argv.slice(2) }, null, 2)}\n`,
);
fs.writeFileSync(
  path.join(outDir, 'result.json'),
  `${JSON.stringify(
    {
      schema: 'delegate-relay.result.v1',
      tool: 'fake',
      status: 'completed',
      exitCode: 0,
      signal: null,
      briefPath: brief,
      finalMessage: 'fake relay argv-echo completed the brief',
      touchedFiles: [],
      stderrTail: null,
    },
    null,
    2,
  )}\n`,
);
