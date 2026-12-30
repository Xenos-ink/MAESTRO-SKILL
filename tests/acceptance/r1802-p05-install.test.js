'use strict';

// PHASE-01 p01t4 — acceptance tests for PHASE-05 (install, uninstall and the
// CLI shell), review findings F-010, F-011, F-019, F-020, F-022, F-023 and
// F-024 of .maestro/review/20261215-1802/. Written test-first: every
// regression case fails on the current code for the reason its finding states
// and passes once the finding's fix direction is implemented.
//
// Behaviour pinned (decisions, code words, exit codes and file state; not
// prose):
//   F-010  `uninstall` refuses and deletes nothing when the current project
//          root (or the project data) lies inside the skill folder, when a
//          registered project root lies inside it, or when the skill folder
//          holds `.git`; a plain install outside the skill folder still
//          uninstalls and keeps the project data.
//   F-011  The skills-CLI path is taken only when the running skill folder is
//          the folder the lock file describes (`~/.agents/skills/maestro`).
//          From any other copy, uninstall treats the running copy as a manual
//          install (deletes it, names it in the plan, leaves the lock folder)
//          and update does not run `npx skills update`; from the lock folder
//          the npx route still runs with the exact argv.
//   F-019  `config show` on a corrupt config.json exits 1 with an error that
//          names the config path; `config --reset-wizard` exits 0, writes a
//          valid config and keeps a `.bak` copy of the corrupt file; a valid
//          config still shows.
//   F-020  An unreadable projects.json makes `hooks install` warn and keep or
//          back up the file, and `uninstall --dry-run` warn that the registry
//          is unreadable without changing it.
//   F-022  With a failing fake npm, `maestro unlink` either removes no link
//          before npm succeeds or reports every link it removed: it never
//          hides removed links behind a bare "unlink failed".
//   F-023  `-h`/`-d` with a command that ignores them (`version`, `init`) and
//          extra arguments to `init` are usage errors (exit 2) and initialize
//          nothing; `init --help` prints its usage on stdout, writes nothing on
//          stderr and exits 0; valid invocations keep working.
//   F-024  The manual-delete uninstall path removes a host `maestro` entry
//          that is a link resolving to the deleted skill folder and leaves a
//          real `maestro` folder alone.
//
// Isolation: every test runs the CLI from a temp COPY of the tracked skill
// tree (never this repository), each child process gets temp HOME/USERPROFILE,
// temp MAESTRO_HOME, temp CLAUDE_CONFIG_DIR/CODEX_HOME/XDG_CONFIG_HOME, temp
// npm prefix/cache and no session markers. Real npm/npx are never launched:
// the temp copy's lib/core/run.js is replaced by a stub that routes npm/npx
// to tests/fixtures/r1802/p01t4/fake-program.js and MAESTRO_NPX points at a
// platform wrapper around the same fixture. No engine CLI and no network.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const isWindows = process.platform === 'win32';
const P1T4 = path.join(__dirname, '..', 'fixtures', 'r1802', 'p01t4');
const FAKE_PROGRAM = path.join(P1T4, 'fake-program.js');
const STUB_RUN = path.join(P1T4, 'stub-run.js');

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

function rmTemp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A locked temp dir must not fail (or mask the failure of) the test.
  }
}

function tail(text, max = 500) {
  const s = String(text || '').trim();
  return s.length <= max ? s : `${s.slice(0, max)}...`;
}

// Fresh temp dir plus the temp MAESTRO_HOME owned by tests/helpers.js withHome.
function inTemp(fn) {
  withHome((maestroHome) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-r1802-p05-'));
    try {
      fn(tmp, maestroHome);
    } finally {
      rmTemp(tmp);
    }
  });
}

