'use strict';

// PHASE-01 p01t2 — acceptance tests for PHASE-03 (delegation and process
// spawning), review findings F-003, F-004, F-005 and F-015 of
// .maestro/review/20261215-1802/. Written test-first: every regression case
// fails on the current code for the reason its finding states and passes once
// the finding's fix direction is implemented.
//
// Behaviour pinned (decisions, code words, exit codes and file state; not
// prose):
//   F-003  On Windows a git.exe planted in the project root must not run for
//          MAESTRO's own git calls (init audit baseline and dispatch's own
//          gitHead/listFiles); the relay child environment carries
//          NoDefaultCurrentDirectoryInExePath=1.
//   F-004  requireOwnerTerminal refuses whenever MAESTRO_EXECUTOR_TOKEN is set,
//          even with MAESTRO_OWNER_TERMINAL=1; the relay child env lacks
//          MAESTRO_OWNER_TERMINAL, MAESTRO_HOOK_DISABLE and
//          MAESTRO_ALLOW_MAIN_WRITE while PATH stays.
//   F-005  (D-002 option C) an out-of-scope new file (and any file a read-only
//          run creates) is named in the delegate output and dispatch.json,
//          listed by review diff in its diff.patch artifact (the file
//          review-gate.md tells the reviewer to read), and task accept refuses
//          OUT_OF_SCOPE until an owner recontract covers the touched path; an
//          in-scope-only run is still accepted.
//   F-015  With no --timeout a default bound (60 min) reaches the relay argv,
//          dispatch passes a positive timeout to spawnSync, an explicit
//          --timeout still overrides the default, and a run whose bound is hit
//          still writes dispatch.json, the delegate audit line and clears its
//          active-run record.
//
// Isolation: temp projects and temp MAESTRO_HOME via tests/helpers.js; fake
// relays under tests/fixtures/fake-relay/ and tests/fixtures/r1802/p01t2/;
// never a real engine CLI, the real home or this repository's .maestro/.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');
const owner = require('../../lib/core/owner.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const BIN_ENTRY = path.join(repoRoot, 'bin', 'maestro.js');
const P3_FIXTURES = path.join(__dirname, '..', 'fixtures', 'r1802', 'p01t2');
const FAKE_RELAY_DIR = path.join(__dirname, '..', 'fixtures', 'fake-relay');
const BASIC_FIXTURE = path.join(__dirname, '..', 'fixtures', 'discovered-basic.json');
const VALID_CONTRACT = path.join(__dirname, '..', 'fixtures', 'contracts', 'valid.json');
const WIN_ONLY_SKIP = process.platform !== 'win32' && 'F-003 is a Windows-only planted git.exe lookup';

// --- lifecycle texts (the tests/dispatch.test.js walk copies) --------------

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship MAESTRO-SKILL per the approved goal.',
  '## Intent', '- Literal ask: ship MAESTRO-SKILL.',
  '## End result', 'MAESTRO-SKILL ships.',
  '## Problem', 'The mission is not complete.',
  '## What exists now', 'A repository with the mission state.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the maestro CLI per the approved goal.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing; no GUI.',
  '',
  '## Architecture',
  '- One CLI (bin/maestro.js) over lib/ modules; state under .maestro/.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- Gate ordering may need adjustment.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const ACCEPTANCE_TEST_TEXT = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 acceptance: the CLI is alive', () => {",
  '  assert.ok(true);',
  '});',
  '',
].join('\n');

const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

// --- small helpers ---------------------------------------------------------

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `walk: ${what} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function assertGateRefusal(res, code, detail) {
  assert.strictEqual(res.status, 3, `exit 3 for ${code} expected (got ${res.status}; stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr must carry ${code}: ${res.stderr}`);
  if (detail) assert.ok(res.stderr.includes(detail), `stderr must name "${detail}": ${res.stderr}`);
}

function phaseFileText(acceptancePath, id = '01') {
  return [
    `# PHASE-${id} — Demo phase`,
    '',
    '## Objective',
    'Prove the phase lifecycle end to end.',
    '',
    '## Scope',
    '- src/util.js',
    '',
    '## Out of scope',
    '- everything else',
    '',
    '## Owned files',
    '- src/util.js',
    '',
    '## Acceptance tests',
    `- ${acceptancePath}`,
    '',
    '## Verification commands',
    `- node ${acceptancePath}`,
    '',
    '## Atomic tasks',
    '- t1: make the acceptance test pass',
    '',
    '## Evidence',
    `- .maestro/evidence/${id}/`,
    '',
  ].join('\n');
}

