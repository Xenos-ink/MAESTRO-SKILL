'use strict';

// PHASE-01 p01t1 — the shared acceptance harness for the p15 work phases
// (tests/acceptance/p15-p02..p06-*.test.js). Node built-ins only, and
// independent of tests/helpers.js.
//
//   makeTempRoot(label)                 a fresh temporary directory, removed
//                                       when the test process exits
//   runCli(args, { root, env, input })  run `node bin/maestro.js ...args` in a
//                                       temporary project root (a fresh one
//                                       when `root` is omitted); returns
//                                       { root, status, stdout, stderr }
//   hookPayload(overrides)              a host hook payload that carries
//                                       agent_id "main" (cwd, tool_name,
//                                       tool_input, agent_id, session_id);
//                                       `root` sets cwd, any other key
//                                       overrides the default
//   readJsonlTolerant(file)             { records, torn } — a line that is not
//                                       valid JSON is reported in `torn`
//                                       ({ line, text }), never thrown
//
// Hermetic by default: every CLI child gets a fresh temporary MAESTRO_HOME and
// an environment without the in-session markers of lib/core/owner.js and
// without MAESTRO_OWNER_TERMINAL, so a test that needs an owner-terminal
// refusal sets the marker itself through `env`.
//
// The self-tests at the bottom also run in the process of any test file that
// requires this module, so they must stay green on their own.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');

const repoRoot = path.resolve(__dirname, '..', '..');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');

// The in-session markers of lib/core/owner.js (SESSION_MARKERS there), plus
// the owner's escape: an ambient value of either would decide an
// owner-terminal refusal instead of the test.
const STRIPPED_ENV = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
  'MAESTRO_OWNER_TERMINAL',
];

const tempDirs = [];

process.on('exit', () => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A locked temp dir must not crash the test process at exit.
    }
  }
});

function makeTempRoot(label = 'root') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-p15-${label}-`));
  tempDirs.push(dir);
  return dir;
}

// process.env minus STRIPPED_ENV (case-insensitive: Windows env names are).
function baseEnv() {
  const out = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!STRIPPED_ENV.includes(key.toUpperCase())) out[key] = value;
  }
  return out;
}

function runCli(args, { root, env, input } = {}) {
  const cwd = root || makeTempRoot();
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...baseEnv(), MAESTRO_HOME: makeTempRoot('home'), ...env },
    input,
    encoding: 'utf8',
  });
  if (result.error) {
    return { root: cwd, status: 1, stdout: '', stderr: `runCli: spawn failed: ${result.error.message}` };
  }
  return { root: cwd, status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function hookPayload(overrides = {}) {
  const { root, ...rest } = overrides;
  return {
    cwd: root || makeTempRoot('hook'),
    tool_name: 'Read',
    tool_input: {},
    agent_id: 'main',
    session_id: 'p15-session',
    ...rest,
  };
}

function readJsonlTolerant(file) {
  const records = [];
  const torn = [];
  if (!fs.existsSync(file)) return { records, torn };
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i].trim();
    if (text === '') continue;
    try {
      records.push(JSON.parse(text));
    } catch {
      torn.push({ line: i + 1, text: lines[i] });
    }
  }
  return { records, torn };
}

module.exports = { makeTempRoot, runCli, hookPayload, readJsonlTolerant };

/* ==========================================================================
   SELF-TESTS — the harness itself
   ========================================================================== */

test('the CLI helper runs the real CLI in a temporary project root and returns its exit status and output', () => {
  const root = makeTempRoot();
  const cwdBefore = process.cwd();

  assert.ok(path.isAbsolute(root), 'the root path is absolute');
  assert.ok(root.startsWith(os.tmpdir()), 'the root lives under the OS temp dir');
  assert.deepStrictEqual(fs.readdirSync(root), [], 'the root starts empty');

  const res = runCli(['--version'], { root });

  assert.strictEqual(res.root, root, 'the result names the root the command ran in');
  assert.strictEqual(res.status, 0, `maestro --version exits 0 (stderr: ${res.stderr})`);
  assert.match(res.stdout, /^maestro \d+\.\d+\.\d+/, `stdout carries the version banner (got ${JSON.stringify(res.stdout)})`);
  assert.strictEqual(process.cwd(), cwdBefore, 'the parent process cwd is untouched');
});

test('the CLI helper runs the command in the given root: maestro init writes .maestro there', () => {
  const root = makeTempRoot();

  const res = runCli(['init'], { root });

  assert.strictEqual(res.status, 0, `maestro init exits 0 (stderr: ${res.stderr})`);
  assert.ok(
    fs.existsSync(path.join(root, '.maestro', 'project', 'state.json')),
    'the initialized project state is inside the temporary root',
  );
});

test('the hook payload helper builds a payload that carries agent_id "main" and the five documented fields', () => {
  const root = makeTempRoot();

  const payload = hookPayload({ root });

  assert.deepStrictEqual(
    Object.keys(payload).sort(),
    ['agent_id', 'cwd', 'session_id', 'tool_input', 'tool_name'],
    'the payload carries cwd, tool_name, tool_input, agent_id and session_id',
  );
  assert.strictEqual(payload.agent_id, 'main', 'the payload is classified as the main agent');
  assert.strictEqual(payload.cwd, root, 'cwd is the given root');
  assert.strictEqual(typeof payload.tool_name, 'string');
  assert.strictEqual(typeof payload.tool_input, 'object');
  assert.strictEqual(typeof payload.session_id, 'string');

  const overridden = hookPayload({ root, tool_name: 'Write', tool_input: { file_path: 'src/a.js' }, agent_id: 'sub-1' });
  assert.strictEqual(overridden.tool_name, 'Write', 'an override wins over the default');
  assert.deepStrictEqual(overridden.tool_input, { file_path: 'src/a.js' });
  assert.strictEqual(overridden.agent_id, 'sub-1', 'agent_id can be overridden');

  const defaulted = hookPayload();
  assert.ok(defaulted.cwd.startsWith(os.tmpdir()), 'without a root the payload cwd is a temporary dir, never the repository');
  assert.strictEqual(defaulted.agent_id, 'main');
});

test('the JSONL reader returns the parsed records and reports a torn line instead of throwing', () => {
  const root = makeTempRoot();
  const file = path.join(root, 'audit.jsonl');
  const first = { ts: '2026-12-25T10:00:00.000Z', tool: 'Write', ok: true };
  fs.writeFileSync(file, `${JSON.stringify(first)}\n{"ts":"2026-12-25T10:00:0\n`);

  const read = readJsonlTolerant(file);

  assert.deepStrictEqual(read.records, [first], 'the valid line is parsed');
  assert.strictEqual(read.torn.length, 1, 'the torn line is reported, not thrown');
  assert.strictEqual(read.torn[0].line, 2, 'the torn entry names its line number');
  assert.match(read.torn[0].text, /^\{"ts":"2026-12-25T10:00:0$/, 'the torn entry keeps the raw text');

  const missing = readJsonlTolerant(path.join(root, 'absent.jsonl'));
  assert.deepStrictEqual(missing, { records: [], torn: [] }, 'a missing file reads as empty');
});
