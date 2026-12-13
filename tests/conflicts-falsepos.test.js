'use strict';

// Field report (LogicPayroll, 2026-11-26): MAESTRO could not delegate from
// the first try.
//
// Contract:
//   1. Host UI MCP tools are not file writes: mcp__ccd_* (Claude desktop app:
//      task list, sessions, panes), mcp__visualize__*, mcp__Claude_Browser__*,
//      mcp__claude-in-chrome__*, mcp__scheduled-tasks__*, mcp__mcp-registry__*
//      are allowed for the main agent. Any other MCP tool with a write verb
//      and no path stays denied (fail closed).
//   2. XML tags inside a quoted grep pattern are not redirects: the raw pass
//      ignores tag-shaped tokens (<Name>, </Name>, <a.b:c>). Real redirects
//      still deny, including an unquoted `cat <in>src/x.js`.
//   3. Conflicts: lib/core/conflicts.js check(root, home) reports
//      {subagentDenied: [file...], foreignHooks: [file...]} — `Agent` or
//      `Task` (or Agent(...)/Task(...)) in permissions.deny of
//      <root>/.claude/settings.json, settings.local.json or
//      <home>/.claude/settings.json; and a PreToolUse hook in the project's
//      settings that is not MAESTRO's and whose matcher covers Agent/Task.
//      `maestro doctor` prints a `conflict:` line for each, and session
//      start adds a WARNING line naming the file.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const guard = require('../hooks/core/guard.js');
const HOOK_ENTRY = path.join(__dirname, '..', 'hooks', 'core', 'maestro-hook.js');

function setup(env) {
  const root = mkProject();
  const res = runCli(['init'], { cwd: root, env });
  assert.strictEqual(res.status, 0, res.stderr);
  return root;
}

const call = (root, tool, input) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: tool, tool_input: input });

test('1. host UI MCP tools are allowed; other pathless MCP writes stay denied', () => {
  withHome((home, env) => {
    const root = setup(env);
    for (const tool of ['mcp__ccd_turn__update_plan', 'mcp__ccd_session__start_session', 'mcp__visualize__show_widget', 'mcp__Claude_Browser__form_input', 'mcp__scheduled-tasks__update_scheduled_task']) {
      const v = guard.evaluate(call(root, tool, { items: [{ content: 'x', status: 'pending' }] }), root, {});
      assert.strictEqual(v.decision, 'allow', `${tool}: ${v.reason || ''}`);
    }
    const gen = guard.evaluate(call(root, 'mcp__d365fo__generate_object', { name: 'X' }), root, {});
    assert.strictEqual(gen.decision, 'deny', 'a pathless product MCP write stays denied');
  });
});

test('2. XML tags in quoted patterns are not redirects; real redirects still deny', () => {
  withHome((home, env) => {
    const root = setup(env);
    const allowed = [
      `for t in A B; do echo "$t: $(grep -m1 -o '<SaveDataPerCompany>[^<]*' AxTable/$t.xml)"; done; sed -n 1,5p AxTable/A.xml`,
      'grep -n "<Name>\\\\|<Table>\\\\|<Field>" AxQuery/Q.xml | head -40',
      `for f in AxForm/A.xml AxForm/B.xml; do echo "$(basename $f) methods=$(grep -c '<Method>' $f)"; done`,
      `grep -c '</Name>' a.xml`,
    ];
    for (const command of allowed) {
      const v = guard.evaluate(call(root, 'Bash', { command }), root, {});
      assert.strictEqual(v.decision, 'allow', `${command}\n -> ${v.reason || ''}`);
    }
    for (const command of ['echo x > src/x.js', 'cat <in>src/x.js', `echo '<a>' > src/x.js`, `grep '<a>' f.xml > src/out.js`]) {
      const v = guard.evaluate(call(root, 'Bash', { command }), root, {});
      assert.strictEqual(v.code, 'MAIN_AGENT_PRODUCT_WRITE', command);
    }
  });
});

test('3. a denied Agent tool and another orchestrator\'s hooks are reported', () => {
  withHome((home, env) => {
    const root = setup(env);
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: { deny: ['Agent'] },
        hooks: { PreToolUse: [{ matcher: 'Agent|Task', hooks: [{ type: 'command', command: 'node "C:/x/other-orchestrator/hooks/guard.js" --host claude-code' }] }] },
      }),
    );
    const { check } = require('../lib/core/conflicts.js');
    const found = check(root, path.join(root, 'no-home'));
    assert.strictEqual(found.subagentDenied.length, 1, JSON.stringify(found));
    assert.match(found.subagentDenied[0], /settings\.json$/);
    assert.strictEqual(found.foreignHooks.length, 1, JSON.stringify(found));

    const doc = runCli(['doctor'], { cwd: root, env });
    assert.strictEqual(doc.status, 0, doc.stderr);
    assert.match(doc.stdout, /conflict: .*Agent.*permissions\.deny/);
    assert.match(doc.stdout, /conflict: .*another orchestrator/i);

    const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'session_start'], {
      cwd: root,
      env: { ...process.env, ...env },
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: root, source: 'startup' }),
      encoding: 'utf8',
    });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /WARNING[^"]*Agent/);

    const clean = setup(env);
    const none = check(clean, path.join(clean, 'no-home'));
    assert.deepStrictEqual(none, { subagentDenied: [], foreignHooks: [] });
  });
});

test('4. only a foreign PreToolUse hook covering Agent/Task is reported', () => {
  withHome((home, env) => {
    const { check } = require('../lib/core/conflicts.js');
    const writeSettings = (root, matcher, command) => {
      fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
      fs.writeFileSync(
        path.join(root, '.claude', 'settings.json'),
        JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command }] }] } }),
      );
    };
    const found = (root) => check(root, path.join(root, 'no-home'));

    const bashOnly = setup(env);
    writeSettings(bashOnly, 'Bash', 'node "C:/x/other-orchestrator/hooks/guard.js" --host claude-code');
    assert.deepStrictEqual(found(bashOnly).foreignHooks, [], 'a hook that cannot cover Agent/Task is not a conflict');

    const agentHook = setup(env);
    writeSettings(agentHook, 'Agent', 'node "C:/x/any-guard.js" --host claude-code');
    assert.deepStrictEqual(found(agentHook).foreignHooks, [path.join(agentHook, '.claude', 'settings.json')]);

    const wildcard = setup(env);
    writeSettings(wildcard, '*', 'node "C:/x/any-guard.js" --host claude-code');
    assert.strictEqual(found(wildcard).foreignHooks.length, 1, 'a "*" matcher covers Agent/Task');

    const own = setup(env);
    const install = runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: own, env });
    assert.strictEqual(install.status, 0, install.stderr);
    assert.deepStrictEqual(found(own), { subagentDenied: [], foreignHooks: [] }, "MAESTRO's own hook is not a conflict");
  });
});
