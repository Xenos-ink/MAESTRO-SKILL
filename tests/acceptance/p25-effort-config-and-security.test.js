'use strict';

// Acceptance tests for PHASE-02 — MAESTRO Effort configuration, precedence,
// init inheritance, mission shelve/resume continuity, owner-terminal security,
// CLI_ONLY_FILE protection, tamper rejection, hook emission/debouncing, and
// read-only monitor visibility (ADR-012, ADR-004).
// Written test-first in PHASE-01: fails against pre-PHASE-02 code until
// lib/core/effort.js, lib/commands/effort.js, guards, hooks, and monitor land.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const MONITOR_DIR = path.join(repoRoot, 'lib', 'monitor');

const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });
const effortPath = (root) => path.join(root, '.maestro', 'project', 'effort.json');
const statePath = (root) => path.join(root, '.maestro', 'project', 'state.json');
const historyPath = (root) => path.join(root, '.maestro', 'project', 'history.jsonl');
const globalConfigPath = (home) => path.join(home, 'config.json');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function assertGateRefusal(res, code, label) {
  assert.strictEqual(res.status, 3, `${label}: expected exit 3, got ${res.status}; stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes(code), `${label}: stderr must include ${code}; got ${res.stderr}`);
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => {
    runOk(root, env, ['init']);
    return fn(root, home, env);
  });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function put(root, rel, text) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// Verify history.jsonl hash chain and state.json head/seq agreement.
function assertHistoryChain(root) {
  const lines = readJsonl(historyPath(root));
  assert.ok(lines.length >= 1, 'history.jsonl must contain at least one line');
  let prev = null;
  for (let i = 0; i < lines.length; i += 1) {
    const entry = lines[i];
    const { sha, ...fields } = entry;
    assert.strictEqual(entry.seq, i + 1, `history seq at index ${i}`);
    assert.strictEqual(entry.prev_sha, prev, `history prev_sha link at seq ${entry.seq}`);
    assert.strictEqual(sha, sha256Hex(JSON.stringify(fields)), `history sha integrity at seq ${entry.seq}`);
    prev = sha;
  }
  const st = readJson(statePath(root));
  assert.strictEqual(st.history_head, prev, 'state.json history_head matches last history sha');
  assert.strictEqual(st.history_seq, lines.length, 'state.json history_seq matches history line count');
  return lines;
}

function assertVerifiedEffortFile(root, expectedLevel) {
  const file = effortPath(root);
  assert.ok(fs.existsSync(file), '.maestro/project/effort.json must exist');
  const rawBytes = fs.readFileSync(file);
  const record = JSON.parse(rawBytes.toString('utf8'));
  assert.strictEqual(record.effort, expectedLevel, `project/effort.json effort must be ${expectedLevel}`);
  assert.strictEqual(record.set_by, 'owner-terminal', 'project/effort.json set_by must be owner-terminal');
  assert.ok(typeof record.ts === 'string' && !Number.isNaN(Date.parse(record.ts)), 'project/effort.json ts must be an ISO timestamp');

  const lines = assertHistoryChain(root);
  const effortEvents = lines.filter((line) => line.type === 'EFFORT_CHANGED');
  assert.ok(effortEvents.length >= 1, 'history.jsonl must contain at least one EFFORT_CHANGED event');
  const latest = effortEvents[effortEvents.length - 1];
  const fileSha = sha256Hex(rawBytes);
  assert.strictEqual(
    latest.data && latest.data.effort_sha256,
    fileSha,
    'latest EFFORT_CHANGED data.effort_sha256 must match sha256(project/effort.json bytes)',
  );
  return { record, event: latest, fileSha };
}

function runHook(host, event, root, env, payload) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', event], {
    cwd: root,
    env: agentEnv(env),
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `${host} ${event} hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function preTool(root, env, toolName, toolInput, extra = {}) {
  return runHook('claude-code', 'pre_tool_use', root, env, {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-effort',
    tool_name: toolName,
    tool_input: toolInput,
    ...extra,
  });
}

function expectDeny(res, code, label) {
  assert.notStrictEqual(res.stdout.trim(), '', `${label}: expected deny JSON with ${code}`);
  const out = JSON.parse(res.stdout);
  assert.strictEqual(out.decision, 'block', `${label}: expected decision "block", got ${res.stdout}`);
  assert.ok(String(out.reason || '').includes(code), `${label}: expected reason containing ${code}, got ${out.reason}`);
}

function expectAllow(res, label) {
  const raw = res.stdout.trim();
  if (!raw) return;
  const out = JSON.parse(raw);
  assert.notStrictEqual(out.decision, 'block', `${label}: expected allow, got ${raw}`);
}

function hookContextText(res) {
  const raw = res.stdout.trim();
  if (!raw) return '';
  const parsed = JSON.parse(raw);
  if (typeof parsed.context === 'string') return parsed.context;
  if (parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput.additionalContext === 'string') {
    return parsed.hookSpecificOutput.additionalContext;
  }
  if (Array.isArray(parsed.injectSteps) && parsed.injectSteps[0] && parsed.injectSteps[0].systemMessage) {
    return String(parsed.injectSteps[0].systemMessage.systemMessage || '');
  }
  return raw;
}

function readEffortJson(root, env, args = ['effort', '--json']) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

// --- (1) Default effort when unconfigured is 'medium' ----------------------

test('(1) default effort when unconfigured is medium inside and outside a project', () => {
  const bareDir = mkProject();
  withHome((_home, env) => {
    const outPlain = runOk(bareDir, env, ['effort']);
    assert.match(outPlain.stdout, /\bmedium\b/i, 'bare maestro effort defaults to medium');

    const outStatus = runOk(bareDir, env, ['effort', 'status']);
    assert.match(outStatus.stdout, /\bmedium\b/i, 'maestro effort status defaults to medium');

    assert.strictEqual(readEffortJson(bareDir, env, ['effort', '--json']).effort, 'medium');
    assert.strictEqual(readEffortJson(bareDir, env, ['effort', 'status', '--json']).effort, 'medium');

    // Invalid effort level is rejected as a usage error (exit 2).
    const invalid = runCli(['effort', 'extreme'], { cwd: bareDir, env });
    assert.strictEqual(invalid.status, 2, `invalid effort level must exit 2, got ${invalid.status}; stderr: ${invalid.stderr}`);
  });

  inProject((root, _home, env) => {
    assert.strictEqual(readEffortJson(root, env, ['effort', '--json']).effort, 'medium');
    assert.strictEqual(readEffortJson(root, env, ['effort', 'status', '--json']).effort, 'medium');
    assert.match(runOk(root, env, ['effort']).stdout, /\bmedium\b/i);
  });
});

// --- (2) Global effort and wizard persistence ------------------------------

test('(2) global effort writes MAESTRO_HOME/config.json and survives config wizard and reset', () => {
  const root = mkProject();
  withHome((home, env) => {
    const cfgFile = globalConfigPath(home);

    for (const level of ['low', 'medium', 'high', 'max']) {
      runOk(root, env, ['effort', level, '--global']);
      assert.ok(fs.existsSync(cfgFile), 'global config.json must exist after --global');
      assert.strictEqual(readJson(cfgFile).effort, level, `config.json effort must equal ${level}`);
      assert.strictEqual(readEffortJson(root, env, ['effort', '--json']).effort, level);
    }

    runOk(root, env, ['effort', 'high', '--global']);
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);
    assert.strictEqual(readJson(cfgFile).effort, 'high', 'config wizard --answer must preserve global effort');
    assert.strictEqual(readJson(cfgFile).wizard_completed, true);

    runOk(root, env, ['config', '--reset-wizard']);
    assert.strictEqual(readJson(cfgFile).effort, 'high', 'config --reset-wizard must preserve global effort');
    assert.strictEqual(readJson(cfgFile).wizard_completed, false);

    // Completing the wizard again still keeps global effort intact.
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);
    assert.strictEqual(readJson(cfgFile).effort, 'high', 'second config wizard --answer must preserve global effort');
  });
});

