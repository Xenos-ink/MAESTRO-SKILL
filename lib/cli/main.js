'use strict';

// P1 — CLI main: parse flags, route to a registry command, map errors to exit
// codes (0 ok, 1 runtime failure, 2 usage, 3 gate refusal). The exit-code and
// output rules are defined by tests/router.test.js and section 6.2 of the
// master mission.

const path = require('node:path');

const { parseArgs } = require('./args.js');
const { createRegistry } = require('./registry.js');

const commandsDir = path.join(__dirname, '..', 'commands');

function usage() {
  return [
    'Usage: maestro [-d] [-h] [<command> ...]',
    '',
    'Flags:',
    '  -d, --delegate   owner\'s terminal: turn CLI delegation on for this project (off: maestro delegation native)',
    '  -h, --hooks      install project hooks',
    '  -c codex, -k kimi-code, -a antigravity, -z zcode, -o opencode, -cl claude-code (with -h)',
    '  -ls              list supported hook hosts and CLI implementers, discovery and default',
    '  --cli <engine>   set the global default implementer from your terminal, without granting delegation',
    '  --help           show this help (maestro help prints the same)',
    '  --version        print the MAESTRO version',
    '',
    'Commands: maestro <command> ...; `maestro help` shows this text.',
    '',
    'Lifecycle:',
    '  init, status, state, goal, plan, questions, phase',
    '      project state, goal checks, plan approval/freeze, questions and phase lifecycle',
    'Execution and delegation:',
    '  contract, task, delegate, delegation, evidence',
    '      task contracts, CLI or native delegation, task lifecycle and evidence',
    'Review and audit:',
    '  review, audit',
    '      review diff/verify/independent, audit attribution and verification',
    'Architecture setup (`maestro setup --help` for details):',
    '  setup init|check|discover|verify|adr|policy|protection',
    '      .maestro/setup/ architecture governance: scaffold, validate, discover docs,',
    '      verify compliance, ADR management, advisory|strict policy, owner-only protection',
    'Companion validators:',
    '  findings, testplan',
    '      stateless validation of review findings folders and test plans',
    'Memory, archive and missions:',
    '  archive, restore, memory, mission',
    '      mission archive/restore, project/global memory, mission shelve/resume/list',
    'Diagnostics and monitor:',
    '  hooks, doctor, config, monitor, session',
    '      hooks install/status, doctor report, config wizard, monitor, session record',
    '  monitor                       read-only live monitor: terminal TUI, --once / --json snapshot',
    '  monitor -web | --web [--port <n>] [--no-open] [--interval <ms>]',
    '      loopback-only 127.0.0.1 web monitor with live polling and a strict CSP',
    'Install and maintenance:',
    '  link, unlink, update, uninstall, version',
    '      global command and bundled skills; update and removal from your own terminal',
  ].join('\n');
}

function exitCodeForError(err) {
  if (err.code === 'USAGE') {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  if (err.code === 'GATE') {
    process.stderr.write(`${err.gate || 'GATE'}: ${err.message}\n`);
    return 3;
  }
  process.stderr.write(`maestro: ${err.message}\n`);
  return 1;
}

// F-023 — the global flags -h/--hooks and -d/--delegate are read by the bare
// (default) invocation; -d is read by the delegate command too. Given with a
// command that ignores them they are a usage error, never a silent no-op.
const GLOBAL_FLAG_USERS = {
  hooks: { flag: '-h/--hooks', commands: [], hint: 'run "maestro -h" to install the project hooks' },
  delegate: {
    flag: '-d/--delegate',
    commands: ['delegate'],
    hint: 'run "maestro -d" or "maestro -d delegate --contract <file> --tier <tier>"',
  },
};

// The usage error for a global flag the named command ignores, or null.
function unusedGlobalFlag(parsed) {
  if (parsed.command === null) return null;
  for (const [name, spec] of Object.entries(GLOBAL_FLAG_USERS)) {
    if (parsed.flags[name] && !spec.commands.includes(parsed.command)) {
      const err = new Error(
        `maestro: usage: ${spec.flag} is not used by the command "${parsed.command}"; ${spec.hint}`,
      );
      err.code = 'USAGE';
      return err;
    }
  }
  return null;
}

function run(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    return exitCodeForError(err);
  }

  if (parsed.flags.help || parsed.command === 'help') {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const registry = createRegistry(commandsDir);

  if (parsed.flags.version) {
    process.stdout.write(`${registry.get('version').versionLine()}\n`);
    return 0;
  }

  const name = parsed.command;
  const cmd = name === null ? registry.get('default') : registry.get(name);
  if (!cmd) {
    if (name === null) {
      // Default handler until a phase registers a 'default' command.
      process.stdout.write('maestro: no project initialized (run "maestro init")\n');
      return 0;
    }
    process.stderr.write(`maestro: unknown command "${name}". Run "maestro --help" for usage.\n`);
    return 2;
  }

  // F-023: refuse a global flag the command ignores before it runs, so the
  // command has no side effect.
  const unused = unusedGlobalFlag(parsed);
  if (unused) return exitCodeForError(unused);

  try {
    const code = cmd.run({ flags: parsed.flags, command: name, rest: parsed.rest });
    return typeof code === 'number' ? code : 0;
  } catch (err) {
    return exitCodeForError(err);
  }
}

module.exports = { run };
