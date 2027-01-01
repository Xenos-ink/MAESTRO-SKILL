'use strict';

// P1 — CLI main: parse flags, route to a registry command, map errors to exit
// codes (0 ok, 1 runtime failure, 2 usage, 3 gate refusal). ADR-001: the
// commands-layer helper owns the usage error, the option parser, the JSON
// printer and the exit-code map; every command takes ctx, honours --help and
// returns a number. The exit-code and output rules are defined by
// tests/router.test.js and section 6.2 of the master mission.

const path = require('node:path');

const { parseArgs } = require('./args.js');
const { createRegistry } = require('./registry.js');
const cli = require('../commands/shared/cli.js');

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
    '  --json           print the command\'s result as one JSON document',
    '  --help           show this help (maestro help prints the same)',
    '  --version        print the MAESTRO version',
    '',
    'Commands: maestro <command> ...; `maestro help` shows this text.',
    '',
    'Lifecycle:',
    '  init, status, state, goal, plan, questions, phase',
    '      project state, goal checks, plan approval/freeze, questions and phase lifecycle',
    'Execution and delegation:',
    '  contract, task, delegate, delegation, evidence, run',
    '      task contracts, CLI or native delegation, task lifecycle, evidence and run cleanup',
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
    '  mcp                          serve memory search over stdio in the current project',
    'Learning:',
    '  learning                     project evidence and scoped learning management',
    '      run "maestro learning --help" for commands',
    'Diagnostics and monitor:',
    '  hooks, doctor, config, monitor, session, guard, effort',
    '      hooks install/status, doctor report, config wizard, monitor, session record, guard pause/resume/status, effort level',
    '  monitor                       read-only live monitor: terminal TUI, --once / --json snapshot',
    '  monitor -web | --web [--port <n>] [--no-open] [--interval <ms>]',
    '      loopback-only 127.0.0.1 web monitor with live polling and a strict CSP',
    'Install and maintenance:',
    '  link, unlink, update, uninstall, version',
    '      global command and bundled skills; update and removal from your own terminal',
  ].join('\n');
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
      return cli.usageError(
        parsed.command,
        `${spec.flag} is not used by the command "${parsed.command}"; ${spec.hint}`,
      );
    }
  }
  return null;
}

function run(argv) {
  const json = argv.includes('--json');
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    return cli.exitCodeForError(err, json);
  }

  if (parsed.flags.help || parsed.command === 'help') {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const registry = createRegistry(commandsDir);
  const name = parsed.command === null && parsed.flags.version ? 'version' : parsed.command;
  let cmd;
  try {
    cmd = name === null ? registry.get('default') : registry.get(name);
  } catch (err) {
    return cli.exitCodeForError(err, json);
  }
  if (!cmd) {
    process.stderr.write(`maestro: unknown command "${name}". Run "maestro --help" for usage.\n`);
    return 2;
  }

  if (parsed.rest.includes('--help')) return cli.printHelp(name, cmd.usage);

  // F-023: refuse a global flag the command ignores before it runs, so the
  // command has no side effect.
  const unused = unusedGlobalFlag(parsed);
  if (unused) return cli.exitCodeForError(unused, json);

  const ctx = { flags: parsed.flags, command: name, rest: parsed.rest };
  return cli.runCommand(cmd, ctx, cli.wantsJson(ctx));
}

module.exports = { run };
