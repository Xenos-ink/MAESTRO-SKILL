'use strict';

// `maestro setup ...` — the CLI over lib/core/setup.js (D-001..D-004).
// Subcommands: init, check, discover, verify, adr (new|approve|list),
// policy (show|advisory|strict), protection (status|on|off).

const paths = require('../core/paths.js');
const setup = require('../core/setup.js');

const USAGE = [
  'Usage: maestro setup <command> [options]',
  '',
  'Commands:',
  '  init --mode greenfield|brownfield [--force] [--json]',
  '      scaffold .maestro/setup/ (manifest, policy, protection, INDEX, 8 docs)',
  '  check [dir] [--finalize] [--json]',
  '      validate the setup documents; --finalize sets manifest status active',
  '  discover [--task <domain|text>] [--json]',
  '      read-only report of the required docs, pending ADRs and blocking constraints',
  '  verify [--scope <path>] [--task <domain>] [--json]',
  '      check compliance (advisory: warn; strict: exit 3 on a gate)',
  '  adr new <title> [--status proposed|accepted] [--domain <domain>] [--json]',
  '      create an ADR-NNN-<slug>.md and record it in the manifest',
  '  adr approve <ADR-NNN> [--by <who>] [--note <words>] [--json]',
  '      accept an ADR and bump the manifest patch version',
  '  adr list [--json]',
  '      list the recorded ADRs',
  '  policy [show|advisory|strict] [--json]',
  '      show or set the architecture policy (default advisory)',
  '  protection [status|on|off] [--json]',
  '      show or set owner-only protection (on|off from the owner\'s terminal)',
].join('\n');

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function out(text) {
  process.stdout.write(`${text}\n`);
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function parseOptions(args, valueFlags, boolFlags) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (valueFlags.includes(arg)) {
      if (i + 1 >= args.length) throw usageError(`maestro setup: ${arg} needs a value\n${USAGE}`);
      opts[arg.slice(2)] = args[(i += 1)];
    } else if (boolFlags.includes(arg)) {
      opts[arg.slice(2)] = true;
    } else if (arg.startsWith('-')) {
      throw usageError(`maestro setup: unknown option "${arg}"\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }
  return { opts, positional };
}

function runInit(root, args) {
  const { opts, positional } = parseOptions(args, ['--mode'], ['--force', '--json']);
  if (positional.length > 0) {
    throw usageError(`maestro setup init: unexpected argument "${positional[0]}"\n${USAGE}`);
  }
  const result = setup.initSetup(root, { mode: opts.mode, force: !!opts.force });
  if (opts.json) {
    printJson(result);
    return 0;
  }
  out(`maestro: setup initialized (${result.mode}) at ${result.dir}`);
  return 0;
}

function runCheck(root, args) {
  const { opts, positional } = parseOptions(args, [], ['--finalize', '--json']);
  if (positional.length > 1) {
    throw usageError(`maestro setup check: unexpected argument "${positional[1]}"\n${USAGE}`);
  }
  const result = setup.checkSetup(root, { dir: positional[0], finalize: !!opts.finalize });
  if (opts.json) {
    printJson(result);
    return 0;
  }
  out(`maestro: setup ok (${result.dir})${result.finalized ? ' — status active' : ''}`);
  return 0;
}

function runDiscover(root, args) {
  const { opts, positional } = parseOptions(args, ['--task'], ['--json']);
  if (positional.length > 0) {
    throw usageError(`maestro setup discover: unexpected argument "${positional[0]}"\n${USAGE}`);
  }
  const data = setup.discoverSetup(root, { task: opts.task });
  if (opts.json) {
    printJson(data);
    return 0;
  }
  if (!data.configured) {
    out(`maestro: architecture setup not configured (${data.path})`);
  } else {
    out(`maestro: architecture setup ${data.status} v${data.version} (${data.mode}) at ${data.path}`);
  }
  out(`policy: ${data.policy}; protection: ${data.protection ? 'on' : 'off'}`);
  out(`required docs: ${data.required_docs.map((doc) => doc.file).join(', ')}`);
  if (data.pending_adrs.length > 0) {
    out(`pending ADRs: ${data.pending_adrs.map((adr) => adr.id).join(', ')}`);
  }
  if (data.blocking_constraints.length > 0) {
    out(`blocking constraints: ${data.blocking_constraints.map((c) => c.id).join(', ')}`);
  }
  return 0;
}

function runVerify(root, args) {
  const { opts, positional } = parseOptions(args, ['--scope', '--task'], ['--json']);
  if (positional.length > 0) {
    throw usageError(`maestro setup verify: unexpected argument "${positional[0]}"\n${USAGE}`);
  }
  const result = setup.verifySetup(root, { scope: opts.scope, task: opts.task });
  if (opts.json) {
    printJson(result);
    return 0;
  }
  if (result.warnings.length > 0) {
    for (const warning of result.warnings) out(`warning: ${warning}`);
  } else {
    out(`maestro: architecture setup ok (${result.policy})`);
  }
  return 0;
}

function runAdr(root, args) {
  const [sub, ...subArgs] = args;
  if (sub === 'new') {
    const { opts, positional } = parseOptions(subArgs, ['--status', '--domain'], ['--json']);
    const title = positional.join(' ').trim();
    if (!title) {
      throw usageError(
        'maestro setup adr new: a title is required (usage: maestro setup adr new <title> [--status proposed|accepted] [--domain <domain>])',
      );
    }
    const result = setup.adrNew(root, { title, status: opts.status, domain: opts.domain });
    if (opts.json) {
      printJson(result);
      return 0;
    }
    out(`maestro: ${result.id} created (${result.status}) ${result.file}`);
    return 0;
  }
  if (sub === 'approve') {
    const { opts, positional } = parseOptions(subArgs, ['--by', '--note'], ['--json']);
    const id = positional[0];
    if (!id) {
      throw usageError(
        'maestro setup adr approve: an ADR id is required (usage: maestro setup adr approve ADR-NNN [--by <who>] [--note <words>])',
      );
    }
    const result = setup.adrApprove(root, id, { by: opts.by, note: opts.note });
    if (opts.json) {
      printJson(result);
      return 0;
    }
    out(`maestro: ${result.id} accepted (version ${result.version})`);
    return 0;
  }
  if (sub === 'list') {
    const { opts, positional } = parseOptions(subArgs, [], ['--json']);
    if (positional.length > 0) {
      throw usageError(`maestro setup adr list: unexpected argument "${positional[0]}"\n${USAGE}`);
    }
    const list = setup.adrList(root);
    if (opts.json) {
      printJson(list);
      return 0;
    }
    if (list.length === 0) out('maestro: no ADRs recorded');
    else for (const adr of list) out(`${adr.id} [${adr.status}] ${adr.title}`);
    return 0;
  }
  throw usageError(`maestro setup adr: expected new, approve or list\n${USAGE}`);
}

function runPolicy(root, args) {
  const { opts, positional } = parseOptions(args, [], ['--json']);
  if (positional.length > 1) {
    throw usageError(`maestro setup policy: unexpected argument "${positional[1]}"\n${USAGE}`);
  }
  const action = (positional[0] || 'show').toLowerCase();
  let value;
  if (action === 'show') {
    value = setup.getPolicy(root);
  } else if (action === 'advisory' || action === 'strict') {
    value = setup.setPolicy(root, action);
  } else {
    throw usageError(`maestro setup policy: unknown policy "${positional[0]}" (expected show, advisory or strict)\n${USAGE}`);
  }
  if (opts.json) {
    printJson({ policy: value });
    return 0;
  }
  out(`maestro: setup policy is ${value}`);
  return 0;
}

function runProtection(root, args) {
  const { opts, positional } = parseOptions(args, [], ['--json']);
  if (positional.length > 1) {
    throw usageError(`maestro setup protection: unexpected argument "${positional[1]}"\n${USAGE}`);
  }
  const action = (positional[0] || 'status').toLowerCase();
  let enabled;
  if (action === 'status' || action === 'show') {
    enabled = setup.getProtection(root);
  } else if (action === 'on' || action === 'off') {
    enabled = setup.setProtection(root, action, process.env);
  } else {
    throw usageError(`maestro setup protection: expected status, on or off\n${USAGE}`);
  }
  if (opts.json) {
    printJson({ enabled });
    return 0;
  }
  out(`maestro: setup protection is ${enabled ? 'on (enabled)' : 'off (disabled)'}`);
  return 0;
}

function run(ctx) {
  const rest = (ctx && ctx.rest) || [];
  const [sub, ...args] = rest;
  if (!sub || sub === 'help' || sub === '--help') {
    if (!sub) throw usageError(`maestro setup: a subcommand is required\n${USAGE}`);
    out(USAGE);
    return 0;
  }
  const root = paths.projectRoot();
  if (sub === 'init') return runInit(root, args);
  if (sub === 'check') return runCheck(root, args);
  if (sub === 'discover') return runDiscover(root, args);
  if (sub === 'verify') return runVerify(root, args);
  if (sub === 'adr') return runAdr(root, args);
  if (sub === 'policy') return runPolicy(root, args);
  if (sub === 'protection') return runProtection(root, args);
  throw usageError(`maestro setup: unknown subcommand "${sub}"\n${USAGE}`);
}

module.exports = { name: 'setup', run };
