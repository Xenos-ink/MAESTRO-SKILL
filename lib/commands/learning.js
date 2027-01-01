'use strict';

const cli = require('./shared/cli.js');
const learning = require('../core/learning-cli.js');

const USAGE = [
  'usage: maestro learning search <query> [--stage <stage>] [--files <json-array>] [--limit <n>]',
  '       maestro learning suggest --architecture',
  '       maestro learning record --file <json>',
  '       maestro learning verify <PL-id> --file <json> --preview',
  '       maestro learning verify <PL-id> --file <json>',
  '       maestro learning outcome <id> <action>',
  '       maestro learning promote <PL-id> --global [--file <json>]',
  '       maestro learning proposals [--limit <n>] [--cursor <token>]',
  '       maestro learning review --file <json>',
  '       maestro learning edit <proposal-id> [--digest <sha256>] --file <json>',
  '       maestro learning approve <proposal-id> --digest <sha256>',
  '       maestro learning reject|defer <proposal-id> [--digest <sha256>]',
  '       maestro learning exception <GL-id> --project',
  '       maestro learning exceptions --project',
  '       maestro learning list [--project|--global]',
  '       maestro learning show <id>',
  '       maestro learning check|recover [--project|--global]',
  '       maestro learning export [--project|--global] --file <directory>',
  '       maestro learning import [--project|--global] --file <directory> --digest <sha256>',
  '       maestro learning clear [--project|--global] --confirm',
  'Add --json before the command to print one JSON document.',
].join('\n');

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const specs = {
    search: { values: ['stage', 'files', 'limit'], count: 1 },
    suggest: { flags: ['architecture'], count: 0 },
    record: { values: ['file'], count: 0, required: 'file' },
    verify: { values: ['file', 'owner-approve'], flags: ['preview'], count: 1, required: 'file' },
    outcome: { count: 2 },
    promote: { flags: ['global'], values: ['file'], count: 1 },
    proposals: { values: ['limit', 'cursor'], count: 0 },
    review: { values: ['file'], count: 0, required: 'file' },
    edit: { values: ['file', 'digest'], count: 1, required: 'file' },
    approve: { values: ['digest'], count: 1 },
    reject: { values: ['digest'], count: 1 },
    defer: { values: ['digest'], count: 1 },
    exception: { flags: ['project'], count: 1 },
    exceptions: { flags: ['project'], count: 0 },
    list: { flags: ['project', 'global'], count: 0 },
    show: { count: 1 },
    check: { flags: ['project', 'global'], count: 0 },
    recover: { flags: ['project', 'global'], count: 0 },
    export: { flags: ['project', 'global'], values: ['file'], count: 0, required: 'file' },
    import: { flags: ['project', 'global'], values: ['file', 'digest'], count: 0, required: 'file' },
    clear: { flags: ['project', 'global', 'confirm'], count: 0 },
  };
  if (!Object.prototype.hasOwnProperty.call(specs, sub)) throw cli.usageError('learning', undefined, USAGE);
  const spec = specs[sub];
  if (['export', 'import'].includes(sub)) {
    for (let i = 0; i < args.length; i += 1) {
      if ((spec.values || []).includes(args[i].slice(2)) && args[i].startsWith('--') &&
          (i + 1 >= args.length || args[i + 1].startsWith('--'))) {
        throw cli.usageError(`learning ${sub}`, `${args[i]} needs a value`, USAGE);
      }
    }
  }
  const { opts, positional } = cli.parseOptions(args, { ...spec, command: `learning ${sub}`, usage: USAGE });
  if (positional.length !== spec.count || (spec.required && !opts[spec.required]) || (opts.project && opts.global) ||
      (['exception', 'exceptions'].includes(sub) && !opts.project) || (sub === 'promote' && !opts.global) ||
      (sub === 'suggest' && !opts.architecture) ||
      (sub === 'import' && !opts.digest) || (sub === 'clear' && !opts.confirm) ||
      (sub === 'approve' && !opts.digest)) {
    throw cli.usageError(`learning ${sub}`, undefined, USAGE);
  }
  const result = learning.run(sub, positional, opts);
  if (cli.wantsJson(ctx)) cli.printJson(result);
  else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.ok ? 0 : 1;
}

module.exports = { name: 'learning', run, usage: USAGE };