// Copies a fake relay to <relayRoot>/skills/<key>-delegate/scripts/relay.mjs.
// relayRoot must be OUTSIDE the project (RELAY_ROOT_INSIDE_PROJECT).
function layRelay(relayRoot, key, fake) {
  const file = path.isAbsolute(fake) ? fake : path.join(FAKE_RELAY_DIR, fake.endsWith('.mjs') ? fake : `${fake}.mjs`);
  const dest = path.join(relayRoot, 'skills', `${key}-delegate`, 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
  return relayRoot;
}

// A fresh temp project with its own MAESTRO_HOME and a MAESTRO_RELAY_ROOT
// holding the requested fakes (the tests/dispatch.test.js context pattern).
function context({ relayFor = {} } = {}) {
  const root = mkProject();
  return withHome((home, baseEnv) => {
    const relayRoot = path.join(home, 'relay-fixture');
    for (const [key, fake] of Object.entries(relayFor)) layRelay(relayRoot, key, fake);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: BASIC_FIXTURE, MAESTRO_RELAY_ROOT: relayRoot };
    return {
      root,
      home,
      env,
      relayRoot,
      run(args, extraEnv) {
        return runCli(args, { cwd: root, env: { ...env, ...extraEnv } });
      },
    };
  });
}

function completeWizard(ctx, key) {
  runOk(ctx.root, ctx.env, ['config', 'wizard', '--answer', `default-cli=${key}`], `config wizard --answer default-cli=${key}`);
}

function walkToExecuting(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function writeContract(root, name = 'contract.json', patch = {}) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  Object.assign(doc, patch);
  const file = path.join(root, name);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

function addTask(root, env, contractFile, id = 't1') {
  runOk(root, env, ['task', 'add', '01', id, '--contract', contractFile], `maestro task add 01 ${id}`);
}

function setupTask(ctx, patch = {}, cliKey = 'kimi') {
  completeWizard(ctx, cliKey);
  walkToExecuting(ctx.root, ctx.env);
  const contractFile = writeContract(ctx.root, 'contract.json', patch);
  addTask(ctx.root, ctx.env, contractFile);
  return contractFile;
}

const runDirOf = (root, taskId = 't1', phaseId = '01') =>
  path.join(root, '.maestro', 'evidence', phaseId, taskId, 'run');

function reviewAll(ctx, taskId = 't1') {
  const reportFile = path.join(ctx.root, `review-${taskId}.md`);
  writeFileIfMissing(reportFile, REVIEW_REPORT_TEXT);
  const diff = ctx.run(['review', 'diff', taskId]);
  assert.strictEqual(diff.status, 0, `review diff must exit 0: ${diff.stderr}`);
  const verify = ctx.run(['review', 'verify', taskId]);
  assert.strictEqual(verify.status, 0, `review verify must exit 0: ${verify.stderr}`);
  const independent = ctx.run(['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', reportFile]);
  assert.strictEqual(independent.status, 0, `review independent must exit 0: ${independent.stderr}`);
}

function durationSeconds(text) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(String(text));
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

// process.env minus NoDefaultCurrentDirectoryInExePath (case-insensitive).
function withoutNoDefaultDir(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() !== 'NODEFAULTCURRENTDIRECTORYINEXEPATH') out[key] = value;
  }
  return out;
}

// --- F-003 -------------------------------------------------------------------

