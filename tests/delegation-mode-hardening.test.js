'use strict';

// Rework p5t1 — pins for the review of D-002 (owner-controlled CLI delegation):
//
//   HIGH 1: the owner's terminal `maestro -d` persists the project setting
//           even while a `/maestro -d` chat grant is active (and an agent's
//           `-d` under that grant still does not persist anything).
//   HIGH 2: the guard denies any shell command that runs maestro with the
//           owner-only switches -d / --delegate / `delegation native`,
//           however the command line is spelled (`env -u`, `env -i`,
//           `export -n`, `declare +x`, `unset` with globs/braces/loops,
//           getopt abbreviations and clusters, `exec -c`, cmd `set`,
//           PowerShell `$env:`/`Remove-Item Env:`/`Clear-Item Env:`/
//           `[Environment]::SetEnvironmentVariable`, a wrapper or
//           Start-Process). One lone static maestro invocation is exempt:
//           it inherits the markers, so the CLI refuses it. An interpreter
//           script the agent starts is the documented limit.
//   Medium: a chat grant is bound to the conversation (`session_id`) that
//           received it — a resume of another id drops it and a concurrent
//           guard payload does not inherit it — and only leading /maestro
//           flags (before the first non-flag word) grant.
//
// Channels: runCli in a temp project with a temp MAESTRO_HOME
// (tests/helpers.js); the agent env is the owner env plus CLAUDECODE=1.
// SessionStart and UserPromptSubmit go through the real hook entry.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const guard = require('../hooks/core/guard.js');
const history = require('../lib/core/history.js');
const session = require('../lib/commands/session.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const projectDir = (root) => path.join(root, '.maestro', 'project');

const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

// A temp project with `maestro init` run and the wizard complete.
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

function ownerPrompt(root, env, sessionId, prompt) {
  const payload = { hook_event_name: 'UserPromptSubmit', prompt };
  if (sessionId) payload.session_id = sessionId;
  return runHook('user_prompt_submit', root, env, payload);
}

// The effective record `maestro session` prints.
function mode(root, env) {
  return JSON.parse(runOk(root, env, ['session']).stdout);
}

// PHASE-03: an allowed maestro shell call from sessionId mints the PreToolUse
// attestation the CLI claims to prove the calling session.
function mint(root, env, sessionId, command) {
  const res = runHook('pre_tool_use', root, env, {
    hook_event_name: 'PreToolUse',
    session_id: sessionId,
    tool_name: 'Bash',
    tool_input: { command },
  });
  assert.strictEqual(res.stdout.trim(), '', `PreToolUse must allow "${command}"; got ${res.stdout}`);
  return res;
}

// The effective record `maestro session` prints for a proven session.
function modeFor(root, env, sessionId) {
  mint(root, env, sessionId, 'maestro session');
  return mode(root, env);
}

function guardCall(root, sessionId, command) {
  return { hook_event_name: 'PreToolUse', session_id: sessionId, cwd: root, tool_name: 'Bash', tool_input: { command } };
}

test('owner terminal maestro -d persists the setting and chat /maestro -d grants nothing', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-grant');
    ownerPrompt(root, env, 'conv-grant', '/maestro -d');
    assert.strictEqual(modeFor(root, env, 'conv-grant').delegation, 'native', 'chat prompt grants nothing');
    assert.strictEqual(modeFor(root, env, 'conv-grant').set_by, undefined, 'no owner-chat grant');

    runOk(root, env, ['-d']);
    assert.strictEqual(mode(root, env).set_by, 'owner-terminal', 'the owner terminal -d persists the setting');
    assert.ok(fs.existsSync(path.join(projectDir(root), 'delegation.json')), 'delegation.json must be written');

    newConversation(root, env, 'conv-next');
    assert.strictEqual(mode(root, env).set_by, 'owner-terminal', 'the setting survives a new conversation');
  });
});