// Complete child environment: every host/config/home variable under tmp, no
// inherited npm_config_*, no session markers, owner escape on.
function safeEnv(tmp, maestroHome, extra = {}) {
  const dirs = {
    HOME: path.join(tmp, 'home'),
    USERPROFILE: path.join(tmp, 'home'),
    MAESTRO_HOME: maestroHome,
    CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-config'),
    CODEX_HOME: path.join(tmp, 'codex-home'),
    XDG_CONFIG_HOME: path.join(tmp, 'xdg-config'),
  };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (SESSION_MARKERS.has(upper)) continue;
    if (/^npm_config_/i.test(key)) continue;
    if (upper in dirs || upper === 'HOMEDRIVE' || upper === 'HOMEPATH') continue;
    env[key] = value;
  }
  return {
    ...env,
    ...dirs,
    MAESTRO_OWNER_TERMINAL: '1',
    MAESTRO_HOST: 'claude-code',
    MAESTRO_TEST_FAKE_PROGRAM: FAKE_PROGRAM,
    FAKE_PROGRAM_OUT: path.join(tmp, 'fake-program.jsonl'),
    npm_config_prefix: path.join(tmp, 'prefix'),
    npm_config_cache: path.join(tmp, 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    ...extra,
  };
}

function runBin(bin, args, { cwd, env }) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env,
    input: '',
    encoding: 'utf8',
    timeout: 180_000,
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runBin: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

// Copy every git-tracked file of this repository into dest (the file set a
// user installs), then replace lib/core/run.js by the npm/npx stub.
function copyTrackedFiles(dest, env) {
  const ls = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repoRoot, env, encoding: 'buffer' });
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

function makeSkill(tmp, rel, maestroHome) {
  const env = safeEnv(tmp, maestroHome);
  const skill = path.join(tmp, rel);
  copyTrackedFiles(skill, env);
  const runJs = path.join(skill, 'lib', 'core', 'run.js');
  const realJs = path.join(skill, 'lib', 'core', 'run.real.js');
  fs.renameSync(runJs, realJs);
  fs.copyFileSync(STUB_RUN, runJs);
  return { skill, bin: path.join(skill, 'bin', 'maestro.js'), env };
}

function gitRun(cwd, args, env, label) {
  const res = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${label} failed (exit ${res.status}): ${tail(res.stderr)}`);
  return res;
}

function makeFakeNpx(tmp) {
  const program = isWindows ? path.join(tmp, 'fake-npx.cmd') : path.join(tmp, 'fake-npx');
  if (isWindows) {
    fs.writeFileSync(program, `@echo off\r\n"${process.execPath}" "${FAKE_PROGRAM}" %*\r\n`);
  } else {
    fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_PROGRAM}" "$@"\n`);
    fs.chmodSync(program, 0o755);
  }
  return program;
}

function readCalls(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

const skillsCalls = (calls) => calls.filter((c) => Array.isArray(c.argv) && c.argv.includes('skills'));

function writeSkillLock(home, skill) {
  fs.mkdirSync(path.join(home, '.agents'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.agents', '.skill-lock.json'),
    `${JSON.stringify({ skills: { maestro: { version: '0.0.0-test', path: skill } } }, null, 2)}\n`,
  );
}

function linkDir(target, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(target, dest, isWindows ? 'junction' : 'dir');
}

function existsLstat(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function outHasPath(text, p) {
  const s = String(text || '');
  return s.includes(p) || s.includes(p.split(path.sep).join('/'));
}

function findFileWithContent(dir, content) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (findFileWithContent(full, content)) return true;
    } else if (entry.isFile()) {
      try {
        if (fs.readFileSync(full, 'utf8') === content) return true;
      } catch {
        // unreadable temp file: not a match
      }
    }
  }
  return false;
}

// ============================================================================
// F-010 — uninstall containment
// ============================================================================

