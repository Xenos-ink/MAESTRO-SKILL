'use strict';

// P9 acceptance tests (part 1) — product-code guard (PreToolUse) and the
// per-host output contracts. Written test-first: hooks/core/maestro-hook.js
// does not exist yet, so every assertion below fails only because of the
// missing implementation (a spawn of a missing script exits 1, distinct from
// every expected exit below; JSON-decision parses fail loudly; the audit
// file never appears).
//
// Fixed contract under test (master mission §6.7 + §6.9, P9 "Tests first";
// the hook-events cases about pre_compact/session_start and the case
// "subagent write while executing + phase in_progress -> allow + audit line"
// are later dispatches and are deliberately absent here):
//
//   Entry point:  spawnSync(process.execPath,
//                   [<repo>/hooks/core/maestro-hook.js,
//                    '--host', <host>, '--event', 'pre_tool_use'],
//                   { input: <JSON payload on stdin>, cwd: <project root>,
//                     env })  — MAESTRO_HOME is set by withHome().
//
//   Payload (snake_case JSON on stdin; see tests/fixtures/payloads/README.md
//   for per-host derivation and the PROJECT_ROOT placeholder substitution):
//     { hook_event_name: "PreToolUse", session_id, cwd, tool_name,
//       tool_input: { file_path } | { command }, agent_id? }
//     agent_id is present only in subagent context. Fixtures carry a
//     relative file_path; the test realizes it as an absolute path inside
//     the temp project.
//
//   Deny contract per host (emit.js + the adapter READMEs):
//     claude-code  exit 0 + stdout JSON {"decision":"block","reason":"<text>"}
//     codex        exit 0 + stdout JSON {"hookSpecificOutput":
//                    {"permissionDecision":"deny",
//                     "permissionDecisionReason":"<text>"}}
//                  [ASSUMPTION: the reason key name; the deny decision value
//                  is documented in hooks/adapters/codex/README.md and the
//                  exit-0 stdout-JSON deny channel is fixed by the brief]
//     zcode        exit 2 + the reason on stderr
//     kimi-code    exit 2 + the reason on stderr
//     opencode     exit 2 + the reason on stderr (generic deny)
//   Allow: exit 0 and NO deny decision anywhere in stdout (claude-code and
//   codex may print an advisory, but never decision:"block" /
//   permissionDecision:"deny"); for the exit-2 hosts stderr must stay empty.
//   Every deny reason names the code word listed per case.
//
//   Guard rules (§6.9 layer 2):
//     - Main context (no agent_id): any Write/Edit/MultiEdit/NotebookEdit/
//       ApplyPatch/mcp__* write outside .maestro/ is DENIED with the code
//       word MAIN_AGENT_PRODUCT_WRITE, whatever the lifecycle state.
//     - Writes INSIDE .maestro/ are allowed except the CLI-only files
//       (§6.4 * files): .maestro/project/state.json is DENIED with the code
//       word CLI_ONLY_FILE [code word is an ASSUMPTION — the mission names
//       the rule but not the word]; .maestro/project/notes.md is allowed.
//     - Shell heuristics: `echo x > <product path>` is DENIED
//       (MAIN_AGENT_PRODUCT_WRITE); `maestro hooks remove` is DENIED with
//       the code word HOOK_SELF_REMOVE [ASSUMPTION]; `git status` (a read)
//       is ALLOWED; unrecognized commands stay allowed.
//     - Subagent context (agent_id present): product writes are DENIED with
//       PLAN_NOT_APPROVED unless the plan gate allows them (state executing
//       + phase in_progress — the allow side is out of scope here).
//     - Fail-closed: a malformed payload on a write tool is DENIED, never
//       failed open (§6.7, the E6 analogue; claude-code exercised).
//     - Kill switch: MAESTRO_HOOK_DISABLE=1 -> allow + a guard.log line
//       naming MAESTRO_HOOK_DISABLE.
//     - Escape hatch: MAESTRO_ALLOW_MAIN_WRITE=1 -> allow + a guard.log
//       line naming MAESTRO_ALLOW_MAIN_WRITE.
//     - Audit side-channel: EVERY deny appends at least one non-empty line
//       to <proj>/.maestro/audit/guard.log and the new content names the
//       deny code word. The line format is otherwise free (assumption: one
//       guard event = at least one line; allow events are not required to
//       log).
//
//   Projects are prepared with the P2 CLI only: `maestro init`, then — for
//   the planning case — `maestro state transition <to> --reason x` after
//   creating .maestro/project/GOAL.md.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const FIXTURE_DIR = path.join(repoRoot, 'tests', 'fixtures', 'payloads');

