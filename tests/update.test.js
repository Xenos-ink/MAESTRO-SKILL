'use strict';

// P25a acceptance tests — `maestro --version`, `maestro version`, `maestro
// link`, `maestro unlink` and `maestro update [--dry-run]`: installing and
// updating MAESTRO becomes one command each, following the npm-link pattern (the
// global `maestro` is an `npm link` symlink made inside the skill folder, so
// the command always points at the skill folder). Written test-first: none of
// these commands exists yet, so every test below fails today — `--version` is
// an unknown flag and `version`/`link`/`unlink`/`update` are unknown commands,
// all exiting 2.
//
// ============================================================================
// FIXED CLI CONTRACT the implementer must meet (this file is the authority)
// ============================================================================
// (A) `maestro --version` and `maestro version` print exactly one line
//     `maestro <VERSION file content, trimmed>` — the VERSION file that sits
//     next to bin/maestro.js of the RUNNING checkout — and exit 0. Neither is
//     gated by the agent-session markers.
// (B) `maestro link` runs `npm link` inside the skill folder — the folder
//     that contains bin/maestro.js, derived from the RUNNING bin, never from
//     the cwd — then checks that the global `maestro` resolves to this folder
//     and prints the npm prefix bin directory (the directory that receives
//     the shim: <prefix> on Windows, <prefix>/bin elsewhere); exit 0.
//     `maestro unlink` runs `npm unlink -g maestro-skill` (the package.json
//     name) and exits 0; afterwards the shim is gone. Both honour
//     npm_config_prefix (and the rest of npm's env, e.g. npm_config_cache), so
//     the tests point them at a temp prefix and never touch the real global
//     npm. npm itself runs through the usual cross-platform runner (cmd.exe
//     /d /s /c <line> on Windows — npm is npm.cmd there — direct spawn
//     elsewhere).
// (C) `maestro update [--dry-run]`:
//     * Refuses inside an agent session with exit 3 OWNER_TERMINAL_REQUIRED —
//       the same rule and markers as `maestro hooks remove`: any NON-EMPTY
//       one of CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CODEX_SANDBOX,
//       CODEX_THREAD_ID, KIMI_SESSION_ID, KIMI_CODE_SESSION_ID,
//       KIMI_CODE_WORKSPACE_ID, ZCODE_SESSION, OPENCODE,
//       MAESTRO_EXECUTOR_TOKEN refuses; MAESTRO_OWNER_TERMINAL=1 is the owner
//       escape. On refusal NOTHING runs and NOTHING changes.
//     * Steps, in order, each printed as ONE line
//       `step N: <name>: ok|skipped|failed (<detail>)`:
//         1 update the skill: if the skill folder is a git checkout (a .git
//           entry exists in it), `git -C <skill> pull --ff-only`; otherwise,
//           if the skills lock file <HOME>/.agents/.skill-lock.json lists
//           maestro, run the npx program with the exact argument vector
//           `-y skills update maestro -g -y` (program `npx` unless env
//           MAESTRO_NPX overrides it — tests point it at a fake); otherwise
//           the step fails naming the reinstall command.
//         2 link: exactly (B).
//         3 verify: `node <skill>/bin/maestro.js --help` exits 0 AND
//           `node <skill>/scripts/verify-delegates.js` exits 0.
//         4 refresh hooks: only when the CURRENT PROJECT (the cwd's root)
//           has .maestro/ — re-run `hooks install` for every host whose
//           config already carries MAESTRO entries; `skipped` otherwise.
//         5 report the version change: `maestro <old> -> <new>` (old read
//           before step 1, new after; both from <skill>/VERSION, trimmed).
//       A failed step STOPS the run: exit 1 and the output names the failed
//       step (`step 1` etc. plus `failed`).
//     * `--dry-run` prints the same step list with `would` (each line still
//       starts `step N:`), changes nothing at all and exits 0.
// Exit codes: 0 ok · 1 failed step / runtime failure · 2 usage · 3 gate
// refusal with the code word on stderr (OWNER_TERMINAL_REQUIRED).
// <HOME> for the lock file: env HOME, else env USERPROFILE (the tests set
// both to the same temp home). The npx program is executed through the same
// cross-platform runner as npm, so MAESTRO_NPX may be any platform
// executable (a .cmd on Windows, an exec-bit script elsewhere).
//
// Test isolation (house rules of tests/fixtures/README.md): temp dirs and a
// temp MAESTRO_HOME only — never the real home, never a real agent CLI, no
// network (the git "origin"s are local bare repos; npm link/unlink run
// against a temp npm prefix with a temp cache). Child envs are process.env
// minus the agent-session markers — the same stripping as tests/helpers.js
// runCli — except where a test sets a marker on purpose. Nothing may pass
// vacuously: every refusal pairs the exit code with the code word, every
// exit-0 assertion pairs a concrete stdout line, and the exit-1 assertion
// names the step.
//
// ASSUMPTIONS (design silent; simplest choice, stated per the Karpathy
// rules):
//   A1: the version line is exactly `maestro <trimmed VERSION>` — nothing
//       else on stdout for --version / version.
//   A2: the skills lock file shape is JSON `{skills: {<name>: {...}}}` —
//       "lists maestro" means the `skills` object has the key `maestro`
//       (an array of names would be equally acceptable; the test writes the
//       object form).
//   A3: step NAMES are free-form; the tests assert the `step N: ...:
//       ok|skipped|failed` prefixes, their order and the report line, never
//       the exact names.
//   A4: the bumped fixture version is 9.9.9 (any value ≠ the current one).
//   A5: `--dry-run` exits 0 (it is a successful no-op run).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const NEW_VERSION = '9.9.9';
const GIT_ID = ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test'];
const EXPECTED_VERSION_LINE = `maestro ${fs.readFileSync(path.join(repoRoot, 'VERSION'), 'utf8').trim()}`;

