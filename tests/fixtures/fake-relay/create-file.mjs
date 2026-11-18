#!/usr/bin/env node
// Fake relay for the live-regression tests (tests/live-regressions.test.js).
// It honours exactly the vendored relay CLI
// (delegates/skills/kimi-delegate/references/dispatch-and-poll.md):
//
//   node relay.mjs --brief <f> --cd <dir> --out-dir <d> [--timeout <t>] [--read-only]
//
// Behaviour: creates a NEW untracked file src/new.js inside --cd (the
// executor's in-scope write; its content carries the marker
// "live-regression-d1"), then completes like the real relays do — including
// reporting touchedFiles the way a real relay does (delegates/
// UPSTREAM-README.md: "touchedFiles is a review aid based on git status"):
// the raw `git status --porcelain` lines of --cd, so pre-existing untracked
// files of the project and its untracked .maestro/ parts are reported too.
// Writes the usual artifacts into --out-dir: result.json (schema
// delegate-relay.result.v1, status "completed"), stderr.txt, events.jsonl.
// Exits 0.

import { execFileSync } from 'node:child_process';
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

// The executor's write: one new file inside the brief's scope.
fs.mkdirSync(path.join(cd, 'src'), { recursive: true });
const created = path.join(cd, 'src', 'new.js');
fs.writeFileSync(
  created,
  "const createdByRelay = 'live-regression-d1';\nmodule.exports = { createdByRelay };\n",
);

// touchedFiles exactly as the real relays compute it: post-run git status.
let touchedFiles;
try {
  touchedFiles = execFileSync('git', ['status', '--porcelain'], {
    cwd: cd,
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean);
} catch {
  touchedFiles = [];
}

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
      finalMessage: 'fake relay create-file.mjs completed the brief (created src/new.js)',
      touchedFiles,
      stderrTail: null,
    },
    null,
    2,
  )}\n`,
);