// --- (3) Project effort, EFFORT_CHANGED hash chain, read-only anywhere -----

test('(3) project effort writes effort.json backed by chained EFFORT_CHANGED and read-only commands work in agent sessions', () => {
  inProject((root, _home, env) => {
    runOk(root, env, ['effort', 'high', '--note', 'complex migration']);
    const { record } = assertVerifiedEffortFile(root, 'high');
    assert.strictEqual(record.note, 'complex migration', 'project/effort.json must record --note');

    // Without --note, optional note is omitted or null while core fields remain intact.
    runOk(root, env, ['effort', 'low']);
    const after = assertVerifiedEffortFile(root, 'low');
    assert.ok(
      after.record.note === undefined || after.record.note === null,
      'project/effort.json without --note must not carry the stale previous note',
    );

    // Read-only commands work inside an agent session (CLAUDECODE=1) both in and out of a project.
    for (const args of [['effort'], ['effort', 'status'], ['effort', '--json'], ['effort', 'status', '--json']]) {
      const res = runCli(args, { cwd: root, env: agentEnv(env) });
      assert.strictEqual(res.status, 0, `agent-session maestro ${args.join(' ')} must exit 0; stderr: ${res.stderr}`);
    }
    assert.strictEqual(readEffortJson(root, agentEnv(env), ['effort', '--json']).effort, 'low');
    assert.strictEqual(readEffortJson(root, agentEnv(env), ['effort', 'status', '--json']).effort, 'low');

    const outside = mkProject();
    const outRes = runCli(['effort', 'status', '--json'], { cwd: outside, env: agentEnv(env) });
    assert.strictEqual(outRes.status, 0, `agent-session read-only outside project must exit 0; stderr: ${outRes.stderr}`);
    assert.strictEqual(JSON.parse(outRes.stdout).effort, 'medium');
  });
});