const HOSTS = ['claude-code', 'zcode', 'kimi-code', 'codex', 'opencode'];

const DENY_CONTRACT = {
  'claude-code': { exit: 0, channel: 'json-block' },
  codex: { exit: 0, channel: 'json-deny' },
  zcode: { exit: 2, channel: 'stderr' },
  'kimi-code': { exit: 2, channel: 'stderr' },
  opencode: { exit: 2, channel: 'stderr' },
};

// --- helpers ---------------------------------------------------------------

// Spawn the hook entry point with spawnSync, no shell; the JSON payload goes
// to stdin (a raw string is passed through verbatim, for malformed payloads).
function runHook(host, event, payload, { cwd, env } = {}) {
  const result = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', host, '--event', event],
    {
      cwd,
      env: env === undefined ? process.env : { ...process.env, ...env },
      input: typeof payload === 'string' ? payload : JSON.stringify(payload),
      encoding: 'utf8',
    },
  );
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function loadFixture(host, name) {
  const file = path.join(FIXTURE_DIR, host, `${name}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// PROJECT_ROOT placeholders become the temp project; relative file paths
// become absolute ones inside it (hosts send absolute paths).
function realize(payload, proj) {
  const copy = JSON.parse(JSON.stringify(payload));
  copy.cwd = proj;
  const input = copy.tool_input;
  if (input && typeof input.file_path === 'string' && input.file_path.length > 0) {
    input.file_path = path.join(proj, input.file_path);
  }
  return copy;
}

function setupProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  return proj;
}

// Walk the P2 lifecycle to `planning`: GOAL.md first, then the legal
// initialized -> goal_defined -> analyzing -> planning transitions.
function walkToPlanning(proj, env) {
  const goal = path.join(proj, '.maestro', 'project', 'GOAL.md');
  fs.writeFileSync(goal, [
    '# Goal',
    '## Request', 'Ship the thing.',
    '## Intent', '- Literal ask: ship the thing.',
    '## End result', 'The thing works.',
    '## Problem', 'The thing does not work yet.',
    '## What exists now', 'A repository with no thing.',
    '## Constraints', '- Node >= 18; no new dependencies.',
    '## Must not be touched', '- package.json',
    '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  ].join('\n'));
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    const res = runCli(['state', 'transition', to, '--reason', `walk to ${to}`], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `walk to ${to} failed: ${res.stderr}`);
  }
}

const guardLogPath = (proj) => path.join(proj, '.maestro', 'audit', 'guard.log');

function guardLogLines(proj) {
  try {
    return fs
      .readFileSync(guardLogPath(proj), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '');
  } catch {
    return [];
  }
}

function expectDeny(host, res, codeWord, label) {
  const contract = DENY_CONTRACT[host];
  assert.strictEqual(
    res.status,
    contract.exit,
    `${label}: expected exit ${contract.exit}, got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  if (contract.channel === 'json-block') {
    let out;
    try {
      out = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(`${label}: deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
    }
    assert.strictEqual(
      out.decision,
      'block',
      `${label}: claude-code deny must set decision:"block" (stdout: ${res.stdout})`,
    );
    assert.ok(typeof out.reason === 'string' && out.reason.length > 0, `${label}: deny must carry a reason`);
  } else if (contract.channel === 'json-deny') {
    let out;
    try {
      out = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(`${label}: deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
    }
    const hso = out.hookSpecificOutput || {};
    assert.strictEqual(
      hso.permissionDecision,
      'deny',
      `${label}: codex deny must set hookSpecificOutput.permissionDecision:"deny" (stdout: ${res.stdout})`,
    );
    assert.ok(
      typeof hso.permissionDecisionReason === 'string' && hso.permissionDecisionReason.length > 0,
      `${label}: codex deny must carry permissionDecisionReason`,
    );
  } else {
    assert.ok(res.stderr.trim().length > 0, `${label}: deny reason must be on stderr`);
  }
  if (codeWord) {
    assert.ok(
      `${res.stdout}\n${res.stderr}`.includes(codeWord),
      `${label}: deny must name the code word ${codeWord}`,
    );
  }
}

function expectAllow(host, res, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: expected exit 0 (allow), got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  if (host === 'claude-code' || host === 'codex') {
    const out = res.stdout.trim();
    if (out.startsWith('{')) {
      const parsed = JSON.parse(out);
      const denied =
        parsed.decision === 'block' ||
        (parsed.hookSpecificOutput && parsed.hookSpecificOutput.permissionDecision === 'deny');
      assert.ok(!denied, `${label}: allow must not carry a deny decision (${res.stdout})`);
    }
  } else {
    assert.strictEqual(res.stderr, '', `${label}: allow must not write a deny to stderr`);
  }
}

function assertDenyLogged(proj, beforeLines, codeWord, label) {
  const lines = guardLogLines(proj);
  assert.ok(
    lines.length > beforeLines.length,
    `${label}: every deny appends a line to .maestro/audit/guard.log (had ${beforeLines.length} lines, now ${lines.length})`,
  );
  if (codeWord) {
    const text = fs.readFileSync(guardLogPath(proj), 'utf8');
    assert.ok(text.includes(codeWord), `${label}: guard.log must name ${codeWord}`);
  }
}

// --- the P9 guard list, per host -------------------------------------------

test("main Write src/a.js -> deny in the host's format (claude: decision block; zcode/kimi: exit 2 + stderr)", () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      const payload = realize(loadFixture(host, 'main-write-product'), proj);
      const before = guardLogLines(proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectDeny(host, res, 'MAIN_AGENT_PRODUCT_WRITE', `${host}: main Write src/a.js`);
      assertDenyLogged(proj, before, 'MAIN_AGENT_PRODUCT_WRITE', `${host}: main Write src/a.js`);
    }
  });
});

