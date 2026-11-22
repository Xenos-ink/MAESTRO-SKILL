'use strict';

// Regression tests — piped output must not crash the CLI (written test-first,
// before the fix; the bug is present in real use).
//
// Bug under test: when `maestro` output is piped into a command that closes
// the pipe early (`maestro | head -1`, PowerShell
// `maestro | Select-Object -First 1`), Node writes to a broken pipe, the
// 'error' event on process.stdout is unhandled, and the CLI dies with an
// unhandled-exception dump on stderr, e.g.
//     node:events:505
//         throw er; // Unhandled 'error' event
//     Error: EPIPE: broken pipe, write
//         at Socket._write (node:internal/net:75:18)
//         ...
//         at run (lib/cli/main.js) / at printStatus (lib/commands/default.js)
// with exit code 1.
//
// CLI contract the fix must meet (observable behaviour only — how the EPIPE is
// absorbed, e.g. an 'error' handler on process.stdout/process.stderr that
// swallows EPIPE and exits quietly, is up to the implementation):
//   Commands:  bare `maestro` (status; run in an initialized project with the
//              one-time wizard completed), `maestro --help`, `maestro doctor`,
//              `maestro status` — and by extension every path that writes to
//              process.stdout.
//   Broken pipe (the reader of the CLI's stdout pipe closes before the CLI's
//   output is fully written): a closed reader is not an error for the CLI.
//   The run must exit with code 0, and its stderr must NOT contain any of the
//   markers of an unhandled-exception dump: `EPIPE`, `Unhandled`,
//   `node:events`. Nothing is asserted about stdout content — with the reader
//   gone the output is lost by definition.
//   Fully read pipe (normal run): unchanged — exit 0 and the same output
//   (`Usage:` for --help; a `root:` status line for bare `maestro`, `doctor`
//   and `status`).
//   Exit codes and code words: 0 ok · 1 runtime failure · 2 usage · 3 gate
//   refusal with the gate code word on stderr. No new command, argument, file
//   format or code word is introduced by this contract; the fix changes only
//   how the process ends when its stdout pipe breaks.
//
// Reproduction without a shell: spawn `node bin/maestro.js <args>` with stdio
// ['ignore','pipe','pipe'], then destroy the parent's end of the stdout pipe
// immediately after spawn — before the child has booted Node and written
// anything — and wait for 'close'. Every command under test prints all of its
// output in a single process.stdout.write, so closing the reader after a
// first chunk could never force a second write to fail; closing it before the
// first write is the reliable form of the early close, and it is exactly what
// `head -1` does when it exits before or while maestro is writing.
//
// Environment: a fresh temp git project (mkProject) and a temp MAESTRO_HOME
// (withHome — which strips the agent-session markers exactly as runCli does),
// plus MAESTRO_DISCOVERED_FIXTURE pinned to tests/fixtures/discovered-basic.json
// so wizard completion never probes real agent CLIs. Setup uses only
// `maestro init` and `maestro config wizard --answer default-cli=none` via
// runCli(). Never the real home directory, never a real agent CLI, no network,
// no shell.

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { mkProject, withHome, runCli } = require('./helpers.js');

const BIN = path.join(__dirname, '..', 'bin', 'maestro.js');
const DISCOVERED_FIXTURE = path.join(__dirname, 'fixtures', 'discovered-basic.json');

// If a future regression makes the CLI hang instead of exiting on a broken
// pipe, fail the test rather than hanging the whole suite.
const CLOSE_TIMEOUT_MS = 60000;

// Fresh temp project + temp MAESTRO_HOME with `maestro init` run and the
// one-time wizard completed headlessly (`default-cli=none`). Returns
// { cwd, env } for spawning the CLI in that project.
function initializedProject() {
  const cwd = mkProject();
  return withHome((home, env) => {
    const childEnv = { ...env, MAESTRO_DISCOVERED_FIXTURE: DISCOVERED_FIXTURE };
    const init = runCli(['init'], { cwd, env: childEnv });
    assert.strictEqual(init.status, 0, `setup: maestro init exits 0 (stderr: ${init.stderr})`);
    const wizardRun = runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd, env: childEnv });
    assert.strictEqual(wizardRun.status, 0, `setup: wizard completion exits 0 (stderr: ${wizardRun.stderr})`);
    return { cwd, env: childEnv };
  });
}

