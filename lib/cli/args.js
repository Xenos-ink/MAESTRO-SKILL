'use strict';

// P1 — Flags: set-based parser for the maestro CLI. The module contract is
// defined by tests/args.test.js: order- and repetition-insensitive flags,
// first non-flag argument is the command, everything after it is rest.

const KNOWN_FLAGS = '-d, -h, --help, --version';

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
  for (const arg of argv) {
    if (command !== null) {
      rest.push(arg);
    } else if (arg.startsWith('-')) {
      if (arg === '-d' || arg === '--delegate') {
        flags.delegate = true;
      } else if (arg === '-h' || arg === '--hooks') {
        flags.hooks = true;
      } else if (arg === '--help') {
        flags.help = true;
      } else if (arg === '--version') {
        flags.version = true; // set only when given, so the documented flags shape stays the same
      } else {
        throw usageError(arg, arg.length > 2 && !arg.startsWith('--'));
      }
    } else {
      command = arg;
    }
  }
  return { flags, command, rest };
}

module.exports = { parseArgs };