test('F-010: uninstall refuses and deletes nothing when the project root is inside the skill folder', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const { skill, bin, env } = makeSkill(tmp, 'skill-copy', mhome);
    const init = runBin(bin, ['init'], { cwd: skill, env });
    assert.strictEqual(init.status, 0, `precondition: init inside skill copy failed: ${tail(init.stderr)}`);
    const stateFile = path.join(skill, '.maestro', 'project', 'state.json');
    assert.ok(fs.existsSync(stateFile), 'precondition: the skill copy is a MAESTRO project (project root == skill folder)');
    const sentinel = path.join(mhome, 'sentinel.txt');
    fs.writeFileSync(sentinel, 'keep\n');

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: skill, env });
    assert.notStrictEqual(
      res.status,
      0,
      `F-010: uninstall must refuse when the project root is inside the skill folder; got exit ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    assert.ok(
      !/maestro: uninstalled/.test(res.stdout),
      `F-010: a refused run must not report uninstalled: ${tail(res.stdout)}`,
    );
    assert.ok(fs.existsSync(skill), `F-010: the skill folder must not be deleted (${skill})`);
    assert.ok(fs.existsSync(path.join(skill, 'SKILL.md')), 'F-010: SKILL.md must survive');
    assert.ok(fs.existsSync(stateFile), 'F-010: the project data inside the skill folder must survive');
    assert.ok(fs.existsSync(sentinel), 'F-010: MAESTRO_HOME must survive the refusal');
  });
});

test('F-010: uninstall refuses a skill folder that holds .git and deletes nothing', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const { skill, bin, env } = makeSkill(tmp, 'skill-copy', mhome);
    gitRun(skill, ['init'], env, 'init in skill copy');
    assert.ok(fs.existsSync(path.join(skill, '.git')), 'precondition: the skill copy holds .git');
    const sentinel = path.join(mhome, 'sentinel.txt');
    fs.writeFileSync(sentinel, 'keep\n');
    const project = mkProject();

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: project, env });
    assert.notStrictEqual(
      res.status,
      0,
      `F-010: uninstall must refuse when the skill folder holds .git; got exit ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    assert.ok(fs.existsSync(skill), `F-010: the skill folder must not be deleted (${skill})`);
    assert.ok(fs.existsSync(path.join(skill, '.git')), 'F-010: the skill folder .git must survive');
    assert.ok(fs.existsSync(path.join(skill, 'SKILL.md')), 'F-010: SKILL.md must survive');
    assert.ok(fs.existsSync(sentinel), 'F-010: MAESTRO_HOME must survive the refusal');
  });
});

