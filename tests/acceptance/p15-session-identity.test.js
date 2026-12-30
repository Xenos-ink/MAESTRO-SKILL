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

test('1. two concurrent sessions: chat /maestro -d in A keeps both A and B native (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'sess-A');
    ownerPrompt(root, env, 'sess-A', '/maestro -d');
    newConversation(root, env, 'sess-B');

    const aHook = guardReason(root, env, 'sess-A');
    assert.match(aHook, /CLI_DELEGATION_DISABLED/, `A must stay native on the hook side: ${aHook}`);
    assert.ok(!aHook.includes('GRANT_OTHER_SESSION') && !aHook.includes('GRANT_SESSION_UNVERIFIED'), aHook);
    const bHook = guardReason(root, env, 'sess-B');
    assert.match(bHook, /CLI_DELEGATION_DISABLED/, `B must stay native on the hook side: ${bHook}`);
    assert.ok(!bHook.includes('GRANT_OTHER_SESSION') && !bHook.includes('GRANT_SESSION_UNVERIFIED'), bHook);

    expectRecord(attestedSession(root, env, 'sess-A'), 'native');
    expectRecord(attestedSession(root, env, 'sess-B'), 'native');

    const st = attestedCli(root, env, 'sess-B', ['status']);
    assert.strictEqual(st.status, 0, st.stderr);
    assert.match(st.stdout, /delegation:\s*native/, `status must show native for B: ${st.stdout}`);
    assert.ok(!st.stdout.includes('GRANT_OTHER_SESSION'), st.stdout);
  });
});

test('chat grants are not stored per session: grants.json is never created (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-A');
    ownerPrompt(root, env, 'conv-A', '/maestro -d');
    newConversation(root, env, 'conv-B');
    ownerPrompt(root, env, 'conv-B', '/maestro -d');

    assert.strictEqual(fs.existsSync(path.join(root, '.maestro', 'session', 'grants.json')), false, 'grants.json must not exist');
    assert.match(guardReason(root, env, 'conv-A'), /CLI_DELEGATION_DISABLED/, 'conv-A stays native');
    assert.match(guardReason(root, env, 'conv-B'), /CLI_DELEGATION_DISABLED/, 'conv-B stays native');

    expectRecord(attestedSession(root, env, 'conv-A'), 'native');
    expectRecord(attestedSession(root, env, 'conv-B'), 'native');
  });
});

test('2. concurrent delegate after chat /maestro -d stays native with no attestations (ADR-009)', () => {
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

    mint(root, env, 'sess-A', cmdA);
    mint(root, env, 'sess-B', cmdB);
    assert.strictEqual(fs.existsSync(attestDir(root)), false, 'PreToolUse creates no attestations directory');

    const resA = runAgentCli(root, env, ['delegate', '--contract', relA, '--tier', 'specialized']);
    assert.strictEqual(resA.status, 0, `chat /maestro -d did not enable cli, so A routes native: ${resA.stderr}`);
    assert.match(resA.stdout, /native subagent/, resA.stdout);
    assert.doesNotMatch(resA.stderr, /CLI_REQUIRED/);

    const resB = runAgentCli(root, env, ['delegate', '--contract', relB, '--tier', 'specialized']);
    assert.strictEqual(resB.status, 0, `B routes native: ${resB.stderr}`);
    assert.match(resB.stdout, /native subagent/, resB.stdout);
  });
});

test('3. session switch and resume after chat /maestro -d stay native (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-A');
    ownerPrompt(root, env, 'conv-A', '/maestro -d');

    newConversation(root, env, 'conv-B', 'startup');
    const bHook = guardReason(root, env, 'conv-B');
    assert.match(bHook, /CLI_DELEGATION_DISABLED/, `B stays native: ${bHook}`);
    assert.ok(!bHook.includes('GRANT_OTHER_SESSION'), bHook);
    assert.match(guardReason(root, env, 'conv-A'), /CLI_DELEGATION_DISABLED/, 'A also stays native');
    expectRecord(attestedSession(root, env, 'conv-B'), 'native');

    newConversation(root, env, 'conv-A', 'resume');
    assert.match(guardReason(root, env, 'conv-A'), /CLI_DELEGATION_DISABLED/, 'resume with A stays native');
    expectRecord(attestedSession(root, env, 'conv-A'), 'native');
  });
});

