'use strict';

// Round-2 rework of the merge review (R2-1, R2-2, R2-3).
//
//   R2-1  Kimi Code 2.10.0 puts KIMI_CODE_SESSION_ID and
//         KIMI_CODE_WORKSPACE_ID into every Bash tool child, so the CLI must
//         see a Kimi session: `maestro -d` inside one is refused
//         OWNER_TERMINAL_REQUIRED, and the marker-clearing spellings are
//         caught by the guard.
//   R2-2  The guard refuses the owner-only switches itself on every host
//         whose session markers are not verified (antigravity, codex,
//         zcode); on the verified hosts (claude-code, kimi-code, opencode)
//         a lone static invocation is left to the CLI, which refuses it
//         itself. A redundant `-d` while the owner setting is already on
//         writes nothing and stays allowed.
//   R2-3  A bare `maestro` run never drops a trusted chat grant, so the
//         grant of the conversation survives on a host without a session
//         marker (antigravity).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const guard = require('../hooks/core/guard.js');

const HOOK_ENTRY = path.join(__dirname, '..', 'hooks', 'core', 'maestro-hook.js');

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

// A temp project with `maestro init` run and the wizard complete. The
// wizard config is written directly instead of running `maestro config
// wizard`: the wizard probes every CLI installed on the machine (about 20 s
// per call) and these tests do not exercise it.
function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => {
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ wizard_completed: true, default_cli: null }));
    runOk(root, env, ['init']);
    return fn(root, env);
  });
}

const record = (root) => JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'session', 'current.json'), 'utf8'));

function runHook(event, root, env, payload) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', event], {
    cwd: root,
    env: { ...process.env, ...env },
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `${event} hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

// PHASE-03: mint the PreToolUse attestation for an allowed maestro shell call
// (what the host hook does for the agent's command).
function mint(root, env, sessionId, command) {
  const res = runHook('pre_tool_use', root, env, {
    hook_event_name: 'PreToolUse',
    session_id: sessionId,
    cwd: root,
    tool_name: 'Bash',
    tool_input: { command },
  });
  assert.strictEqual(res.stdout.trim(), '', `PreToolUse must allow "${command}"; got ${res.stdout}`);
  return res;
}

// A PreToolUse shell call as the guard sees it.
const shellCall = (root, command) => ({
  hook_event_name: 'PreToolUse',
  session_id: 'conv-markers',
  cwd: root,
  tool_name: 'Bash',
  tool_input: { command },
});

test('R2-1: the CLI refuses the owner-only -d inside a Kimi Code session', () => {
  inProject((root, env) => {
    for (const marker of ['KIMI_CODE_SESSION_ID', 'KIMI_CODE_WORKSPACE_ID']) {
      const kimi = { ...env, [marker]: 'sess-kimi' };
      const res = runCli(['-d'], { cwd: root, env: kimi });
      assert.strictEqual(res.status, 3, `${marker}: must be refused with exit 3 (got ${res.status})`);
      assert.match(res.stderr, /OWNER_TERMINAL_REQUIRED/, `${marker}: the refusal must name OWNER_TERMINAL_REQUIRED`);
      assert.ok(
        !fs.existsSync(path.join(root, '.maestro', 'project', 'delegation.json')),
        `${marker}: the refused -d must not write the owner setting`,
      );
    }

    // The owner's terminal (no marker) still turns it on.
    runOk(root, env, ['-d']);
    assert.strictEqual(record(root).delegation, 'cli');
  });
});

test('R2-1: the guard catches the marker-clearing spellings of the Kimi markers', () => {
  inProject((root) => {
    for (const command of [
      'unset KIMI_CODE_SESSION_ID; cmd=maestro; $cmd -d',
      'unset KIMI_CODE_WORKSPACE_ID; cmd=maestro; $cmd -d',
      'export -n KIMI_CODE_SESSION_ID; cmd=maestro; $cmd -d',
    ]) {
      const v = guard.evaluate(shellCall(root, command), root, {});
      assert.strictEqual(v.code, 'OWNER_ESCAPE', `${command}: must name OWNER_ESCAPE, got ${v.code || 'allow'}`);
    }
  });
});

test('R2-2: the guard refuses the owner-only switches on the hosts whose markers are not verified', () => {
  inProject((root) => {
    for (const host of ['antigravity', 'codex', 'zcode']) {
      for (const command of ['maestro -d', 'maestro delegation native', 'maestro --delegate']) {
        const v = guard.evaluate(shellCall(root, command), root, {}, { host });
        assert.strictEqual(v.decision, 'deny', `${host}: ${command} must be denied`);
        assert.strictEqual(v.code, 'OWNER_ESCAPE', `${host}: ${command} must name OWNER_ESCAPE`);
      }
    }

    // The verified hosts keep the old behaviour: a lone static invocation
    // inherits the session markers, so the CLI refuses it itself.
    for (const host of ['claude-code', 'kimi-code', 'opencode']) {
      for (const command of ['maestro -d', 'maestro delegation native']) {
        const v = guard.evaluate(shellCall(root, command), root, {}, { host });
        assert.strictEqual(v.decision, 'allow', `${host}: ${command} must be left to the CLI`);
      }
    }
  });
});

test('R2-2: a redundant -d while the owner setting is on writes nothing and stays allowed', () => {
  inProject((root, env) => {
    runOk(root, env, ['-d']);
    const v = guard.evaluate(shellCall(root, 'maestro -d'), root, {}, { host: 'codex' });
    assert.strictEqual(v.decision, 'allow', 'the owner setting is already on');
  });
});

test('R2-3: chat /maestro -d grants nothing, and a bare maestro run preserves the owner setting', () => {
  inProject((root, env) => {
    const agent = { ...env, CLAUDECODE: '1' };
    runHook('session_start', root, agent, { hook_event_name: 'SessionStart', session_id: 'conv-grant', source: 'startup' });
    runHook('user_prompt_submit', root, agent, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'conv-grant',
      prompt: '/maestro -d',
    });
    assert.strictEqual(record(root).delegation, 'native', 'chat prompt grants nothing');
    assert.strictEqual(record(root).set_by, undefined, 'no owner-chat grant is recorded');
    assert.strictEqual(fs.existsSync(path.join(root, '.maestro', 'session', 'grants.json')), false);

    // Enable from the owner's terminal, then run bare maestro inside an agent session.
    runOk(root, env, ['-d']);
    runOk(root, agent, []);
    assert.strictEqual(record(root).delegation, 'cli', 'the owner setting survives the bare run');
    assert.strictEqual(record(root).set_by, 'owner-terminal', 'still set by owner-terminal');

    const shown = JSON.parse(runOk(root, agent, ['session']).stdout);
    assert.strictEqual(shown.delegation, 'cli');
    assert.strictEqual(shown.set_by, 'owner-terminal');
  });
});
