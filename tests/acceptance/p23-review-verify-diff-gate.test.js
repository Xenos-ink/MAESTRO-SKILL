'use strict';

// PHASE-05 acceptance tests (written test-first before implementation).
//
// Contracts under test (.maestro/project/phases/PHASE-05.md):
//   1. `maestro review verify` persists full stdout AND stderr (bounded per
//      command, 1 MB cap) in verify.log while preserving `exit <code> <command>`
//      lines and the trailing `exit 0` / `exit 1` line so
//      `evidence.verifyLogPassed()` stays accurate.
//   2. Contracts accept optional `verification_shell`: "default" | "pwsh"
//      (rejecting invalid values with CONTRACT_INVALID). When
//      `verification_shell === "pwsh"`, `cmdSingleQuoted()` rejection is
//      skipped on Windows and `review verify` executes commands via `pwsh`
//      (falling back to `powershell.exe` on Windows when `pwsh` is missing)
//      with `shell: false`, avoiding cmd.exe single-quote mangling.
//   3. Per-task `review diff` captures `baseline_tree` on first delegation
//      (not overwritten on a retry delegation of the same delegated task, and
//      refreshed after rework), so uncommitted changes from an earlier task do
//      NOT appear in the later task's diff.patch while the later task's own
//      edits (including staged and committed changes) DO appear.
//      `--against-head` still diffs against HEAD.
//   4. `phases.mutate(root, mutator, type, dataFn)` runs load -> mutator ->
//      save atomically inside `withLock(root)` so sequential and concurrent
//      fast updates succeed without lost updates, while stale direct
//      `phases.save()` still refuses CONCURRENT_UPDATE.
//   5. `maestro review gate <task>` executes `diff` and `verify` in one CLI
//      call and records both artifacts (exiting 3 VERIFY_FAILED if verify
//      fails).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');
const contract = require('../../lib/core/contract.js');
const evidence = require('../../lib/core/evidence.js');
const phases = require('../../lib/core/phases.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const validContractPath = path.resolve(__dirname, '..', 'fixtures', 'contracts', 'valid.json');

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship PHASE-05 acceptance demo.',
  '## Intent', '- Literal ask: verify review, diff, shell, mutate, and gate behavior.',
  '## End result', 'All PHASE-05 contracts pass.',
  '## Problem', 'verify.log drops output, cmd.exe mangles quotes, diffs mix tasks, races happen.',
  '## What exists now', 'Existing maestro CLI in temp repo.',
  '## Constraints', '- Node >= 18; zero runtime dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Demo plan for PHASE-05 acceptance tests.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing.',
  '',
  '## Architecture',
  '- Standard maestro CLI project.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- None.',
  '',
  '## Verification strategy',
  '- node -e "process.exit(0)"',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const ACCEPTANCE_TEST_TEXT = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 demo', () => { assert.ok(true); });",
  '',
].join('\n');

const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Exercise review verify, diff, mutate, and gate.',
  '',
  '## Scope',
  '- src/',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- p01t1: first task',
  '- p01t2: second task',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

