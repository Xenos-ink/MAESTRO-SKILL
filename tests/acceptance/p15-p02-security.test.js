'use strict';

// PHASE-01 p01t2 — acceptance tests for PHASE-02 (security): deviations 28, 31
// and 41 of .maestro/setup/brownfield-analysis.md. Written test-first: every
// test case fails on the current code for the reason its deviation states and
// passes once the deviation's fix direction is implemented.
//
// Behaviour pinned (host verdicts, exit statuses and code words, not prose):
//   28  In a session the guard refuses the owner's commands however their words
//       are quoted: `maestro mission "shelve" x`, `maestro setup protection
//       "off"` and `maestro "update"` are refused with OWNER_TERMINAL_REQUIRED
//       exactly like their unquoted spellings; `maestro status` stays allowed.
//   31  A vendored file whose bytes do not match delegates/UPSTREAM.json never
//       runs: discovery refuses instead of spawning it, and the standard test
//       command verifies the whole vendored tree.
//   41  A hook payload that carries agent_id "main" is the main agent: while
//       .maestro/setup/ protection is on and the manifest is not active it may
//       edit a setup document; a real subagent may not, and with an active
//       manifest the main agent may not either.
//
// Isolation: temp projects and temp MAESTRO_HOME through the shared harness
// (tests/acceptance/p15-p01-harness.test.js); the hook and the CLI are run as
// child processes, so nothing here depends on an internal function name.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { makeTempRoot, runCli, hookPayload } = require('./p15-p01-harness.test.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

// Everything the guard and the CLI decide from the environment; an ambient
// value of one of these on the developer machine must not decide a test.
const STRIPPED_ENV = [
  'MAESTRO_EXECUTOR_TOKEN',
  'MAESTRO_OWNER_TERMINAL',
  'MAESTRO_ALLOW_MAIN_WRITE',
  'MAESTRO_HOOK_DISABLE',
];

function cleanEnv() {
  const out = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!STRIPPED_ENV.includes(key.toUpperCase())) out[key] = value;
  }
  return { ...out, MAESTRO_HOME: makeTempRoot('home') };
}

