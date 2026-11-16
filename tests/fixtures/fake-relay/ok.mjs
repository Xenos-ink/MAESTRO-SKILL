#!/usr/bin/env node
// Fake relay for the P7 tests (tests/dispatch.test.js, tests/tiers.test.js).
// It honours exactly the vendored relay CLI
// (delegates/skills/kimi-delegate/references/dispatch-and-poll.md):
//
//   node relay.mjs --brief <f> --cd <dir> --out-dir <d> [--timeout <t>] [--read-only]
//
// Behaviour: prints 110 lines of noise to stdout, touches one file inside
// --cd, and writes the usual artifacts into --out-dir: result.json (schema
// delegate-relay.result.v1, status "completed"), stderr.txt, events.jsonl.
// Exits 0.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const brief = flagValue('--brief');
const cd = flagValue('--cd');
const outDir = flagValue('--out-dir');

fs.mkdirSync(outDir, { recursive: true });
for (let i = 1; i <= 110; i += 1) {
  process.stdout.write(`fake-relay noise line ${i} of 110 from ok.mjs\n`);
}
const touched = path.join(cd, 'touched-by-relay.txt');
fs.writeFileSync(touched, 'touched by the fake relay ok.mjs\n');
fs.writeFileSync(path.join(outDir, 'stderr.txt'), '');
fs.writeFileSync(path.join(outDir, 'events.jsonl'), '');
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
      finalMessage: 'fake relay ok.mjs completed the brief',
      touchedFiles: [touched],
      stderrTail: null,
    },
    null,
    2,
  )}\n`,
);