// --- (4) Precedence and tampered/unbacked effort.json rejection ------------

test('(4) precedence is verified project/effort.json > global config.json > medium; tampered or unbacked file is ignored with warning', () => {
  // Unbacked file with no global config -> falls back to 'medium' and warns.
  inProject((root, home, env) => {
    // Remove init's effort.json? No — overwrite it with a forged level so hash no longer matches.
    const original = fs.readFileSync(effortPath(root), 'utf8');
    put(
      root,
      '.maestro/project/effort.json',
      `${JSON.stringify({ effort: 'max', set_by: 'owner-terminal', ts: new Date().toISOString() }, null, 2)}\n`,
    );

    const tamperedJson = readEffortJson(root, env, ['effort', '--json']);
    assert.strictEqual(tamperedJson.effort, 'medium', 'tampered project/effort.json must fall back to medium when global is unset');
    assert.ok(tamperedJson.ignored, 'maestro effort --json must report ignored warning for tampered effort.json');

    const tamperedStatus = runOk(root, env, ['effort', 'status']);
    assert.match(tamperedStatus.stdout, /\bmedium\b/i, 'effort status falls back to medium');
    assert.match(tamperedStatus.stdout, /ignored/i, 'effort status reports ignored warning');

    // Setting global effort to 'low' makes tampered project/effort.json fall back to global 'low'.
    runOk(root, env, ['effort', 'low', '--global']);
    assert.strictEqual(readJson(globalConfigPath(home)).effort, 'low');
    const fallbackGlobal = readEffortJson(root, env, ['effort', '--json']);
    assert.strictEqual(fallbackGlobal.effort, 'low', 'tampered project/effort.json must fall back to global config.json effort');
    assert.ok(fallbackGlobal.ignored, 'ignored warning remains set while project/effort.json is tampered');

    // Restoring exact original bytes restores verified project/effort.json precedence over global.
    fs.writeFileSync(effortPath(root), original);
    const restoredJson = readEffortJson(root, env, ['effort', '--json']);
    assert.strictEqual(restoredJson.effort, 'medium', 'restored verified project/effort.json beats global config.json');
    assert.ok(!restoredJson.ignored, 'no ignored warning once file matches EFFORT_CHANGED hash');

    // Explicit verified project override beats global in either direction.
    runOk(root, env, ['effort', 'max']);
    assert.strictEqual(readEffortJson(root, env, ['effort', '--json']).effort, 'max', 'verified project max beats global low');

    // Missing project/effort.json falls back to global config.json.
    fs.rmSync(effortPath(root), { force: true });
    assert.strictEqual(readEffortJson(root, env, ['effort', '--json']).effort, 'low', 'missing project/effort.json falls back to global low');

    // Unbacked project/effort.json without a matching EFFORT_CHANGED event is also ignored.
    const freshRoot = mkProject();
    fs.mkdirSync(path.join(freshRoot, '.maestro', 'project'), { recursive: true });
    put(
      freshRoot,
      '.maestro/project/effort.json',
      `${JSON.stringify({ effort: 'max', set_by: 'owner-terminal', ts: new Date().toISOString() }, null, 2)}\n`,
    );
    const unbacked = readEffortJson(freshRoot, env, ['effort', '--json']);
    assert.strictEqual(unbacked.effort, 'low', 'unbacked project/effort.json without history event must fall back to global low');
    assert.ok(unbacked.ignored, 'unbacked project/effort.json must report ignored warning');
  });
});

