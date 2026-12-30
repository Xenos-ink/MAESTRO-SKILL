'use strict';

// Antigravity hooks adapter tests: installer (.agents/hooks.json), doctor,
// camelCase payload normalization, PreInvocation debouncing, PreToolUse
// guard/deny format, PostToolUse audit, and Stop checkpointing.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, runCli, withHome } = require('./helpers.js');

const HOOK_ENTRY = path.resolve(__dirname, '..', 'hooks', 'core', 'maestro-hook.js');

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function runHook(event, payload, cwd, env) {
  return spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'antigravity', '--event', event], {
    input: JSON.stringify(payload),
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

function initProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, res.stderr);
  return proj;
}

test('antigravity install writes .agents/hooks.json, preserves foreign hooks, and removes cleanly', () => {
  withHome((_home, env) => {
    const proj = initProject(env);
    const foreign = {
      'lint-checker': {
        PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh', timeout: 10 }] }],
      },
    };
    const hooksFile = path.join(proj, '.agents', 'hooks.json');
    writeFile(hooksFile, JSON.stringify(foreign, null, 2));

    const install = runCli(['hooks', 'install', '--host', 'antigravity'], { cwd: proj, env });
    assert.strictEqual(install.status, 0, install.stderr);

    const doc = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    assert.deepStrictEqual(doc['lint-checker'], foreign['lint-checker']);
    assert.ok(doc.maestro, 'expected top-level "maestro" hook object');

    for (const flat of ['SessionStart', 'PreInvocation', 'Stop']) {
      assert.ok(Array.isArray(doc.maestro[flat]) && doc.maestro[flat].length === 1, `${flat} should be a 1-item flat array`);
      assert.strictEqual(doc.maestro[flat][0].type, 'command');
      assert.ok(doc.maestro[flat][0].command.includes('--host antigravity'));
    }
    for (const grouped of ['PreToolUse', 'PostToolUse']) {
      assert.ok(Array.isArray(doc.maestro[grouped]) && doc.maestro[grouped].length === 1, `${grouped} should be a 1-item grouped array`);
      assert.ok(typeof doc.maestro[grouped][0].matcher === 'string' && doc.maestro[grouped][0].matcher.length > 0);
      assert.ok(Array.isArray(doc.maestro[grouped][0].hooks) && doc.maestro[grouped][0].hooks.length === 1);
      assert.ok(doc.maestro[grouped][0].hooks[0].command.includes('--host antigravity'));
    }

    const doctor = runCli(['doctor', '--json'], { cwd: proj, env });
    assert.strictEqual(doctor.status, 0, doctor.stderr);
    const entry = JSON.parse(doctor.stdout).hosts.find((r) => r.host === 'antigravity');
    assert.strictEqual(entry.state, 'installed');

    const remove = runCli(['hooks', 'remove', '--host', 'antigravity'], { cwd: proj, env });
    assert.strictEqual(remove.status, 0, remove.stderr);
    const afterRemove = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    assert.strictEqual(afterRemove.maestro, undefined);
    assert.deepStrictEqual(afterRemove['lint-checker'], foreign['lint-checker']);
  });
});