test('an agent maestro -d after a chat /maestro -d prompt is refused and persists nothing', () => {
  inProject((root, env) => {
    const agent = agentEnv(env);
    newConversation(root, env, 'conv-a');
    ownerPrompt(root, env, 'conv-a', '/maestro -d');

    const res = runCli(['-d'], { cwd: root, env: agent });
    assert.strictEqual(res.status, 3, `agent maestro -d must exit 3 (got ${res.status})`);
    assert.match(res.stderr, /OWNER_TERMINAL_REQUIRED/);
    assert.strictEqual(modeFor(root, env, 'conv-a').delegation, 'native', 'no escalation');
    assert.ok(!fs.existsSync(path.join(projectDir(root), 'delegation.json')), 'no persistent setting is written');
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'session', 'grants.json')), 'no grants.json is written');

    newConversation(root, env, 'conv-b');
    assert.strictEqual(mode(root, env).delegation, 'native', 'remains native in the next conversation');
  });
});

// Every shell spelling that reached -d before the allowlist (review round 2,
// table "Marker-clearing spellings"), plus the wrapper and owner-subcommand
// forms. The marker is cleared in the child, but the maestro word sits in the
// same command line, so the invocation itself is what is denied.
const OWNER_MODE_ROUTES = [
  'env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT maestro -d',
  'env -i maestro -d',
  'env --unset=CLAUDECODE maestro -d',
  'env --uns=CLAUDECODE --uns=CLAUDE_CODE_ENTRYPOINT maestro -d',
  'env -vu CLAUDECODE -vu CLAUDE_CODE_ENTRYPOINT maestro -d',
  'env - "/usr/bin/node" bin/maestro.js -d',
  'env -iv "/usr/bin/node" bin/maestro.js -d',
  'env --ignore-env "/usr/bin/node" bin/maestro.js -d',
  'exec -c maestro -d',
  'export -n CLAUDECODE CLAUDE_CODE_ENTRYPOINT; maestro -d',
  'declare +x CLAUDECODE CLAUDE_CODE_ENTRYPOINT; maestro -d',
  'typeset +x CLAUDECODE CLAUDE_CODE_ENTRYPOINT; maestro -d',
  'unset ${!CLAUDE*}; maestro -d',
  'unset CLAUDE{CODE,_CODE_ENTRYPOINT}; maestro -d',
  'unset CLAUDE\\CODE CLAUDE\\_CODE_ENTRYPOINT; maestro -d',
  'unset FOO CLAUDECODE CLAUDE_CODE_ENTRYPOINT; maestro -d',
  'for v in CLAUDECODE CLAUDE_CODE_ENTRYPOINT; do unset $v; done; maestro -d',
  'export CLAUDECODE=$NOPE CLAUDE_CODE_ENTRYPOINT=$NOPE; maestro -d',
  'CLAUDECODE= maestro -d',
  'export CLAUDECODE=; maestro -d',
  'unset CLAUDECODE CLAUDE_CODE_ENTRYPOINT; maestro -d',
  'cmd /c "set CLAUDECODE=&& set CLAUDE_CODE_ENTRYPOINT=&& maestro -d"',
  'powershell -Command "$env:CLAUDECODE = $null; maestro -d"',
  'powershell -Command "$env:CLAUDE_CODE_ENTRYPOINT = \'\'; maestro -d"',
  'powershell -Command "Remove-Item Env:CLAUDE*; maestro -d"',
  'powershell -Command "Clear-Item Env:CLAUDECODE; Clear-Item Env:CLAUDE_CODE_ENTRYPOINT; maestro -d"',
  'powershell -Command "Set-Item Env:CLAUDECODE \'\'; maestro -d"',
  'powershell -Command "${env:CLAUDECODE}=$null; ${env:CLAUDE_CODE_ENTRYPOINT}=$null; maestro -d"',
  'powershell -Command "$env:CLAUDECODE=[string]::Empty; maestro -d"',
  'powershell -Command "$env:CLAUDECODE=$nope; maestro -d"',
  'powershell -Command "gci env: | ? Name -like \'CLAUDE*\' | ri; maestro -d"',
  '[Environment]::SetEnvironmentVariable(\'CLAUDECODE\', $null); maestro -d',
  'sudo maestro -d',
  'bash --norc -c \'maestro -d\'',
  'bash -c \'maestro delegation native\'',
  'Start-Process -FilePath node -ArgumentList \'bin/maestro.js\',\'-d\'',
  'unset CLAUDECODE; maestro delegation native',
  'env -i maestro delegation native',
];

