'use strict';

// CLI delegation stays off without -d (owner report: a session started with
// `/maestro -h` only still delegated to an external engine CLI).
//
// Contract:
//   While the session record .maestro/session/current.json does not say
//   delegation "cli" (bare `maestro` records "native"; only `maestro -d`
//   records "cli"), the PreToolUse guard denies, with the code word
//   CLI_DELEGATION_DISABLED, any shell command of the main agent or of a
//   subagent that launches an engine CLI or a delegate relay:
//     - an engine program (claude, codex, kimi, opencode, zcode, any path or
//       .exe/.cmd/.ps1 form), unless its only arguments are --version, -v,
//       -V, --help or -h;
//     - the same engine through npx / bunx / pnpx / pnpm dlx / yarn dlx
//       (package names such as @openai/codex, @anthropic-ai/claude-code,
//       opencode-ai);
//     - the same engine through Start-Process / start;
//     - node / bun / deno running a delegate script: a path containing
//       `<name>-delegate/scripts/` (the vendored relays, other delegate
//       skills such as orvex-claude-delegate), or a file named relay.mjs or
//       dispatch.mjs;
//     - any of the above inside sh/bash -c, powershell -Command, cmd /c.
//   With delegation "cli" these commands are not denied by this rule.
//   Reading a relay file (cat, Get-Content) and native subagent tools are
//   never affected. `maestro delegate` itself is unchanged.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const guard = require('../hooks/core/guard.js');

// `conversation`: the conversation that recorded the mode (0.8.1: -d belongs
// to it); the guard payloads below come from sess-cli-delegation.
function setupProject(env, delegation, conversation = 'sess-cli-delegation') {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  if (delegation) {
    const dir = path.join(proj, '.maestro', 'session');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'current.json'),
      JSON.stringify({ delegation, delegation_session: conversation, hooks: true, ts: new Date().toISOString() }),
    );
  }
  return proj;
}

const shell = (proj, tool, command, agentId) => ({
  hook_event_name: 'PreToolUse',
  session_id: 'sess-cli-delegation',
  cwd: proj,
  tool_name: tool,
  tool_input: { command },
  ...(agentId ? { agent_id: agentId } : {}),
});

const DENIED = [
  ['Bash', 'codex exec "fix the bug"'],
  ['Bash', 'claude -p "implement the task"'],
  ['Bash', 'kimi --print -p "write tests"'],
  ['Bash', 'opencode run "refactor"'],
  ['Bash', 'zcode -p "do it"'],
  ['Bash', 'C:/Users/me/AppData/Roaming/npm/codex.cmd exec task'],
  ['PowerShell', '& codex.exe exec "task"'],
  ['Bash', 'npx -y @openai/codex exec "task"'],
  ['Bash', 'npx @anthropic-ai/claude-code -p "task"'],
  ['Bash', 'pnpm dlx opencode-ai run "task"'],
  ['PowerShell', 'Start-Process codex -ArgumentList "exec task"'],
  ['Bash', 'node delegates/skills/codex-delegate/scripts/relay.mjs --brief b.md --cd .'],
  ['Bash', 'node ~/.claude/skills/orvex-claude-delegate/scripts/delegation/dispatch.mjs --role x --implementer kimi'],
  ['PowerShell', 'node $HOME\\.agents\\skills\\kimi-delegate\\scripts\\relay.mjs --brief b.md'],
  ['Bash', 'node ./relay.mjs --brief b.md'],
  ['Bash', 'cd src && codex exec "task"'],
  ['Bash', 'bash -c "kimi -p task"'],
  ['PowerShell', 'powershell -NoProfile -Command "codex exec task"'],
  ['PowerShell', 'cmd /c claude -p task'],
];

const ALLOWED = [
  ['Bash', 'codex --version'],
  ['Bash', 'claude --help'],
  ['Bash', 'git status'],
  ['Bash', 'cat delegates/skills/codex-delegate/scripts/relay.mjs'],
  ['PowerShell', 'Get-Content delegates\\skills\\kimi-delegate\\scripts\\relay.mjs'],
  ['Bash', 'grep -rn codex README.md'],
  ['Bash', 'maestro status'],
];