// --- (5) maestro init inheritance ------------------------------------------

test('(5) maestro init inherits global effort (or medium) into project/effort.json with chained EFFORT_CHANGED', () => {
  // Default unconfigured -> medium.
  const defaultRoot = mkProject();
  withHome((_home, env) => {
    runOk(defaultRoot, env, ['init']);
    assertVerifiedEffortFile(defaultRoot, 'medium');
    assert.strictEqual(readEffortJson(defaultRoot, env).effort, 'medium');
  });

  // Global configured -> inherited level.
  const highRoot = mkProject();
  withHome((_home, env) => {
    runOk(highRoot, env, ['effort', 'high', '--global']);
    runOk(highRoot, env, ['init']);
    assertVerifiedEffortFile(highRoot, 'high');
    assert.strictEqual(readEffortJson(highRoot, env).effort, 'high');

    // Changing global later does not retroactively change an already-initialized project.
    runOk(highRoot, env, ['effort', 'low', '--global']);
    assert.strictEqual(readEffortJson(highRoot, env).effort, 'high', 'initialized project keeps its inherited effort');
  });
});

// --- (6) mission shelve and resume preserve effective effort ---------------

test('(6) mission shelve and resume preserve effective effort and keep an untouched fresh mission discardable', () => {
  inProject((root, _home, env) => {
    runOk(root, env, ['effort', 'max']);
    assertVerifiedEffortFile(root, 'max');

    put(root, '.maestro/project/GOAL.md', '# GOAL\n\nAlpha mission.\n');
    runOk(root, env, ['mission', 'shelve', 'alpha', '--by', 'owner', '--note', 'pause alpha']);

    // Fresh mission inherits effective effort from the outgoing mission (not global default).
    assertVerifiedEffortFile(root, 'max');
    assert.strictEqual(readEffortJson(root, env).effort, 'max', 'shelved project leaves effective effort max on fresh mission');

    // Resuming alpha from an untouched fresh mission (with project/effort.json present)
    // discards the fresh mission instead of shelving it as touched.
    const resumed = runOk(root, env, ['mission', 'resume', 'alpha', '--by', 'owner', '--note', 'resume alpha']);
    assert.match(resumed.stdout, /fresh mission was discarded/i, 'project/effort.json must not make an untouched fresh mission look touched');
    assert.strictEqual(runOk(root, env, ['mission', 'list']).stdout.trim(), 'maestro: no shelved missions');
    assertVerifiedEffortFile(root, 'max');

    // Changing effective effort to low, shelving beta, and resuming alpha preserves low.
    runOk(root, env, ['mission', 'shelve', 'alpha', '--by', 'owner', '--note', 're-shelve alpha']);
    runOk(root, env, ['effort', 'low']);
    assertVerifiedEffortFile(root, 'low');

    runOk(root, env, ['mission', 'resume', 'alpha', '--by', 'owner', '--note', 'resume alpha under low']);
    assertVerifiedEffortFile(root, 'low');
    assert.strictEqual(readEffortJson(root, env).effort, 'low', 'mission resume must preserve current effective effort low');
  });
});

