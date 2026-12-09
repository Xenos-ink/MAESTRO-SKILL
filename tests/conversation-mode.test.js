'use strict';

// Field report (2026-12-09): the owner invoked /maestro without -d, but the
// prompt reminder said cli: the session record is one file per project
// folder, -d belongs to one conversation, and the record changed only when
// the agent ran `maestro`. After `maestro mission shelve` the new mission
// started native although the conversation had -d.
//
// Contract (0.8.1):
//   1. `maestro [-d]` records the mode with the conversation that set it
//      (delegation_session = the host's conversation id from the agent's
//      shell, CLAUDE_CODE_SESSION_ID on Claude Code).
//   2. The guard, the prompt reminder and session start count cli only for
//      that conversation; another conversation is native.
//   3. A prompt that starts with /maestro sets the mode at once from the
//      user's words (-d: cli, none: native); /maestro elsewhere in the text
//      changes nothing.
//   4. mission shelve and resume keep the conversation's mode.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const HOOK_ENTRY = path.join(__dirname, '..', 'hooks', 'core', 'maestro-hook.js');
const guard = require('../hooks/core/guard.js');

const record = (root) => JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'session', 'current.json'), 'utf8'));
const engineLaunch = (root, sessionId) =>
  guard.evaluate(
    { hook_event_name: 'PreToolUse', session_id: sessionId, cwd: root, tool_name: 'Bash', tool_input: { command: 'codex exec "task"' } },
    root,
    {},
  );

function prompt(root, env, sessionId, text) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'user_prompt_submit'], {
    cwd: root,
    env: { ...process.env, ...env },
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: root, prompt: text }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, res.stderr);
  return res.stdout;
}

test('1-2. maestro -d records its conversation; another conversation stays native', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env: { ...env, CLAUDE_CODE_SESSION_ID: 'conv-A' } }).status, 0);
    const rec = record(root);
    assert.strictEqual(rec.delegation, 'cli');
    assert.strictEqual(rec.delegation_session, 'conv-A');

    assert.notStrictEqual(engineLaunch(root, 'conv-A').code, 'CLI_DELEGATION_DISABLED', 'conv-A has -d');
    assert.strictEqual(engineLaunch(root, 'conv-B').code, 'CLI_DELEGATION_DISABLED', 'conv-B never gave -d');
    assert.match(prompt(root, env, 'conv-B', 'continue the work'), /delegation: native/);
    assert.match(prompt(root, env, 'conv-A', 'continue the work'), /delegation: cli/);
  });
});

test('3. a prompt starting with /maestro sets the mode from the user\'s words', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env: { ...env, CLAUDE_CODE_SESSION_ID: 'conv-A' } }).status, 0);

    assert.match(prompt(root, env, 'conv-A', '/maestro fix the report'), /delegation: native/, 'no -d this time');
    assert.strictEqual(record(root).delegation, 'native');
    assert.strictEqual(engineLaunch(root, 'conv-A').code, 'CLI_DELEGATION_DISABLED');

    assert.match(prompt(root, env, 'conv-B', '/maestro -d -h build the feature'), /delegation: cli/);
    assert.strictEqual(record(root).delegation_session, 'conv-B');
    assert.match(prompt(root, env, 'conv-B', '/anthropic-skills:maestro fix it'), /delegation: native/, 'plugin-qualified');
    assert.match(prompt(root, env, 'conv-B', '/maestro -dh go'), /delegation: cli/, 'combined flags');

    prompt(root, env, 'conv-B', 'please explain why /maestro -d was off');
    assert.strictEqual(record(root).delegation, 'cli', 'mid-text mentions change nothing');
  });
});

test('4. mission shelve and resume keep the conversation\'s mode', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env: { ...env, CLAUDE_CODE_SESSION_ID: 'conv-A' } }).status, 0);
    assert.strictEqual(runCli(['mission', 'shelve', 'first', '--by', 'owner', '--note', 'switch'], { cwd: root, env }).status, 0);
    let rec = record(root);
    assert.strictEqual(rec.delegation, 'cli', 'the fresh mission keeps -d');
    assert.strictEqual(rec.delegation_session, 'conv-A');

    prompt(root, env, 'conv-A', '/maestro plan the other work'); // now native
    fs.writeFileSync(path.join(root, '.maestro', 'project', 'GOAL.md'), '# Goal\n\nOther work.\n');
    assert.strictEqual(runCli(['state', 'transition', 'goal_defined', '--reason', 'x'], { cwd: root, env }).status, 0);
    assert.strictEqual(
      runCli(['mission', 'resume', 'first', '--by', 'owner', '--note', 'back', '--shelve-as', 'second'], { cwd: root, env }).status,
      0,
    );
    rec = record(root);
    assert.strictEqual(rec.delegation, 'native', 'the shelved mission\'s cli does not come back');
  });
});

test('5. the guard refuses the owner-only maestro commands by name, whatever the host', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    const verdict = (command, agent) =>
      guard.evaluate(
        { hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_id: 'a1' } : {}) },
        root,
        {},
      );
    for (const command of [
      'maestro update',
      'maestro uninstall --dry-run',
      'maestro mission shelve a --by owner --note "x"',
      'node C:/Users/me/.agents/skills/maestro/bin/maestro.js mission resume a --by owner --note x',
      'cd src && maestro -d mission shelve b --by owner --note y',
    ]) {
      for (const agent of [false, true]) assert.strictEqual(verdict(command, agent).code, 'OWNER_TERMINAL_REQUIRED', command);
    }
    for (const command of ['maestro mission list', 'maestro task rework t1 --reason "run maestro update first"', 'maestro status']) {
      assert.notStrictEqual(verdict(command, false).code, 'OWNER_TERMINAL_REQUIRED', command);
    }
  });
});