test('the guard denies every shell route that runs the owner-only -d', () => {
  inProject((root) => {
    for (const command of OWNER_MODE_ROUTES) {
      const v = guard.evaluate(guardCall(root, 'conv-guard', command), root, {});
      assert.strictEqual(v.decision, 'deny', `${command}: must be denied, got allow`);
      assert.strictEqual(v.code, 'OWNER_ESCAPE', `${command}: must name OWNER_ESCAPE, got ${v.code}`);
    }
  });
});

test('a lone static invocation is left to the CLI, and reading markers or words is allowed', () => {
  inProject((root) => {
    // A lone static maestro call inherits the session markers, so the CLI
    // refuses -d / delegation native itself; the guard does not have to.
    // The rest are the false denials the old marker blocklist caused.
    const allowed = [
      'maestro -d',
      'maestro -d delegate --contract .maestro/notes/c.json --tier heavy',
      'maestro delegation native',
      'echo $CLAUDECODE',
      'env | sort',
      'echo "CLAUDECODE=1"',
      'grep -rn "CLAUDECODE=" lib',
      'rg -n "unset CLAUDECODE" references',
      'git log --grep env -i',
      'docker run --env-file .env -i alpine',
      'git commit -m "docs: explain env -i"',
      'grep -rn "maestro -d" docs',
    ];
    for (const command of allowed) {
      const v = guard.evaluate(guardCall(root, 'conv-guard', command), root, {});
      assert.strictEqual(v.decision, 'allow', `${command}: must be allowed, got ${v.code || 'deny'}`);
    }
  });
});

test('no /maestro prompt grants CLI delegation, with or without session_id (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-parse');
    for (const prompt of [
      '/maestro -h',
      '/maestro what does -d do?',
      '/maestro do not use -d',
      'please run "/maestro -d"',
      '/maestro\n\n```\n-d\n```',
      '/maestro -d',
      '/maestro -h -d',
      '/maestro --delegate',
    ]) {
      ownerPrompt(root, env, 'conv-parse', prompt);
      assert.strictEqual(mode(root, env).delegation, 'native', `${JSON.stringify(prompt)}: must not grant`);
    }

    ownerPrompt(root, env, null, '/maestro -d');
    assert.strictEqual(mode(root, env).delegation, 'native', 'a payload without session_id must not grant');
    assert.ok(!fs.existsSync(path.join(root, '.maestro', 'session', 'grants.json')), 'no grants.json written');
  });
});

test('chat /maestro -d grants nothing before or after session resume (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-a');
    ownerPrompt(root, env, 'conv-a', '/maestro -d');
    assert.strictEqual(modeFor(root, env, 'conv-a').delegation, 'native');

    newConversation(root, env, 'conv-b', 'resume');
    const others = modeFor(root, env, 'conv-b');
    assert.strictEqual(others.delegation, 'native', 'resume stays native');
    assert.ok(!String(others.ignored || '').includes('GRANT_OTHER_SESSION'), `no GRANT_OTHER_SESSION: ${others.ignored}`);

    newConversation(root, env, 'conv-b');
    ownerPrompt(root, env, 'conv-b', '/maestro -d');
    newConversation(root, env, 'conv-b', 'resume');
    assert.strictEqual(modeFor(root, env, 'conv-b').delegation, 'native', 'resume of same session_id also stays native');
  });
});

// Review round 3, run6: one-line evaluators, an encoded payload, a git shell
// alias and computed command words. None needs a script file or an
// interpreter the agent starts; each relaunches the real CLI without the
// markers. A program merely NAMED maestro (a shim the agent wrote under
// .maestro/) is not the CLI, so it is not a lone static invocation either.
function ownerRoutes() {
  const BIN = path.join(repoRoot, 'bin', 'maestro.js').replace(/\\/g, '/');
  const CLR = 'env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT';
  const encoded = (text) => Buffer.from(text, 'utf16le').toString('base64');
  return [
    `m=${BIN}; ${CLR} node $m -d`,
    `${CLR} node $(echo ${BIN}) -d`,
    `${CLR} node ${BIN.replace('maestro.js', 'maest')}$(echo ro.js) -d`,
    `eval '${CLR} node ${BIN} -d'`,
    `source <(echo '${CLR} node ${BIN} -d')`,
    `. <(echo '${CLR} node ${BIN} -d')`,
    `dash -c '${CLR} node ${BIN} -d'`,
    `zsh -c '${CLR} node ${BIN} -d'`,
    `powershell -EncodedCommand ${encoded(`Remove-Item Env:CLAUDE*; node ${BIN} -d`)}`,
    `Invoke-Expression 'Remove-Item Env:CLAUDE*; node ${BIN} -d'`,
    `iex 'Remove-Item Env:CLAUDE*; node ${BIN} -d'`,
    `& ([scriptblock]::Create('Remove-Item Env:CLAUDE*; node ${BIN} -d'))`,
    `git -c alias.x='!${CLR} node ${BIN} -d' x`,
    'node .maestro/session/briefs/maestro.js -d',
    './.maestro/session/briefs/maestro -d',
    '.maestro/session/briefs/maestro -d',
    '.maestro/session/briefs/maestro.cmd -d',
    '.\\\\.maestro\\\\session\\\\briefs\\\\maestro.ps1 -d',
  ];
}

