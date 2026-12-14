'use strict';

// Field report (2026-12-09): the owner invoked /maestro without -d, but the
// prompt reminder said cli: the session record is one file per project
// folder, -d belongs to one conversation, and the record changed only when
// the agent ran `maestro`. After `maestro mission shelve` the new mission
// started native although the conversation had -d.
//
// Contract (0.8.1, adapted to phase 05 / D-002 where they overlap):
//   1. `maestro -d` from the owner's terminal records a persistent project
//      setting (delegation.json + a chained DELEGATION_ENABLED); it covers
//      every conversation. A chat grant is bound to its own conversation.
//   2. The guard, the prompt reminder and session start count the owner
//      setting in every conversation; a /maestro prompt without -d does not
//      turn it off.
//   3. mission shelve and resume leave the owner setting untouched: the
//      visible mode stays cli.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const HOOK_ENTRY = path.join(__dirname, '..', 'hooks', 'core', 'maestro-hook.js');
const guard = require('../hooks/core/guard.js');
const session = require('../lib/commands/session.js');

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

test('1-2. the owner terminal -d is a persistent project setting for every conversation', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env }).status, 0);
    const rec = record(root);
    assert.strictEqual(rec.delegation, 'cli');
    assert.strictEqual(rec.set_by, 'owner-terminal');

    assert.notStrictEqual(engineLaunch(root, 'conv-A').code, 'CLI_DELEGATION_DISABLED', 'the project setting covers conv-A');
    assert.notStrictEqual(engineLaunch(root, 'conv-B').code, 'CLI_DELEGATION_DISABLED', 'the project setting covers conv-B too');
    assert.match(prompt(root, env, 'conv-B', 'continue the work'), /delegation: cli/);
  });
});

test('3. a /maestro prompt without -d does not turn the owner setting off', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env }).status, 0);

    assert.match(prompt(root, env, 'conv-A', '/maestro fix the report'), /delegation: cli/, 'no -d keeps the owner setting');
    assert.strictEqual(record(root).delegation, 'cli');
    assert.strictEqual(record(root).set_by, 'owner-terminal');
    assert.notStrictEqual(engineLaunch(root, 'conv-A').code, 'CLI_DELEGATION_DISABLED');
  });
});

test('4. mission shelve and resume leave the owner setting untouched', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['mission', 'shelve', 'first', '--by', 'owner', '--note', 'switch'], { cwd: root, env }).status, 0);
    let rec = record(root);
    assert.strictEqual(rec.delegation, 'cli', 'the fresh mission keeps -d');
    assert.strictEqual(rec.set_by, 'owner-terminal', 'the owner setting, not the shelved record');

    prompt(root, env, 'conv-A', '/maestro plan the other work'); // no -d: the setting stays on
    assert.strictEqual(
      runCli(['mission', 'resume', 'first', '--by', 'owner', '--note', 'back', '--shelve-as', 'second'], { cwd: root, env }).status,
      0,
    );
    rec = record(root);
    assert.strictEqual(rec.delegation, 'cli', 'the owner setting is untouched by resume');
    assert.strictEqual(rec.set_by, 'owner-terminal');
  });
});

test('4b. a shelved cli does not come back on resume', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['-d'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['mission', 'shelve', 'first', '--by', 'owner', '--note', 'switch'], { cwd: root, env }).status, 0);

    const events = () =>
      fs.readFileSync(path.join(root, '.maestro', 'project', 'history.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const enabled = events().reverse().find((l) => l.type === 'DELEGATION_ENABLED');
    assert.strictEqual(enabled.data.carried_by, 'mission shelve', 'the carried enable names its origin');

    // The fresh mission's owner turns the setting off.
    assert.strictEqual(runCli(['delegation', 'native'], { cwd: root, env }).status, 0);

    assert.strictEqual(
      runCli(['mission', 'resume', 'first', '--by', 'owner', '--note', 'back', '--shelve-as', 'second'], { cwd: root, env }).status,
      0,
    );
    assert.strictEqual(record(root).delegation, 'native', 'the shelved cli does not come back on resume');
    const setting = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'delegation.json'), 'utf8'));
    assert.strictEqual(setting.delegation, 'native', 'the restored mission carries no cli setting');
  });
});

test('4c. a chat grant survives shelve and resume for its conversation only', () => {
  withHome((home, env) => {
    const root = mkProject();
    assert.strictEqual(runCli(['config', 'wizard', '--answer', 'default-cli=none'], { cwd: root, env }).status, 0);
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0);
    prompt(root, env, 'conv-X', '/maestro -d');
    assert.strictEqual(session.delegationEnabled(root, 'conv-X'), true, 'the grant is on first');

    const grantEvents = () =>
      fs.readFileSync(path.join(root, '.maestro', 'project', 'history.jsonl'), 'utf8').trim().split('\n')
        .map(JSON.parse)
        .filter((l) => l.type === 'DELEGATION_GRANTED');

    assert.strictEqual(runCli(['mission', 'shelve', 'first', '--by', 'owner', '--note', 'switch'], { cwd: root, env }).status, 0);
    assert.strictEqual(grantEvents().at(-1).data.carried_by, 'mission shelve', 'the carried grant names its origin');
    assert.strictEqual(session.delegationEnabled(root, 'conv-X'), true, 'shelve keeps the grant for its conversation');
    assert.strictEqual(session.delegationEnabled(root, 'conv-Y'), false, 'the grant does not spread on shelve');

    assert.strictEqual(
      runCli(['mission', 'resume', 'first', '--by', 'owner', '--note', 'back', '--shelve-as', 'second'], { cwd: root, env }).status,
      0,
    );
    assert.strictEqual(grantEvents().at(-1).data.carried_by, 'mission resume', 'the restored grant names its origin');
    assert.strictEqual(session.delegationEnabled(root, 'conv-X'), true, 'resume keeps the grant for its conversation');
    assert.strictEqual(session.delegationEnabled(root, 'conv-Y'), false, 'the grant does not spread on resume');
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
    ]) {
      for (const agent of [false, true]) assert.strictEqual(verdict(command, agent).code, 'OWNER_TERMINAL_REQUIRED', command);
    }
    for (const command of ['maestro mission list', 'maestro task rework t1 --reason "run maestro update first"', 'maestro status']) {
      assert.notStrictEqual(verdict(command, false).code, 'OWNER_TERMINAL_REQUIRED', command);
    }
    // A `-d` chained with another command is the D-002 owner escape first, not
    // the by-name owner-terminal refusal of `mission shelve`.
    const chained = verdict('cd src && maestro -d mission shelve b --by owner --note "x"', false);
    assert.strictEqual(chained.decision, 'deny');
    assert.strictEqual(chained.code, 'OWNER_ESCAPE');
  });
});