// --- (7) Security: OWNER_TERMINAL_REQUIRED and CLI_ONLY_FILE ---------------

test('(7) mutating maestro effort refuses OWNER_TERMINAL_REQUIRED in agent sessions and guard enforces OWNER_ONLY and CLI_ONLY_FILE', () => {
  inProject((root, home, env) => {
    const beforeLocal = fs.readFileSync(effortPath(root), 'utf8');
    const beforeHistoryCount = readJsonl(historyPath(root)).length;

    // CLI refuses local mutation inside an agent session.
    const cliLocal = runCli(['effort', 'low'], { cwd: root, env: agentEnv(env) });
    assertGateRefusal(cliLocal, 'OWNER_TERMINAL_REQUIRED', 'CLI maestro effort low in agent session');
    assert.strictEqual(fs.readFileSync(effortPath(root), 'utf8'), beforeLocal, 'refused local mutation must not modify effort.json');
    assert.strictEqual(readJsonl(historyPath(root)).length, beforeHistoryCount, 'refused local mutation must not append history');

    // CLI refuses --global mutation inside an agent session.
    const cliGlobal = runCli(['effort', 'high', '--global'], { cwd: root, env: agentEnv(env) });
    assertGateRefusal(cliGlobal, 'OWNER_TERMINAL_REQUIRED', 'CLI maestro effort high --global in agent session');
    assert.strictEqual(fs.existsSync(globalConfigPath(home)), false, 'refused --global mutation must not create config.json');

    // guard.js OWNER_ONLY refuses mutating forms (including quoted subcommands/levels).
    for (const command of [
      'maestro effort low',
      'maestro effort "low"',
      "maestro 'effort' high --global",
      'maestro "effort" "max" --note "bump"',
    ]) {
      expectDeny(
        preTool(root, env, 'Bash', { command }),
        'OWNER_TERMINAL_REQUIRED',
        `guard OWNER_ONLY for: ${command}`,
      );
    }

    // guard.js allows read-only effort commands.
    for (const command of [
      'maestro effort',
      'maestro effort status',
      'maestro effort --json',
      'maestro effort status --json',
    ]) {
      expectAllow(
        preTool(root, env, 'Bash', { command }),
        `guard allows read-only: ${command}`,
      );
    }

    // guard.js refuses direct writes to .maestro/project/effort.json with CLI_ONLY_FILE.
    expectDeny(
      preTool(root, env, 'Write', { file_path: effortPath(root), content: '{"effort":"low"}' }),
      'CLI_ONLY_FILE',
      'main Write to effort.json',
    );
    expectDeny(
      preTool(
        root,
        env,
        'Write',
        { file_path: effortPath(root), content: '{"effort":"low"}' },
        { agent_id: 'sub-1' },
      ),
      'CLI_ONLY_FILE',
      'subagent Write to effort.json',
    );
    expectDeny(
      preTool(root, env, 'Bash', { command: 'echo "{}" > .maestro/project/effort.json' }),
      'CLI_ONLY_FILE',
      'shell redirect to effort.json',
    );
  });
});