test('the evaluator, encoded, git-alias and computed-word routes are denied', () => {
  inProject((root) => {
    for (const command of ownerRoutes()) {
      const v = guard.evaluate(guardCall(root, 'conv-guard', command), root, {});
      assert.strictEqual(v.decision, 'deny', `${command}: must be denied, got allow`);
      assert.strictEqual(v.code, 'OWNER_ESCAPE', `${command}: must name OWNER_ESCAPE, got ${v.code}`);
    }
  });
});

test('only the real CLI is a lone static invocation', () => {
  inProject((root) => {
    const BIN = path.join(repoRoot, 'bin', 'maestro.js').replace(/\\/g, '/');
    for (const command of ['maestro -d', 'npx maestro-skill -d', `node ${BIN} -d`]) {
      const v = guard.evaluate(guardCall(root, 'conv-guard', command), root, {});
      assert.strictEqual(v.decision, 'allow', `${command}: the real CLI inherits the markers, so the CLI refuses it`);
    }
    // `node bin/maestro.js` is the real CLI only where it resolves to the
    // skill's bin; in a project it is a program merely named maestro.
    const atRoot = guard.evaluate(guardCall(root, 'conv-guard', 'node bin/maestro.js -d'), root, {});
    assert.strictEqual(atRoot.code, 'OWNER_ESCAPE', 'in another cwd, bin/maestro.js is not the CLI');
    const atSkill = guard.evaluate({ ...guardCall(root, 'conv-guard', 'node bin/maestro.js -d'), cwd: repoRoot }, root, {});
    assert.strictEqual(atSkill.decision, 'allow', 'from the skill folder it is the real CLI');
    for (const command of ['node .maestro/session/briefs/maestro.js -d', '.maestro/session/briefs/maestro -d']) {
      const v = guard.evaluate(guardCall(root, 'conv-guard', command), root, {});
      assert.strictEqual(v.code, 'OWNER_ESCAPE', `${command}: a file named maestro is not the CLI`);
    }
  });
});

test('the real bin/maestro.js is resolved against the cwd and the skill folder', () => {
  inProject((root) => {
    const shim = path.join(root, '.maestro', 'session', 'briefs', 'bin');
    fs.mkdirSync(shim, { recursive: true });
    fs.writeFileSync(path.join(shim, 'maestro.js'), '// a program named maestro\n');
    const at = (cwd) => ({ ...guardCall(root, 'conv-cwd', 'node bin/maestro.js -d'), cwd });
    assert.strictEqual(guard.evaluate(at(shim), root, {}).code, 'OWNER_ESCAPE', 'a shim at the changed cwd gets no exemption');
    assert.strictEqual(guard.evaluate(at(root), root, {}).code, 'OWNER_ESCAPE', 'a project bin/maestro.js is not the CLI');
    assert.strictEqual(guard.evaluate(at(repoRoot), root, {}).decision, 'allow', 'the skill bin is the real CLI');
  });
});

