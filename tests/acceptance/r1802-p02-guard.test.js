'use strict';

// PHASE-01 p01t1 — acceptance tests for PHASE-02 (guard and owner-only
// checks), review findings F-001, F-002, F-006, F-012, F-013, F-014 and
// F-021 of .maestro/review/20261215-1802/. Written test-first: every test case
// fails on the current code for the reason its finding states and passes once
// the finding's fix direction is implemented.
//
// Behaviour pinned (decisions and code words, not prose):
//   F-001  Shell commands that name an ancestor directory of a CLI-only file
//          or directory (project, session, evidence, evidence/<NN>/<task>) or
//          copy/move into one are denied CLI_ONLY_FILE for main and subagent
//          actors on claude-code and antigravity; ordinary .maestro/notes/,
//          .maestro/session/briefs/ and .maestro/session/analysis/ stay
//          allowed.
//   F-002  `maestro --hooks update|uninstall` and `node bin/maestro.js --hooks
//          uninstall` are denied OWNER_TERMINAL_REQUIRED on antigravity and
//          claude-code; `maestro --delegate --hooks mission shelve x` is
//          denied OWNER_TERMINAL_REQUIRED on claude-code (OWNER_ESCAPE or
//          OWNER_TERMINAL_REQUIRED on antigravity, where D-002 already denies
//          it); `maestro --hooks status` stays allowed.
//   F-006  Doctor reports a changed PreToolUse matcher as `broken` and a
//          host-wide `disableAllHooks` in .claude/settings.json or
//          .claude/settings.local.json as not `installed`; an untouched
//          install stays `installed`.
//   F-012  With .maestro/session/current.json = null, a D19 write tool
//          (WriteFile, create_file) is denied (GUARD_ERROR or a normal verdict),
//          never a silent allow.
//   F-013  post_tool_use in a directory without .maestro/ creates no .maestro/;
//          in an initialized project it still appends changes.jsonl.
//   F-014  zcode hooks install then remove leaves the user's hooks.enabled
//          false and the foreign Stop hook unchanged.
//   F-021  `maestro link` and `maestro unlink` require the owner's terminal:
//          with CLAUDECODE=1 they exit 3 OWNER_TERMINAL_REQUIRED, and the
//          guard denies them with OWNER_TERMINAL_REQUIRED in a session.
//
// Isolation: temp projects and temp MAESTRO_HOME via tests/helpers.js; temp
// HOME/prefix/cache and a stubbed lib/core/run.js in the CLI probe so no real
// npm or home directory is touched.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');
const guard = require('../../hooks/core/guard.js');
const doctor = require('../../hooks/doctor.js');
const installer = require('../../hooks/install.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const BIN_ENTRY = path.join(repoRoot, 'bin', 'maestro.js');
const RUN_MODULE = path.join(repoRoot, 'lib', 'core', 'run.js');

function verdict(tool, input, { root, host = 'claude-code', agent_id } = {}) {
  const payload = {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-r1802-p02-guard',
    cwd: root,
    tool_name: tool,
    tool_input: input,
    ...(agent_id ? { agent_id } : {}),
  };
  return guard.evaluate(payload, root, {}, { host });
}

function runHook(host, event, payload, { cwd, env }) {
  const childEnv = { ...env };
  delete childEnv.MAESTRO_ALLOW_MAIN_WRITE;
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', event], {
    cwd,
    env: childEnv,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function inspectState(proj) {
  return doctor.inspect(proj, 'claude-code').state;
}

// --- F-001 -------------------------------------------------------------------

test('F-001: rm -rf and other writes through a CLI-only ancestor directory are denied CLI_ONLY_FILE', () => {
  const root = mkProject();
  fs.mkdirSync(path.join(root, '.maestro', 'project'), { recursive: true });
  fs.writeFileSync(path.join(root, '.maestro', 'project', 'state.json'), '{}\n');
  fs.mkdirSync(path.join(root, '.maestro', 'notes', 'fake'), { recursive: true });
  fs.writeFileSync(path.join(root, '.maestro', 'notes', 'fake', 'state.json'), '{}\n');
  fs.mkdirSync(path.join(root, '.maestro', 'evidence', '01', 't1'), { recursive: true });

  const cases = [
    ['Bash', 'rm -rf .maestro/project'],
    ['Bash', 'rm -rf .maestro/session'],
    ['Bash', 'mv .maestro/project .maestro/old'],
    ['Bash', 'cp .maestro/notes/fake/state.json .maestro/project/'],
    ['Bash', 'cp .maestro/notes/snap/* .maestro/project/'],
    ['Bash', 'tar -xf x.tar -C .maestro/project'],
    ['PowerShell', 'Copy-Item .maestro/notes/x -Destination .maestro\\project -Force'],
    ['Bash', 'rm -rf .maestro/evidence/01/t1'],
  ];
  for (const host of ['claude-code', 'antigravity']) {
    for (const actor of [null, 'subagent-f001']) {
      for (const [tool, command] of cases) {
        const v = verdict(tool, { command }, { root, host, agent_id: actor });
        const label = `F-001 ${host} ${actor || 'main'} \`${command}\``;
        assert.strictEqual(v.decision, 'deny', `${label}: expected deny CLI_ONLY_FILE, got ${v.decision}`);
        assert.strictEqual(v.code, 'CLI_ONLY_FILE', `${label}: expected CLI_ONLY_FILE, got ${v.code}`);
      }
    }
  }

  // Negative controls: ordinary .maestro/ notes, briefs and analysis stay writable.
  for (const host of ['claude-code', 'antigravity']) {
    for (const actor of [null, 'subagent-f001']) {
      const allowed = [
        ['Bash', { command: 'cp x .maestro/notes/' }, 'cp x .maestro/notes/'],
        ['Bash', { command: 'echo hi > .maestro/notes/a.md' }, 'echo hi > .maestro/notes/a.md'],
        ['Bash', { command: 'cp x .maestro/session/briefs/' }, 'cp x .maestro/session/briefs/'],
        ['Bash', { command: 'cp x .maestro/session/analysis/' }, 'cp x .maestro/session/analysis/'],
        ['Write', { file_path: path.join(root, '.maestro', 'notes', 'note.md') }, 'Write .maestro/notes/note.md'],
        ['Write', { file_path: path.join(root, '.maestro', 'session', 'briefs', 'b1.md') }, 'Write .maestro/session/briefs/b1.md'],
        ['Write', { file_path: path.join(root, '.maestro', 'session', 'analysis', 'a1.md') }, 'Write .maestro/session/analysis/a1.md'],
      ];
      for (const [tool, input, label] of allowed) {
        const v = verdict(tool, input, { root, host, agent_id: actor });
        assert.strictEqual(
          v.decision,
          'allow',
          `F-001 control ${host} ${actor || 'main'} ${label}: expected allow, got ${v.decision}${v.code ? ` (${v.code})` : ''}`,
        );
      }
    }
  }
});

// --- F-002 -------------------------------------------------------------------

test('F-002: maestro with a long global flag before an owner-only subcommand is denied OWNER_TERMINAL_REQUIRED', () => {
  const root = mkProject();
  const denied = [
    'maestro --hooks update',
    'maestro --hooks uninstall',
    'maestro --hooks uninstall --yes',
    'node bin/maestro.js --hooks uninstall',
  ];
  for (const host of ['claude-code', 'antigravity']) {
    for (const command of denied) {
      const v = verdict('Bash', { command }, { root, host });
      const label = `F-002 ${host} \`${command}\``;
      assert.strictEqual(v.decision, 'deny', `${label}: expected deny OWNER_TERMINAL_REQUIRED, got ${v.decision}`);
      assert.strictEqual(v.code, 'OWNER_TERMINAL_REQUIRED', `${label}: expected OWNER_TERMINAL_REQUIRED, got ${v.code}`);
    }
    // On antigravity the D-002 owner-mode check runs first and already denies
    // --delegate with OWNER_ESCAPE; on claude-code the pattern fix makes it
    // OWNER_TERMINAL_REQUIRED. Both are valid denies.
    const delegate = 'maestro --delegate --hooks mission shelve x';
    const v = verdict('Bash', { command: delegate }, { root, host });
    assert.strictEqual(
      v.decision,
      'deny',
      `F-002 ${host} \`${delegate}\`: expected deny, got ${v.decision}`,
    );
    if (host === 'antigravity') {
      assert.ok(
        v.code === 'OWNER_TERMINAL_REQUIRED' || v.code === 'OWNER_ESCAPE',
        `F-002 ${host} \`${delegate}\`: expected OWNER_TERMINAL_REQUIRED or OWNER_ESCAPE, got ${v.code}`,
      );
    } else {
      assert.strictEqual(
        v.code,
        'OWNER_TERMINAL_REQUIRED',
        `F-002 ${host} \`${delegate}\`: expected OWNER_TERMINAL_REQUIRED, got ${v.code}`,
      );
    }
    const control = verdict('Bash', { command: 'maestro --hooks status' }, { root, host });
    assert.strictEqual(
      control.decision,
      'allow',
      `F-002 control ${host} \`maestro --hooks status\`: expected allow, got ${control.decision}${control.code ? ` (${control.code})` : ''}`,
    );
  }
});

// --- F-006 -------------------------------------------------------------------

test('F-006: doctor reports a changed PreToolUse matcher as broken; an untouched install stays installed', () => {
  const untouched = mkProject();
  installer.install(untouched, 'claude-code');
  assert.strictEqual(inspectState(untouched), 'installed', 'an untouched install must report installed');

  const proj = mkProject();
  installer.install(proj, 'claude-code');
  const target = path.join(proj, '.claude', 'settings.json');
  const doc = JSON.parse(fs.readFileSync(target, 'utf8'));
  const group = (doc.hooks.PreToolUse || []).find((g) =>
    (g.hooks || []).some((h) => String(h.command).includes('maestro-hook.js')),
  );
  assert.ok(group, 'installed config must carry our PreToolUse group');
  group.matcher = 'NoSuchTool';
  fs.writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`);
  assert.strictEqual(
    inspectState(proj),
    'broken',
    'a neutered PreToolUse matcher must report broken, not installed',
  );
});

test('F-006: disableAllHooks in settings.json or settings.local.json is not reported installed', () => {
  const proj = mkProject();
  installer.install(proj, 'claude-code');
  assert.strictEqual(inspectState(proj), 'installed', 'an untouched install must report installed');
  const target = path.join(proj, '.claude', 'settings.json');
  const doc = JSON.parse(fs.readFileSync(target, 'utf8'));
  doc.disableAllHooks = true;
  fs.writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`);
  assert.notStrictEqual(
    inspectState(proj),
    'installed',
    'disableAllHooks: true in settings.json must not report installed',
  );

  const local = mkProject();
  installer.install(local, 'claude-code');
  assert.strictEqual(inspectState(local), 'installed', 'an untouched install must report installed');
  fs.writeFileSync(
    path.join(local, '.claude', 'settings.local.json'),
    `${JSON.stringify({ disableAllHooks: true }, null, 2)}\n`,
  );
  assert.notStrictEqual(
    inspectState(local),
    'installed',
    'disableAllHooks: true in settings.local.json must not report installed',
  );
});

// --- F-012 -------------------------------------------------------------------

test('F-012: a null session record on a D19-named write tool never fails open silently', () => {
  withHome((home, env) => {
    for (const tool of ['WriteFile', 'create_file']) {
      const proj = mkProject();
      fs.mkdirSync(path.join(proj, '.maestro', 'session'), { recursive: true });
      fs.writeFileSync(path.join(proj, '.maestro', 'session', 'current.json'), 'null');
      const payload = {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-r1802-f012',
        cwd: proj,
        tool_name: tool,
        tool_input: { path: path.join(proj, 'src', 'a.js'), content: 'x\n' },
      };
      const res = runHook('claude-code', 'pre_tool_use', payload, { cwd: proj, env });
      assert.strictEqual(
        res.status,
        0,
        `F-012 ${tool}: expected claude-code exit 0, got ${res.status} (stderr: ${res.stderr})`,
      );
      let out = null;
      try {
        out = JSON.parse(res.stdout.trim() || 'null');
      } catch {
        out = null;
      }
      assert.ok(
        out && out.decision === 'block',
        `F-012 ${tool}: must be a deny (GUARD_ERROR or a normal verdict), never a silent allow (stdout: ${JSON.stringify(res.stdout)})`,
      );
      assert.match(
        String(out.reason),
        /GUARD_ERROR|MAIN_AGENT_PRODUCT_WRITE/,
        `F-012 ${tool}: deny reason must name GUARD_ERROR or MAIN_AGENT_PRODUCT_WRITE (reason: ${out.reason})`,
      );
    }
  });
});

// --- F-013 -------------------------------------------------------------------

test('F-013: post_tool_use outside a maestro project creates no .maestro; an initialized project still logs', () => {
  withHome((home, env) => {
    const bare = mkProject();
    const payload = {
      hook_event_name: 'PostToolUse',
      session_id: 'sess-r1802-f013',
      cwd: bare,
      tool_name: 'Write',
      tool_input: { file_path: path.join(bare, 'src', 'a.js') },
    };
    const res = runHook('claude-code', 'post_tool_use', payload, { cwd: bare, env });
    assert.strictEqual(res.status, 0, `F-013: post_tool_use must exit 0, got ${res.status}`);
    assert.ok(
      !fs.existsSync(path.join(bare, '.maestro')),
      'F-013: post_tool_use must not create .maestro/ in a directory without a project',
    );

    const proj = mkProject();
    const init = runCli(['init'], { cwd: proj, env });
    assert.strictEqual(init.status, 0, `F-013: maestro init failed: ${init.stderr}`);
    const payload2 = {
      hook_event_name: 'PostToolUse',
      session_id: 'sess-r1802-f013',
      cwd: proj,
      tool_name: 'Write',
      tool_input: { file_path: path.join(proj, 'notes.txt') },
    };
    const res2 = runHook('claude-code', 'post_tool_use', payload2, { cwd: proj, env });
    assert.strictEqual(res2.status, 0, `F-013: post_tool_use in a project must exit 0, got ${res2.status}`);
    const changes = path.join(proj, '.maestro', 'audit', 'changes.jsonl');
    assert.ok(fs.existsSync(changes), 'F-013 control: an initialized project still records changes.jsonl');
    const lines = fs
      .readFileSync(changes, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    assert.ok(
      lines.some((line) => line.tool === 'Write'),
      'F-013 control: the initialized project records the Write attribution line',
    );
  });
});

// --- F-014 -------------------------------------------------------------------

test('F-014: zcode install then remove restores hooks.enabled=false and keeps the foreign hooks', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const config = path.join(proj, '.zcode', 'config.json');
    fs.mkdirSync(path.dirname(config), { recursive: true });
    const foreign = { type: 'process', command: 'node', args: ['my-own-hook.js'] };
    fs.writeFileSync(
      config,
      `${JSON.stringify({ hooks: { enabled: false, events: { Stop: [foreign] } } }, null, 2)}\n`,
    );

    const inst = runCli(['hooks', 'install', '--host', 'zcode'], { cwd: proj, env });
    assert.strictEqual(inst.status, 0, `F-014: zcode install failed: ${inst.stderr}`);
    const rem = runCli(['hooks', 'remove', '--host', 'zcode'], { cwd: proj, env });
    assert.strictEqual(rem.status, 0, `F-014: zcode remove failed: ${rem.stderr}`);

    const doc = JSON.parse(fs.readFileSync(config, 'utf8'));
    assert.ok(doc.hooks && typeof doc.hooks === 'object', 'F-014: zcode config must keep its hooks object');
    assert.strictEqual(
      doc.hooks.enabled,
      false,
      `F-014: remove must restore the user's hooks.enabled=false, got ${doc.hooks.enabled}`,
    );
    const stop = (doc.hooks.events && doc.hooks.events.Stop) || [];
    assert.deepStrictEqual(stop, [foreign], 'F-014: the foreign Stop hook must be unchanged');
  });
});

