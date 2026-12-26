'use strict';

// P6 — `maestro config`:
//   config wizard --json                                 discovered supported keys (writes nothing)
//   config wizard --answer default-cli=<key> [--model m] complete <MAESTRO_HOME>/config.json
//   config wizard                                        interactive prompt (terminal only)
//   config model <engine> <model> [--variant <v>]        set/update engine model in config.json
//   config show                                          print config.json
//   config --reset-wizard                                let the wizard run again
// onDefault (order 10), run by bare `maestro`: when the wizard is incomplete,
// prompt on a terminal; otherwise fail (exit 1) naming the discovered keys and
// the headless completion command.

const wizard = require('../cli/wizard.js');
const { HOST_FLAGS } = require('../cli/args.js');
const { SUPPORTED, MATRIX } = require('../delegation/capabilities.js');
const { HOSTS } = require('../../hooks/install.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'Usage: maestro config wizard --json',
  '       maestro config wizard --answer default-cli=<key> [--model <provider/model[#variant]>] [--variant <v>]',
  '       maestro config wizard          (interactive, terminal only)',
  '       maestro config model <engine> <provider/model[#variant]> [--variant <v>]',
  '       maestro config show',
  '       maestro config --reset-wizard',
].join('\n');

function out(text) {
  process.stdout.write(`${text}\n`);
}

function parseWizardAnswerArgs(args) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['answer', 'model', 'variant'],
    command: 'config wizard',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('config wizard', `unexpected argument "${positional[0]}"`, USAGE);
  if (opts.answer === undefined) throw cli.usageError('config wizard', undefined, USAGE);
  const match = /^default-cli=(.+)$/.exec(opts.answer);
  if (!match) throw cli.usageError('config wizard', 'expected --answer default-cli=<key>', USAGE);
  return { choice: match[1], model: opts.model, variant: opts.variant };
}

function runWizard(args, json) {
  if ((args.length === 1 && args[0] === '--json') || (args.length === 0 && json)) {
    cli.printJson(wizard.question());
    return 0;
  }
  if (args.includes('--answer')) {
    const { choice, model, variant } = parseWizardAnswerArgs(args);
    const cfg = wizard.answer(choice, { model, variant });
    const entry = cfg.default_cli && cfg.models && cfg.models[cfg.default_cli];
    const modelNote = entry ? `, model: ${entry.model}${entry.variant ? `#${entry.variant}` : ''}` : '';
    out(`maestro: wizard completed (default CLI: ${cfg.default_cli || wizard.NONE}${modelNote})`);
    return 0;
  }
  if (args.length === 0) {
    if (!process.stdin.isTTY) {
      throw cli.usageError('config wizard', 'stdin is not a terminal; use the headless form', USAGE);
    }
    return wizard.promptTTY();
  }
  throw cli.usageError('config wizard', undefined, USAGE);
}

function runModel(args) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['variant'],
    command: 'config model',
    usage: USAGE,
  });
  if (positional.length !== 2) throw cli.usageError('config model', undefined, USAGE);
  const [engine, model] = positional;
  const saved = wizard.setModel(engine, model, opts.variant);
  out(
    `maestro: model for ${saved.engine} set to ${saved.model}${saved.variant ? ` (variant ${saved.variant})` : ''}`,
  );
  return 0;
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  if (sub === 'wizard') return runWizard(args, cli.wantsJson(ctx));
  if (sub === 'model') return runModel(args);
  if (sub === 'show' && args.length === 0) {
    const cfg = wizard.readConfig();
    if (!cfg) throw new Error(`no configuration at ${wizard.configPath()}; run "${wizard.HEADLESS_COMMAND}"`);
    cli.printJson(cfg);
    return 0;
  }
  if (sub === '--reset-wizard' && args.length === 0) {
    wizard.reset();
    out('maestro: wizard reset; it will run again on the next bare "maestro"');
    return 0;
  }
  throw cli.usageError('config', undefined, USAGE);
}

function listTools() {
  const shortcuts = new Map([...HOST_FLAGS].map(([flag, host]) => [host, flag]));
  const cfg = wizard.readConfig();
  out('Hook hosts (maestro -h <shortcut>)');
  for (const host of HOSTS) out(`  ${(shortcuts.get(host) || '').padEnd(4)} ${host}`);
  out('CLI implementers (maestro --cli <engine>)');
  let found;
  try {
    found = new Set(wizard.question().discovered);
  } catch (err) {
    process.stderr.write(`maestro: discovery unavailable: ${err.message}\n`);
  }
  for (const key of SUPPORTED) {
    const notes = [!found ? 'unknown' : found.has(key) ? 'detected' : 'not detected'];
    if (MATRIX[key].requiresModel && !cfg?.models?.[key]?.model) notes.push('model required');
    if (cfg?.default_cli === key) notes.push('default');
    out(`  ${key.padEnd(12)} ${notes.join(', ')}`);
  }
  return found ? 0 : 1;
}

function onDefault({ flags }) {
  if (flags.list) return listTools();
  if (flags.cli) {
    requireOwnerTerminal('maestro --cli');
    const cfg = wizard.saveDefault(flags.cli);
    out(`maestro: global default CLI: ${cfg.default_cli || wizard.NONE}`);
    // A standalone preference change must not create or reset a project session.
    return flags.hooks || flags.delegate ? undefined : 0;
  }
  if (wizard.isCompleted()) return undefined;
  if (process.stdin.isTTY) return wizard.promptTTY();
  throw wizard.notCompletedError();
}

module.exports = { name: 'config', order: 10, run, onDefault, usage: USAGE };
