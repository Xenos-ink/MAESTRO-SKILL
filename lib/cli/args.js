'use strict';

// P1 — Flags: set-based parser for the maestro CLI. The module contract is
// defined by tests/args.test.js: order- and repetition-insensitive flags,
// first non-flag argument is the command, everything after it is rest.

const HOST_FLAGS = new Map([
  ['-c', 'codex'], ['-k', 'kimi-code'], ['-a', 'antigravity'],
  ['-z', 'zcode'], ['-o', 'opencode'], ['-cl', 'claude-code'],
]);
const KNOWN_FLAGS = '-d, -h, --help, --version, -c, -k, -a, -z, -o, -cl, --cli, -ls, --delegate, --hooks, --json';

// Every flag the parser accepts before the command, shared with the guard's
// owner-only pattern so the two cannot diverge.
const FLAG_NAMES = {
  '-d': 'delegate',
  '--delegate': 'delegate',
  '-h': 'hooks',
  '--hooks': 'hooks',
  '--help': 'help',
  '--version': 'version',
  '--json': 'json',
};
const GLOBAL_FLAGS = [
  '-d', '--delegate',
  '-h', '--hooks',
  '--help',
  '--version',
  '-cl', '-c', '-k', '-a', '-z', '-o',
  '--cli',
  '-ls',
  '--json',
];

function invalid(message) {
  return Object.assign(new Error('maestro: ' + message), { code: 'USAGE' });
}

function usageError(arg, clustered) {
  const hint = clustered ? ' (clustered flags are not supported; use -d -h)' : '';
  const err = new Error(`maestro: unknown flag "${arg}"${hint}. Known: ${KNOWN_FLAGS}`);
  err.code = 'USAGE';
  return err;
}

function parseArgs(argv) {
  const flags = { delegate: false, hooks: false, help: false };
  let command = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (command !== null) {
      rest.push(arg);
    } else if (arg.startsWith('-')) {
      if (Object.prototype.hasOwnProperty.call(FLAG_NAMES, arg)) {
        flags[FLAG_NAMES[arg]] = true; // version is set only when given, so the documented flags shape stays the same
      } else if (HOST_FLAGS.has(arg)) {
        const host = HOST_FLAGS.get(arg);
        if (flags.host && flags.host !== host) throw invalid('choose only one hook host');
        flags.host = host;
      } else if (arg === '--cli') {
        const key = argv[++i];
        if (!key || key.startsWith('-') || flags.cli) throw invalid('expected --cli <engine> once');
        flags.cli = key;
      } else if (arg === '-ls') {
        flags.list = true;
      } else {
        throw usageError(arg, arg.length > 2 && !arg.startsWith('--'));
      }
    } else {
      command = arg;
    }
  }
  if (flags.list && (flags.cli || flags.delegate || flags.hooks || command !== null)) {
    throw invalid('run maestro -ls on its own');
  }
  if (flags.host && (!flags.hooks || command !== null)) throw invalid('use host shortcuts with maestro -h');
  if (flags.cli && command !== null) throw invalid('use maestro --cli <engine> or put --cli after delegate');
  return { flags, command, rest };
}

module.exports = { parseArgs, GLOBAL_FLAGS, HOST_FLAGS };