test('F-010: uninstall refuses when a registered project root lies inside the skill folder', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const { skill, bin, env } = makeSkill(tmp, 'skill-copy', mhome);
    const inside = path.join(skill, 'registered-project');
    fs.mkdirSync(inside, { recursive: true });
    const registry = path.join(mhome, 'projects.json');
    const registryText = `${JSON.stringify({ projects: [{ root: inside, hosts: ['claude-code'] }] }, null, 2)}\n`;
    fs.writeFileSync(registry, registryText);
    const project = mkProject();

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: project, env });
    assert.notStrictEqual(
      res.status,
      0,
      `F-010: uninstall must refuse when a registered project root is inside the skill folder; got exit ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    assert.ok(fs.existsSync(skill), `F-010: the skill folder must not be deleted (${skill})`);
    assert.ok(fs.existsSync(inside), 'F-010: the registered project inside the skill folder must survive');
    assert.strictEqual(fs.readFileSync(registry, 'utf8'), registryText, 'F-010: the registry must be untouched on refusal');
  });
});

test('F-010: a plain install outside the skill folder still uninstalls and keeps the project data', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const { skill, bin, env } = makeSkill(tmp, 'skill-copy', mhome);
    const project = mkProject();
    const init = runBin(bin, ['init'], { cwd: project, env });
    assert.strictEqual(init.status, 0, `precondition: init outside failed: ${tail(init.stderr)}`);

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      0,
      `F-010 control: a plain uninstall must exit 0: ${tail(res.stderr)} ${tail(res.stdout)}`,
    );
    assert.ok(!fs.existsSync(skill), 'F-010 control: the plain install deletes the skill folder as today');
    assert.ok(
      fs.existsSync(path.join(project, '.maestro')),
      'F-010 control: the project data outside the skill folder is kept',
    );
  });
});

// ============================================================================
// F-011 — only the lock's folder takes the skills-CLI route
// ============================================================================

test('F-011: uninstall from a copy that is not the lock folder treats it as manual and does not run npx', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const tmpNpx = makeFakeNpx(tmp);
    const env = safeEnv(tmp, mhome, { MAESTRO_NPX: tmpNpx });
    const home = env.HOME;
    const lockSkill = path.join(home, '.agents', 'skills', 'maestro');
    fs.mkdirSync(lockSkill, { recursive: true });
    fs.writeFileSync(path.join(lockSkill, 'lock-install-marker.txt'), 'lock install\n');
    writeSkillLock(home, lockSkill);
    const { skill, bin } = makeSkill(tmp, 'running-copy', mhome);
    const project = mkProject();

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: project, env });
    const calls = readCalls(env.FAKE_PROGRAM_OUT);
    assert.strictEqual(
      skillsCalls(calls).length,
      0,
      `F-011: npx skills must not run from a copy that is not the lock folder; recorded runs: ${JSON.stringify(calls)}`,
    );
    assert.ok(
      outHasPath(res.stdout, skill),
      `F-011: the plan must name the running copy ${skill}: ${tail(res.stdout, 800)}`,
    );
    assert.ok(
      !fs.existsSync(skill),
      `F-011: a non-lock copy is uninstalled as a manual install (deleted) (${skill})`,
    );
    assert.ok(
      fs.existsSync(path.join(lockSkill, 'lock-install-marker.txt')),
      'F-011: the lock folder must not be touched when another copy runs uninstall',
    );
  });
});

test('F-011: uninstall from the lock folder still runs npx skills remove with the exact argv', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const tmpNpx = makeFakeNpx(tmp);
    const env = safeEnv(tmp, mhome, { MAESTRO_NPX: tmpNpx });
    const { skill, bin } = makeSkill(tmp, path.join('home', '.agents', 'skills', 'maestro'), mhome);
    writeSkillLock(env.HOME, skill);
    const project = mkProject();

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      0,
      `F-011 control: uninstall from the lock folder must exit 0: ${tail(res.stderr)} ${tail(res.stdout)}`,
    );
    const runs = skillsCalls(readCalls(env.FAKE_PROGRAM_OUT));
    assert.ok(runs.length >= 1, `F-011 control: npx skills remove must run for the lock folder: ${tail(res.stdout)}`);
    assert.deepStrictEqual(
      runs[0].argv,
      ['-y', 'skills', 'remove', 'maestro', '-g', '-y'],
      'F-011 control: exact npx argv for the lock folder',
    );
    assert.ok(fs.existsSync(skill), 'F-011 control: the skills-CLI route leaves the lock folder in place');
  });
});

test('F-011: update from a copy that is not the lock folder does not run npx skills update', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const tmpNpx = makeFakeNpx(tmp);
    const env = safeEnv(tmp, mhome, { MAESTRO_NPX: tmpNpx });
    const home = env.HOME;
    const lockSkill = path.join(home, '.agents', 'skills', 'maestro');
    fs.mkdirSync(lockSkill, { recursive: true });
    fs.writeFileSync(path.join(lockSkill, 'lock-install-marker.txt'), 'lock install\n');
    writeSkillLock(home, lockSkill);
    const { bin } = makeSkill(tmp, 'running-copy', mhome);
    const project = mkProject();

    runBin(bin, ['update'], { cwd: project, env });
    const calls = readCalls(env.FAKE_PROGRAM_OUT);
    assert.strictEqual(
      skillsCalls(calls).length,
      0,
      `F-011: update from a non-lock copy must not run npx skills update; recorded runs: ${JSON.stringify(calls)}`,
    );
  });
});

test('F-011: update from the lock folder still runs npx skills update', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const tmpNpx = makeFakeNpx(tmp);
    const env = safeEnv(tmp, mhome, { MAESTRO_NPX: tmpNpx });
    const { skill, bin } = makeSkill(tmp, path.join('home', '.agents', 'skills', 'maestro'), mhome);
    writeSkillLock(env.HOME, skill);
    const project = mkProject();

    runBin(bin, ['update'], { cwd: project, env });
    const runs = skillsCalls(readCalls(env.FAKE_PROGRAM_OUT));
    assert.ok(runs.length >= 1, 'F-011 control: update from the lock folder must run npx skills update');
    assert.deepStrictEqual(
      runs[0].argv,
      ['-y', 'skills', 'update', 'maestro', '-g', '-y'],
      'F-011 control: exact npx argv for update from the lock folder',
    );
  });
});

// ============================================================================
// F-019 — corrupt config.json
// ============================================================================

test('F-019: config show on a corrupt config.json exits 1 with an error naming the config path', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    const configFile = path.join(mhome, 'config.json');
    fs.writeFileSync(configFile, '{"wizard_completed": true, "default_cli": "claude",}\n');
    const project = mkProject();

    const res = runBin(bin, ['config', 'show'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      1,
      `F-019: config show on a corrupt config must exit 1; got ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.ok(
      outHasPath(combined, configFile),
      `F-019: the parse error must name the config file ${configFile}: ${tail(combined)}`,
    );
  });
});

