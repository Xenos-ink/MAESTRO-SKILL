#!/usr/bin/env node
// Fake relay for r1802-p03-delegation (finding F-015). It creates every
// project-relative path listed in R1802_CREATE_FILES (comma separated) under
// --cd, then sleeps R1802_SLEEP_MS (default 12000) ignoring --timeout, and
// only then completes like create-files.mjs. A dispatch that enforces its
// bound kills it before result.json exists.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const brief = flagValue('--brief');
const cd = flagValue('--cd');
const outDir = flagValue('--out-dir');

const rels = String(process.env.R1802_CREATE_FILES || '')
  .split(',')
  .map((rel) => rel.trim())
  .filter(Boolean);
const sleepMs = Number(process.env.R1802_SLEEP_MS || 12000);

fs.mkdirSync(outDir, { recursive: true });
for (const rel of rels) {
  const abs = path.join(cd, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `written by fake relay before sleeping: ${rel}\n`);
}

await new Promise((resolve) => setTimeout(resolve, sleepMs));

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
      finalMessage: 'fake relay slow-create completed the brief',
      touchedFiles: rels,
      stderrTail: null,
    },
    null,
    2,
  )}\n`,
);
