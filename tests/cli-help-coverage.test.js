'use strict';

// S-012 — CLI --help coverage is derived from the registry and includes
// learning, effort, guard and run. Every registered user command (all
// command modules except the bare fallback default) honours --help with
// exit 0, empty stderr and usage on stdout; maestro learning --help lists
// its subcommands from references/cli.md. Temp project and temp MAESTRO_HOME
// only.

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const COMMANDS_DIR = path.join(REPO_ROOT, 'lib', 'commands');
const { createRegistry } = require(path.join(REPO_ROOT, 'lib', 'cli', 'registry.js'));

function registeredUserCommands() {
  return createRegistry(COMMANDS_DIR)
    .names()
    .filter((name) => name !== 'default')
    .sort();
}

const LEARNING_SUBCOMMANDS = [
  'search', 'suggest', 'record', 'verify', 'outcome', 'promote', 'proposals',
  'review', 'edit', 'approve', 'reject', 'defer', 'exception', 'exceptions',
  'list', 'show', 'check', 'recover', 'export', 'import', 'clear',
];

test('S-012 — every registered user command answers --help with usage on stdout, empty stderr and exit 0', () => {
  const registered = registeredUserCommands();
  const cwd = mkProject();

  withHome((home, env) => {
    const tested = [];
    for (const command of registered) {
      const res = runCli([command, '--help'], { cwd, env });
      assert.strictEqual(res.status, 0, 'maestro ' + command + ' --help exits 0 (stderr: ' + res.stderr + ')');
      assert.strictEqual(
        res.stderr,
        '',
        'maestro ' + command + ' --help writes nothing on stderr (got ' + JSON.stringify(res.stderr.slice(0, 160)) + ')',
      );
      assert.match(
        res.stdout,
        /usage/i,
        'maestro ' + command + ' --help prints usage on stdout (got ' + JSON.stringify(res.stdout.slice(0, 160)) + ')',
      );
      tested.push(command);
    }

    assert.deepStrictEqual([...tested].sort(), registered, 'the tested command set equals the registry set');
    assert.strictEqual(tested.length, 36, 'the registry has 36 user commands once default is removed');
    assert.ok(tested.includes('effort'), 'the tested command set includes effort');
    assert.ok(tested.includes('guard'), 'the tested command set includes guard');
    assert.ok(tested.includes('run'), 'the tested command set includes run');
    assert.ok(tested.includes('learning'), 'the tested command set includes learning');
    assert.ok(tested.includes('mcp'), 'the tested command set includes mcp');
  });
});

test('S-012 — maestro learning --help lists every learning subcommand', () => {
  const cwd = mkProject();
  const res = withHome((home, env) => runCli(['learning', '--help'], { cwd, env }));

  assert.strictEqual(res.status, 0, 'learning --help exits 0 (stderr: ' + res.stderr + ')');
  assert.strictEqual(res.stderr, '', 'learning --help writes nothing on stderr (got ' + JSON.stringify(res.stderr.slice(0, 160)) + ')');
  assert.match(res.stdout, /usage/i, 'learning --help prints usage on stdout');

  for (const subcommand of LEARNING_SUBCOMMANDS) {
    assert.ok(
      res.stdout.includes(subcommand),
      'learning --help lists ' + subcommand + ' (stdout: ' + JSON.stringify(res.stdout.slice(0, 400)) + ')',
    );
  }
});