test('F-019: config --reset-wizard recovers from a corrupt config and keeps a .bak copy', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    const configFile = path.join(mhome, 'config.json');
    const corrupt = '{"wizard_completed": true, "default_cli": "claude",}\n';
    fs.writeFileSync(configFile, corrupt);
    const project = mkProject();

    const res = runBin(bin, ['config', '--reset-wizard'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      0,
      `F-019: config --reset-wizard must recover from a corrupt config with exit 0; got ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    const after = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.notStrictEqual(after.wizard_completed, true, 'F-019: reset writes a valid incomplete config');
    const backups = fs.readdirSync(mhome).filter((name) => name.includes('.bak'));
    assert.ok(
      backups.some((name) => fs.readFileSync(path.join(mhome, name), 'utf8') === corrupt),
      `F-019: reset must keep a .bak copy of the corrupt config; files in ${mhome}: ${JSON.stringify(fs.readdirSync(mhome))}`,
    );
  });
});

test('F-019: config show on a valid config still exits 0 and prints it', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    const config = { wizard_completed: true, default_cli: 'claude', clis: {}, safety: {} };
    fs.writeFileSync(path.join(mhome, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
    const project = mkProject();

    const res = runBin(bin, ['config', 'show'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      0,
      `F-019 control: config show on a valid config must exit 0: ${tail(res.stderr)}`,
    );
    assert.deepStrictEqual(JSON.parse(res.stdout), config, 'F-019 control: config show prints the valid config');
  });
});

// ============================================================================
// F-020 — unreadable project registry
// ============================================================================

test('F-020: hooks install on an unreadable registry warns and keeps or backs up the file', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    const registry = path.join(mhome, 'projects.json');
    const corrupt = '{"projects": [\n';
    fs.writeFileSync(registry, corrupt);
    const project = mkProject();

    const res = runBin(bin, ['hooks', 'install', '--host', 'claude-code'], { cwd: project, env });
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.ok(
      /projects\.json|registry/i.test(combined),
      `F-020: hooks install must report the unreadable registry: ${tail(combined, 800)}`,
    );
    const unchanged = fs.existsSync(registry) && fs.readFileSync(registry, 'utf8') === corrupt;
    const backedUp = findFileWithContent(mhome, corrupt);
    assert.ok(
      unchanged || backedUp,
      `F-020: the corrupt registry must be kept or backed up (registry now: ${tail(fs.readFileSync(registry, 'utf8'))})`,
    );
  });
});

test('F-020: uninstall --dry-run warns that the project registry is unreadable', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    const registry = path.join(mhome, 'projects.json');
    const corrupt = '{"projects": [\n';
    fs.writeFileSync(registry, corrupt);
    const project = mkProject();

    const res = runBin(bin, ['uninstall', '--dry-run'], { cwd: project, env });
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.ok(
      /projects\.json|registry/i.test(combined),
      `F-020: uninstall --dry-run must warn that the registry is unreadable: ${tail(combined, 800)}`,
    );
    assert.strictEqual(fs.readFileSync(registry, 'utf8'), corrupt, 'F-020: a dry run never changes the registry');
  });
});

// ============================================================================
// F-022 — unlink reports removed links when npm fails
// ============================================================================

test('F-022: unlink with a failing npm reports every removed link or removes none before npm succeeds', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const env = safeEnv(tmp, mhome, { FAKE_PROGRAM_EXIT: '1' });
    const { skill, bin } = makeSkill(tmp, 'skill', mhome);
    const hostSkills = path.join(env.HOME, '.claude', 'skills');
    const names = ['maestro-review', 'maestro-test'];
    for (const name of names) {
      linkDir(path.join(skill, 'skills', name), path.join(hostSkills, name));
    }
    const project = mkProject();

    const res = runBin(bin, ['unlink'], { cwd: project, env });
    assert.notStrictEqual(
      res.status,
      0,
      `F-022: unlink with a failing npm must exit non-zero; got ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    const combined = `${res.stdout}\n${res.stderr}`;
    const removed = names.filter((name) => !existsLstat(path.join(hostSkills, name)));
    if (removed.length > 0) {
      for (const name of removed) {
        assert.ok(
          combined.includes(name),
          `F-022: a removed link must be reported (${name} was removed); output: ${tail(combined, 800)}`,
        );
      }
    } else {
      assert.ok(
        names.every((name) => existsLstat(path.join(hostSkills, name))),
        'F-022: when npm fails first, every bundled-skill link stays in place',
      );
    }
  });
});

