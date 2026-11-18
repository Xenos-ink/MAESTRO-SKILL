#!/usr/bin/env node
// Fake relay for the executor-identity tests (tests/executor-identity.test.js).
// Honours exactly the vendored relay CLI:
//
//   node relay.mjs --brief <f> --cd <dir> --out-dir <d> [--timeout <t>] [--read-only]
//
// Behaviour: BEFORE reporting any status it echoes what the dispatch handed
// it into <out-dir>/executor-env.json:
//
//   { "schema": "fake-relay.executor-env.v1",
//     "token": <string> process.env.MAESTRO_EXECUTOR_TOKEN, or null when unset,
//     "active_runs_raw": <string|null> the raw text of
//        <cd>/.maestro/session/active-runs.json as seen at run time
//        (null when the file did not exist yet) }
//
// It then completes like ok.mjs (status "completed", touches no file) —
// unless MAESTRO_FAKE_RELAY_FAIL=1 is set in its environment, in which case
// it reports status "failed" with a stderrTail and exits 1 (the failed.mjs
// behaviour), so ONE fixture serves both the passing and the failing run.
// The relay never runs a real agent CLI and never touches anything under
// --cd; the dispatch's test owns the environment that reaches this process.

import fs from 'node:fs';
import path from 'node:path';

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const cd = flagValue('--cd') || process.cwd();
const outDir = flagValue('--out-dir');

function readRaw(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

const TAIL = [
  'fake-relay: the implementer failed while running the brief',
  'fake-relay: simulated executor-run failure line 7',
];

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'executor-env.json'),
  `${JSON.stringify(
    {
      schema: 'fake-relay.executor-env.v1',
      token: typeof process.env.MAESTRO_EXECUTOR_TOKEN === 'string' ? process.env.MAESTRO_EXECUTOR_TOKEN : null,
      active_runs_raw: readRaw(path.join(cd, '.maestro', 'session', 'active-runs.json')),
    },
    null,
    2,
  )}\n`,
);

if (process.env.MAESTRO_FAKE_RELAY_FAIL === '1') {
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
      finalMessage: 'fake relay env-echo completed the brief',
      touchedFiles: [],
      stderrTail: null,
    },
    null,
    2,
  )}\n`,
);