test('without -d: the main agent may not launch an engine CLI or a relay', () => {
  withHome((home, env) => {
    for (const delegation of [undefined, 'native']) {
      const proj = setupProject(env, delegation);
      for (const [tool, command] of DENIED) {
        const v = guard.evaluate(shell(proj, tool, command), proj, {});
        assert.strictEqual(v.decision, 'deny', `${delegation || 'no session'}: ${command} must be denied`);
        assert.strictEqual(v.code, 'CLI_DELEGATION_DISABLED', `${command}: code`);
        assert.match(v.reason, /-d/, `${command}: the reason names -d`);
      }
      for (const [tool, command] of ALLOWED) {
        const v = guard.evaluate(shell(proj, tool, command), proj, {});
        assert.strictEqual(v.decision, 'allow', `${command} must stay allowed (${v.reason || ''})`);
      }
    }
  });
});

test('without -d: a subagent may not launch an engine CLI either', () => {
  withHome((home, env) => {
    const proj = setupProject(env, 'native');
    const v = guard.evaluate(shell(proj, 'Bash', 'codex exec "task"', 'agent-1'), proj, {});
    assert.strictEqual(v.decision, 'deny');
    assert.strictEqual(v.code, 'CLI_DELEGATION_DISABLED');
  });
});

test('with -d: the rule does not deny engine runs', () => {
  withHome((home, env) => {
    const proj = setupProject(env, 'cli');
    for (const [tool, command] of DENIED) {
      const v = guard.evaluate(shell(proj, tool, command), proj, {});
      assert.notStrictEqual(v.code, 'CLI_DELEGATION_DISABLED', `${command} must not hit the rule with -d`);
    }
  });
});

// Session start names the mode. -d belongs to the conversation that gave
// it: a new conversation (source startup or clear) starts native even when
// an older one recorded cli; compact and resume keep the recorded mode.
test('session start names the mode and resets -d for a new conversation', () => {
  withHome((home, env) => {
    const cases = [
      ['native', 'startup', /native subagents only/, 'native'],
      ['cli', 'startup', /native subagents only/, 'native'],
      ['cli', 'clear', /native subagents only/, 'native'],
      ['cli', 'compact', /delegation: cli/, 'cli'],
      ['cli', 'resume', /delegation: cli/, 'cli'],
      // 0.8.1: a resumed conversation does not inherit another one's -d.
      ['cli', 'resume', /native subagents only/, 'native', 'another-conversation'],
    ];
    for (const [recorded, source, expected, after, by = 's1'] of cases) {
      const proj = setupProject(env, recorded, by);
      const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'session_start'], {
        cwd: proj,
        env: { ...process.env, ...env },
        input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: proj, source }),
        encoding: 'utf8',
      });
      assert.strictEqual(res.status, 0, res.stderr);
      assert.match(res.stdout, expected, `${recorded}/${source}: ${res.stdout}`);
      const rec = JSON.parse(fs.readFileSync(path.join(proj, '.maestro', 'session', 'current.json'), 'utf8'));
      assert.strictEqual(rec.delegation, after, `${recorded}/${source}: recorded mode`);
      if (after === 'native') {
        const v = guard.evaluate(shell(proj, 'Bash', 'codex exec "task"'), proj, {});
        assert.strictEqual(v.code, 'CLI_DELEGATION_DISABLED', `${recorded}/${source}: guard follows the reset`);
      }
    }
  });
});

test('the hook entry denies an engine run without -d (claude-code contract)', () => {
  withHome((home, env) => {
    const proj = setupProject(env, 'native');
    const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'pre_tool_use'], {
      cwd: proj,
      env: { ...process.env, ...env },
      input: JSON.stringify(shell(proj, 'Bash', 'codex exec "task"')),
      encoding: 'utf8',
    });
    assert.strictEqual(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.strictEqual(out.decision, 'block');
    assert.match(out.reason, /CLI_DELEGATION_DISABLED/);
  });
});