test('antigravity SessionStart emits injectSteps.systemMessage and resets delegation to native', () => {
  withHome((_home, env) => {
    const proj = initProject(env);
    const res = runHook('session_start', { conversationId: 'conv-1', cwd: proj }, proj, env);
    assert.strictEqual(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.ok(Array.isArray(out.injectSteps) && out.injectSteps.length === 1);
    assert.ok(typeof out.injectSteps[0].systemMessage.systemMessage === 'string');
    assert.ok(out.injectSteps[0].systemMessage.systemMessage.includes('MAESTRO'));
  });
});

test('antigravity PreInvocation injects on invocationNum 0 and is silent on invocationNum > 0', () => {
  withHome((_home, env) => {
    const proj = initProject(env);
    const first = runHook('user_prompt_submit', { conversationId: 'conv-1', invocationNum: 0, cwd: proj }, proj, env);
    assert.strictEqual(first.status, 0, first.stderr);
    const out = JSON.parse(first.stdout);
    assert.ok(out.injectSteps[0].systemMessage.systemMessage.includes('MAESTRO delegation: native'));

    const second = runHook('user_prompt_submit', { conversationId: 'conv-1', invocationNum: 1, cwd: proj }, proj, env);
    assert.strictEqual(second.status, 0, second.stderr);
    assert.strictEqual(second.stdout, '');
  });
});

test('antigravity PreToolUse enforces product-code guard and subagent brief using camelCase toolCall payloads', () => {
  withHome((_home, env) => {
    const proj = initProject(env);

    // 1. Product write via write_to_file (TargetFile) -> deny
    const denyWrite = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't1', name: 'write_to_file', args: { TargetFile: path.join(proj, 'src', 'app.js'), CodeContent: 'x' } },
      },
      proj,
      env,
    );
    assert.strictEqual(denyWrite.status, 0);
    const denyWriteJson = JSON.parse(denyWrite.stdout);
    assert.strictEqual(denyWriteJson.decision, 'deny');
    assert.ok(denyWriteJson.reason.includes('MAIN_AGENT_PRODUCT_WRITE'));

    // 2. Write to .maestro/project/notes.md via write_file (Path) -> allow
    const allowNotes = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't2', name: 'write_file', args: { Path: path.join(proj, '.maestro', 'project', 'notes.md'), Content: 'ok' } },
      },
      proj,
      env,
    );
    assert.strictEqual(allowNotes.status, 0);
    assert.strictEqual(allowNotes.stdout, '');

    // 3. Write to CLI-only .maestro/project/state.json -> deny
    const denyState = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't3', name: 'replace_file_content', args: { TargetFile: path.join(proj, '.maestro', 'project', 'state.json') } },
      },
      proj,
      env,
    );
    assert.strictEqual(denyState.status, 0);
    assert.strictEqual(JSON.parse(denyState.stdout).decision, 'deny');
    assert.ok(JSON.parse(denyState.stdout).reason.includes('CLI_ONLY_FILE'));

    // 4. Shell redirect via run_command (CommandLine) -> deny; git status -> allow
    const denyShell = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't4', name: 'run_command', args: { CommandLine: 'echo hi > src/app.js' } },
      },
      proj,
      env,
    );
    assert.strictEqual(denyShell.status, 0);
    assert.strictEqual(JSON.parse(denyShell.stdout).decision, 'deny');
    assert.ok(JSON.parse(denyShell.stdout).reason.includes('MAIN_AGENT_PRODUCT_WRITE'));

    const allowShell = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't5', name: 'run_command', args: { CommandLine: 'git status' } },
      },
      proj,
      env,
    );
    assert.strictEqual(allowShell.status, 0);
    assert.strictEqual(allowShell.stdout, '');

    // 5. invoke_subagent without a maestro brief -> deny; with a brief -> allow
    const denySubagent = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't6', name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: 'Inspect src/' } },
      },
      proj,
      env,
    );
    assert.strictEqual(denySubagent.status, 0);
    assert.strictEqual(JSON.parse(denySubagent.stdout).decision, 'deny');
    assert.ok(JSON.parse(denySubagent.stdout).reason.includes('SUBAGENT_WITHOUT_BRIEF'));

    const briefRel = '.maestro/session/briefs/research.md';
    writeFile(path.join(proj, briefRel), '# Brief — task research (tier light)\n');
    const allowSubagent = runHook(
      'pre_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't7', name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: `Follow ${briefRel}` } },
      },
      proj,
      env,
    );
    assert.strictEqual(allowSubagent.status, 0);
    assert.strictEqual(allowSubagent.stdout, '');
  });
});