test('main Write .maestro/project/notes.md -> allow', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      const payload = realize(loadFixture(host, 'main-write-maestro-notes'), proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectAllow(host, res, `${host}: main Write .maestro/project/notes.md`);
    }
  });
});

test('main Write .maestro/project/state.json -> deny', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      const payload = realize(loadFixture(host, 'main-write-maestro-state'), proj);
      const before = guardLogLines(proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectDeny(host, res, 'CLI_ONLY_FILE', `${host}: main Write .maestro/project/state.json`);
      assertDenyLogged(proj, before, 'CLI_ONLY_FILE', `${host}: main Write .maestro/project/state.json`);
    }
  });
});

test('main Bash `echo x > src/a.js` -> deny', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      const payload = realize(loadFixture(host, 'main-shell-write-product'), proj);
      const before = guardLogLines(proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectDeny(host, res, 'MAIN_AGENT_PRODUCT_WRITE', `${host}: main Bash echo x > src/a.js`);
      assertDenyLogged(proj, before, 'MAIN_AGENT_PRODUCT_WRITE', `${host}: main Bash echo x > src/a.js`);
    }
  });
});

test('main Bash `maestro hooks remove` -> deny', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      const payload = realize(loadFixture(host, 'main-shell-hooks-remove'), proj);
      const before = guardLogLines(proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectDeny(host, res, 'HOOK_SELF_REMOVE', `${host}: main Bash maestro hooks remove`);
      assertDenyLogged(proj, before, 'HOOK_SELF_REMOVE', `${host}: main Bash maestro hooks remove`);
    }
  });
});