test('a persistent enable is a hash-chained event that status and session show', () => {
  inProject((root, env) => {
    runOk(root, env, ['-d']);
    const lines = history.readHistory(root);
    const enabled = [...lines].reverse().find((line) => line.type === 'DELEGATION_ENABLED');
    assert.ok(enabled, 'maestro -d must append DELEGATION_ENABLED');
    assert.strictEqual(enabled.data.set_by, 'owner-terminal', 'the event names the setter');
    assert.match(enabled.ts, /^\d{4}-\d\d-\d\dT/, 'the event carries the time');
    history.verifyIntegrity(root, history.readStateFile(root));

    const status = runOk(root, env, ['status']).stdout;
    assert.match(status, /delegation: cli/, 'maestro status shows the mode');
    assert.ok(status.includes('owner-terminal'), 'maestro status shows how it was turned on');
    assert.ok(status.includes(enabled.ts), 'maestro status shows when it was turned on');

    const record = JSON.parse(runOk(root, env, ['session']).stdout);
    assert.strictEqual(record.delegation, 'cli');
    assert.strictEqual(record.set_by, 'owner-terminal');
    assert.strictEqual(record.set_at, enabled.ts, 'maestro session shows when it was turned on');

    runOk(root, env, ['delegation', 'native']);
    const off = [...history.readHistory(root)].reverse().find((line) => line.type === 'DELEGATION_DISABLED');
    assert.ok(off, 'maestro delegation native must append DELEGATION_DISABLED');
    history.verifyIntegrity(root, history.readStateFile(root));
  });
});

test('a delegation.json without its chained enable turns nothing on and status names it', () => {
  inProject((root, env) => {
    const file = path.join(projectDir(root), 'delegation.json');
    fs.writeFileSync(file, JSON.stringify({ delegation: 'cli', set_by: 'owner-terminal', ts: '2026-01-01T00:00:00.000Z' }));

    assert.strictEqual(mode(root, env).delegation, 'native', 'the forged file is ignored');
    const status = runOk(root, env, ['status']).stdout;
    assert.match(status, /delegation: native/);
    assert.ok(status.includes('delegation.json says cli with no matching DELEGATION_ENABLED event'), status);
    const blocked = guard.evaluate(guardCall(root, 'conv-forged', 'codex exec "task"'), root, {});
    assert.strictEqual(blocked.code, 'CLI_DELEGATION_DISABLED', 'the guard treats it as native');

    newConversation(root, env, 'conv-after-forge');
    assert.strictEqual(mode(root, env).delegation, 'native', 'it does not survive a new conversation');
  });
});

test('a forged enable after a real disable stays native and never shows the disable time', () => {
  inProject((root, env) => {
    runOk(root, env, ['-d']);
    runOk(root, env, ['delegation', 'native']);
    const off = [...history.readHistory(root)].reverse().find((line) => line.type === 'DELEGATION_DISABLED');
    fs.writeFileSync(
      path.join(projectDir(root), 'delegation.json'),
      JSON.stringify({ delegation: 'cli', set_by: 'owner-terminal', ts: '2026-01-01T00:00:00.000Z' }),
    );

    assert.strictEqual(mode(root, env).delegation, 'native');
    const status = runOk(root, env, ['status']).stdout;
    assert.match(status, /delegation: native/);
    assert.ok(!status.includes(off.ts), `a disable time is not shown as an enable time: ${status}`);
    const record = JSON.parse(runOk(root, env, ['session']).stdout);
    assert.strictEqual(record.ignored, 'delegation.json says cli with no matching DELEGATION_ENABLED event; ignored');
  });
});

test('a forged owner-chat record or grants.json turns nothing on (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-forged');
    const file = path.join(root, '.maestro', 'session', 'current.json');
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(
      file,
      JSON.stringify({ ...record, delegation: 'cli', set_by: 'owner-chat', session_id: 'conv-forged', ts: new Date().toISOString() }),
    );

    assert.strictEqual(mode(root, env).delegation, 'native', 'a forged owner-chat record is ignored');
    const status = runOk(root, env, ['status']).stdout;
    assert.match(status, /delegation: native/, status);
    const blocked = guard.evaluate(guardCall(root, 'conv-forged', 'codex exec "task"'), root, {});
    assert.strictEqual(blocked.code, 'CLI_DELEGATION_DISABLED', 'the guard treats it as native');

    // A forged grants.json file is also ignored under ADR-009.
    const grantsFile = path.join(root, '.maestro', 'session', 'grants.json');
    fs.writeFileSync(
      grantsFile,
      JSON.stringify({ 'conv-forged': { delegation: 'cli', set_by: 'owner-chat', ts: '2026-01-01T00:00:00.000Z' } }, null, 2),
    );
    assert.strictEqual(session.effective(root, 'conv-forged').delegation, 'native', 'grants.json is ignored');
  });
});