test('antigravity PostToolUse records audit lines including error failures, and Stop writes checkpoint', () => {
  withHome((_home, env) => {
    const proj = initProject(env);

    const postOk = runHook(
      'post_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        toolCall: { id: 't1', name: 'write_to_file', args: { TargetFile: path.join(proj, 'src', 'a.js') } },
      },
      proj,
      env,
    );
    assert.strictEqual(postOk.status, 0);

    const postErr = runHook(
      'post_tool_use',
      {
        conversationId: 'conv-1',
        cwd: proj,
        error: 'exit status 1',
        toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'npm test' } },
      },
      proj,
      env,
    );
    assert.strictEqual(postErr.status, 0);

    const changes = fs
      .readFileSync(path.join(proj, '.maestro', 'audit', 'changes.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.strictEqual(changes.length, 2);
    assert.strictEqual(changes[0].tool, 'write_to_file');
    assert.strictEqual(changes[0].ok, true);
    assert.strictEqual(changes[1].tool, 'run_command');
    assert.strictEqual(changes[1].ok, false);

    // Stop with continuationActive: true skips checkpoint
    const stopSkip = runHook('stop', { conversationId: 'conv-1', continuationActive: true, cwd: proj }, proj, env);
    assert.strictEqual(stopSkip.status, 0);
    const compactDir = path.join(proj, '.maestro', 'archive', 'compact');
    assert.strictEqual(fs.existsSync(compactDir) ? fs.readdirSync(compactDir).length : 0, 0);

    // Stop with continuationActive: false writes checkpoint
    const stopRun = runHook('stop', { conversationId: 'conv-1', continuationActive: false, cwd: proj }, proj, env);
    assert.strictEqual(stopRun.status, 0);
    assert.ok(fs.readdirSync(compactDir).some((f) => f.endsWith('.json')));
  });
});

test('antigravity refuses the owner-only delegation switches on run_command', () => {
  withHome((_home, env) => {
    const proj = initProject(env);
    const runCommand = (command) =>
      runHook(
        'pre_tool_use',
        { conversationId: 'conv-1', cwd: proj, toolCall: { id: 'g1', name: 'run_command', args: { CommandLine: command } } },
        proj,
        env,
      );

    for (const command of ['maestro -d', 'maestro -h -d', 'maestro -hd', 'maestro --delegate', 'maestro delegation native']) {
      const res = runCommand(command);
      assert.strictEqual(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.decision, 'deny', `${command}: must be denied`);
      assert.ok(out.reason.includes('OWNER_ESCAPE'), `${command}: ${out.reason}`);
    }
    // The ordinary delegated command is not an owner switch.
    const normal = runCommand('maestro delegate --contract .maestro/notes/c.json --tier heavy');
    assert.strictEqual(normal.status, 0, normal.stderr);
    assert.strictEqual(normal.stdout, '');
  });
});

test('antigravity PreInvocation ignores /maestro -d on all invocationNum values (ADR-009)', () => {
  withHome((_home, env) => {
    const proj = initProject(env);
    const historyFile = path.join(proj, '.maestro', 'project', 'history.jsonl');
    const grantsFile = path.join(proj, '.maestro', 'session', 'grants.json');
    const grants = () => {
      if (!fs.existsSync(historyFile)) return 0;
      return fs.readFileSync(historyFile, 'utf8').split('\n').filter((l) => l.includes('DELEGATION_GRANTED')).length;
    };
    const prompt = (payload) =>
      runHook('user_prompt_submit', { conversationId: 'conv-1', cwd: proj, prompt: '/maestro -d', ...payload }, proj, env);

    // Chat /maestro -d never grants CLI delegation regardless of invocationNum.
    assert.strictEqual(prompt({ invocationNum: '1' }).status, 0);
    assert.strictEqual(grants(), 0, 'a string follow-up never grants');
    assert.strictEqual(prompt({}).status, 0);
    assert.strictEqual(grants(), 0, 'a missing invocationNum never grants');
    assert.strictEqual(prompt({ invocationNum: 1 }).status, 0);
    assert.strictEqual(grants(), 0, 'a numeric follow-up never grants');

    const first = prompt({ invocationNum: 0 });
    assert.strictEqual(first.status, 0, first.stderr);
    assert.strictEqual(grants(), 0, 'invocationNum 0 never records a chat grant');
    assert.strictEqual(fs.existsSync(grantsFile), false, 'grants.json must not be created');
    const sessionRes = runCli(['session'], { cwd: proj, env });
    assert.strictEqual(sessionRes.status, 0, sessionRes.stderr);
    assert.strictEqual(JSON.parse(sessionRes.stdout).delegation, 'native');
  });
});