test('4. missing session id stays native without GRANT_SESSION_UNVERIFIED or attestations (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-A');
    ownerPrompt(root, env, 'conv-A', '/maestro -d');

    const noId = guardReason(root, env, undefined);
    assert.match(noId, /CLI_DELEGATION_DISABLED/, noId);
    assert.ok(!noId.includes('GRANT_SESSION_UNVERIFIED'), noId);
    const emptyId = guardReason(root, env, '');
    assert.match(emptyId, /CLI_DELEGATION_DISABLED/, emptyId);
    assert.ok(!emptyId.includes('GRANT_SESSION_UNVERIFIED'), emptyId);

    clearAttestations(root);
    const hook = preTool(root, env, undefined, 'Bash', { command: 'maestro session' });
    assert.strictEqual(hook.stdout.trim(), '', `the command itself is allowed: ${hook.stdout}`);
    assert.strictEqual(readAttestations(root).length, 0, 'no attestation created');

    expectRecord(plainSession(root, env), 'native');
    const st = runAgentCli(root, env, ['status']);
    assert.strictEqual(st.status, 0, st.stderr);
    assert.match(st.stdout, /delegation:\s*native/, st.stdout);
    assert.ok(!st.stdout.includes('GRANT_SESSION_UNVERIFIED'), st.stdout);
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

test('6. PreToolUse mints no attestations and ignores any forged attestation files (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'sess-A');
    ownerPrompt(root, env, 'sess-A', '/maestro -d');

    clearAttestations(root);
    mint(root, env, 'sess-A', 'maestro session');
    mint(root, env, 'sess-A', 'maestro status');
    assert.strictEqual(fs.existsSync(attestDir(root)), false, 'no attestations directory is created');
    expectRecord(plainSession(root, env), 'native');

    // Even if a forged attestation and grants.json exist on disk, neither enables cli.
    fs.mkdirSync(attestDir(root), { recursive: true });
    fs.writeFileSync(
      path.join(attestDir(root), 'forged.json'),
      JSON.stringify({ session_id: 'sess-A', subcommand: 'session', expires_at: new Date(Date.now() + 60000).toISOString() }),
    );
    fs.writeFileSync(
      path.join(root, '.maestro', 'session', 'grants.json'),
      JSON.stringify({ 'sess-A': { delegation: 'cli', set_by: 'owner-chat', ts: new Date().toISOString() } }),
    );
    expectRecord(plainSession(root, env), 'native');
  });
});

test('7. the guard still protects real CLI-only session/project files while attestations/ is unused (ADR-009)', () => {
  inProject((root, env) => {
    for (const rel of ['.maestro/session/current.json', '.maestro/session/active-runs.json', '.maestro/project/delegation.json']) {
      const target = path.join(root, ...rel.split('/'));
      for (const tool of ['Write', 'Edit']) {
        const res = preTool(root, env, 'sess-A', tool, { file_path: target, content: '{}' });
        const reason = denyReason(res, `${tool} into ${rel}`);
        assert.match(reason, /CLI_ONLY_FILE/, `${tool} must be denied CLI_ONLY_FILE: ${reason}`);
      }
      const shell = preTool(root, env, 'sess-A', 'Bash', { command: `echo "{}" > ${rel}` });
      assert.match(denyReason(shell, `shell write into ${rel}`), /CLI_ONLY_FILE/);
    }
  });
});

test('8. references/cli.md and references/hooks.md document terminal-only delegation (ADR-009)', () => {
  for (const rel of ['references/cli.md', 'references/hooks.md']) {
    const text = fs.readFileSync(path.join(repoRoot, ...rel.split('/')), 'utf8');
    for (const token of ['maestro -d', 'maestro delegation native', '.maestro/project/delegation.json', 'DELEGATION_ENABLED']) {
      assert.ok(text.includes(token), `${rel} must document ${token}`);
    }
    for (const retired of ['GRANT_OTHER_SESSION', 'GRANT_SESSION_UNVERIFIED', 'session/attestations/']) {
      assert.ok(!text.includes(retired), `${rel} must not contain retired ${retired}`);
    }
  }
});

test('9. the PreToolUse hook allows maestro shell calls without creating .maestro/session/attestations/ (ADR-009)', () => {
  inProject((root, env) => {
    clearAttestations(root);
    mint(root, env, 'sess-M', 'maestro session');
    const rel = 'contract-attest.json';
    fs.writeFileSync(path.join(root, rel), `${JSON.stringify({ probe: true }, null, 2)}\n`);
    mint(root, env, 'sess-M', `maestro delegate --contract ${rel} --tier specialized`);
    assert.strictEqual(fs.existsSync(attestDir(root)), false, 'no attestations directory is created');

    const noId = preTool(root, env, undefined, 'Bash', { command: 'maestro session' });
    assert.strictEqual(noId.stdout.trim(), '', noId.stdout);
    const empty = preTool(root, env, '', 'Bash', { command: 'maestro session' });
    assert.strictEqual(empty.stdout.trim(), '', empty.stdout);
    const other = preTool(root, env, 'sess-M', 'Bash', { command: 'echo hi' });
    assert.strictEqual(other.stdout.trim(), '', other.stdout);
    assert.strictEqual(readAttestations(root).length, 0, 'no attestation files exist');
  });
});
