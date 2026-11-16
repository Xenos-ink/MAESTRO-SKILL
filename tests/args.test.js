'use strict';

// P1 — Flags: acceptance tests for lib/cli/args.js (written before the code).
//
// Module contract the implementation must meet:
//
//   lib/cli/args.js exports parseArgs(argv)
//     argv    : string[] — the user arguments only (process.argv.slice(2)).
//     returns : { flags: { delegate: boolean, hooks: boolean, help: boolean },
//                 command: string | null,
//                 rest: string[] }
//       -d      -> flags.delegate = true
//       -h      -> flags.hooks = true   (-h is HOOKS, never help)
//       --help  -> flags.help = true
//       --delegate is an alias of -d; --hooks is an alias of -h.
//       Flag order does not matter and repeats are idempotent:
//       -d -h  ==  -h -d  ==  -d -d -h.
//       first non-flag argument -> command; every argument after it -> rest.
//     throws  : an Error with property code === 'USAGE' for an unknown flag
//               (e.g. -x, --verbose) or a clustered short flag (e.g. -dh).
//
// The module is required lazily inside each test so that, while it is
// missing, every test fails individually with MODULE_NOT_FOUND instead of
// the whole file crashing at load time.

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const argsPath = path.resolve(__dirname, '..', 'lib', 'cli', 'args.js');

function parseArgs(argv) {
  return require(argsPath).parseArgs(argv);
}

function assertUsageError(argv, needle) {
  assert.throws(
    () => parseArgs(argv),
    (err) => {
      assert.ok(err instanceof Error, 'throws an Error');
      assert.strictEqual(err.code, 'USAGE', 'error code is USAGE');
      assert.ok(err.message.includes(needle), `message names ${needle}: ${err.message}`);
      return true;
    },
  );
}

test('no arguments yields all flags false and no command', () => {
  assert.deepStrictEqual(parseArgs([]), {
    flags: { delegate: false, hooks: false, help: false },
    command: null,
    rest: [],
  });
});

test('-d sets delegate', () => {
  assert.deepStrictEqual(parseArgs(['-d', 'init']), {
    flags: { delegate: true, hooks: false, help: false },
    command: 'init',
    rest: [],
  });
});

test('-h sets hooks, not help', () => {
  assert.deepStrictEqual(parseArgs(['-h', 'init']), {
    flags: { delegate: false, hooks: true, help: false },
    command: 'init',
    rest: [],
  });
});

test('--help sets help', () => {
  assert.deepStrictEqual(parseArgs(['--help']), {
    flags: { delegate: false, hooks: false, help: true },
    command: null,
    rest: [],
  });
});

test('-d and -h combine in either order', () => {
  const expected = {
    flags: { delegate: true, hooks: true, help: false },
    command: 'init',
    rest: [],
  };
  assert.deepStrictEqual(parseArgs(['-d', '-h', 'init']), expected);
  assert.deepStrictEqual(parseArgs(['-h', '-d', 'init']), expected);
});

test('-d -h equals -h -d equals -d -d -h (deepEqual parsed flags)', () => {
  const dh = parseArgs(['-d', '-h']);
  assert.deepStrictEqual(dh.flags, { delegate: true, hooks: true, help: false });
  assert.deepStrictEqual(parseArgs(['-h', '-d']), dh);
  assert.deepStrictEqual(parseArgs(['-d', '-d', '-h']), dh);
});

test('long aliases --delegate and --hooks equal -d and -h', () => {
  assert.deepStrictEqual(parseArgs(['--delegate', 'init']), parseArgs(['-d', 'init']));
  assert.deepStrictEqual(parseArgs(['--hooks', 'init']), parseArgs(['-h', 'init']));
  assert.deepStrictEqual(parseArgs(['--delegate', '--hooks']), parseArgs(['-d', '-h']));
});

test('command and rest arguments are separated', () => {
  assert.deepStrictEqual(parseArgs(['-d', 'status', 'one', 'two']), {
    flags: { delegate: true, hooks: false, help: false },
    command: 'status',
    rest: ['one', 'two'],
  });
});

test('help is parsed as a command, not as the --help flag', () => {
  assert.deepStrictEqual(parseArgs(['help']), {
    flags: { delegate: false, hooks: false, help: false },
    command: 'help',
    rest: [],
  });
});

test('unknown short flag throws USAGE', () => {
  assertUsageError(['-x'], '-x');
});

test('unknown long flag throws USAGE', () => {
  assertUsageError(['--verbose'], '--verbose');
});

test('clustered short flags like -dh throw USAGE', () => {
  assertUsageError(['-dh'], '-dh');
});