// --- F-021 -------------------------------------------------------------------

test('F-021: the guard denies maestro link and maestro unlink in a session with OWNER_TERMINAL_REQUIRED', () => {
  const root = mkProject();
  for (const host of ['claude-code', 'antigravity']) {
    for (const command of ['maestro unlink', 'maestro link', 'node bin/maestro.js unlink']) {
      const v = verdict('Bash', { command }, { root, host });
      const label = `F-021 ${host} \`${command}\``;
      assert.strictEqual(v.decision, 'deny', `${label}: expected deny OWNER_TERMINAL_REQUIRED, got ${v.decision}`);
      assert.strictEqual(v.code, 'OWNER_TERMINAL_REQUIRED', `${label}: expected OWNER_TERMINAL_REQUIRED, got ${v.code}`);
    }
  }
});

test(
  'F-021: with CLAUDECODE=1 maestro link and maestro unlink exit 3 OWNER_TERMINAL_REQUIRED',
  { skip: path.basename(path.dirname(repoRoot)) === 'skills' },
  () => {
  withHome((home, env) => {
    // Stub lib/core/run.js so the current code cannot launch real npm; the
    // command modules and the CLI exit path stay real.
    const stub = path.join(home, 'stub-run.js');
    fs.writeFileSync(
      stub,
      [
        "'use strict';",
        `const runPath = ${JSON.stringify(RUN_MODULE)};`,
        'require.cache[runPath] = { id: runPath, filename: runPath, loaded: true, exports: { runProgram() { return { ok: true, status: 0, stdout: "", stderr: "", detail: "" }; } } };',
        `process.argv = [process.execPath, ${JSON.stringify(BIN_ENTRY)}, ...process.argv.slice(2)];`,
        `require(${JSON.stringify(BIN_ENTRY)});`,
      ].join('\n'),
    );
    const cwd = mkProject();
    const fakeHome = path.join(home, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });
    const claudeConfigDir = path.join(home, 'claude-config');
    const codexHome = path.join(home, 'codex-home');
    fs.mkdirSync(claudeConfigDir, { recursive: true });
    fs.mkdirSync(codexHome, { recursive: true });
    const childEnv = {
      ...env,
      CLAUDECODE: '1',
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
      CODEX_HOME: codexHome,
      npm_config_prefix: path.join(home, 'prefix'),
      npm_config_cache: path.join(home, 'cache'),
    };
    for (const command of ['unlink', 'link']) {
      const res = spawnSync(process.execPath, [stub, command], {
        cwd,
        env: childEnv,
        input: '',
        encoding: 'utf8',
      });
      assert.strictEqual(
        res.status,
        3,
        `F-021 \`maestro ${command}\` with CLAUDECODE=1 must exit 3 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
      );
      assert.ok(
        res.stderr.includes('OWNER_TERMINAL_REQUIRED'),
        `F-021 \`maestro ${command}\` stderr must name OWNER_TERMINAL_REQUIRED (stderr: ${res.stderr})`,
      );
    }
  });
});