test('F-022: unlink with a succeeding npm still removes every bundled-skill link and exits 0', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const env = safeEnv(tmp, mhome);
    const { skill, bin } = makeSkill(tmp, 'skill', mhome);
    const hostSkills = path.join(env.HOME, '.claude', 'skills');
    const names = ['maestro-review', 'maestro-test'];
    for (const name of names) {
      linkDir(path.join(skill, 'skills', name), path.join(hostSkills, name));
    }
    const project = mkProject();

    const res = runBin(bin, ['unlink'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      0,
      `F-022 control: unlink with a succeeding npm must exit 0; got ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    for (const name of names) {
      assert.ok(
        !existsLstat(path.join(hostSkills, name)),
        `F-022 control: the ${name} link must be removed by a normal unlink`,
      );
    }
    const npmCalls = readCalls(env.FAKE_PROGRAM_OUT).filter((c) => c.program === 'npm');
    assert.ok(
      npmCalls.some((c) => JSON.stringify(c.argv) === JSON.stringify(['unlink', '-g', 'maestro-skill'])),
      `F-022 control: npm unlink -g maestro-skill must run; recorded npm calls: ${JSON.stringify(npmCalls)}`,
    );
  });
});

// ============================================================================
// F-023 — ignored flags and init arguments are usage errors
// ============================================================================

test('F-023: -h/-d with a command that ignores them exits 2 with a usage message', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    for (const args of [['-h', 'version'], ['-d', 'version'], ['-h', 'init']]) {
      const project = mkProject();
      const res = runBin(bin, args, { cwd: project, env });
      const label = `maestro ${args.join(' ')}`;
      assert.strictEqual(
        res.status,
        2,
        `F-023: ${label} must be a usage error (exit 2); got ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
      );
      assert.match(res.stderr, /usage/i, `F-023: ${label} must print a usage message: ${tail(res.stderr)}`);
      if (args.includes('init')) {
        assert.ok(
          !fs.existsSync(path.join(project, '.maestro')),
          `F-023: a refused ${label} must not initialize the project`,
        );
      }
    }
  });
});

test('F-023: extra arguments to init exit 2, --help exits 0, and neither initializes anything', () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);

    const extraProject = mkProject();
    const extra = runBin(bin, ['init', 'extra'], { cwd: extraProject, env });
    assert.strictEqual(
      extra.status,
      2,
      `F-023: maestro init extra must be a usage error (exit 2); got ${extra.status} (stdout: ${tail(extra.stdout)} stderr: ${tail(extra.stderr)})`,
    );
    assert.match(
      extra.stderr,
      /usage/i,
      `F-023: maestro init extra must print a usage message: ${tail(extra.stderr)}`,
    );
    assert.ok(
      !fs.existsSync(path.join(extraProject, '.maestro')),
      'F-023: maestro init extra must not initialize the current project',
    );

    const helpProject = mkProject();
    const help = runBin(bin, ['init', '--help'], { cwd: helpProject, env });
    assert.strictEqual(
      help.status,
      0,
      `F-023: maestro init --help must exit 0; got ${help.status} (stdout: ${tail(help.stdout)} stderr: ${tail(help.stderr)})`,
    );
    assert.match(
      help.stdout,
      /usage/i,
      `F-023: maestro init --help must print its usage on stdout: ${tail(help.stdout)}`,
    );
    assert.strictEqual(
      help.stderr,
      '',
      `F-023: maestro init --help must write nothing on stderr: ${tail(help.stderr)}`,
    );
    assert.ok(
      !fs.existsSync(path.join(helpProject, '.maestro')),
      'F-023: maestro init --help must not initialize the current project',
    );
  });
});

test('F-023: valid invocations (version, init, -h/-d with --help) still work', () => {
  inTemp((tmp, mhome) => {
    const { skill, bin, env } = makeSkill(tmp, 'skill', mhome);
    const project = mkProject();
    const version = runBin(bin, ['version'], { cwd: project, env });
    assert.strictEqual(version.status, 0, `F-023 control: maestro version exits 0: ${tail(version.stderr)}`);
    assert.strictEqual(
      version.stdout.trim(),
      `maestro ${fs.readFileSync(path.join(skill, 'VERSION'), 'utf8').trim()}`,
      'F-023 control: version prints maestro <VERSION>',
    );
    const init = runBin(bin, ['init'], { cwd: project, env });
    assert.strictEqual(init.status, 0, `F-023 control: maestro init exits 0: ${tail(init.stderr)}`);
    assert.ok(fs.existsSync(path.join(project, '.maestro')), 'F-023 control: maestro init creates .maestro/');
    for (const args of [['-h', '--help'], ['-d', '--help']]) {
      const res = runBin(bin, args, { cwd: project, env });
      assert.strictEqual(
        res.status,
        0,
        `F-023 control: maestro ${args.join(' ')} exits 0: ${tail(res.stderr)}`,
      );
      assert.match(res.stdout, /usage/i, `F-023 control: maestro ${args.join(' ')} prints usage`);
    }
  });
});

