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

function commandLine(c) {
  if (c.state === 'ok') return `command: ok (${c.shim} runs node)`;
  if (c.state === 'stale') return `command: STALE (${c.shim} calls maestro.js directly, not node) -> fix: ${c.fix}`;
  if (c.state === 'not linked') return 'command: not linked';
  return `command: unknown (${c.detail})`;
}

function run(ctx) {
  const args = ctx.rest || [];
  if (args.some((a) => a !== '--json')) {
    const err = new Error('Usage: maestro doctor [--json]');
    err.code = 'USAGE';
    throw err;
  }
  const root = paths.projectRoot();
  const facts = doctor.report(root);
  const command = commandState();
  const skills = skillsState();
  const conflict = conflicts.check(root);
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ hosts: facts, command, skills, conflicts: conflict }, null, 2)}\n`);
    return 0;
  }
  const lines = [`root: ${root}`];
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

module.exports = { name: 'doctor', run };
