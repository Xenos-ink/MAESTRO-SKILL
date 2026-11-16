'use strict';

// P6 — `maestro config`:
//   config wizard --json                     discovered supported keys (writes nothing)
//   config wizard --answer default-cli=<key> complete <MAESTRO_HOME>/config.json
//   config wizard                            interactive prompt (terminal only)
//   config show                              print config.json
//   config --reset-wizard                    let the wizard run again
// onDefault (order 10), run by bare `maestro`: when the wizard is incomplete,
// prompt on a terminal; otherwise fail (exit 1) naming the discovered keys and
// the headless completion command.

const wizard = require('../cli/wizard.js');

const USAGE = [
  'Usage: maestro config wizard --json',
  '       maestro config wizard --answer default-cli=<key>',
  '       maestro config wizard          (interactive, terminal only)',
  '       maestro config show',
  '       maestro config --reset-wizard',
].join('\n');

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function out(text) {
  process.stdout.write(`${text}\n`);
}

function runWizard(args) {
  if (args.length === 1 && args[0] === '--json') {
    out(JSON.stringify(wizard.question()));
    return 0;
  }
  if (args.length === 2 && args[0] === '--answer') {
    const match = /^default-cli=(.+)$/.exec(args[1]);
    if (!match) throw usageError(`maestro: expected --answer default-cli=<key>\n${USAGE}`);
    const cfg = wizard.answer(match[1]);
    out(`maestro: wizard completed (default CLI: ${cfg.default_cli || wizard.NONE})`);
    return 0;
  }
  if (args.length === 0) {
    if (!process.stdin.isTTY) {
      throw usageError(`maestro: stdin is not a terminal; use the headless form\n${USAGE}`);
    }
    return wizard.settle(wizard.promptTTY());
  }
  throw usageError(USAGE);
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub === 'wizard') return runWizard(args);
  if (sub === 'show' && args.length === 0) {
    const cfg = wizard.readConfig();
    if (!cfg) throw new Error(`no configuration at ${wizard.configPath()}; run "${wizard.HEADLESS_COMMAND}"`);
    out(JSON.stringify(cfg, null, 2));
    return 0;
  }
  if (sub === '--reset-wizard' && args.length === 0) {
    wizard.reset();
    out('maestro: wizard reset; it will run again on the next bare "maestro"');
    return 0;
  }
  throw usageError(USAGE);
}

function onDefault() {
  if (wizard.isCompleted()) return undefined;
  if (process.stdin.isTTY) return wizard.promptTTY();
  throw wizard.notCompletedError();
}

module.exports = { name: 'config', order: 10, run, onDefault };
