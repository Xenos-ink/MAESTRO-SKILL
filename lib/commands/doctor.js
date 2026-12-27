'use strict';

// P10 — `maestro doctor [--json]`: read-only per-host hook report plus the
// vendored delegate-skills status (hooks/doctor.js). Always exits 0 when it
// can report. P29 — also the state of the global `maestro` command (a stale
// npm shim that calls maestro.js directly, lib/commands/link.js); --json
// prints {hosts: [{host, state, ...}], command: {state, shim, fix}}.

const doctor = require('../../hooks/doctor.js');
const paths = require('../core/paths.js');
const { commandState, skillsState } = require('./link.js');
const conflicts = require('../core/conflicts.js');
const setup = require('../core/setup.js');
const cli = require('./shared/cli.js');

const USAGE = 'Usage: maestro doctor [--json]';

function commandLine(c) {
  if (c.state === 'ok') return `command: ok (${c.shim} runs node)`;
  if (c.state === 'stale') return `command: STALE (${c.shim} calls maestro.js directly, not node) -> fix: ${c.fix}`;
  if (c.state === 'not linked') return 'command: not linked';
  return `command: unknown (${c.detail})`;
}

// The architecture summary (D-003/D-004, ADR-008): read-only, never throws.
function architectureInfo(root) {
  try {
    const manifest = setup.readManifest(root);
    const configured = !!(manifest && typeof manifest === 'object' && !Array.isArray(manifest));
    const pending = configured && Array.isArray(manifest.adrs)
      ? manifest.adrs
          .filter((entry) => entry && typeof entry === 'object' && String(entry.status || '').toLowerCase() === 'proposed')
          .map((entry) => ({ id: entry.id, title: entry.title, status: entry.status, domain: entry.domain, file: entry.file }))
      : [];
    const version = configured ? setup.setupVersionState(root) : null;
    const versionFields = {
      setup_version: version ? version.setup_version : null,
      current_setup_version: setup.SETUP_VERSION,
      setup_state: version ? version.setup_state : null,
      outdated: version ? version.outdated : false,
      newer: version ? version.newer : false,
      update_hint: version ? version.update_hint : null,
    };
    // Left out while every current document exists, so a current summary
    // never carries the word "missing".
    if (version && version.missing_docs.length > 0) versionFields.missing_docs = version.missing_docs;
    return {
      configured,
      path: '.maestro/setup',
      version: configured && typeof manifest.version === 'string' ? manifest.version : null,
      mode: configured && typeof manifest.mode === 'string' ? manifest.mode : null,
      status: configured && typeof manifest.status === 'string' ? manifest.status : null,
      policy: setup.getPolicy(root),
      protection: setup.getProtection(root),
      pending_adrs: pending,
      ...versionFields,
    };
  } catch {
    return {
      configured: false,
      path: '.maestro/setup',
      version: null,
      mode: null,
      status: null,
      policy: 'advisory',
      protection: true,
      pending_adrs: [],
      setup_version: null,
      current_setup_version: setup.SETUP_VERSION,
      setup_state: null,
      outdated: false,
      newer: false,
      update_hint: null,
    };
  }
}

function architectureLine(a) {
  if (!a.configured) {
    return 'architecture: not configured (missing .maestro/setup/) — run `maestro setup init --mode greenfield|brownfield`';
  }
  const parts = [
    `v${a.version || '?'}`,
    a.mode || 'unknown mode',
    `status ${a.status || '?'}`,
    `policy ${a.policy}`,
    `protection ${a.protection ? 'on' : 'off'}`,
  ];
  const pending = a.pending_adrs.length ? `; pending ADRs: ${a.pending_adrs.map((adr) => adr.id).join(', ')}` : '';
  return `architecture: configured at .maestro/setup/ (${parts.join(', ')}${pending})${setup.setupVersionNote(a)}`;
}

function run(ctx) {
  const { opts, positional } = cli.parseOptions(ctx.rest || [], {
    flags: ['json'],
    command: 'doctor',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('doctor', `unexpected argument "${positional[0]}"`, USAGE);
  const json = Boolean(opts.json) || Boolean(ctx.flags && ctx.flags.json);
  const root = paths.projectRoot();
  const facts = doctor.report(root);
  const command = commandState();
  const skills = skillsState();
  const conflict = conflicts.check(root);
  const architecture = architectureInfo(root);
  if (json) {
    cli.printJson({ hosts: facts, command, skills, conflicts: conflict, architecture });
    return 0;
  }
  const lines = [`root: ${root}`, architectureLine(architecture)];
  for (const f of facts) lines.push(`${f.host}: ${f.state} (${f.config})${f.detail ? ` — ${f.detail}` : ''}`);
  const d = facts[0].delegates;
  lines.push(`delegates: ${d.ok ? 'ok' : 'FAILED'} — ${d.summary}`);
  lines.push(commandLine(command));
  for (const s of skills) {
    lines.push(s.state === 'not linked' ? `skills: ${s.name} not linked -> run maestro link` : `skills: ${s.name} ${s.state} (${s.path})`);
  }
  for (const l of conflicts.lines(conflict)) lines.push(`conflict: ${l}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

module.exports = { name: 'doctor', run, usage: USAGE };
