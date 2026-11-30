#!/usr/bin/env node
// Fake relay: the first call fails its engine preflight like the kimi relay
// after an idle machine ("kimi --version preflight timed out after 10000ms;
// Kimi was not dispatched", status timeout, exit 124, nothing written); every
// later call completes and writes src/after-retry.js. The call count lives in
// the file named by FAKE_RELAY_COUNTER (outside the project). Used by
// tests/field-fixes.test.js.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const cd = flagValue('--cd');
const outDir = flagValue('--out-dir');
const counter = process.env.FAKE_RELAY_COUNTER;
const calls = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
fs.writeFileSync(counter, String(calls));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stderr.txt'), '');

const result = (fields) =>
  fs.writeFileSync(
    path.join(outDir, 'result.json'),
    `${JSON.stringify({ schema: 'delegate-relay.result.v1', tool: 'fake', signal: null, stderrTail: [], ...fields }, null, 2)}\n`,
  );

if (calls === 1) {
  result({
    status: 'timeout',
    exitCode: 124,
    touchedFiles: [],
    error: 'kimi --version preflight timed out after 10000ms; Kimi was not dispatched',
  });
  process.exit(124);
}
fs.mkdirSync(path.join(cd, 'src'), { recursive: true });
const file = path.join(cd, 'src', 'after-retry.js');
fs.writeFileSync(file, "module.exports = 'written on the retry';\n");
result({ status: 'completed', exitCode: 0, touchedFiles: [file], finalMessage: 'done' });
