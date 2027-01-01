'use strict';

// `maestro setup ...` — the CLI over lib/core/setup.js (D-001..D-004).
// Subcommands: init, check, discover, verify, adr (new|approve|list),
// policy (show|advisory|strict), protection (status|on|off).

const paths = require('../core/paths.js');
const path = require('node:path');
const setup = require('../core/setup.js');
const cli = require('./shared/cli.js');
const { guidance, queryFile } = require('../core/learning-workflow.js');

const USAGE = [
  'Usage: maestro setup <command> [options]',
  '',
  'Commands:',
  '  init --mode greenfield|brownfield [--force] [--json]',
  '      scaffold .maestro/setup/ (manifest, policy, protection, INDEX, 9 docs)',
  '  check [dir] [--finalize] [--json]',
  '      validate the setup documents; --finalize sets manifest status active',
  '  discover [--task <domain|text>] [--json]',
  '      read-only report of the setup version state, required docs, pending ADRs and blocking constraints',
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

function out(text) {
  process.stdout.write(`${text}\n`);
}

function runInit(root, args, json) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['mode'],
    flags: ['force', 'json'],
    command: 'setup init',
    usage: USAGE,
  });
  if (positional.length > 0) {
    throw cli.usageError('setup init', `unexpected argument "${positional[0]}"`, USAGE);
  }
  const result = setup.initSetup(root, { mode: opts.mode, force: !!opts.force });
  if (json || opts.json) {
    cli.printJson(result);
    return 0;
  }
  out(`maestro: setup initialized (${result.mode}) at ${result.dir}`);
  return 0;
}

function runCheck(root, args, json) {
  const { opts, positional } = cli.parseOptions(args, {
    flags: ['finalize', 'json'],
    command: 'setup check',
    usage: USAGE,
  });
  if (positional.length > 1) {
    throw cli.usageError('setup check', `unexpected argument "${positional[1]}"`, USAGE);
  }
  if (!opts.finalize) {
    const index = path.join(positional[0] || path.join(root, '.maestro', 'setup'), 'INDEX.md');
    guidance(root, 'verification', queryFile(index), ['.maestro/setup/INDEX.md']);
  }
  const result = setup.checkSetup(root, { dir: positional[0], finalize: !!opts.finalize });
  if (json || opts.json) {
    cli.printJson(result);
    return 0;
  }
  out(`maestro: setup ok (${result.dir})${result.finalized ? ' — status active' : ''}`);
  return 0;
}

function runDiscover(root, args, json) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['task'],
    flags: ['json'],
    command: 'setup discover',
    usage: USAGE,
  });
  if (positional.length > 0) {
    throw cli.usageError('setup discover', `unexpected argument "${positional[0]}"`, USAGE);
  }
  const data = setup.discoverSetup(root, { task: opts.task });
  if (json || opts.json) {
    cli.printJson(data);
    return 0;
  }
  if (!data.configured) {
    out(`maestro: architecture setup not configured (${data.path})`);
  } else {
    out(`maestro: architecture setup ${data.status} v${data.version} (${data.mode}) at ${data.path}`);
    out(`setup version: ${data.setup_version || 'invalid'} (current ${data.current_setup_version})${setup.setupVersionNote(data)}`);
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

function runVerify(root, args, json) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['scope', 'task'],
    flags: ['json'],
    command: 'setup verify',
    usage: USAGE,
  });
  if (positional.length > 0) {
    throw cli.usageError('setup verify', `unexpected argument "${positional[0]}"`, USAGE);
  }
  guidance(root, 'verification', [opts.task, opts.scope].filter(Boolean).join(' ') ||
    queryFile(path.join(root, '.maestro', 'setup', 'INDEX.md')), opts.scope ? [opts.scope] : []);
  const result = setup.verifySetup(root, { scope: opts.scope, task: opts.task });
  if (json || opts.json) {
    cli.printJson(result);
    return 0;
  }
  if (result.warnings.length > 0) {
    for (const warning of result.warnings) out(`warning: ${warning}`);
  } else {
    out(`maestro: architecture setup ok (${result.policy})`);
  }
  return 0;
}

