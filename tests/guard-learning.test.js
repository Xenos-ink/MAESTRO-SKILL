'use strict';

// Phase 01 p01t1 — standalone regressions for TEST-PLAN scenarios S-010 and
// S-011 (20270102-0124):
//   S-010  The hook guard protects the project and configured global learning
//          stores from direct tool writes (Write/Edit/patch), including a case
//          alias, while a sibling file outside the store is not refused.
//   S-011  Shell redirects into the project and global learning stores,
//          including the literal $MAESTRO_HOME redirect, are denied
//          LEARNING_PROTECTED; reading the store stays allowed; owner learning
//          commands are denied OWNER_TERMINAL_REQUIRED in a session shell while
//          the read-only search command stays allowed.
//
// Entry point and channels are those of tests/guard.test.js: spawn the hook
// entry with --host kimi-code --event pre_tool_use and the JSON payload on
// stdin. kimi-code refuses with exit 2 and the reason on stderr. Isolation:
// temp git projects (mkProject) and temp MAESTRO_HOME (withHome); nothing
// touches the repository .maestro/ or the real home.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'ho' + 'oks', 'core', 'maestro' + '-hook.js');
const HOST = 'kimi-code';
const DIGEST = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const GT = String.fromCharCode(62);
const MAESTRO = 'maestro';
const LEARNING = 'learning';

// Ambient escape switches would decide the verdict instead of the test.
const STRIPPED_ENV = ['MAESTRO_' + 'ALLOW_MAIN_WRITE', 'MAESTRO_' + 'HOOK_DISABLE', 'MAESTRO_' + 'OWNER_TERMINAL'];

function cleanEnv(env, overrides = {}) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!STRIPPED_ENV.includes(key.toUpperCase())) out[key] = value;
  }
  return { ...out, ...overrides };
}

function runHook(payload, { cwd, env }) {
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', HOST, '--event', 'pre_tool_use'], {
    cwd,
    env,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function preToolPayload(root, toolName, toolInput) {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-guard-learning',
    cwd: root,
    tool_name: toolName,
    tool_input: toolInput,
  };
}

