'use strict';

// PHASE-01 t2 — acceptance tests for PHASE-03 (session identity for
// conversation delegation grants; decisions D-002 and D-003). Written
// test-first: each test fails on the current code and passes once PHASE-03
// lands.
//
// Rules pinned (black-box through the hook entry and the CLI):
//   (a) persistent owner-terminal delegation (.maestro/project/delegation.json
//       + its chained DELEGATION_ENABLED) applies to every session, including
//       other and unproven ones;
//   (b) a conversation grant (owner-chat, DELEGATION_GRANTED) applies only
//       when the caller's session is proven equal to the grant's session_id;
//   (c) a proven other session is native with reason GRANT_OTHER_SESSION;
//   (d) a missing or unproven session is native with reason
//       GRANT_SESSION_UNVERIFIED, on the hook path (no payload session_id) and
//       on the CLI path (no valid attestation);
//   (e) grants are stored per session so concurrent grants coexist.
//
// Attestation (D-003): the PreToolUse hook mints one JSON attestation under
// .maestro/session/attestations/ for a maestro shell command with a non-empty
// payload session_id: session_id, subcommand, binding (sha256 of the contract
// file for delegate, a hash of the argument list otherwise), cwd and
// expires_at (TTL <= 30s). The CLI (delegate, session, status) claims one
// matching attestation atomically, single-use; expired, claimed, wrong-command,
// wrong-binding and ambiguous attestations are ignored. Agents cannot write
// under .maestro/session/attestations/ (guard CLI_ONLY_FILE).
//
// Channels: hooks go through hooks/core/maestro-hook.js (host claude-code)
// with a temp project and a temp MAESTRO_HOME (tests/helpers.js); the CLI is
// spawned with runCli in the agent env (owner env + CLAUDECODE=1). No host
// env-var name for session identity is assumed anywhere: identity comes only
// from hook payload session_id and attestations.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });

const attestDir = (root) => path.join(root, '.maestro', 'session', 'attestations');

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);
    return fn(root, env);
  });
}