function runAdr(root, args, json) {
  const [sub, ...subArgs] = args;
  if (sub === 'new') {
    const { opts, positional } = cli.parseOptions(subArgs, {
      values: ['status', 'domain'],
      flags: ['json'],
      command: 'setup adr',
      usage: USAGE,
    });
    const title = positional.join(' ').trim();
    if (!title) {
      throw cli.usageError(
        'setup adr',
        'a title is required (usage: maestro setup adr new <title> [--status proposed|accepted] [--domain <domain>])',
      );
    }
    const result = setup.adrNew(root, { title, status: opts.status, domain: opts.domain });
    if (json || opts.json) {
      cli.printJson(result);
      return 0;
    }
    out(`maestro: ${result.id} created (${result.status}) ${result.file}`);
    return 0;
  }
  if (sub === 'approve') {
    const { opts, positional } = cli.parseOptions(subArgs, {
      values: ['by', 'note'],
      flags: ['json'],
      command: 'setup adr',
      usage: USAGE,
    });
    const id = positional[0];
    if (!id) {
      throw cli.usageError(
        'setup adr',
        'an ADR id is required (usage: maestro setup adr approve ADR-NNN [--by <who>] [--note <words>])',
      );
    }
    const result = setup.adrApprove(root, id, { by: opts.by, note: opts.note });
    if (json || opts.json) {
      cli.printJson(result);
      return 0;
    }
    out(`maestro: ${result.id} accepted (version ${result.version})`);
    return 0;
  }
  if (sub === 'list') {
    const { opts, positional } = cli.parseOptions(subArgs, {
      flags: ['json'],
      command: 'setup adr',
      usage: USAGE,
    });
    if (positional.length > 0) {
      throw cli.usageError('setup adr', `unexpected argument "${positional[0]}"`, USAGE);
    }
    const list = setup.adrList(root);
    if (json || opts.json) {
      cli.printJson(list);
      return 0;
    }
    if (list.length === 0) out('maestro: no ADRs recorded');
    else for (const adr of list) out(`${adr.id} [${adr.status}] ${adr.title}`);
    return 0;
  }
  throw cli.usageError('setup adr', 'expected new, approve or list', USAGE);
}

function runPolicy(root, args, json) {
  const { opts, positional } = cli.parseOptions(args, {
    flags: ['json'],
    command: 'setup policy',
    usage: USAGE,
  });
  if (positional.length > 1) {
    throw cli.usageError('setup policy', `unexpected argument "${positional[1]}"`, USAGE);
  }
  const action = (positional[0] || 'show').toLowerCase();
  let value;
  if (action === 'show') {
    value = setup.getPolicy(root);
  } else if (action === 'advisory' || action === 'strict') {
    value = setup.setPolicy(root, action);
  } else {
    throw cli.usageError('setup policy', `unknown policy "${positional[0]}" (expected show, advisory or strict)`, USAGE);
  }
  if (json || opts.json) {
    cli.printJson({ policy: value });
    return 0;
  }
  out(`maestro: setup policy is ${value}`);
  return 0;
}

function runProtection(root, args, json) {
  const { opts, positional } = cli.parseOptions(args, {
    flags: ['json'],
    command: 'setup protection',
    usage: USAGE,
  });
  if (positional.length > 1) {
    throw cli.usageError('setup protection', `unexpected argument "${positional[1]}"`, USAGE);
  }
  const action = (positional[0] || 'status').toLowerCase();
  let enabled;
  if (action === 'status' || action === 'show') {
    enabled = setup.getProtection(root);
  } else if (action === 'on' || action === 'off') {
    enabled = setup.setProtection(root, action, process.env);
  } else {
    throw cli.usageError('setup protection', 'expected status, on or off', USAGE);
  }
  if (json || opts.json) {
    cli.printJson({ enabled });
    return 0;
  }
  out(`maestro: setup protection is ${enabled ? 'on (enabled)' : 'off (disabled)'}`);
  return 0;
}

function run(ctx) {
  const rest = (ctx && ctx.rest) || [];
  const [sub, ...args] = rest;
  if (!sub || sub === 'help' || sub === '--help') {
    if (!sub) throw cli.usageError('setup', 'a subcommand is required', USAGE);
    out(USAGE);
    return 0;
  }
  const root = paths.projectRoot();
  const json = cli.wantsJson(ctx);
  if (sub === 'init') return runInit(root, args, json);
  if (sub === 'check') return runCheck(root, args, json);
  if (sub === 'discover') return runDiscover(root, args, json);
  if (sub === 'verify') return runVerify(root, args, json);
  if (sub === 'adr') return runAdr(root, args, json);
  if (sub === 'policy') return runPolicy(root, args, json);
  if (sub === 'protection') return runProtection(root, args, json);
  throw cli.usageError('setup', `unknown subcommand "${sub}"`, USAGE);
}

module.exports = { name: 'setup', run, usage: USAGE };
