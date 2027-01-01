'use strict';

// PHASE-01 t4 — acceptance tests for PHASE-06 (references, license and
// release): the reference removal of .maestro/session/analysis/a3-refs.md
// section 1, decision D-003, the generic conflict check (a3 section 2), the
// MIT license (a3 section 4), scripts/run-tests.js running the acceptance
// tests, and version 0.7.0. Written test-first: each test fails on the
// current code for the item it names and passes once phase 06 lands.
//
// Channels: static reads of the git working tree of this repo (`git
// ls-files`), lib/core/conflicts.js check()/lines() as in
// tests/conflicts-falsepos.test.js (temp project, temp home), and a copy of
// scripts/run-tests.js run in a temp tree. The removed name is built from
// parts so this file never contains it.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const REMOVED_NAME = new RegExp(['or', 'vex'].join(''), 'i');

const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('a3 section 1: no git-tracked file has a line naming the removed orchestrator', () => {
  const res = spawnSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ls-files must exit 0; stderr: ${res.stderr}`);
  const hits = [];
  for (const rel of res.stdout.split('\0').filter(Boolean)) {
    const file = path.join(repoRoot, rel);
    if (!fs.existsSync(file)) continue; // deleted in the working tree, not yet committed
    fs.readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (REMOVED_NAME.test(line)) hits.push(`${rel}:${i + 1}`);
      });
  }
  assert.deepStrictEqual(hits, [], `${hits.length} tracked line(s) still name it: ${hits.slice(0, 20).join(', ')}`);
});

test('D-003: tests/live/kimi-code.md is deleted', () => {
  assert.ok(!fs.existsSync(path.join(repoRoot, 'tests', 'live', 'kimi-code.md')), 'tests/live/kimi-code.md must not exist');
});

test('a3 section 4: the root LICENSE is the MIT license of Ali Nasser', () => {
  const file = path.join(repoRoot, 'LICENSE');
  assert.ok(fs.existsSync(file), 'LICENSE must exist at the repo root');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith('MIT License'), `LICENSE must start with "MIT License" (starts: ${JSON.stringify(text.slice(0, 40))})`);
  assert.ok(text.includes('Ali Nasser'), 'LICENSE must name Ali Nasser');
});

test('a3 section 4: package.json license is MIT', () => {
  assert.strictEqual(JSON.parse(readRepo('package.json')).license, 'MIT');
});

test('release: VERSION and package.json are 0.11.0', () => {
  assert.strictEqual(readRepo('VERSION').trim(), '0.11.0', 'VERSION');
  assert.strictEqual(JSON.parse(readRepo('package.json')).version, '0.11.0', 'package.json version');
});

test('scripts/run-tests.js also runs tests/acceptance/*.test.js', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-p06-runtests-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.mkdirSync(path.join(tmp, 'tests', 'acceptance'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'npm-prefix'));
    fs.copyFileSync(path.join(repoRoot, 'scripts', 'run-tests.js'), path.join(tmp, 'scripts', 'run-tests.js'));
    const marker = (name) => `'use strict';\nrequire('node:fs').writeFileSync(require('node:path').join(__dirname, ${JSON.stringify(name)}), '');\n`;
    fs.writeFileSync(path.join(tmp, 'tests', 'top.test.js'), marker('top.ran'));
    fs.writeFileSync(path.join(tmp, 'tests', 'acceptance', 'p99.test.js'), marker('p99.ran'));

    // A temp npm prefix (run-tests.js reads the global prefix through npm);
    // no inherited test-runner context for the nested `node --test`.
    const env = { npm_config_prefix: path.join(tmp, 'npm-prefix') };
    for (const [key, value] of Object.entries(process.env)) {
      if (!/^npm_config_/i.test(key) && key !== 'NODE_TEST_CONTEXT') env[key] = value;
    }
    const res = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'run-tests.js')], { cwd: tmp, env, encoding: 'utf8' });
    assert.strictEqual(res.status, 0, `run-tests.js must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
    assert.ok(fs.existsSync(path.join(tmp, 'tests', 'top.ran')), 'control: tests/*.test.js must run');
    assert.ok(fs.existsSync(path.join(tmp, 'tests', 'acceptance', 'p99.ran')), 'tests/acceptance/*.test.js must run');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a3 section 2: a foreign PreToolUse hook on Agent/Task is flagged with neutral messages; MAESTRO's own hook is not", () => {
  withHome((home, env) => {
    const { check, lines } = require('../../lib/core/conflicts.js');
    const root = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: root, env }).status, 0, 'maestro init');
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: { deny: ['Agent'] },
        hooks: { PreToolUse: [{ matcher: 'Agent|Task', hooks: [{ type: 'command', command: 'node "C:/x/other-orchestrator/hooks/other-orchestrator-hook.js" --host claude-code' }] }] },
      }),
    );
    const found = check(root, home);
    assert.strictEqual(found.subagentDenied.length, 1, JSON.stringify(found));
    assert.strictEqual(found.foreignHooks.length, 1, `the foreign Agent/Task hook must be flagged: ${JSON.stringify(found)}`);
    for (const line of lines(found)) {
      assert.ok(!REMOVED_NAME.test(line), `a conflict message must name no skill: ${line}`);
      assert.ok(!/[a-z]+-delegate\b/i.test(line), `a conflict message must name no skill: ${line}`);
    }

    const own = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: own, env }).status, 0, 'maestro init (own)');
    const install = runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: own, env });
    assert.strictEqual(install.status, 0, `maestro hooks install: ${install.stderr}`);
    assert.deepStrictEqual(check(own, home), { subagentDenied: [], foreignHooks: [] }, "MAESTRO's own PreToolUse hook is not a conflict");
  });
});