function runHook(event, root, env, payload) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', event], {
    cwd: root,
    env: agentEnv(env),
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `${event} hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

const newConversation = (root, env, sessionId, source = 'startup') =>
  runHook('session_start', root, env, { hook_event_name: 'SessionStart', session_id: sessionId, source });

const ownerPrompt = (root, env, sessionId, prompt) =>
  runHook('user_prompt_submit', root, env, { hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt });

// A PreToolUse payload through the real hook entry. session === undefined
// omits session_id entirely (a payload without one); '' sends an empty one.
function preTool(root, env, session, toolName, toolInput) {
  const payload = { hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput };
  if (session !== undefined) payload.session_id = session;
  return runHook('pre_tool_use', root, env, payload);
}

// The deny reason of a claude-code PreToolUse hook response.
function denyReason(res, label) {
  assert.notStrictEqual(res.stdout.trim(), '', `${label}: the hook must deny with a JSON reason`);
  const out = JSON.parse(res.stdout);
  assert.strictEqual(out.decision, 'block', `${label}: expected a deny, got ${res.stdout}`);
  return out.reason;
}

// The engine-launch deny reason for a payload carrying session (or none):
// CLI_DIRECT_LAUNCH under cli, CLI_DELEGATION_DISABLED under native.
function guardReason(root, env, session) {
  const res = preTool(root, env, session, 'Bash', { command: 'codex exec "task"' });
  return denyReason(res, `engine launch (session ${session === undefined ? '(none)' : JSON.stringify(session)})`);
}

// A PreToolUse hook call for a shell command that the guard must allow; it
// mints one attestation for the payload session_id.
function mint(root, env, session, command) {
  const res = preTool(root, env, session, 'Bash', { command });
  assert.strictEqual(res.stdout.trim(), '', `PreToolUse must allow "${command}"; got ${res.stdout}`);
  return res;
}

function readAttestations(root) {
  const dir = attestDir(root);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) out.push({ file, data });
  }
  return out;
}

function clearAttestations(root) {
  fs.rmSync(attestDir(root), { recursive: true, force: true });
}

// expires_at as epoch milliseconds (ISO string, epoch seconds or epoch ms).
function expiryMs(data) {
  const value = data.expires_at;
  if (typeof value === 'number') return value > 1e11 ? value : value * 1000;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

function expire({ file, data }) {
  const past = Date.now() - 60000;
  if (typeof data.expires_at === 'number') {
    data.expires_at = data.expires_at > 1e11 ? past : Math.floor(past / 1000);
  } else {
    data.expires_at = new Date(past).toISOString();
  }
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function comparablePath(p) {
  let resolved = path.resolve(String(p));
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // A non-existent path is compared as resolved.
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function runAgentCli(root, env, args) {
  return runCli(args, { cwd: root, env: agentEnv(env) });
}

// Mint for `maestro <args>` as the session's shell call, then run the CLI.
function attestedCli(root, env, session, args) {
  mint(root, env, session, ['maestro', ...args].join(' '));
  return runAgentCli(root, env, args);
}

function plainSession(root, env) {
  const res = runAgentCli(root, env, ['session']);
  assert.strictEqual(res.status, 0, `maestro session must exit 0: ${res.stderr}`);
  return { res, record: JSON.parse(res.stdout) };
}

function attestedSession(root, env, session) {
  const res = attestedCli(root, env, session, ['session']);
  assert.strictEqual(res.status, 0, `maestro session must exit 0: ${res.stderr}`);
  return { res, record: JSON.parse(res.stdout) };
}

function expectRecord(entry, delegation, reason) {
  assert.strictEqual(
    entry.record.delegation,
    delegation,
    `maestro session must report delegation ${delegation}; stdout: ${entry.res.stdout}`,
  );
  if (reason) {
    assert.ok(entry.res.stdout.includes(reason), `maestro session must name ${reason}; stdout: ${entry.res.stdout}`);
  }
}

// A project walked to executing with phase 01 in_progress (fixtures as in
// tests/acceptance/p05-delegation-mode.test.js and tests/d-routing.test.js).
const GOAL_TEXT = [
  '# GOAL — demo',
  '',
  '## Request',
  'Write the demo util module.',
  '',
  '## Intent',
  '- Literal ask: write src/util.js.',
  '- Underlying need: the phase 01 test passes.',
  '',
  '## End result',
  'src/util.js exists and its test passes.',
  '',
  '## Problem',
  'There is no util module.',
  '',
  '## What exists now',
  'An empty repository.',
  '',
  '## Constraints',
  '- Node >= 18; no new dependencies.',
  '',
  '## Must not be touched',
  '- package.json',
  '',
  '## Success criteria',
  '- SC-01: `node -e "process.exit(0)"` exits 0',
  '',
].join('\n');
const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';
const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the demo.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing.',
  '',
  '## Architecture',
  '- One CLI over lib/ modules.',
  '',
  '## Phases index',
  '- PHASE-01 — Demo phase — SC-01 — depends on none — acceptance/phase-01.test.js',
  '',
  '## Risks',
  '- None known.',
  '',
  '## Verification strategy',
  '- node --test',
  '',
].join('\n');
const ACCEPTANCE_TEST_TEXT = "'use strict';\nrequire('node:assert').ok(true);\n";
const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Demo.',
  '',
  '## Goal criteria',
  '- SC-01',
  '',
  '## Scope',
  '- src/util.js',
  '- src/other.js',
  '- tests/util.test.js',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/util.js',
  '- src/other.js',
  '- tests/util.test.js',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- t1: light tests',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

function put(root, rel, text) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function walkToExecuting(root, env) {
  runOk(root, env, ['init']);
  runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);
  put(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  put(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  put(root, '.maestro/project/QUESTIONS.md', QUESTIONS_TEXT);
  const phaseMd = put(root, '.maestro/notes/PHASE-01.md', PHASE_TEXT);
  put(root, 'acceptance/phase-01.test.js', ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
  runOk(root, env, ['plan', 'submit']);
  for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  runOk(root, env, ['phase', 'start', '01']);
}

function writeContract(root, taskId, scope) {
  const rel = `contract-${taskId}.json`;
  const doc = { ...JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')), task_id: taskId, scope };
  fs.writeFileSync(path.join(root, rel), `${JSON.stringify(doc, null, 2)}\n`);
  return rel;
}

test('1. two concurrent sessions: A granted is cli on hook and CLI, B is native with GRANT_OTHER_SESSION', () => {
  inProject((root, env) => {
    newConversation(root, env, 'sess-A');
    ownerPrompt(root, env, 'sess-A', '/maestro -d');
    newConversation(root, env, 'sess-B');

    const aHook = guardReason(root, env, 'sess-A');
    assert.match(aHook, /CLI_DIRECT_LAUNCH/, `A must be cli on the hook side: ${aHook}`);
    const bHook = guardReason(root, env, 'sess-B');
    assert.match(bHook, /CLI_DELEGATION_DISABLED/, `B must be native on the hook side: ${bHook}`);
    assert.ok(bHook.includes('GRANT_OTHER_SESSION'), `B must name GRANT_OTHER_SESSION: ${bHook}`);

    expectRecord(attestedSession(root, env, 'sess-A'), 'cli');
    expectRecord(attestedSession(root, env, 'sess-B'), 'native', 'GRANT_OTHER_SESSION');

    const st = attestedCli(root, env, 'sess-B', ['status']);
    assert.strictEqual(st.status, 0, st.stderr);
    assert.match(st.stdout, /delegation:\s*native/, `status must show native for B: ${st.stdout}`);
    assert.ok(st.stdout.includes('GRANT_OTHER_SESSION'), `status must name GRANT_OTHER_SESSION: ${st.stdout}`);
  });
});

test('grants are stored per session: a grant for A and a grant for B coexist', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-A');
    ownerPrompt(root, env, 'conv-A', '/maestro -d');
    newConversation(root, env, 'conv-B');
    ownerPrompt(root, env, 'conv-B', '/maestro -d');

    assert.match(guardReason(root, env, 'conv-A'), /CLI_DIRECT_LAUNCH/, 'grant A stays active');
    assert.match(guardReason(root, env, 'conv-B'), /CLI_DIRECT_LAUNCH/, 'grant B is active too');

    expectRecord(attestedSession(root, env, 'conv-A'), 'cli');
    expectRecord(attestedSession(root, env, 'conv-B'), 'cli');
  });
});

test('2. concurrent delegate: each session claims only its own attestation', () => {
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    const relA = writeContract(root, 'ta', ['src/util.js']);
    const relB = writeContract(root, 'tb', ['src/other.js']);
    runOk(root, env, ['task', 'add', '01', 'ta', '--contract', relA]);
    runOk(root, env, ['task', 'add', '01', 'tb', '--contract', relB]);

    newConversation(root, env, 'sess-A');
    ownerPrompt(root, env, 'sess-A', '/maestro -d');
    newConversation(root, env, 'sess-B');

    const cmdA = `maestro delegate --contract ${relA} --tier specialized`;
    const cmdB = `maestro delegate --contract ${relB} --tier specialized`;

    // Wrong binding: A's attestation for contract A must not authorize B's contract.
    mint(root, env, 'sess-A', cmdA);
    const mismatch = runAgentCli(root, env, ['delegate', '--contract', relB, '--tier', 'specialized']);
    assert.strictEqual(mismatch.status, 0, `B's contract with A's attestation must stay native: ${mismatch.stderr}`);
    assert.match(mismatch.stdout, /native subagent/, mismatch.stdout);
    assert.doesNotMatch(mismatch.stderr, /CLI_REQUIRED/);

    // Both attestations exist at once; each delegate claims only its own.
    mint(root, env, 'sess-B', cmdB);
    const resA = runAgentCli(root, env, ['delegate', '--contract', relA, '--tier', 'specialized']);
    assert.strictEqual(resA.status, 3, `A (granted, attested) routes cli and refuses code: ${resA.stdout}${resA.stderr}`);
    assert.match(resA.stderr, /CLI_REQUIRED/);
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'evidence', '01', 'ta', 'brief.md')), 'the refused call writes no brief');

    const resB = runAgentCli(root, env, ['delegate', '--contract', relB, '--tier', 'specialized']);
    assert.strictEqual(resB.status, 0, `B (not granted, attested) routes native: ${resB.stdout}${resB.stderr}`);
    assert.match(resB.stdout, /native subagent/, resB.stdout);
  });
});

test('3. session switch: another session_id does not inherit the grant, resume with A keeps it', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-A');
    ownerPrompt(root, env, 'conv-A', '/maestro -d');

    newConversation(root, env, 'conv-B', 'startup');
    const bHook = guardReason(root, env, 'conv-B');
    assert.match(bHook, /CLI_DELEGATION_DISABLED/, `B must not inherit A's grant: ${bHook}`);
    assert.ok(bHook.includes('GRANT_OTHER_SESSION'), `B must name GRANT_OTHER_SESSION: ${bHook}`);
    assert.match(guardReason(root, env, 'conv-A'), /CLI_DIRECT_LAUNCH/, 'A keeps its grant while B is active');
    expectRecord(attestedSession(root, env, 'conv-B'), 'native', 'GRANT_OTHER_SESSION');

    newConversation(root, env, 'conv-A', 'resume');
    assert.match(guardReason(root, env, 'conv-A'), /CLI_DIRECT_LAUNCH/, 'resume with A keeps the grant');
    expectRecord(attestedSession(root, env, 'conv-A'), 'cli');
  });
});