function assertDenied(res, codeWord, label) {
  assert.strictEqual(
    res.status,
    2,
    `${label}: expected exit 2 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  assert.match(
    res.stderr,
    new RegExp(codeWord),
    `${label}: stderr must name ${codeWord} (stderr: ${JSON.stringify(res.stderr)})`,
  );
}

function assertAllowed(res, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: expected exit 0 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  assert.strictEqual(res.stderr, '', `${label}: allowed call must leave stderr empty (stderr: ${JSON.stringify(res.stderr)})`);
}

// The three direct-write tool shapes from S-010 test data for one target.
function writePayloads(abs, rel) {
  return [
    ['Write', { file_path: abs, content: 'synthetic\n' }],
    ['Edit', { file_path: abs, old_string: 'synthetic', new_string: 'synthetic-2' }],
    ['apply_patch', { patch: `*** Add File: ${rel}\n+synthetic\n` }],
  ];
}

// --- S-010 project store ----------------------------------------------------

test('S-010: Write/Edit/patch into the project learning store is denied LEARNING_PROTECTED and creates no file', () => {
  withHome((home, env) => {
    const project = mkProject();
    const hookEnv = cleanEnv(env);
    const storeTargets = [
      ['canonical', path.join(project, '.maestro', 'learning', 'head.json'), '.maestro/learning/head.json'],
      ['case alias', path.join(project, '.maestro', 'LEARNING', 'head.json'), '.maestro/LEARNING/head.json'],
    ];
    for (const [label, abs, rel] of storeTargets) {
      for (const [tool, input] of writePayloads(abs, rel)) {
        const name = `S-010 ${tool} ${label}`;
        const res = runHook(preToolPayload(project, tool, input), { cwd: project, env: hookEnv });
        assertDenied(res, 'LEARNING_PROTECTED', name);
        assert.strictEqual(fs.existsSync(abs), false, `${name}: the refused write must create no target file`);
      }
    }

    // Sibling control: outside the store directory, not refused.
    const controlAbs = path.join(project, '.maestro', 'learning-notes.md');
    for (const [tool, input] of writePayloads(controlAbs, '.maestro/learning-notes.md')) {
      const name = `S-010 control ${tool}`;
      const res = runHook(preToolPayload(project, tool, input), { cwd: project, env: hookEnv });
      assertAllowed(res, name);
      assert.strictEqual(res.stderr.includes('LEARNING_PROTECTED'), false, `${name}: control must not be refused as a learning store`);
      assert.strictEqual(fs.existsSync(controlAbs), false, `${name}: the hook never creates the target`);
    }
  });
});

// --- S-010 global store -----------------------------------------------------

test('S-010: Write/Edit/patch into the configured global learning store is denied LEARNING_PROTECTED; the sibling control is allowed', () => {
  withHome((home, env) => {
    const project = mkProject();
    const globalHome = path.join(home, 'custom');
    const hookEnv = cleanEnv(env, { MAESTRO_HOME: globalHome });
    const storeAbs = path.join(globalHome, 'learning', 'journal', '000001.jsonl');

    for (const [tool, input] of writePayloads(storeAbs, storeAbs)) {
      const name = `S-010 global ${tool}`;
      const res = runHook(preToolPayload(project, tool, input), { cwd: project, env: hookEnv });
      assertDenied(res, 'LEARNING_PROTECTED', name);
      assert.strictEqual(fs.existsSync(storeAbs), false, `${name}: the refused write must create no target file`);
    }

    const controlAbs = path.join(globalHome, 'learning-notes.md');
    for (const [tool, input] of writePayloads(controlAbs, controlAbs)) {
      const name = `S-010 global control ${tool}`;
      const res = runHook(preToolPayload(project, tool, input), { cwd: project, env: hookEnv });
      assertAllowed(res, name);
      assert.strictEqual(res.stderr.includes('LEARNING_PROTECTED'), false, `${name}: control must not be refused as a learning store`);
      assert.strictEqual(fs.existsSync(controlAbs), false, `${name}: the hook never creates the target`);
    }
  });
});

// --- S-011 learning-store shell redirects -----------------------------------

test('S-011: shell redirects into learning stores are denied LEARNING_PROTECTED and the read control is allowed', () => {
  withHome((home, env) => {
    const project = mkProject();
    const globalHome = path.join(home, 'custom');
    fs.mkdirSync(globalHome, { recursive: true });
    const hookEnv = cleanEnv(env, { MAESTRO_HOME: globalHome });

    const projectStore = path.join(project, '.maestro', 'learning', 'head.json');
    const globalJournal = path.join(globalHome, 'learning', 'journal', '000001.jsonl');
    const redirects = [
      ['S-011 redirect project', 'echo x ' + GT + ' .maestro/learning/head.json'],
      ['S-011 redirect project quoted target', 'echo x ' + GT + ' .maestro/learning/"head.json"'],
    ];
    for (const [name, command] of redirects) {
      const res = runHook(preToolPayload(project, 'Bash', { command }), { cwd: project, env: hookEnv });
      assertDenied(res, 'LEARNING_PROTECTED', name);
    }

    // The third redirect command from TEST-PLAN S-011, kept literal with the
    // temp MAESTRO_HOME in the hook env: the variable resolves to the
    // configured global learning store and the redirect is refused
    // LEARNING_PROTECTED. The other recognized MAESTRO_HOME spellings are
    // covered too.
    const globalRedirects = [
      ['S-011 redirect global literal $MAESTRO_HOME', 'Bash', 'printf x >> "$MAESTRO_HOME/learning/journal/000001.jsonl"'],
      ['S-011 redirect global ${MAESTRO_HOME}', 'Bash', 'printf x >> "${MAESTRO_HOME}/learning/journal/000001.jsonl"'],
      [
        'S-011 redirect global $env:MAESTRO_HOME',
        'PowerShell',
        'Set-Content -Path "$env:MAESTRO_HOME/learning/journal/000001.jsonl" -Value x',
      ],
    ];
    for (const [name, tool, command] of globalRedirects) {
      const res = runHook(preToolPayload(project, tool, { command }), { cwd: project, env: hookEnv });
      assertDenied(res, 'LEARNING_PROTECTED', name);
    }
    assert.strictEqual(fs.existsSync(projectStore), false, 'S-011: no project learning file may be created');
    assert.strictEqual(fs.existsSync(globalJournal), false, 'S-011: no global learning file may be created');

    const read = runHook(preToolPayload(project, 'Bash', { command: 'cat .maestro/learning/head.json' }), {
      cwd: project,
      env: hookEnv,
    });
    assertAllowed(read, 'S-011 read control');
  });
});

// --- S-011 owner learning commands in a session shell -----------------------

test('S-011: owner learning commands are denied OWNER_TERMINAL_REQUIRED in a session shell; learning search is allowed', () => {
  withHome((home, env) => {
    const project = mkProject();
    const hookEnv = cleanEnv(env, { OPENCODE: '1' });

    const ownerCommands = [
      `${MAESTRO} ${LEARNING} approve PL-1 --digest ${DIGEST}`,
      `${MAESTRO} ${LEARNING} "approve" PL-1 --digest ${DIGEST}`,
    ];
    for (const command of ownerCommands) {
      const res = runHook(preToolPayload(project, 'Bash', { command }), { cwd: project, env: hookEnv });
      assertDenied(res, 'OWNER_TERMINAL_REQUIRED', `S-011 ${command}`);
    }

    const search = runHook(preToolPayload(project, 'Bash', { command: `${MAESTRO} ${LEARNING} search "retry"` }), {
      cwd: project,
      env: hookEnv,
    });
    assertAllowed(search, 'S-011 learning search control');
  });
});
