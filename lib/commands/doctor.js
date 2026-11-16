'use strict';

// P10 — `maestro doctor [--json]`: read-only per-host hook report plus the
// vendored delegate-skills status (hooks/doctor.js). Always exits 0 when it
// can report; --json prints a JSON array of {host, state, ...} facts.

const doctor = require('../../hooks/doctor.js');
const paths = require('../core/paths.js');

function run(ctx) {
  const args = ctx.rest || [];
  if (args.some((a) => a !== '--json')) {
    const err = new Error('Usage: maestro doctor [--json]');
    err.code = 'USAGE';
    throw err;
  }
  const root = paths.projectRoot();
  const facts = doctor.report(root);
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(facts, null, 2)}\n`);
    return 0;
  }
  const lines = [`root: ${root}`];
  for (const f of facts) lines.push(`${f.host}: ${f.state} (${f.config})${f.detail ? ` — ${f.detail}` : ''}`);
  const d = facts[0].delegates;
  lines.push(`delegates: ${d.ok ? 'ok' : 'FAILED'} — ${d.summary}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

module.exports = { name: 'doctor', run };