test('4. missing session id: hook and CLI report GRANT_SESSION_UNVERIFIED and never cli', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-A');
    ownerPrompt(root, env, 'conv-A', '/maestro -d');

    const noId = guardReason(root, env, undefined);
    assert.match(noId, /CLI_DELEGATION_DISABLED/, noId);
    assert.ok(noId.includes('GRANT_SESSION_UNVERIFIED'), `hook without session_id must name GRANT_SESSION_UNVERIFIED: ${noId}`);
    const emptyId = guardReason(root, env, '');
    assert.ok(emptyId.includes('GRANT_SESSION_UNVERIFIED'), `hook with an empty session_id must name GRANT_SESSION_UNVERIFIED: ${emptyId}`);

    // A payload without a session_id mints no attestation.
    clearAttestations(root);
    const hook = preTool(root, env, undefined, 'Bash', { command: 'maestro session' });
    assert.strictEqual(hook.stdout.trim(), '', `the command itself is allowed: ${hook.stdout}`);
    assert.strictEqual(readAttestations(root).length, 0, 'no session_id, no attestation');

    // CLI without a valid attestation.
    expectRecord(plainSession(root, env), 'native', 'GRANT_SESSION_UNVERIFIED');
    const st = runAgentCli(root, env, ['status']);
    assert.strictEqual(st.status, 0, st.stderr);
    assert.match(st.stdout, /delegation:\s*native/, st.stdout);
    assert.ok(st.stdout.includes('GRANT_SESSION_UNVERIFIED'), `status must name GRANT_SESSION_UNVERIFIED: ${st.stdout}`);
  });
});