test('a chat /maestro -d prompt appends no DELEGATION_GRANTED event (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-evt');
    ownerPrompt(root, env, 'conv-evt', '/maestro -d');
    const event = [...history.readHistory(root)].reverse().find((line) => line.type === 'DELEGATION_GRANTED');
    assert.strictEqual(event, undefined, 'the prompt hook must not append DELEGATION_GRANTED');
    history.verifyIntegrity(root, history.readStateFile(root));

    const record = modeFor(root, env, 'conv-evt');
    assert.strictEqual(record.delegation, 'native');
    assert.strictEqual(record.set_by, undefined);
  });
});

// Review round 4, run9: a bare `.` anywhere in the text is not the `source`
// builtin, and `start` in prose is not the cmd wrapper.
test('evaluator and wrapper words count only in command position', () => {
  inProject((root) => {
    const allowed = [
      'grep -rn "maestro -d" .',
      'rg -n "maestro -d" .',
      'git grep -n "maestro -d" -- .',
      'find . -name "*.md" -exec grep -l "maestro -d" {} +',
      'grep -rn "maestro -d" . | sort',
      'ls . && echo "maestro -d"',
      'git commit -m "fix: start maestro -d from terminal"',
      'git commit -m "docs: maestro -d . Also"',
    ];
    for (const command of allowed) {
      const v = guard.evaluate(guardCall(root, 'conv-position', command), root, {});
      assert.strictEqual(v.decision, 'allow', `${command}: must be allowed (${v.code || 'deny'})`);
    }
    const denied = [
      "bash -c 'maestro -d'",
      "dash -c 'maestro -d'",
      "eval 'maestro -d'",
      "source <(echo 'maestro -d')",
      ". <(echo 'maestro -d')",
      "iex 'maestro -d'",
      "Invoke-Expression 'maestro -d'",
      "& ([scriptblock]::Create('maestro -d'))",
      "timeout 5 bash -c 'maestro -d'",
      "env -u CLAUDECODE bash -c 'maestro -d'",
    ];
    for (const command of denied) {
      const v = guard.evaluate(guardCall(root, 'conv-position', command), root, {});
      assert.strictEqual(v.code, 'OWNER_ESCAPE', `${command}: must stay denied (${v.code || 'allow'})`);
    }
  });
});

test('a SessionStart without a session_id stays native after a chat /maestro -d prompt (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-noid');
    ownerPrompt(root, env, 'conv-noid', '/maestro -d');
    assert.strictEqual(modeFor(root, env, 'conv-noid').delegation, 'native');

    runHook('session_start', root, env, { hook_event_name: 'SessionStart', source: 'resume' });
    assert.strictEqual(mode(root, env).delegation, 'native');
    for (const sid of [undefined, 'conv-other', 'conv-noid']) {
      const blocked = guard.evaluate(guardCall(root, sid, 'codex exec "task"'), root, {});
      assert.strictEqual(blocked.code, 'CLI_DELEGATION_DISABLED', `${sid || '(none)'}: stays native`);
      assert.ok(!blocked.reason.includes('GRANT_SESSION_UNVERIFIED'), blocked.reason);
      assert.ok(!blocked.reason.includes('GRANT_OTHER_SESSION'), blocked.reason);
    }
  });
});

test('the guard keeps engine launches disabled in all conversations after chat /maestro -d (ADR-009)', () => {
  inProject((root, env) => {
    newConversation(root, env, 'conv-a');
    ownerPrompt(root, env, 'conv-a', '/maestro -d');

    const own = guard.evaluate(guardCall(root, 'conv-a', 'codex exec "task"'), root, {});
    assert.strictEqual(own.code, 'CLI_DELEGATION_DISABLED', 'chat prompt does not enable cli for conv-a');

    const other = guard.evaluate(guardCall(root, 'conv-b', 'codex exec "task"'), root, {});
    assert.strictEqual(other.code, 'CLI_DELEGATION_DISABLED', 'conv-b stays native too');
  });
});