test('F-003: MAESTRO git calls run the real git when git.exe is planted in the project', { skip: WIN_ONLY_SKIP }, () => {
  const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const hostnameExe = path.join(sysRoot, 'System32', 'hostname.exe');
  assert.ok(fs.existsSync(hostnameExe), `precondition: harmless system binary ${hostnameExe} exists`);
  const root = mkProject();
  fs.writeFileSync(path.join(root, 'seed.txt'), 'seed\n');
  const runGit = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  let r = runGit(['add', 'seed.txt']);
  assert.strictEqual(r.status, 0, `precondition: git add failed: ${r.stderr}`);
  r = runGit(['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-m', 'seed']);
  assert.strictEqual(r.status, 0, `precondition: git commit failed: ${r.stderr}`);
  const realHead = runGit(['rev-parse', 'HEAD']).stdout.trim();
  assert.match(realHead, /^[0-9a-f]{40}$/, 'precondition: real HEAD is a 40-hex commit hash');

  fs.copyFileSync(hostnameExe, path.join(root, 'git.exe'));

  withHome((home, env) => {
    const res = spawnSync(process.execPath, [BIN_ENTRY, 'init'], {
      cwd: root,
      env: withoutNoDefaultDir(env),
      encoding: 'utf8',
    });
    assert.strictEqual(res.status, 0, `maestro init must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
    const stateObj = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'project', 'state.json'), 'utf8'));
    assert.strictEqual(
      stateObj.audit_baseline.head,
      realHead,
      `MAESTRO must run the real git (HEAD ${realHead}), not the planted project git.exe (got ${JSON.stringify(stateObj.audit_baseline.head)})`,
    );
  });
});

test('F-003: delegate git calls use the real git when git.exe is planted in the project', { skip: WIN_ONLY_SKIP }, () => {
  const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const hostnameExe = path.join(sysRoot, 'System32', 'hostname.exe');
  assert.ok(fs.existsSync(hostnameExe), `precondition: harmless system binary ${hostnameExe} exists`);
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  const contractFile = setupTask(ctx);
  fs.writeFileSync(path.join(ctx.root, 'seed.txt'), 'seed\n');
  const runGit = (args) => spawnSync('git', args, { cwd: ctx.root, encoding: 'utf8' });
  let r = runGit(['add', 'seed.txt']);
  assert.strictEqual(r.status, 0, `precondition: git add failed: ${r.stderr}`);
  r = runGit(['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-m', 'seed']);
  assert.strictEqual(r.status, 0, `precondition: git commit failed: ${r.stderr}`);
  const realHead = runGit(['rev-parse', 'HEAD']).stdout.trim();
  assert.match(realHead, /^[0-9a-f]{40}$/, 'precondition: real HEAD is a 40-hex commit hash');

  fs.copyFileSync(hostnameExe, path.join(ctx.root, 'git.exe'));

  const res = spawnSync(
    process.execPath,
    [BIN_ENTRY, '-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'],
    { cwd: ctx.root, env: withoutNoDefaultDir(ctx.env), encoding: 'utf8' },
  );
  assert.strictEqual(res.status, 0, `delegate must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const dispatchFile = path.join(runDirOf(ctx.root), 'dispatch.json');
  assert.ok(fs.existsSync(dispatchFile), `dispatch.json must exist (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const dispatchJson = JSON.parse(fs.readFileSync(dispatchFile, 'utf8'));
  assert.strictEqual(
    dispatchJson.head_before,
    realHead,
    `dispatch's gitHead before the run must use the real git (HEAD ${realHead}), not the planted project git.exe (got ${JSON.stringify(dispatchJson.head_before)})`,
  );
  assert.strictEqual(
    dispatchJson.head_after,
    realHead,
    `dispatch's gitHead after the run must use the real git (HEAD ${realHead}), not the planted project git.exe (got ${JSON.stringify(dispatchJson.head_after)})`,
  );
});

test('F-003: the relay child environment carries NoDefaultCurrentDirectoryInExePath=1', { skip: WIN_ONLY_SKIP }, () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'env-probe.mjs') } });
  const contractFile = setupTask(ctx);
  const res = spawnSync(
    process.execPath,
    [BIN_ENTRY, '-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'],
    { cwd: ctx.root, env: withoutNoDefaultDir(ctx.env), encoding: 'utf8' },
  );
  assert.strictEqual(res.status, 0, `delegate must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const probeFile = path.join(runDirOf(ctx.root), 'env-probe.json');
  assert.ok(fs.existsSync(probeFile), `the fake relay must have echoed its env to ${probeFile}`);
  const probe = JSON.parse(fs.readFileSync(probeFile, 'utf8'));
  assert.strictEqual(
    probe.env.NODEFAULTCURRENTDIRECTORYINEXEPATH,
    '1',
    `the relay child env must carry NoDefaultCurrentDirectoryInExePath=1 (got ${JSON.stringify(probe.env.NODEFAULTCURRENTDIRECTORYINEXEPATH)})`,
  );
});

// --- F-004 -------------------------------------------------------------------

test('F-004: requireOwnerTerminal refuses an executor even when MAESTRO_OWNER_TERMINAL=1', () => {
  const scratch = mkProject();
  const previous = process.cwd();
  try {
    process.chdir(scratch);
    assert.doesNotThrow(() => owner.requireOwnerTerminal('x', {}), 'no session marker: allowed');
    assert.doesNotThrow(
      () => owner.requireOwnerTerminal('x', { MAESTRO_OWNER_TERMINAL: '1' }),
      'owner escape without a session marker: allowed',
    );
    for (const env of [
      { MAESTRO_EXECUTOR_TOKEN: 't', MAESTRO_OWNER_TERMINAL: '1' },
      { MAESTRO_EXECUTOR_TOKEN: 't', MAESTRO_HOOK_DISABLE: '1' },
      { MAESTRO_EXECUTOR_TOKEN: 't' },
    ]) {
      assert.throws(
        () => owner.requireOwnerTerminal('x', env),
        (err) => err && err.gate === 'OWNER_TERMINAL_REQUIRED',
        `requireOwnerTerminal must refuse OWNER_TERMINAL_REQUIRED with ${JSON.stringify(env)}`,
      );
    }
  } finally {
    process.chdir(previous);
  }
});

test('F-004: delegate strips MAESTRO_OWNER_TERMINAL, MAESTRO_HOOK_DISABLE and MAESTRO_ALLOW_MAIN_WRITE from the relay env', () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'env-probe.mjs') } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], {
    MAESTRO_OWNER_TERMINAL: '1',
    MAESTRO_HOOK_DISABLE: '1',
    MAESTRO_ALLOW_MAIN_WRITE: '1',
  });
  assert.strictEqual(res.status, 0, `delegate must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const probeFile = path.join(runDirOf(ctx.root), 'env-probe.json');
  assert.ok(fs.existsSync(probeFile), `the fake relay must have echoed its env to ${probeFile}`);
  const { env } = JSON.parse(fs.readFileSync(probeFile, 'utf8'));
  assert.ok(typeof env.PATH === 'string' && env.PATH.length > 0, 'PATH must be kept in the relay env');
  assert.ok(typeof env.MAESTRO_EXECUTOR_TOKEN === 'string' && env.MAESTRO_EXECUTOR_TOKEN.length > 0, 'MAESTRO_EXECUTOR_TOKEN stays');
  assert.ok(
    !('MAESTRO_OWNER_TERMINAL' in env),
    `MAESTRO_OWNER_TERMINAL must be absent from the relay env (got ${JSON.stringify(env.MAESTRO_OWNER_TERMINAL)})`,
  );
  assert.ok(
    !('MAESTRO_HOOK_DISABLE' in env),
    `MAESTRO_HOOK_DISABLE must be absent from the relay env (got ${JSON.stringify(env.MAESTRO_HOOK_DISABLE)})`,
  );
  assert.ok(
    !('MAESTRO_ALLOW_MAIN_WRITE' in env),
    `MAESTRO_ALLOW_MAIN_WRITE must be absent from the relay env (got ${JSON.stringify(env.MAESTRO_ALLOW_MAIN_WRITE)})`,
  );
});