function readValidContract() {
  return JSON.parse(fs.readFileSync(validContractPath, 'utf8'));
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function gitOk(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')} failed (exit ${res.status}): ${res.stderr}`);
  return res.stdout;
}

function runOk(root, env, args, what = args.join(' ')) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `expected exit 0 for ${what} (got ${res.status})\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res;
}

function inProject(fn) {
  const root = mkProject();
  gitOk(root, ['config', 'user.email', 'test@example.com']);
  gitOk(root, ['config', 'user.name', 'Test User']);
  return withHome((home, env) => fn(root, home, env));
}

function walkToPhaseStarted(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFile(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk']);
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk']);
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk']);
  writeFile(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFile(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit']);
  runOk(root, env, ['questions', 'check']);
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk']);
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk']);
  writeFile(path.join(root, 'PHASE-01.md'), PHASE_TEXT);
  writeFile(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  gitOk(root, ['add', 'PHASE-01.md', 'acceptance/phase-01.test.js']);
  gitOk(root, ['commit', '-m', 'add phase and acceptance test']);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md']);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'approved']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  runOk(root, env, ['phase', 'start', '01']);
}

function writeContract(dir, name, overrides) {
  const file = path.join(dir, name);
  const doc = { ...readValidContract(), ...overrides };
  writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

function findPowerShell() {
  const candidates = process.platform === 'win32' ? ['pwsh', 'powershell.exe'] : ['pwsh'];
  for (const exe of candidates) {
    const probe = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
      encoding: 'utf8',
    });
    if (!probe.error && probe.status === 0) return exe;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Full stdout + stderr persisted in verify.log (with 1 MB cap)
// ---------------------------------------------------------------------------

test('p23: review verify persists stdout and stderr in verify.log for passing and failing commands', () => {
  inProject((root, home, env) => {
    walkToPhaseStarted(root, env);

    const passCmd = 'node -e "console.log(\'OUT_\' + \'PASS_123\'); console.error(\'ERR_\' + \'PASS_456\');"';
    const cPass = writeContract(home, 'c-pass.json', {
      task_id: 'p01t1',
      verification: [passCmd],
      completion_criteria: [`\`${passCmd}\` exits 0`],
    });
    runOk(root, env, ['task', 'add', '01', 'p01t1', '--contract', cPass]);
    runOk(root, env, ['review', 'verify', 'p01t1']);

    const passLogPath = path.join(root, '.maestro', 'evidence', '01', 'p01t1', 'verify.log');
    const passLog = fs.readFileSync(passLogPath, 'utf8');
    assert.ok(passLog.includes('OUT_PASS_123'), `verify.log must contain stdout:\n${passLog}`);
    assert.ok(passLog.includes('ERR_PASS_456'), `verify.log must contain stderr:\n${passLog}`);
    assert.ok(passLog.includes(`exit 0 ${passCmd}`), `verify.log must preserve per-command exit line:\n${passLog}`);
    assert.strictEqual(passLog.trimEnd().split(/\r?\n/).pop(), 'exit 0', 'verify.log must end with exit 0');
    assert.strictEqual(evidence.verifyLogPassed(passLog), true, 'verifyLogPassed must return true');

    const failCmd = 'node -e "console.log(\'OUT_\' + \'FAIL_789\'); console.error(\'ERR_\' + \'FAIL_012\'); process.exit(1);"';
    const cFail = writeContract(home, 'c-fail.json', {
      task_id: 'p01t2',
      verification: [failCmd],
      completion_criteria: [`\`${failCmd}\` exits 0`],
    });
    runOk(root, env, ['task', 'add', '01', 'p01t2', '--contract', cFail]);
    const failRes = runCli(['review', 'verify', 'p01t2'], { cwd: root, env });
    assert.strictEqual(failRes.status, 3, `expected exit 3 on failing verify (stderr: ${failRes.stderr})`);
    assert.match(failRes.stderr, /VERIFY_FAILED/);

    const failLogPath = path.join(root, '.maestro', 'evidence', '01', 'p01t2', 'verify.log');
    const failLog = fs.readFileSync(failLogPath, 'utf8');
    assert.ok(failLog.includes('OUT_FAIL_789'), `verify.log must contain failing stdout:\n${failLog}`);
    assert.ok(failLog.includes('ERR_FAIL_012'), `verify.log must contain failing stderr:\n${failLog}`);
    assert.ok(failLog.includes(`exit 1 ${failCmd}`), `verify.log must preserve per-command exit line:\n${failLog}`);
    assert.strictEqual(failLog.trimEnd().split(/\r?\n/).pop(), 'exit 1', 'verify.log must end with exit 1');
    assert.strictEqual(evidence.verifyLogPassed(failLog), false, 'verifyLogPassed must return false');
  });
});