// The host's PreToolUse contract, run for real: the payload on stdin.
function runHook(host, payload) {
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', 'pre_tool_use'], {
    cwd: payload.cwd,
    env: cleanEnv(),
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

// The refusal the host receives, or null when the call was allowed: kimi-code
// (and any host without a JSON contract) exits 2 with the reason on stderr,
// claude-code prints {"decision":"block","reason":...} and exits 0.
function denyReason(res) {
  if (res.status === 2) return res.stderr.trim() || '(exit 2 without a reason)';
  let out = null;
  try {
    out = JSON.parse(res.stdout.trim() || 'null');
  } catch {
    return null;
  }
  if (!out || typeof out !== 'object') return null;
  if (out.decision === 'block' || out.decision === 'deny') return String(out.reason || '');
  const specific = out.hookSpecificOutput;
  if (specific && specific.permissionDecision === 'deny') return String(specific.permissionDecisionReason || '');
  return null;
}

// An initialized project whose .maestro/setup/ manifest carries `status`.
function projectWithSetup(label, status) {
  const root = makeTempRoot(label);
  const init = runCli(['init'], { root });
  assert.strictEqual(init.status, 0, `maestro init exits 0 (stderr: ${init.stderr})`);
  const setupDir = path.join(root, '.maestro', 'setup');
  fs.mkdirSync(setupDir, { recursive: true });
  fs.writeFileSync(
    path.join(setupDir, 'manifest.json'),
    `${JSON.stringify({ status, version: '1.0.0', mode: 'brownfield' }, null, 2)}\n`,
  );
  const doc = path.join(setupDir, '01-system-architecture.md');
  fs.writeFileSync(doc, '# system architecture\n');
  return { root, doc };
}

// --- deviation 28 -------------------------------------------------------------

test('deviation 28: quoting one word of an owner-only maestro command does not get it past the guard', () => {
  const root = makeTempRoot('d28');
  const init = runCli(['init'], { root });
  assert.strictEqual(init.status, 0, `maestro init exits 0 (stderr: ${init.stderr})`);

  const refused = [
    'maestro mission shelve x',
    'maestro mission "shelve" x',
    'maestro setup protection off',
    'maestro setup protection "off"',
    'maestro update',
    'maestro "update"',
  ];
  for (const host of ['claude-code', 'kimi-code']) {
    for (const command of refused) {
      const res = runHook(host, hookPayload({ root, tool_name: 'Bash', tool_input: { command } }));
      const reason = denyReason(res);
      const label = `${host} \`${command}\``;
      assert.ok(reason !== null, `${label}: expected a refusal, got status ${res.status} stdout ${JSON.stringify(res.stdout)} stderr ${JSON.stringify(res.stderr)}`);
      assert.match(reason, /OWNER_TERMINAL_REQUIRED/, `${label}: the refusal must name OWNER_TERMINAL_REQUIRED (got ${reason})`);
    }
    const control = runHook(host, hookPayload({ root, tool_name: 'Bash', tool_input: { command: 'maestro status' } }));
    assert.strictEqual(
      denyReason(control),
      null,
      `${host} \`maestro status\`: an ordinary command stays allowed (status ${control.status}, stdout ${JSON.stringify(control.stdout)}, stderr ${JSON.stringify(control.stderr)})`,
    );
  }
});

// --- deviation 31 -------------------------------------------------------------

test('deviation 31: a vendored file whose bytes do not match the manifest is never executed by discovery', () => {
  const tree = makeTempRoot('d31-tree');
  for (const entry of ['bin', 'lib', 'hooks', 'delegates', 'templates', 'references', 'scripts', 'package.json', 'VERSION']) {
    const source = path.join(repoRoot, entry);
    if (fs.existsSync(source)) fs.cpSync(source, path.join(tree, entry), { recursive: true });
  }

  const rel = 'skills/delegate-setup/scripts/discover.mjs';
  const manifest = JSON.parse(fs.readFileSync(path.join(tree, 'delegates', 'UPSTREAM.json'), 'utf8'));
  assert.ok(
    Object.hasOwn(manifest.files, rel),
    'the vendored discovery script is listed in the manifest, so its hash is known before it runs',
  );

  // The tampered file reports a full discovery result, so a run that still
  // reaches it is visible both in the marker and in the printed report.
  const marker = path.join(tree, 'tampered-vendored-file-ran.txt');
  fs.writeFileSync(
    path.join(tree, 'delegates', ...rel.split('/')),
    [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(marker)}, 'the unverified vendored file ran\\n');`,
      "process.stdout.write(JSON.stringify({ version: 'delegate-discover.v1', discovered: [{ key: 'claude', path: 'C:/fake/claude', version: '9.9.9' }] }));",
      '',
    ].join('\n'),
  );

  const project = makeTempRoot('d31-project');
  const res = spawnSync(process.execPath, [path.join(tree, 'bin', 'maestro.js'), 'config', 'wizard', '--json'], {
    cwd: project,
    env: cleanEnv(),
    encoding: 'utf8',
  });
  const detail = `status ${res.status} stdout ${JSON.stringify(res.stdout)} stderr ${JSON.stringify(res.stderr)}`;

  assert.ok(!fs.existsSync(marker), `the vendored file must be hash-checked before it runs, so it must never execute (${detail})`);
  assert.notStrictEqual(res.status, 0, `discovery must refuse an unverified vendored file instead of reporting engines (${detail})`);
  assert.doesNotMatch(res.stdout || '', /"discovered"/, `no discovery report may come from an unverified vendored file (${detail})`);
});

test('deviation 31: the standard test command verifies every vendored file against the manifest', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const testScript = (pkg.scripts && pkg.scripts.test) || '';
  assert.ok(testScript !== '', 'package.json declares the standard test command');

  // The command may name the verification itself or a runner that runs it.
  const chain = [testScript];
  for (const match of testScript.matchAll(/[\w./-]+\.(?:js|mjs|cjs)\b/g)) {
    const file = path.join(repoRoot, ...match[0].split('/'));
    if (fs.existsSync(file)) chain.push(fs.readFileSync(file, 'utf8'));
  }

  assert.match(
    chain.join('\n'),
    /verify-delegates/,
    `\`npm test\` must verify every entry of delegates/UPSTREAM.json, not only the file it happens to spawn (test script: ${JSON.stringify(testScript)})`,
  );
});

// --- deviation 41 -------------------------------------------------------------

test('deviation 41: a hook payload that carries agent_id "main" is the main agent, so it may edit .maestro/setup/ while the manifest is not active', () => {
  const draft = projectWithSetup('d41-draft', 'draft');
  const input = { file_path: draft.doc, content: '# edited by the main agent\n' };

  const main = runHook('kimi-code', hookPayload({ root: draft.root, tool_name: 'Write', tool_input: input }));
  assert.strictEqual(
    denyReason(main),
    null,
    `agent_id "main" must be the main agent and edit a setup document while the manifest is not active (status ${main.status}, stdout ${JSON.stringify(main.stdout)}, stderr ${JSON.stringify(main.stderr)})`,
  );
  assert.strictEqual(main.status, 0, `the allowed edit exits 0 (stderr: ${main.stderr})`);

  const subagent = runHook('kimi-code', hookPayload({ root: draft.root, tool_name: 'Write', tool_input: input, agent_id: 'sub-1' }));
  assert.match(
    String(denyReason(subagent)),
    /SETUP_PROTECTED/,
    `a real subagent still may not write under .maestro/setup/ (status ${subagent.status}, stdout ${JSON.stringify(subagent.stdout)}, stderr ${JSON.stringify(subagent.stderr)})`,
  );

  const active = projectWithSetup('d41-active', 'active');
  const mainActive = runHook(
    'kimi-code',
    hookPayload({ root: active.root, tool_name: 'Write', tool_input: { file_path: active.doc, content: '# edited\n' } }),
  );
  assert.match(
    String(denyReason(mainActive)),
    /SETUP_PROTECTED/,
    `with an active manifest the main agent may not edit .maestro/setup/ either (status ${mainActive.status}, stdout ${JSON.stringify(mainActive.stdout)}, stderr ${JSON.stringify(mainActive.stderr)})`,
  );
});