test('F-023: bare -h still installs the project hooks and exits 0', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    fs.writeFileSync(
      path.join(mhome, 'config.json'),
      `${JSON.stringify({ wizard_completed: true, default_cli: 'none', clis: {}, safety: {} }, null, 2)}\n`,
    );
    const project = mkProject();
    const init = runBin(bin, ['init'], { cwd: project, env });
    assert.strictEqual(init.status, 0, `precondition: init failed: ${tail(init.stderr)}`);

    const res = runBin(bin, ['-h'], { cwd: project, env });
    assert.notStrictEqual(
      res.status,
      2,
      `F-023 control: bare "maestro -h" must not be a usage error; got exit ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    assert.strictEqual(
      res.status,
      0,
      `F-023 control: bare "maestro -h" exits 0: ${tail(res.stderr)}`,
    );
    const settingsFile = path.join(project, '.claude', 'settings.json');
    assert.ok(
      fs.existsSync(settingsFile) &&
        fs.readFileSync(settingsFile, 'utf8').includes('maestro-hook.js'),
      `F-023 control: bare "maestro -h" must install the project hooks at ${settingsFile}`,
    );
  });
});

test('F-023: -d with the delegate command still reaches delegate (not a usage error)', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const { bin, env } = makeSkill(tmp, 'skill', mhome);
    const project = mkProject();
    const init = runBin(bin, ['init'], { cwd: project, env });
    assert.strictEqual(init.status, 0, `precondition: init failed: ${tail(init.stderr)}`);
    const contractFile = path.join(project, 'bad-contract.json');
    fs.writeFileSync(contractFile, '{}\n');

    const res = runBin(bin, ['-d', 'delegate', '--contract', contractFile, '--tier', 'light'], {
      cwd: project,
      env,
    });
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.notStrictEqual(
      res.status,
      2,
      `F-023 control: "maestro -d delegate ..." must not be refused as a usage error; got exit ${res.status} (stdout: ${tail(res.stdout)} stderr: ${tail(res.stderr)})`,
    );
    assert.match(
      combined,
      /CONTRACT_INVALID/,
      `F-023 control: "maestro -d delegate ..." must reach the delegate command: ${tail(combined, 800)}`,
    );
  });
});

// ============================================================================
// F-024 — manual uninstall removes the host maestro link
// ============================================================================

test('F-024: manual uninstall removes a host maestro link to the deleted skill and leaves a real folder alone', { timeout: 180_000 }, () => {
  inTemp((tmp, mhome) => {
    const env = safeEnv(tmp, mhome);
    const { skill, bin } = makeSkill(tmp, path.join('home', '.agents', 'skills', 'maestro'), mhome);
    const hostLink = path.join(env.HOME, '.claude', 'skills', 'maestro');
    linkDir(skill, hostLink);
    const realFolder = path.join(env.CODEX_HOME, 'skills', 'maestro');
    fs.mkdirSync(realFolder, { recursive: true });
    fs.writeFileSync(path.join(realFolder, 'keep.txt'), 'user folder\n');
    const project = mkProject();

    const res = runBin(bin, ['uninstall', '--yes'], { cwd: project, env });
    assert.strictEqual(
      res.status,
      0,
      `F-024: manual uninstall must exit 0: ${tail(res.stderr)} ${tail(res.stdout)}`,
    );
    assert.ok(
      !existsLstat(hostLink),
      `F-024: the host link ${hostLink} resolving to the deleted skill folder must be removed`,
    );
    assert.ok(
      fs.existsSync(path.join(realFolder, 'keep.txt')),
      `F-024: a real maestro folder (${realFolder}) must be left alone`,
    );
  });
});
