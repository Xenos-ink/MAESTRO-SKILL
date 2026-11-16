'use strict';

// P1 — Router: acceptance tests for lib/cli/registry.js and bin/maestro.js
// (written before the code).
//
// Module contract the implementation must meet:
//
//   lib/cli/registry.js exports createRegistry(commandsDir)
//     Loads every *.js file directly inside commandsDir (other files are
//     ignored). Each such module exports { name: string, run(ctx) }.
//     returns : { get(name)  -> the command module, or a falsy value if unknown,
//                 names()    -> string[] of every loaded command name }
//
//   bin/maestro.js (CLI exit-code and output rules, section 6.2):
//     unknown flag     -> exit 2, stderr contains
//                         `maestro: unknown flag "-x". Known: -d, -h, --help`
//     clustered flag   -> exit 2 (e.g. -dh)
//     --help / help    -> exit 0, usage text on stdout
//     -h               -> means hooks; it must NOT be treated as help
//     unknown command  -> exit 2, stderr names the command
//
// CLI tests that pass -d or -h also pass --help so they do not depend on any
// command implemented in a later phase; the meaning of bare -h is checked via
// parseArgs directly. Every CLI run uses a temp project (mkProject) and a temp
// MAESTRO_HOME (withHome) — never the real home directory.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const libCli = path.resolve(__dirname, '..', 'lib', 'cli');

function createRegistry(dir) {
  return require(path.join(libCli, 'registry.js')).createRegistry(dir);
}

function parseArgs(argv) {
  return require(path.join(libCli, 'args.js')).parseArgs(argv);
}

function cli(args) {
  const cwd = mkProject();
  return withHome((home, env) => runCli(args, { cwd, env }));
}

function writeCommandsDir() {
  const dir = path.join(mkProject(), 'commands');
  fs.mkdirSync(dir);
  for (const name of ['alpha', 'beta']) {
    fs.writeFileSync(
      path.join(dir, `${name}.js`),
      `'use strict';\nmodule.exports = { name: '${name}', run(ctx) { return '${name}-ran'; } };\n`,
    );
  }
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a command\n');
  return dir;
}

function assertUsage(res) {
  assert.strictEqual(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
  assert.match(res.stdout, /usage/i, 'stdout shows usage');
  assert.ok(res.stdout.includes('maestro'), 'usage names the maestro command');
}

// --- registry ---------------------------------------------------------------

test('registry loads every .js command in the directory', () => {
  const reg = createRegistry(writeCommandsDir());
  assert.deepStrictEqual([...reg.names()].sort(), ['alpha', 'beta']);
});

test('registry get returns the command module by name', () => {
  const reg = createRegistry(writeCommandsDir());
  const cmd = reg.get('alpha');
  assert.ok(cmd, 'alpha is registered');
  assert.strictEqual(cmd.name, 'alpha');
  assert.strictEqual(typeof cmd.run, 'function');
  assert.strictEqual(cmd.run({}), 'alpha-ran');
});

test('registry get returns nothing for an unknown command', () => {
  const reg = createRegistry(writeCommandsDir());
  assert.ok(!reg.get('nope'), 'unknown name is not registered');
});

// --- CLI flags and exit codes (section 6.2) ----------------------------------

test('unknown flag exits 2 with the known-flags message', () => {
  const res = cli(['-x']);
  assert.strictEqual(res.status, 2, `exit 2 (stderr: ${res.stderr})`);
  assert.ok(
    res.stderr.includes('maestro: unknown flag "-x". Known: -d, -h, --help'),
    `stderr: ${res.stderr}`,
  );
});

test('clustered flags -dh exit 2', () => {
  const res = cli(['-dh', '--help']);
  assert.strictEqual(res.status, 2, `exit 2 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes('-dh'), `stderr names -dh: ${res.stderr}`);
});

test('--help exits 0 and prints usage', () => {
  assertUsage(cli(['--help']));
});

test('help command exits 0 and prints usage', () => {
  const viaCommand = cli(['help']);
  assertUsage(viaCommand);
  assert.strictEqual(viaCommand.stdout, cli(['--help']).stdout, 'help and --help print the same usage');
});

test('-d and -h are accepted alongside --help', () => {
  assertUsage(cli(['-d', '--help']));
  assertUsage(cli(['-h', '--help']));
  assertUsage(cli(['-d', '-h', '--help']));
});

test('-h does not print usage', () => {
  const parsed = parseArgs(['-h']);
  assert.strictEqual(parsed.flags.help, false, '-h is not help');
  assert.strictEqual(parsed.flags.hooks, true, '-h is hooks');
});

test('unknown command exits 2', () => {
  const res = cli(['frobnicate']);
  assert.strictEqual(res.status, 2, `exit 2 (stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes('frobnicate'), `stderr names the command: ${res.stderr}`);
});