// Spawn `node bin/maestro.js args` with its stdout piped, then close the
// reader immediately (before the child can write) and collect what the CLI
// puts on stderr until it exits. Resolves
// { code, signal, stderr, spawnError, timedOut }.
function runWithClosedReader(args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let spawnError = null;
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, signal: null, stderr, spawnError, timedOut: true });
    }, CLOSE_TIMEOUT_MS);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      spawnError = err;
    });
    child.stdout.destroy();
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stderr, spawnError, timedOut: false });
    });
  });
}

function head(text) {
  return text.split('\n').slice(0, 8).join('\n');
}

// The fix contract for a broken pipe: exit 0 and a clean stderr.
function assertSurvivesClosedReader(res, label) {
  assert.strictEqual(res.spawnError, null, `${label}: spawn failed: ${res.spawnError && res.spawnError.message}`);
  assert.ok(!res.timedOut, `${label}: the CLI must exit on a broken pipe within ${CLOSE_TIMEOUT_MS}ms`);
  assert.strictEqual(
    res.code,
    0,
    `${label}: a closed reader is not an error — expected exit 0, got ${res.code}${res.signal ? ` (signal ${res.signal})` : ''}; stderr:\n${head(res.stderr)}`,
  );
  for (const marker of ['EPIPE', 'Unhandled', 'node:events']) {
    assert.ok(
      !res.stderr.includes(marker),
      `${label}: stderr must not contain "${marker}" (unhandled-exception trace); stderr:\n${head(res.stderr)}`,
    );
  }
}

test('bare maestro piped to a reader that closes early exits 0 without an EPIPE crash', async () => {
  const { cwd, env } = initializedProject();
  const res = await runWithClosedReader([], { cwd, env });
  assertSurvivesClosedReader(res, 'bare maestro');
});

test('maestro --help piped to a reader that closes early exits 0 without an EPIPE crash', async () => {
  const { cwd, env } = initializedProject();
  const res = await runWithClosedReader(['--help'], { cwd, env });
  assertSurvivesClosedReader(res, 'maestro --help');
});

test('maestro doctor piped to a reader that closes early exits 0 without an EPIPE crash', async () => {
  const { cwd, env } = initializedProject();
  const res = await runWithClosedReader(['doctor'], { cwd, env });
  assertSurvivesClosedReader(res, 'maestro doctor');
});

test('maestro status piped to a reader that closes early exits 0 without an EPIPE crash', async () => {
  const { cwd, env } = initializedProject();
  const res = await runWithClosedReader(['status'], { cwd, env });
  assertSurvivesClosedReader(res, 'maestro status');
});

// The fix must not change runs whose stdout is fully read: same commands,
// exit 0, same output markers, stderr free of EPIPE.
test('with stdout fully read the same commands keep exit 0 and their full output', () => {
  const cases = [
    { args: [], marker: 'root:' },
    { args: ['--help'], marker: 'Usage:' },
    { args: ['doctor'], marker: 'root:' },
    { args: ['status'], marker: 'root:' },
  ];
  for (const { args, marker } of cases) {
    const { cwd, env } = initializedProject();
    const res = runCli(args, { cwd, env });
    const label = `maestro ${args.join(' ')}`;
    assert.strictEqual(res.status, 0, `${label} with stdout fully read exits 0 (stderr: ${res.stderr})`);
    assert.ok(res.stdout.length > 0, `${label} still prints its output`);
    assert.ok(res.stdout.includes(marker), `${label} still prints "${marker}":\n${head(res.stdout)}`);
    assert.ok(!res.stderr.includes('EPIPE'), `${label} stderr stays free of EPIPE: ${res.stderr}`);
  }
});