test('5. persistent owner-terminal delegation stays cli for unproven and other sessions', () => {
  inProject((root, env) => {
    newConversation(root, env, 'sess-A');
    ownerPrompt(root, env, 'sess-A', '/maestro -d');
    runOk(root, env, ['-d']); // the owner's terminal persists the project setting
    assert.ok(fs.existsSync(path.join(root, '.maestro', 'project', 'delegation.json')), 'delegation.json must be written');

    newConversation(root, env, 'sess-B');
    for (const session of ['sess-B', 'sess-A', undefined]) {
      const reason = guardReason(root, env, session);
      assert.match(reason, /CLI_DIRECT_LAUNCH/, `session ${session || '(none)'} must be cli under the owner setting: ${reason}`);
    }

    clearAttestations(root);
    const noAttestation = plainSession(root, env);
    expectRecord(noAttestation, 'cli');
    assert.ok(noAttestation.res.stdout.includes('owner-terminal'), noAttestation.res.stdout);
    expectRecord(attestedSession(root, env, 'sess-B'), 'cli');

    clearAttestations(root);
    const st = runAgentCli(root, env, ['status']);
    assert.strictEqual(st.status, 0, st.stderr);
    assert.match(st.stdout, /delegation:\s*cli/, st.stdout);
  });
});

test('6. attestation expiry, replay, wrong command and ambiguous match are rejected', () => {
  inProject((root, env) => {
    newConversation(root, env, 'sess-A');
    ownerPrompt(root, env, 'sess-A', '/maestro -d');

    // Expiry: an issued attestation rewritten to the past is ignored.
    clearAttestations(root);
    mint(root, env, 'sess-A', 'maestro session');
    const issued = readAttestations(root);
    assert.strictEqual(issued.length, 1, 'the hook writes one attestation');
    expire(issued[0]);
    expectRecord(plainSession(root, env), 'native', 'GRANT_SESSION_UNVERIFIED');

    // Replay: the first claim succeeds; a second call without a new mint fails.
    clearAttestations(root);
    mint(root, env, 'sess-A', 'maestro session');
    expectRecord(plainSession(root, env), 'cli');
    expectRecord(plainSession(root, env), 'native', 'GRANT_SESSION_UNVERIFIED');

    // Wrong command: an attestation for status does not authorize session.
    clearAttestations(root);
    mint(root, env, 'sess-A', 'maestro status');
    expectRecord(plainSession(root, env), 'native', 'GRANT_SESSION_UNVERIFIED');

    // Ambiguous: two unclaimed matching attestations from different sessions.
    clearAttestations(root);
    mint(root, env, 'sess-A', 'maestro session');
    mint(root, env, 'sess-B', 'maestro session');
    assert.strictEqual(readAttestations(root).length, 2, 'two unclaimed attestations exist');
    expectRecord(plainSession(root, env), 'native', 'GRANT_SESSION_UNVERIFIED');
  });
});

