'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli, cleanupAll } = require('./helpers.js');

test('mkProject creates an isolated git repo', () => {
  const dir = mkProject();
  const dir2 = mkProject();

  assert.ok(fs.existsSync(dir), 'project dir exists');
  assert.ok(path.isAbsolute(dir), 'project dir path is absolute');
  assert.ok(dir.startsWith(os.tmpdir()), 'project dir lives under the OS temp dir');
  assert.notStrictEqual(dir, dir2, 'each call returns a fresh dir');

  const entries = fs.readdirSync(dir).filter((name) => name !== '.git');
  assert.deepStrictEqual(entries, [], 'project dir starts empty');
  assert.ok(fs.statSync(path.join(dir, '.git')).isDirectory(), '.git exists');
});

test('runCli reports a non-zero exit for a missing bin', () => {
  const dir = mkProject();
  const res = runCli(['status'], { cwd: dir });

  assert.notStrictEqual(res.status, 0);
  assert.ok(res.stderr.length > 0, 'stderr explains the failure');
});

test('withHome sets MAESTRO_HOME to a fresh temp dir', () => {
  let home1;
  let env1;
  withHome((home, env) => {
    home1 = home;
    env1 = env;
  });

  withHome((home2) => {
    assert.notStrictEqual(home2, home1, 'a fresh home per call');
    assert.strictEqual(env1.MAESTRO_HOME, home1, 'env MAESTRO_HOME points at the temp home');
    assert.ok(fs.existsSync(home2), 'home dir exists');
    assert.ok(home2.startsWith(os.tmpdir()), 'home dir lives under the OS temp dir');
  });
});

test('cleanupAll removes every temp dir the helpers created', () => {
  const dir = mkProject();
  let home;
  withHome((h) => {
    home = h;
  });

  assert.ok(fs.existsSync(dir));
  assert.ok(fs.existsSync(home));

  cleanupAll();

  assert.strictEqual(fs.existsSync(dir), false);
  assert.strictEqual(fs.existsSync(home), false);
});