// --- F-005 (D-002 option C) --------------------------------------------------

test('F-005: an out-of-scope new file is named in the delegate output and dispatch.json', () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'create-files.mjs') } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], {
    R1802_CREATE_FILES: 'src/util.js,scripts/postinstall.js',
  });
  assert.strictEqual(res.status, 0, `delegate must complete (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(fs.existsSync(path.join(ctx.root, 'scripts', 'postinstall.js')), 'precondition: the relay created scripts/postinstall.js');
  const output = `${res.stdout}\n${res.stderr}`;
  assert.ok(
    output.includes('scripts/postinstall.js'),
    `delegate output must name the out-of-scope path scripts/postinstall.js: ${output}`,
  );
  const dispatchJson = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root), 'dispatch.json'), 'utf8'));
  assert.ok(
    JSON.stringify(dispatchJson).includes('scripts/postinstall.js'),
    `dispatch.json must name the out-of-scope path scripts/postinstall.js: ${JSON.stringify(dispatchJson)}`,
  );
});

test('F-005: an out-of-scope new file is listed by review diff', () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'create-files.mjs') } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], {
    R1802_CREATE_FILES: 'src/util.js,scripts/postinstall.js',
  });
  assert.strictEqual(res.status, 0, `delegate must complete (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const diffRes = ctx.run(['review', 'diff', 't1']);
  assert.strictEqual(diffRes.status, 0, `review diff must exit 0: ${diffRes.stderr}`);
  const patch = fs.readFileSync(path.join(ctx.root, '.maestro', 'evidence', '01', 't1', 'diff.patch'), 'utf8');
  assert.ok(patch.includes('src/util.js'), 'in-scope change stays in diff.patch');
  assert.ok(
    patch.includes('scripts/postinstall.js'),
    `review diff artifact must list the out-of-scope path scripts/postinstall.js: ${patch}`,
  );
});