// The session markers of lib/commands/hooks.js (OWNER_TERMINAL_REQUIRED),
// copied here because tests/helpers.js keeps them private. runCli strips
// them from the child env; runBin below strips them the same way, and a test
// may set one on purpose on top (the refusal test sets CLAUDECODE=1).
const SESSION_MARKERS = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
]);

function stripSessionMarkers(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!SESSION_MARKERS.has(key.toUpperCase())) out[key] = value;
  }
  return out;
}

// runCli, but against an arbitrary bin — the temp skill copies and git
// clones of the update tests. Env rule identical to runCli: process.env
// minus the session markers, overridden by env.
function runBin(bin, args, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...stripSessionMarkers(process.env), ...env },
    input: '',
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runBin: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function tail(text, max = 400) {
  const s = String(text || '').trim();
  return s.length <= max ? s : `${s.slice(0, max)}...`;
}

function rmTemp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A locked temp dir must not fail (or mask the failure of) the test.
  }
}

// git in temp dirs, no shell.
function gitRun(cwd, args, label) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${label} failed (exit ${res.status}): ${tail(res.stderr)}`);
  return res;
}

// Copy every git-tracked file of the repo into dest, preserving relative
// paths — the file set a user installs (the tests/bin-shim.test.js pattern).
function copyTrackedFiles(dest) {
  const ls = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repoRoot, encoding: 'buffer' });
  assert.ok(
    ls.status === 0 && !ls.error,
    `git ls-files failed (status ${ls.status}): ${tail(ls.stderr && ls.stderr.toString())}`,
  );
  const files = [...new Set(ls.stdout.toString('utf8').split('\0').filter(Boolean))];
  assert.ok(files.length > 0, 'git ls-files listed no files to copy');
  for (const rel of files) {
    if (rel === '.maestro' || rel.startsWith('.maestro/')) continue;
    const src = path.join(repoRoot, rel);
    if (!fs.existsSync(src)) continue;
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(src, target);
  }
}

const versionOf = (skillDir) => fs.readFileSync(path.join(skillDir, 'VERSION'), 'utf8').trim();
const cloneBinOf = (clone) => path.join(clone, 'bin', 'maestro.js');

// A local bare repo as "origin", seeded from the tracked files, plus a clone
// of it (the skill folder under test). Later pushes go from the seed.
function makeOriginAndClone(tmp) {
  const seed = path.join(tmp, 'seed');
  copyTrackedFiles(seed);
  gitRun(seed, ['init'], 'seed init');
  gitRun(seed, ['add', '-A'], 'seed add');
  gitRun(seed, [...GIT_ID, 'commit', '-m', 'seed'], 'seed commit');
  const origin = path.join(tmp, 'origin.git');
  gitRun(tmp, ['clone', '--bare', seed, origin], 'bare origin');
  const clone = path.join(tmp, 'clone');
  gitRun(tmp, ['clone', origin, clone], 'clone');
  return { seed, origin, clone };
}

// Push a commit that bumps VERSION to the origin, so the clone can
// `git pull --ff-only` it.
function pushVersionBump(seed, origin, newVersion) {
  fs.writeFileSync(path.join(seed, 'VERSION'), `${newVersion}\n`);
  gitRun(seed, ['add', 'VERSION'], 'bump add');
  gitRun(seed, [...GIT_ID, 'commit', '-m', `bump VERSION to ${newVersion}`], 'bump commit');
  gitRun(seed, ['push', origin, 'HEAD'], 'bump push');
}

// The child env of every update/link run: HOME/USERPROFILE at the temp home
// (the lock-file route reads <HOME>/.agents), a temp npm prefix + cache
// (never the real global npm), the host forced, MAESTRO_OWNER_TERMINAL
// blanked by default so an ambient owner escape cannot leak into a test that
// must NOT have it. extra wins on top.
function terminalEnv(home, prefix, extra = {}) {
  return {
    HOME: home,
    USERPROFILE: home,
    npm_config_prefix: prefix,
    npm_config_cache: path.join(prefix, '..', 'npm-cache'),
    MAESTRO_HOST: 'claude-code',
    MAESTRO_OWNER_TERMINAL: '',
    ...extra,
  };
}

const shimPathOf = (prefix) => (isWindows ? path.join(prefix, 'maestro.cmd') : path.join(prefix, 'bin', 'maestro'));
const prefixBinDirOf = (prefix) => path.dirname(shimPathOf(prefix));

// Run the generated shim exactly like tests/bin-shim.test.js does: through
// cmd.exe /d /s /c on Windows, directly elsewhere.
function runShim(shim, args, env) {
  const run = isWindows
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${shim}" ${args.join(' ')}`], {
        env,
        encoding: 'utf8',
        timeout: 120_000,
        windowsVerbatimArguments: true,
        input: '',
      })
    : spawnSync(shim, args, { env, encoding: 'utf8', timeout: 120_000, input: '' });
  if (run.error) {
    return { status: 1, stdout: '', stderr: `runShim: spawn failed: ${run.error.message}` };
  }
  return run;
}

