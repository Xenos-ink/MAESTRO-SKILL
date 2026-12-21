#!/usr/bin/env node
// Fake relay for r1802-p03-delegation (findings F-003 and F-004). It records
// the selected environment variables the dispatch handed it (keys normalized
// to upper case so Windows case differences do not matter) into
// <out-dir>/env-probe.json, then completes like ok.mjs.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const brief = flagValue('--brief');
const outDir = flagValue('--out-dir');

const WANTED = new Set([
  'MAESTRO_OWNER_TERMINAL',
  'MAESTRO_HOOK_DISABLE',
  'MAESTRO_ALLOW_MAIN_WRITE',
  'MAESTRO_EXECUTOR_TOKEN',
  'NODEFAULTCURRENTDIRECTORYINEXEPATH',
  'PATH',
]);

const env = {};
for (const [key, value] of Object.entries(process.env)) {
  const upper = key.toUpperCase();
  if (WANTED.has(upper)) env[upper] = value;
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'env-probe.json'),
  `${JSON.stringify({ schema: 'r1802.env-probe.v1', env }, null, 2)}\n`,
);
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
      finalMessage: 'fake relay env-probe completed the brief',
      touchedFiles: [],
      stderrTail: null,
    },
    null,
    2,
  )}\n`,
);