test('F-005: task accept refuses OUT_OF_SCOPE until an owner recontract covers the touched path', () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'create-files.mjs') } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], {
    R1802_CREATE_FILES: 'src/util.js,scripts/postinstall.js',
  });
  assert.strictEqual(res.status, 0, `delegate must complete (stdout: ${res.stdout} stderr: ${res.stderr})`);
  reviewAll(ctx, 't1');
  const accept = ctx.run(['task', 'accept', 't1']);
  assertGateRefusal(accept, 'OUT_OF_SCOPE');

  const widened = writeContract(ctx.root, 'contract-widened.json', {
    scope: ['src/util.js', 'scripts/postinstall.js'],
  });
  const recontract = ctx.run([
    'task',
    'recontract',
    't1',
    '--contract',
    widened,
    '--by',
    'owner',
    '--note',
    'scripts/postinstall.js belongs to this task',
  ]);
  assert.strictEqual(
    recontract.status,
    0,
    `an owner recontract widening the scope to cover the touched path must exit 0 (stderr: ${recontract.stderr})`,
  );
  reviewAll(ctx, 't1');
  const acceptAfter = ctx.run(['task', 'accept', 't1']);
  assert.strictEqual(acceptAfter.status, 0, `accept succeeds once the scope covers the touched path: ${acceptAfter.stderr}`);
});

test('F-005: a read-only run that creates a file is named and task accept refuses OUT_OF_SCOPE', () => {
  const ctx = context({ relayFor: { claude: path.join(P3_FIXTURES, 'create-files.mjs') } });
  const contractFile = setupTask(ctx, { implementer: 'claude' }, 'claude');
  const res = ctx.run(
    ['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--mode', 'read-only'],
    { R1802_CREATE_FILES: 'src/util.js' },
  );
  assert.strictEqual(res.status, 0, `delegate must complete (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(
    fs.existsSync(path.join(ctx.root, 'src', 'util.js')),
    'precondition: the relay created src/util.js during the read-only run',
  );
  const output = `${res.stdout}\n${res.stderr}`;
  assert.ok(
    output.includes('src/util.js'),
    `delegate output must name the file a read-only run touched (src/util.js): ${output}`,
  );
  const dispatchJson = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root), 'dispatch.json'), 'utf8'));
  assert.ok(
    JSON.stringify(dispatchJson).includes('src/util.js'),
    `dispatch.json must name the file a read-only run touched (src/util.js): ${JSON.stringify(dispatchJson)}`,
  );
  reviewAll(ctx, 't1');
  assertGateRefusal(ctx.run(['task', 'accept', 't1']), 'OUT_OF_SCOPE');
});

test('F-005: an in-scope-only run is still accepted (control)', () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'create-files.mjs') } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'], {
    R1802_CREATE_FILES: 'src/util.js',
  });
  assert.strictEqual(res.status, 0, `delegate must complete (stdout: ${res.stdout} stderr: ${res.stderr})`);
  reviewAll(ctx, 't1');
  const accept = ctx.run(['task', 'accept', 't1']);
  assert.strictEqual(accept.status, 0, `an in-scope-only run is accepted: ${accept.stderr}`);
});

// --- F-015 -------------------------------------------------------------------

test('F-015: with no --timeout a default bound reaches the relay argv', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy']);
  assert.strictEqual(res.status, 0, `delegate must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const { argv } = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root), 'argv.json'), 'utf8'));
  const i = argv.indexOf('--timeout');
  assert.ok(i !== -1 && i + 1 < argv.length, `a default --timeout must reach the relay: ${JSON.stringify(argv)}`);
  assert.strictEqual(
    durationSeconds(argv[i + 1]),
    3600,
    `the default relay timeout is 60 minutes (got ${JSON.stringify(argv[i + 1])}): ${JSON.stringify(argv)}`,
  );
});