test('7. the guard denies agent writes into .maestro/session/attestations/', () => {
  inProject((root, env) => {
    const target = path.join(root, '.maestro', 'session', 'attestations', 'forged.json');
    for (const tool of ['Write', 'Edit']) {
      const res = preTool(root, env, 'sess-A', tool, { file_path: target, content: '{}' });
      const reason = denyReason(res, `${tool} into attestations`);
      assert.match(reason, /CLI_ONLY_FILE/, `${tool} must be denied CLI_ONLY_FILE: ${reason}`);
    }
    const dir = preTool(root, env, 'sess-A', 'Write', { file_path: path.dirname(target), content: 'x' });
    assert.match(denyReason(dir, 'write to the attestations directory'), /CLI_ONLY_FILE/);
    const shell = preTool(root, env, 'sess-A', 'Bash', {
      command: 'echo "{}" > .maestro/session/attestations/forged2.json',
    });
    assert.match(denyReason(shell, 'shell write into attestations'), /CLI_ONLY_FILE/);
  });
});

test('8. references/cli.md and references/hooks.md document both reasons and the attestation', () => {
  for (const rel of ['references/cli.md', 'references/hooks.md']) {
    const text = fs.readFileSync(path.join(repoRoot, ...rel.split('/')), 'utf8');
    for (const code of ['GRANT_OTHER_SESSION', 'GRANT_SESSION_UNVERIFIED']) {
      assert.ok(text.includes(code), `${rel} must mention ${code}`);
    }
    assert.match(text, /attestation/i, `${rel} must document the attestation mechanism`);
  }
});

test('9. the PreToolUse hook mints one command-bound, short-lived JSON attestation for a maestro shell call', () => {
  inProject((root, env) => {
    clearAttestations(root);

    mint(root, env, 'sess-M', 'maestro session');
    const after = Date.now();
    const list = readAttestations(root);
    assert.strictEqual(list.length, 1, 'exactly one attestation per call');
    const a = list[0].data;
    assert.strictEqual(a.session_id, 'sess-M', 'attestation carries the payload session_id');
    assert.strictEqual(a.subcommand, 'session', 'attestation names the subcommand');
    assert.match(String(a.binding), /^[a-f0-9]{64}$/i, 'a non-delegate binding is a hash of the argument list');
    assert.strictEqual(comparablePath(a.cwd), comparablePath(root), 'attestation carries the cwd');
    const exp = expiryMs(a);
    assert.ok(Number.isFinite(exp), `expires_at must parse: ${JSON.stringify(a.expires_at)}`);
    assert.ok(exp > after - 1000, 'attestation must not already be expired');
    assert.ok(exp <= after + 30000, `TTL must be at most 30 seconds (expires_at ${a.expires_at})`);

    // delegate: the binding is the sha256 of the contract file.
    const rel = 'contract-attest.json';
    const file = path.join(root, rel);
    fs.writeFileSync(file, `${JSON.stringify({ probe: true }, null, 2)}\n`);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    mint(root, env, 'sess-M', `maestro delegate --contract ${rel} --tier specialized`);
    const list2 = readAttestations(root);
    assert.strictEqual(list2.length, 2, 'one new attestation per call');
    const delegate = list2.find((entry) => entry.data.subcommand === 'delegate');
    assert.ok(delegate, 'the delegate call minted an attestation');
    assert.strictEqual(delegate.data.session_id, 'sess-M');
    assert.strictEqual(String(delegate.data.binding).toLowerCase(), digest, 'delegate binding is sha256 of the contract file');
    assert.strictEqual(comparablePath(delegate.data.cwd), comparablePath(root));
    const dexp = expiryMs(delegate.data);
    assert.ok(dexp > Date.now() - 1000 && dexp <= Date.now() + 30000, 'delegate attestation TTL is at most 30 seconds');

    // Only a maestro shell call with a non-empty session_id mints.
    clearAttestations(root);
    const noId = preTool(root, env, undefined, 'Bash', { command: 'maestro session' });
    assert.strictEqual(noId.stdout.trim(), '', noId.stdout);
    const empty = preTool(root, env, '', 'Bash', { command: 'maestro session' });
    assert.strictEqual(empty.stdout.trim(), '', empty.stdout);
    const other = preTool(root, env, 'sess-M', 'Bash', { command: 'echo hi' });
    assert.strictEqual(other.stdout.trim(), '', other.stdout);
    assert.strictEqual(readAttestations(root).length, 0, 'no attestation without maestro + session_id');
  });
});