// --- (8) Visibility: status, hooks, debounce, monitor --json, ADR-004 ------

test('(8) status, SessionStart, user_prompt_submit debounce, and monitor --json report effort cleanly without violating ADR-004', () => {
  inProject((root, _home, env) => {
    runOk(root, env, ['effort', 'high']);

    // maestro status reports effort.
    const st = runOk(root, env, ['status']);
    assert.match(st.stdout, /\beffort:\s*high\b/i, 'maestro status must report effective effort');

    // SessionStart reports effort across hosts.
    for (const [host, payload] of [
      ['claude-code', { hook_event_name: 'SessionStart', session_id: 'cc-eff', source: 'startup' }],
      ['codex', { hook_event_name: 'SessionStart', session_id: 'cx-eff', source: 'startup' }],
      ['antigravity', { conversationId: 'ag-eff' }],
    ]) {
      const res = runHook(host, 'session_start', root, env, payload);
      assert.match(hookContextText(res), /\beffort:\s*high\b/i, `${host} SessionStart must report effective effort`);
    }

    // user_prompt_submit emits initially, debounces repeat, re-emits once on effort change, debounces again.
    const p1 = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-eff-deb',
      prompt: 'first turn',
    });
    assert.match(hookContextText(p1), /\beffort:\s*high\b/i, 'first prompt emits effective effort');

    const p2 = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-eff-deb',
      prompt: 'second turn unchanged',
    });
    assert.strictEqual(p2.stdout.trim(), '', 'repeat prompt with unchanged effort must be silent');

    runOk(root, env, ['effort', 'low']);
    const p3 = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-eff-deb',
      prompt: 'after effort change',
    });
    assert.match(hookContextText(p3), /\beffort:\s*low\b/i, 'effort change must trigger one re-emission with new level');

    const p4 = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-eff-deb',
      prompt: 'repeat after effort change',
    });
    assert.strictEqual(p4.stdout.trim(), '', 'repeat after effort change must debounce again');

    // maestro monitor --json exposes effective effort cleanly.
    const mon = runOk(root, env, ['monitor', '--json']);
    const snap = JSON.parse(mon.stdout);
    const snapEffort =
      typeof snap.effort === 'string'
        ? snap.effort
        : snap.effort && typeof snap.effort === 'object'
          ? snap.effort.effort || snap.effort.level
          : null;
    assert.strictEqual(snapEffort, 'low', 'maestro monitor --json must report current effective effort');
  });

  // ADR-004: loading all lib/monitor/*.js modules must not pull in CLI state/effort loaders.
  const probeScript = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    `const dir = ${JSON.stringify(MONITOR_DIR)};`,
    'const files = [];',
    '(function walk(current) {',
    '  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {',
    '    const abs = path.join(current, entry.name);',
    '    if (entry.isDirectory()) walk(abs);',
    "    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(abs);",
    '  }',
    '})(dir);',
    'for (const file of files) require(file);',
    "process.stdout.write(Object.keys(require.cache).join('\\n'));",
  ].join('\n');
  const probe = spawnSync(process.execPath, ['-e', probeScript], { encoding: 'utf8' });
  assert.strictEqual(probe.status, 0, `lib/monitor modules must load cleanly; stderr: ${probe.stderr}`);
  const loaded = probe.stdout.split('\n').filter(Boolean);
  for (const forbidden of ['state.js', 'phases.js', 'setup.js', 'effort.js']) {
    const suffix = path.join('lib', 'core', forbidden);
    assert.deepStrictEqual(
      loaded.filter((file) => file.endsWith(suffix)),
      [],
      `ADR-004: lib/monitor must not load lib/core/${forbidden}`,
    );
  }
});
