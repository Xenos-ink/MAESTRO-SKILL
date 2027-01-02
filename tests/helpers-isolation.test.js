'use strict';

// S-014 — the shared test helpers scrub ambient Git and MAESTRO owner/write
// escape variables from every child environment (07-engineering-standards.md
// isolation rule).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const ESCAPE_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'MAESTRO_OWNER_TERMINAL',
  'MAESTRO_ALLOW_MAIN_WRITE',
  'MAESTRO_HOOK_DISABLE',
];

const tempDirs = [];
process.on('exit', () => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A locked temp dir must not crash the test process at exit.
    }
  }
});

function makeTempDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-${label}-`));
  tempDirs.push(dir);
  return dir;
}

function hasEnv(env, name) {
  const upper = name.toUpperCase();
  return Object.keys(env).some((key) => key.toUpperCase() === upper);
}

// Set synthetic ambient values for the duration of fn, then restore the parent
// process env exactly (including the original key spelling).
function withAmbient(vars, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(vars)) {
    const existing = Object.keys(process.env).find((k) => k.toUpperCase() === key.toUpperCase());
    saved.set(key, existing ? [existing, process.env[existing]] : null);
    process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, prev] of saved) {
      const existing = Object.keys(process.env).find((k) => k.toUpperCase() === key.toUpperCase());
      if (existing) delete process.env[existing];
      if (prev) process.env[prev[0]] = prev[1];
    }
  }
}

// Synthetic values pointing at disposable temp directories, never the real
// repository's Git metadata.
function ambientValues() {
  const decoy = mkProject();
  return {
    GIT_DIR: path.join(decoy, '.git'),
    GIT_WORK_TREE: decoy,
    GIT_INDEX_FILE: path.join(decoy, '.git', 'index'),
    MAESTRO_OWNER_TERMINAL: '1',
    MAESTRO_ALLOW_MAIN_WRITE: '1',
    MAESTRO_HOOK_DISABLE: '1',
  };
}

// A temporary probe fixture: a node script that records the env it receives.
function makeProbe() {
  const dir = makeTempDir('probe');
  const script = path.join(dir, 'env-probe.js');
  fs.writeFileSync(script, [
    "'use strict';",
    "require('node:fs').writeFileSync(process.env.MAESTRO_ENV_PROBE_OUT, JSON.stringify(process.env));",
    '',
  ].join('\n'));
  return script;
}

function assertScrubbed(env, label) {
  for (const key of ESCAPE_KEYS) {
    const found = Object.keys(env).find((k) => k.toUpperCase() === key.toUpperCase());
    assert.ok(!found, `${label} must omit ${key} (got ${found}=${found ? env[found] : ''})`);
  }
}

test('S-014: withHome hands out a child env without ambient Git and MAESTRO escape variables', () => {
  const probe = makeProbe();
  const out = path.join(path.dirname(probe), 'withhome-env.json');
  withAmbient({ ...ambientValues(), CLAUDECODE: '1' }, () => {
    withHome((home, env) => {
      assertScrubbed(env, 'withHome env');
      assert.strictEqual(env.MAESTRO_HOME, home, 'withHome keeps the temp MAESTRO_HOME');
      assert.ok(!hasEnv(env, 'CLAUDECODE'), 'withHome strips session markers');
      const res = spawnSync(process.execPath, [probe], {
        env: { ...env, MAESTRO_ENV_PROBE_OUT: out },
        encoding: 'utf8',
      });
      assert.strictEqual(res.status, 0, `probe fixture must exit 0: ${res.stderr}`);
    });
  });
  const childEnv = JSON.parse(fs.readFileSync(out, 'utf8'));
  assertScrubbed(childEnv, 'withHome child env');
  assert.ok(!hasEnv(childEnv, 'CLAUDECODE'), 'the child env strips session markers');
  assert.ok(hasEnv(childEnv, 'MAESTRO_HOME'), 'the child env keeps MAESTRO_HOME');
});

test('S-014: runCli strips ambient Git and escape variables and init writes state.json in the temp project', () => {
  const probe = makeProbe();
  const project = mkProject();
  const out = path.join(path.dirname(probe), 'runcli-env.json');
  const realState = path.join(repoRoot, '.maestro', 'project', 'state.json');
  const realBefore = fs.existsSync(realState) ? fs.readFileSync(realState, 'utf8') : null;
  const nodeOptions = `--require "${probe.replace(/\\/g, '/')}"`;
  let homeDir;
  withAmbient({ ...ambientValues(), CLAUDECODE: '1' }, () => {
    withHome((home, env) => {
      homeDir = home;
      const res = runCli(['init'], {
        cwd: project,
        env: { ...env, NODE_OPTIONS: nodeOptions, MAESTRO_ENV_PROBE_OUT: out },
      });
      assert.strictEqual(res.status, 0, `maestro init must exit 0; stderr: ${res.stderr}`);
    });
  });
  const childEnv = JSON.parse(fs.readFileSync(out, 'utf8'));
  assertScrubbed(childEnv, 'runCli child env');
  assert.ok(!hasEnv(childEnv, 'CLAUDECODE'), 'runCli strips session markers');
  assert.strictEqual(childEnv.MAESTRO_HOME, homeDir, 'runCli keeps the temp MAESTRO_HOME');
  const stateFile = path.join(project, '.maestro', 'project', 'state.json');
  assert.ok(fs.existsSync(stateFile), 'the temp project gains .maestro/project/state.json');
  assert.strictEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).state, 'initialized');
  const realAfter = fs.existsSync(realState) ? fs.readFileSync(realState, 'utf8') : null;
  assert.strictEqual(realAfter, realBefore, 'the real repository .maestro state is untouched');
});

test('S-014: git rev-parse --git-dir with the helper env resolves inside the temp project, not the real repository', () => {
  const project = mkProject();
  withAmbient(ambientValues(), () => {
    withHome((home, env) => {
      const res = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: project, env, encoding: 'utf8' });
      assert.strictEqual(res.status, 0, `git rev-parse must exit 0: ${res.stderr}`);
      const resolved = path.resolve(project, res.stdout.trim());
      const realGit = path.resolve(repoRoot, '.git');
      assert.notStrictEqual(
        resolved.toLowerCase(),
        realGit.toLowerCase(),
        `git rev-parse resolved to the real repository: ${resolved}`,
      );
      assert.strictEqual(
        resolved.toLowerCase(),
        path.join(project, '.git').toLowerCase(),
        `git rev-parse resolved outside the temp project: ${resolved}`,
      );
    });
  });
});