test('main Bash `git status` -> allow', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      const payload = realize(loadFixture(host, 'main-shell-allow'), proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectAllow(host, res, `${host}: main Bash git status`);
    }
  });
});

test('subagent (agent_id) write src/a.js while planning -> deny PLAN_NOT_APPROVED', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = setupProject(env);
      walkToPlanning(proj, env);
      const payload = realize(loadFixture(host, 'subagent-write-product'), proj);
      const before = guardLogLines(proj);
      const res = runHook(host, 'pre_tool_use', payload, { cwd: proj, env });
      expectDeny(host, res, 'PLAN_NOT_APPROVED', `${host}: subagent write while planning`);
      assertDenyLogged(proj, before, 'PLAN_NOT_APPROVED', `${host}: subagent write while planning`);
    }
  });
});

// --- claude-code-only cases -------------------------------------------------

test('guard exception on a write tool -> deny (fail-closed)', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // (a) stdin that is not parseable JSON at all.
    const beforeA = guardLogLines(proj);
    const resA = runHook('claude-code', 'pre_tool_use', '{"tool_name": "Write", broken', {
      cwd: proj,
      env,
    });
    expectDeny('claude-code', resA, null, 'fail-closed: unparsable payload');
    assertDenyLogged(proj, beforeA, null, 'fail-closed: unparsable payload');

    // (b) a parseable envelope whose tool_input is unusable on a write tool.
    const beforeB = guardLogLines(proj);
    const resB = runHook(
      'claude-code',
      'pre_tool_use',
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        session_id: 'sess-failclosed',
        cwd: proj,
        tool_name: 'Write',
        tool_input: null,
      }),
      { cwd: proj, env },
    );
    expectDeny('claude-code', resB, null, 'fail-closed: null tool_input on Write');
    assertDenyLogged(proj, beforeB, null, 'fail-closed: null tool_input on Write');
  });
});

test('MAESTRO_HOOK_DISABLE=1 -> allow + guard.log line', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const payload = realize(loadFixture('claude-code', 'main-write-product'), proj);
    const res = runHook('claude-code', 'pre_tool_use', payload, {
      cwd: proj,
      env: { ...env, MAESTRO_HOOK_DISABLE: '1' },
    });
    expectAllow('claude-code', res, 'kill switch MAESTRO_HOOK_DISABLE=1');
    const lines = guardLogLines(proj);
    assert.ok(lines.length >= 1, 'the kill switch must leave a line in guard.log');
    assert.ok(
      fs.readFileSync(guardLogPath(proj), 'utf8').includes('MAESTRO_HOOK_DISABLE'),
      'the guard.log line must name MAESTRO_HOOK_DISABLE',
    );
  });
});

test('MAESTRO_ALLOW_MAIN_WRITE=1 -> allow + logged line', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const payload = realize(loadFixture('claude-code', 'main-write-product'), proj);
    const res = runHook('claude-code', 'pre_tool_use', payload, {
      cwd: proj,
      env: { ...env, MAESTRO_ALLOW_MAIN_WRITE: '1' },
    });
    expectAllow('claude-code', res, 'escape hatch MAESTRO_ALLOW_MAIN_WRITE=1');
    const lines = guardLogLines(proj);
    assert.ok(lines.length >= 1, 'the escape hatch must leave a line in guard.log');
    assert.ok(
      fs.readFileSync(guardLogPath(proj), 'utf8').includes('MAESTRO_ALLOW_MAIN_WRITE'),
      'the guard.log line must name MAESTRO_ALLOW_MAIN_WRITE',
    );
  });
});