test('p23: evidence.runCommands caps per-command output at ~1 MB while keeping verifyLogPassed accurate', () => {
  inProject((root) => {
    const bigCmd = 'node -e "process.stdout.write(\'A\'.repeat(1500000))"';
    const res = evidence.runCommands(root, [bigCmd]);
    assert.strictEqual(res.overall, 0);
    assert.strictEqual(evidence.verifyLogPassed(res.text), true);
    assert.ok(res.text.includes(`exit 0 ${bigCmd}`), 'per-command exit summary preserved');
    assert.strictEqual(res.text.trimEnd().split(/\r?\n/).pop(), 'exit 0', 'trailing exit 0 preserved');
    assert.ok(res.text.includes('A'.repeat(1000)), 'verify.log must actually persist stdout before capping');
    assert.ok(
      Buffer.byteLength(res.text, 'utf8') < 1.2 * 1024 * 1024,
      `expected verify.log output to be capped near 1 MB, got ${Buffer.byteLength(res.text, 'utf8')} bytes`,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Contract verification_shell ("default" | "pwsh") + shell: false execution
// ---------------------------------------------------------------------------

test('p23: contract accepts verification_shell default|pwsh, rejects invalid values, and skips cmdSingleQuoted for pwsh', () => {
  inProject((root, home, env) => {
    const pwshQuoted = "git diff --name-only -- 'src/*.js'";

    const cDefault = writeContract(home, 'c-default.json', { verification_shell: 'default' });
    assert.strictEqual(runCli(['contract', 'check', cDefault, '--tier', 'heavy'], { cwd: root, env }).status, 0);

    const cPwsh = writeContract(home, 'c-pwsh.json', {
      verification_shell: 'pwsh',
      verification: [pwshQuoted],
      completion_criteria: [`\`${pwshQuoted}\` exits 0`],
    });
    const okPwsh = runCli(['contract', 'check', cPwsh, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(okPwsh.status, 0, `expected pwsh contract check exit 0: ${okPwsh.stderr}`);

    for (const badVal of ['bash', 'cmd', '', 42]) {
      const cBad = writeContract(home, 'c-bad.json', { verification_shell: badVal });
      const badRes = runCli(['contract', 'check', cBad, '--tier', 'heavy'], { cwd: root, env });
      assert.strictEqual(badRes.status, 3, `expected exit 3 for verification_shell=${JSON.stringify(badVal)}: ${badRes.stderr}`);
      assert.match(badRes.stderr, /CONTRACT_INVALID/);
      assert.match(badRes.stderr, /verification_shell/);
    }

    assert.throws(
      () => contract.assertShellPortable({ verification: [pwshQuoted] }, 'win32'),
      (err) => err.gate === 'CONTRACT_INVALID',
      'default shell still rejects single quotes on win32',
    );
    assert.throws(
      () => contract.assertShellPortable({ verification_shell: 'default', verification: [pwshQuoted] }, 'win32'),
      (err) => err.gate === 'CONTRACT_INVALID',
      'explicit default shell still rejects single quotes on win32',
    );
    assert.doesNotThrow(
      () => contract.assertShellPortable({ verification_shell: 'pwsh', verification: [pwshQuoted] }, 'win32'),
      'verification_shell: "pwsh" skips cmdSingleQuoted rejection on win32',
    );
  });
});

test('p23: review verify executes verification_shell pwsh single-quoted expressions without cmd.exe mangling', (t) => {
  const psExe = findPowerShell();
  if (!psExe) {
    t.skip('neither pwsh nor powershell.exe is available on this host');
    return;
  }

  inProject((root, home, env) => {
    walkToPhaseStarted(root, env);
    const pwshCmd = "if ('a b' -eq 'a b') { Write-Output ('PWSH_' + 'SINGLE_QUOTE_OK'); exit 0 } else { exit 1 }";
    const cPwsh = writeContract(home, 'c-pwsh-run.json', {
      task_id: 'p01t1',
      verification_shell: 'pwsh',
      verification: [pwshCmd],
      completion_criteria: [`\`${pwshCmd}\` exits 0`],
    });
    runOk(root, env, ['task', 'add', '01', 'p01t1', '--contract', cPwsh]);
    runOk(root, env, ['review', 'verify', 'p01t1']);

    const logPath = path.join(root, '.maestro', 'evidence', '01', 'p01t1', 'verify.log');
    const log = fs.readFileSync(logPath, 'utf8');
    assert.ok(log.includes('PWSH_SINGLE_QUOTE_OK'), `expected pwsh stdout in verify.log (${psExe}):\n${log}`);
    assert.strictEqual(evidence.verifyLogPassed(log), true, `expected verifyLogPassed true:\n${log}`);
  });
});

// ---------------------------------------------------------------------------
// 3. Per-task review diff from baseline_tree + --against-head
// ---------------------------------------------------------------------------

test('p23: review diff isolates per-task edits via baseline_tree, preserves on retry, refreshes after rework, and supports --against-head', () => {
  inProject((root, home, env) => {
    writeFile(path.join(root, 'src', 'base.js'), 'module.exports = "base-0";\n');
    writeFile(path.join(root, 'src', 't1.js'), 'module.exports = "t1-0";\n');
    writeFile(path.join(root, 'src', 't2.js'), 'module.exports = "t2-0";\n');
    gitOk(root, ['add', 'src/base.js', 'src/t1.js', 'src/t2.js']);
    gitOk(root, ['commit', '-m', 'initial sources']);

    walkToPhaseStarted(root, env);

    const c1 = writeContract(home, 'c1.json', { task_id: 'p01t1', scope: ['src/t1.js'] });
    const c2 = writeContract(home, 'c2.json', { task_id: 'p01t2', scope: ['src/t2.js'] });
    runOk(root, env, ['task', 'add', '01', 'p01t1', '--contract', c1]);
    runOk(root, env, ['delegate', '--contract', c1, '--tier', 'heavy']);

    // Earlier task leaves an uncommitted edit in src/t1.js.
    writeFile(path.join(root, 'src', 't1.js'), 'module.exports = "T1_UNCOMMITTED_EDIT";\n');

    // Second task is added and delegated: captures baseline_tree including T1's uncommitted edit.
    runOk(root, env, ['task', 'add', '01', 'p01t2', '--contract', c2]);
    runOk(root, env, ['delegate', '--contract', c2, '--tier', 'heavy']);
    const firstStore = phases.load(root);
    const firstBaseline = firstStore.tasks.p01t2.baseline_tree;
    assert.ok(typeof firstBaseline === 'string' && firstBaseline.length > 0, 'baseline_tree must be captured on first delegation');

    // Second task writes an edit before a retry delegation of the same delegated task.
    writeFile(path.join(root, 'src', 't2.js'), 'module.exports = "T2_RETRY_V1";\n');
    runOk(root, env, ['delegate', '--contract', c2, '--tier', 'heavy']);
    const retryStore = phases.load(root);
    assert.strictEqual(retryStore.tasks.p01t2.baseline_tree, firstBaseline, 'baseline_tree must not be overwritten on retry delegation');

    runOk(root, env, ['review', 'diff', 'p01t2']);
    const diffPath = path.join(root, '.maestro', 'evidence', '01', 'p01t2', 'diff.patch');
    const diff1 = fs.readFileSync(diffPath, 'utf8');
    assert.ok(!diff1.includes('T1_UNCOMMITTED_EDIT'), `earlier task edit must not appear in p01t2 diff:\n${diff1}`);
    assert.ok(diff1.includes('T2_RETRY_V1'), `p01t2 edit must appear in p01t2 diff:\n${diff1}`);

    // Staged edit by p01t2 still appears and t1 still stays excluded.
    writeFile(path.join(root, 'src', 't2.js'), 'module.exports = "T2_STAGED_V2";\n');
    gitOk(root, ['add', 'src/t2.js']);
    runOk(root, env, ['review', 'diff', 'p01t2']);
    const diffStaged = fs.readFileSync(diffPath, 'utf8');
    assert.ok(!diffStaged.includes('T1_UNCOMMITTED_EDIT'), `t1 edit must stay excluded for staged diff:\n${diffStaged}`);
    assert.ok(diffStaged.includes('T2_STAGED_V2'), `p01t2 staged edit must appear:\n${diffStaged}`);

    // Committed edit by p01t2 still appears vs baseline_tree, while t1 stays excluded.
    gitOk(root, ['commit', '-m', 't2 committed edit']);
    runOk(root, env, ['review', 'diff', 'p01t2']);
    const diffCommitted = fs.readFileSync(diffPath, 'utf8');
    assert.ok(!diffCommitted.includes('T1_UNCOMMITTED_EDIT'), `t1 edit must stay excluded for committed diff:\n${diffCommitted}`);
    assert.ok(diffCommitted.includes('T2_STAGED_V2'), `p01t2 committed edit must appear:\n${diffCommitted}`);

    // --against-head restores full diff against HEAD (so t1 uncommitted edit appears).
    runOk(root, env, ['review', 'diff', 'p01t2', '--against-head']);
    const diffHead = fs.readFileSync(diffPath, 'utf8');
    assert.ok(diffHead.includes('T1_UNCOMMITTED_EDIT'), `--against-head must include uncommitted t1 edit:\n${diffHead}`);

    // Rework refreshes baseline_tree on the next delegation.
    const reportAbs = path.join(root, '.maestro', 'evidence', '01', 'p01t2', 'report.md');
    writeFile(reportAbs, '# Report p01t2\n');
    runOk(root, env, ['task', 'returned', 'p01t2', '--report', reportAbs]);
    runOk(root, env, ['review', 'verify', 'p01t2']);
    const reviewReport = path.join(home, 'review-p01t2.md');
    writeFile(reviewReport, '# Independent review\nRequest rework.\n');
    runOk(root, env, ['review', 'independent', 'p01t2', '--reviewer', 'reviewer-z', '--report', reviewReport]);
    runOk(root, env, ['task', 'rework', 'p01t2', '--reason', 'refresh baseline']);

    writeFile(path.join(root, 'src', 'base.js'), 'module.exports = "BASE_POST_REWORK";\n');
    runOk(root, env, ['delegate', '--contract', c2, '--tier', 'heavy']);
    const reworkStore = phases.load(root);
    const refreshedBaseline = reworkStore.tasks.p01t2.baseline_tree;
    assert.ok(typeof refreshedBaseline === 'string' && refreshedBaseline.length > 0, 'baseline_tree present after rework delegation');
    assert.notStrictEqual(refreshedBaseline, firstBaseline, 'baseline_tree must refresh after rework');

    writeFile(path.join(root, 'src', 't2.js'), 'module.exports = "T2_AFTER_REWORK";\n');
    runOk(root, env, ['review', 'diff', 'p01t2']);
    const diffRework = fs.readFileSync(diffPath, 'utf8');
    assert.ok(!diffRework.includes('BASE_POST_REWORK'), `pre-re-delegation base edit must not appear:\n${diffRework}`);
    assert.ok(diffRework.includes('T2_AFTER_REWORK'), `post-rework edit must appear:\n${diffRework}`);
  });
});

// ---------------------------------------------------------------------------
// 4. Atomic phases.mutate vs stale phases.save CONCURRENT_UPDATE
// ---------------------------------------------------------------------------

test('p23: phases.mutate applies sequential and concurrent updates safely while stale phases.save refuses CONCURRENT_UPDATE', async () => {
  const root = mkProject();
  await withHome(async (home, env) => {
    runOk(root, env, ['init']);
    assert.strictEqual(typeof phases.mutate, 'function', 'phases.mutate must be exported');

    // Sequential mutations.
    phases.mutate(root, (store) => { store.phases['90'] = { status: 'pending' }; }, 'TEST_MUTATE', () => ({ n: 1 }));
    phases.mutate(root, (store) => { store.phases['91'] = { status: 'pending' }; }, 'TEST_MUTATE', () => ({ n: 2 }));

    // Concurrent multi-process mutations under withLock.
    const phasesModulePath = path.join(repoRoot, 'lib', 'core', 'phases.js');
    const workerCode = [
      'const phases = require(process.argv[1]);',
      'const root = process.argv[2];',
      'const id = process.argv[3];',
      "phases.mutate(root, (s) => { s.phases[id] = { status: 'pending' }; }, 'TEST_MUTATE', () => ({ id }));",
    ].join('\n');

    const ids = ['92', '93', '94', '95'];
    await Promise.all(
      ids.map((id) => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', workerCode, phasesModulePath, root, id], {
          cwd: root,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code !== 0) reject(new Error(`worker ${id} exited ${code}: ${stderr}`));
          else resolve();
        });
      })),
    );

    const onDisk = phases.load(root);
    for (const id of ['90', '91', ...ids]) {
      assert.ok(onDisk.phases[id], `expected phase ${id} to be preserved after concurrent mutate`);
    }

    // Stale direct save() must still refuse CONCURRENT_UPDATE.
    const a = phases.load(root);
    const b = phases.load(root);
    a.phases['98'] = { status: 'pending' };
    phases.save(root, a, 'TEST_EVENT', { n: 98 });
    b.phases['99'] = { status: 'pending' };
    assert.throws(
      () => phases.save(root, b, 'TEST_EVENT', { n: 99 }),
      (err) => err.gate === 'CONCURRENT_UPDATE',
      'stale direct phases.save must still throw CONCURRENT_UPDATE',
    );
    const finalStore = phases.load(root);
    assert.ok(finalStore.phases['98'], 'fresh save persisted');
    assert.strictEqual(finalStore.phases['99'], undefined, 'stale save wrote nothing');
  });
});

// ---------------------------------------------------------------------------
// 5. maestro review gate <task>
// ---------------------------------------------------------------------------

test('p23: maestro review gate runs diff and verify in one call and exits 3 VERIFY_FAILED when verify fails', () => {
  inProject((root, home, env) => {
    writeFile(path.join(root, 'src', 'util.js'), 'module.exports = 0;\n');
    gitOk(root, ['add', 'src/util.js']);
    gitOk(root, ['commit', '-m', 'init util']);

    walkToPhaseStarted(root, env);

    const passCmd = 'node -e "console.log(\'GATE_\' + \'PASS_OUT\')"';
    const cPass = writeContract(home, 'c-gate-pass.json', {
      task_id: 'p01t1',
      scope: ['src/util.js'],
      verification: [passCmd],
      completion_criteria: [`\`${passCmd}\` exits 0`],
    });
    runOk(root, env, ['task', 'add', '01', 'p01t1', '--contract', cPass]);
    runOk(root, env, ['delegate', '--contract', cPass, '--tier', 'heavy']);
    writeFile(path.join(root, 'src', 'util.js'), 'module.exports = 42;\n');

    runOk(root, env, ['review', 'gate', 'p01t1']);
    const store1 = phases.load(root);
    assert.ok(store1.tasks.p01t1.review.diff, 'review gate records diff artifact');
    assert.ok(store1.tasks.p01t1.review.verify, 'review gate records verify artifact');
    assert.ok(evidence.intact(root, store1.tasks.p01t1.review.diff), 'diff artifact intact');
    assert.ok(evidence.intact(root, store1.tasks.p01t1.review.verify), 'verify artifact intact');
    const diff1 = fs.readFileSync(path.join(root, store1.tasks.p01t1.review.diff.path), 'utf8');
    const log1 = fs.readFileSync(path.join(root, store1.tasks.p01t1.review.verify.path), 'utf8');
    assert.ok(diff1.includes('module.exports = 42;'), `expected diff content:\n${diff1}`);
    assert.ok(log1.includes('GATE_PASS_OUT'), `expected verify output:\n${log1}`);
    assert.strictEqual(evidence.verifyLogPassed(log1), true);

    const failCmd = 'node -e "console.log(\'GATE_\' + \'FAIL_OUT\'); console.error(\'GATE_\' + \'FAIL_ERR\'); process.exit(1);"';
    const cFail = writeContract(home, 'c-gate-fail.json', {
      task_id: 'p01t2',
      scope: ['src/util.js'],
      verification: [failCmd],
      completion_criteria: [`\`${failCmd}\` exits 0`],
    });
    runOk(root, env, ['task', 'add', '01', 'p01t2', '--contract', cFail]);
    const failRes = runCli(['review', 'gate', 'p01t2'], { cwd: root, env });
    assert.strictEqual(failRes.status, 3, `expected exit 3 VERIFY_FAILED (stderr: ${failRes.stderr})`);
    assert.match(failRes.stderr, /VERIFY_FAILED/);

    const store2 = phases.load(root);
    assert.ok(store2.tasks.p01t2.review.diff, 'failing review gate still records diff artifact');
    assert.ok(store2.tasks.p01t2.review.verify, 'failing review gate still records verify artifact');
    const log2 = fs.readFileSync(path.join(root, store2.tasks.p01t2.review.verify.path), 'utf8');
    assert.ok(log2.includes('GATE_FAIL_OUT'), `expected failing stdout in verify.log:\n${log2}`);
    assert.ok(log2.includes('GATE_FAIL_ERR'), `expected failing stderr in verify.log:\n${log2}`);
    assert.strictEqual(evidence.verifyLogPassed(log2), false);
  });
});