// The MAESTRO hook commands of the project's claude-code settings (the
// install.test.js ownership rule: a command containing maestro-hook.js).
function ourHookCommands(proj) {
  const doc = JSON.parse(fs.readFileSync(path.join(proj, '.claude', 'settings.json'), 'utf8'));
  const commands = [];
  for (const list of Object.values(doc.hooks || {})) {
    for (const group of list || []) {
      for (const hook of group.hooks || []) {
        if (typeof hook.command === 'string') commands.push(hook.command);
      }
    }
  }
  return commands.filter((command) => command.includes('maestro-hook.js'));
}

// A fake npx PROGRAM: a platform executable wrapper around
// tests/fixtures/fake-npx/argv-record.js, which records its argv to
// <out> (FAKE_NPX_OUT) and exits 0.
function makeFakeNpx(tmp) {
  const fixture = path.join(__dirname, 'fixtures', 'fake-npx', 'argv-record.js');
  const out = path.join(tmp, 'fake-npx-argv.json');
  if (isWindows) {
    const program = path.join(tmp, 'fake-npx.cmd');
    fs.writeFileSync(program, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`);
    return { program, out };
  }
  const program = path.join(tmp, 'fake-npx');
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
  fs.chmodSync(program, 0o755);
  return { program, out };
}

// A temp project with `maestro init` done and claude-code hooks installed
// FROM the given skill folder's bin (so the hook commands point at it).
function initProjectWithHooks(skillBin, env) {
  const proj = mkProject();
  const init = runBin(skillBin, ['init'], { cwd: proj, env });
  assert.strictEqual(init.status, 0, `maestro init (from the skill folder) failed: ${tail(init.stderr)}`);
  const install = runBin(skillBin, ['hooks', 'install'], { cwd: proj, env });
  assert.strictEqual(install.status, 0, `maestro hooks install (from the skill folder) failed: ${tail(install.stderr)}`);
  assert.ok(ourHookCommands(proj).length > 0, 'precondition: the project carries MAESTRO hook entries');
  return proj;
}

// ==================================================================================
// (A) version
// ==================================================================================

test('maestro --version prints "maestro <VERSION>" and exits 0', () => {
  withHome((home, env) => {
    const res = runCli(['--version'], { env });
    assert.strictEqual(res.status, 0, `--version must exit 0, got ${res.status}: ${tail(res.stderr)}`);
    assert.strictEqual(
      res.stdout.trim(),
      EXPECTED_VERSION_LINE,
      `--version must print exactly "${EXPECTED_VERSION_LINE}"; stdout: ${JSON.stringify(tail(res.stdout))}`,
    );
  });
});

test('maestro version prints "maestro <VERSION>" and exits 0', () => {
  withHome((home, env) => {
    const res = runCli(['version'], { env });
    assert.strictEqual(res.status, 0, `version must exit 0, got ${res.status}: ${tail(res.stderr)}`);
    assert.strictEqual(
      res.stdout.trim(),
      EXPECTED_VERSION_LINE,
      `version must print exactly "${EXPECTED_VERSION_LINE}"; stdout: ${JSON.stringify(tail(res.stdout))}`,
    );
  });
});

// ==================================================================================
// (B) link / unlink
// ==================================================================================

test('maestro link installs the shim into the npm prefix bin and unlink removes it', { timeout: 180_000 }, () => {
  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-link-'));
    try {
      const skill = path.join(tmp, 'skill');
      copyTrackedFiles(skill);
      const prefix = path.join(tmp, 'prefix');
      const childEnv = { ...env, ...terminalEnv(home, prefix) };
      const proj = mkProject(); // link must work from any cwd
      const skillBin = cloneBinOf(skill);

      const link = runBin(skillBin, ['link'], { cwd: proj, env: childEnv });
      assert.strictEqual(
        link.status,
        0,
        `maestro link must exit 0, got ${link.status}: ${tail(link.stderr)} ${tail(link.stdout)}`,
      );
      const binDir = prefixBinDirOf(prefix);
      assert.ok(
        [binDir, binDir.split(path.sep).join('/')].some((p) => link.stdout.includes(p)),
        `link must print the npm prefix bin path ${binDir}; stdout: ${tail(link.stdout)}`,
      );

      const shim = shimPathOf(prefix);
      assert.ok(fs.existsSync(shim), `npm link must create the shim at ${shim}`);

      const run = runShim(shim, ['--version'], childEnv);
      assert.strictEqual(
        run.status,
        0,
        `the shim must run --version successfully: ${tail(run.stderr)} ${tail(run.stdout)}`,
      );
      assert.strictEqual(
        (run.stdout || '').trim(),
        `maestro ${versionOf(skill)}`,
        `the shim's --version must print the skill folder's VERSION; stdout: ${JSON.stringify(tail(run.stdout))}`,
      );

      const unlink = runBin(skillBin, ['unlink'], { cwd: proj, env: childEnv });
      assert.strictEqual(
        unlink.status,
        0,
        `maestro unlink must exit 0, got ${unlink.status}: ${tail(unlink.stderr)} ${tail(unlink.stdout)}`,
      );
      assert.ok(!fs.existsSync(shim), `unlink must remove the shim at ${shim}`);
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// (C) update — git route (the full happy path)
// ==================================================================================

test('update over a git checkout pulls, links, verifies, refreshes hooks and reports old -> new', { timeout: 180_000 }, () => {
  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-update-git-'));
    try {
      const { seed, origin, clone } = makeOriginAndClone(tmp);
      const prefix = path.join(tmp, 'prefix');
      const childEnv = { ...env, ...terminalEnv(home, prefix, { MAESTRO_OWNER_TERMINAL: '1' }) };
      const cloneBin = cloneBinOf(clone);
      const proj = initProjectWithHooks(cloneBin, childEnv);

      const oldVersion = versionOf(clone);
      pushVersionBump(seed, origin, NEW_VERSION);

      const res = runBin(cloneBin, ['update'], { cwd: proj, env: childEnv });
      assert.strictEqual(
        res.status,
        0,
        `update must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );

      // Steps 1..4 each print one `step N: <name>: ok` line, in order (the
      // project has .maestro/ and claude-code hooks, so step 4 runs too).
      const positions = [];
      for (let n = 1; n <= 4; n += 1) {
        const re = new RegExp(`^step ${n}: .+: ok`, 'm');
        assert.ok(re.test(res.stdout), `stdout must carry a "step ${n}: ...: ok" line: ${tail(res.stdout, 800)}`);
        positions.push(res.stdout.indexOf(`step ${n}:`));
      }
      assert.ok(
        positions.every((p, i) => i === 0 || p > positions[i - 1]),
        `the step lines must appear in order 1..4: ${tail(res.stdout, 800)}`,
      );

      assert.strictEqual(versionOf(clone), NEW_VERSION, 'the clone now carries the bumped VERSION');
      assert.ok(
        res.stdout.includes(`maestro ${oldVersion} -> ${NEW_VERSION}`),
        `the report line "maestro ${oldVersion} -> ${NEW_VERSION}" must appear: ${tail(res.stdout, 800)}`,
      );

      // The shim runs, and — because npm link points at the skill folder, the
      // npm-link pattern — it reports the NEW version of the clone.
      const shim = shimPathOf(prefix);
      assert.ok(fs.existsSync(shim), `update must leave the shim at ${shim}`);
      const run = runShim(shim, ['--version'], childEnv);
      assert.strictEqual(
        run.status,
        0,
        `the shim must run --version successfully after update: ${tail(run.stderr)} ${tail(run.stdout)}`,
      );
      assert.strictEqual(
        (run.stdout || '').trim(),
        `maestro ${NEW_VERSION}`,
        `the shim must report the updated clone; stdout: ${JSON.stringify(tail(run.stdout))}`,
      );

      // The refreshed hook config still points at the clone.
      const commands = ourHookCommands(proj);
      assert.ok(commands.length > 0, 'the settings.json still carries MAESTRO hook entries after update');
      const cloneFwd = clone.split(path.sep).join('/');
      for (const command of commands) {
        assert.ok(
          command.split('\\').join('/').includes(cloneFwd),
          `every MAESTRO hook command must point at the clone (${cloneFwd}): ${command}`,
        );
      }
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// (C) update — skills-CLI route (no git checkout)
// ==================================================================================

test('update without a git checkout runs the npx skills CLI with -y skills update maestro -g -y', { timeout: 180_000 }, () => {
  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-update-npx-'));
    try {
      const skill = path.join(tmp, 'skill');
      copyTrackedFiles(skill); // deliberately NO git init: not a checkout
      const prefix = path.join(tmp, 'prefix');
      const { program, out } = makeFakeNpx(tmp);
      // The skills lock file lists maestro (ASSUMPTION A2 shape).
      fs.mkdirSync(path.join(home, '.agents'), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.agents', 'skill-lock.json'),
        `${JSON.stringify({ skills: { maestro: { version: versionOf(skill), path: skill } } }, null, 2)}\n`,
      );
      const childEnv = {
        ...env,
        ...terminalEnv(home, prefix, {
          MAESTRO_OWNER_TERMINAL: '1',
          MAESTRO_NPX: program,
          FAKE_NPX_OUT: out,
        }),
      };
      const proj = mkProject();

      const res = runBin(cloneBinOf(skill), ['update'], { cwd: proj, env: childEnv });
      assert.strictEqual(
        res.status,
        0,
        `update (skills route) must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );

      assert.ok(fs.existsSync(out), `the fake npx must have run and recorded its argv to ${out}`);
      const recorded = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.deepStrictEqual(
        recorded.argv,
        ['-y', 'skills', 'update', 'maestro', '-g', '-y'],
        'the npx program must receive exactly the argument vector `-y skills update maestro -g -y`',
      );
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// (C) update — the agent-session gate
// ==================================================================================

test('update inside an agent session refuses OWNER_TERMINAL_REQUIRED and changes nothing', () => {
  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-update-gate-'));
    try {
      const { clone } = makeOriginAndClone(tmp);
      const prefix = path.join(tmp, 'prefix');
      const owner = { ...env, ...terminalEnv(home, prefix, { MAESTRO_OWNER_TERMINAL: '1' }) };
      const cloneBin = cloneBinOf(clone);
      const proj = initProjectWithHooks(cloneBin, owner);
      const settingsPath = path.join(proj, '.claude', 'settings.json');
      const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
      const oldVersion = versionOf(clone);

      // In-session (CLAUDECODE=1, every other marker already stripped by
      // runBin) and NO owner escape — terminalEnv blanks it, so an ambient
      // MAESTRO_OWNER_TERMINAL=1 cannot leak in.
      const inSession = { ...owner, CLAUDECODE: '1', MAESTRO_OWNER_TERMINAL: '' };
      const res = runBin(cloneBin, ['update'], { cwd: proj, env: inSession });
      assert.strictEqual(
        res.status,
        3,
        `update inside an agent session must exit 3, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout)}`,
      );
      assert.ok(
        res.stderr.includes('OWNER_TERMINAL_REQUIRED'),
        `stderr must name OWNER_TERMINAL_REQUIRED, got: ${tail(res.stderr)}`,
      );

      assert.strictEqual(versionOf(clone), oldVersion, 'the refusal changes nothing: the clone is untouched');
      assert.ok(!fs.existsSync(shimPathOf(prefix)), 'the refusal changes nothing: no shim was linked');
      assert.strictEqual(
        fs.readFileSync(settingsPath, 'utf8'),
        settingsBefore,
        'the refusal changes nothing: the hook config is untouched',
      );
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// (C) update --dry-run
// ==================================================================================

test('update --dry-run prints the would-step list and changes nothing', { timeout: 180_000 }, () => {
  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-update-dry-'));
    try {
      const { seed, origin, clone } = makeOriginAndClone(tmp);
      pushVersionBump(seed, origin, NEW_VERSION); // an update IS available
      const prefix = path.join(tmp, 'prefix');
      const childEnv = { ...env, ...terminalEnv(home, prefix, { MAESTRO_OWNER_TERMINAL: '1' }) };
      const cloneBin = cloneBinOf(clone);
      const proj = initProjectWithHooks(cloneBin, childEnv);
      const settingsPath = path.join(proj, '.claude', 'settings.json');
      const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
      const oldVersion = versionOf(clone);

      const res = runBin(cloneBin, ['update', '--dry-run'], { cwd: proj, env: childEnv });
      assert.strictEqual(
        res.status,
        0,
        `update --dry-run must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      assert.ok(res.stdout.includes('step 1:'), `the dry run prints the step list: ${tail(res.stdout, 800)}`);
      assert.ok(res.stdout.includes('would'), `the dry-run step list must say "would": ${tail(res.stdout, 800)}`);

      assert.strictEqual(versionOf(clone), oldVersion, 'the dry run changes nothing: VERSION not pulled');
      assert.ok(!fs.existsSync(shimPathOf(prefix)), 'the dry run changes nothing: no shim was linked');
      assert.strictEqual(
        fs.readFileSync(settingsPath, 'utf8'),
        settingsBefore,
        'the dry run changes nothing: the hook config is untouched',
      );
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// (C) update — a failed step stops the run
// ==================================================================================

test('update whose git pull fails exits 1 naming step 1', { timeout: 180_000 }, () => {
  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-update-fail-'));
    try {
      const { clone, origin } = makeOriginAndClone(tmp);
      fs.rmSync(origin, { recursive: true, force: true }); // the remote is gone: git pull must fail
      const prefix = path.join(tmp, 'prefix');
      const childEnv = { ...env, ...terminalEnv(home, prefix, { MAESTRO_OWNER_TERMINAL: '1' }) };
      const cloneBin = cloneBinOf(clone);
      const proj = mkProject(); // update needs no initialized project (step 4 would skip)
      const oldVersion = versionOf(clone);

      const res = runBin(cloneBin, ['update'], { cwd: proj, env: childEnv });
      assert.strictEqual(
        res.status,
        1,
        `a failed git pull must stop update with exit 1, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      const output = `${res.stdout}\n${res.stderr}`;
      assert.ok(output.includes('step 1'), `the failure output must name step 1: ${tail(output, 800)}`);
      assert.ok(output.includes('failed'), `the failure output must say failed: ${tail(output, 800)}`);

      assert.strictEqual(versionOf(clone), oldVersion, 'the clone is untouched by the failed update');
      assert.ok(
        !fs.existsSync(shimPathOf(prefix)),
        'a failed step 1 stops the run before the link step runs',
      );
    } finally {
      rmTemp(tmp);
    }
  });
});