test('F-015: dispatch passes a bounded timeout to spawnSync', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  const contractFile = setupTask(ctx);
  const outFile = path.join(ctx.home, 'spawn-probe.json');
  const probeRes = spawnSync(
    process.execPath,
    [path.join(P3_FIXTURES, 'spawn-probe.js'), repoRoot, outFile, '-d', 'delegate', '--contract', contractFile, '--tier', 'heavy'],
    { cwd: ctx.root, env: ctx.env, encoding: 'utf8' },
  );
  assert.ok(!probeRes.error, `spawn probe must start: ${probeRes.error && probeRes.error.message}`);
  assert.ok(
    fs.existsSync(outFile),
    `spawn probe must write ${outFile} (stdout: ${probeRes.stdout} stderr: ${probeRes.stderr})`,
  );
  const probe = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.strictEqual(probe.exitCode, 0, `probe CLI must exit 0: ${JSON.stringify(probe)} (stderr: ${probeRes.stderr})`);
  assert.ok(probe.records.length >= 1, `the relay spawn must be recorded: ${JSON.stringify(probe)}`);
  assert.strictEqual(
    probe.records[0].hasTimeout,
    true,
    `spawnSync must carry a timeout option: ${JSON.stringify(probe.records[0])}`,
  );
  const timeout = probe.records[0].timeout;
  assert.ok(
    typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0,
    `spawnSync timeout must be a positive number of milliseconds: ${JSON.stringify(probe.records[0])}`,
  );
});

test('F-015: a run that hits its timeout still writes dispatch.json, the delegate audit line and clears active-runs', () => {
  const ctx = context({ relayFor: { kimi: path.join(P3_FIXTURES, 'slow-create.mjs') } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--timeout', '1s'], {
    R1802_CREATE_FILES: 'src/util.js',
    R1802_SLEEP_MS: '12000',
  });
  assert.strictEqual(
    res.status,
    1,
    `a run whose bound is hit must exit 1 (got ${res.status}; stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
  const runDir = runDirOf(ctx.root);
  const dispatchFile = path.join(runDir, 'dispatch.json');
  assert.ok(
    fs.existsSync(dispatchFile),
    `dispatch.json must be written when the bound is hit (stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
  const dispatchJson = JSON.parse(fs.readFileSync(dispatchFile, 'utf8'));
  assert.ok(
    dispatchJson.status === 'INTERRUPTED' || dispatchJson.status === 'timeout',
    `a bounded run records status INTERRUPTED or timeout (got ${JSON.stringify(dispatchJson.status)})`,
  );
  assert.ok(
    fs.existsSync(path.join(ctx.root, 'src', 'util.js')),
    'precondition: the relay created src/util.js before stalling',
  );
  const changesFile = path.join(ctx.root, '.maestro', 'audit', 'changes.jsonl');
  const changes = fs.existsSync(changesFile)
    ? fs
        .readFileSync(changesFile, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line))
    : [];
  const delegateLine = changes.find((line) => line.tool === 'delegate' && line.actor === dispatchJson.actor);
  assert.ok(
    delegateLine,
    `the delegate audit line for run ${dispatchJson.actor} must be written when the bound is hit: ${JSON.stringify(changes)}`,
  );
  assert.strictEqual(
    delegateLine.ok,
    false,
    `the bounded run's delegate audit line records ok false: ${JSON.stringify(delegateLine)}`,
  );
  const activeFile = path.join(ctx.root, '.maestro', 'session', 'active-runs.json');
  const active = fs.existsSync(activeFile) ? JSON.parse(fs.readFileSync(activeFile, 'utf8')) : [];
  assert.ok(Array.isArray(active), `active-runs.json must be a JSON array: ${JSON.stringify(active)}`);
  assert.ok(
    !active.some((record) => record && record.run_id === dispatchJson.run_id),
    `the active-run record for ${dispatchJson.run_id} must be removed: ${JSON.stringify(active)}`,
  );
});

test('F-015: an explicit --timeout still reaches the relay (control)', () => {
  const ctx = context({ relayFor: { kimi: 'argv-echo' } });
  const contractFile = setupTask(ctx);
  const res = ctx.run(['-d', 'delegate', '--contract', contractFile, '--tier', 'heavy', '--timeout', '5s']);
  assert.strictEqual(res.status, 0, `delegate must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
  const { argv } = JSON.parse(fs.readFileSync(path.join(runDirOf(ctx.root), 'argv.json'), 'utf8'));
  const i = argv.indexOf('--timeout');
  assert.ok(i !== -1 && i + 1 < argv.length, `--timeout must reach the relay: ${JSON.stringify(argv)}`);
  assert.strictEqual(durationSeconds(argv[i + 1]), 5, `--timeout 5s must override the default: ${JSON.stringify(argv)}`);
});
