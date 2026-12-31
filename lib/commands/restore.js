'use strict';

// P8 — `maestro restore [--from <file>] [--json]` (master mission §6.8).
// Uses the newest valid archive (or --from); every invalid one is reported on
// stderr as ARCHIVE_CORRUPT, every one without an ARCHIVED record in
// .maestro/audit/audit.jsonl as ARCHIVE_UNRECORDED, and never used (with
// --from: exit 3 with that code). No valid archive: exit 3
// NO_ARCHIVE. --json prints one JSON document {items, restored_from, ...};
// the human-readable output is at most 20 lines.

const archive = require('../core/archive.js');
const history = require('../core/history.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

const USAGE = 'usage: maestro restore [--from <file>] [--json]';
const MAX_LINES = 20;

function parse(args) {
  const { opts, positional } = cli.parseOptions(args, {
    values: ['from'],
    flags: ['json'],
    command: 'restore',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('restore', `unexpected argument "${positional[0]}"`, USAGE);
  return { json: Boolean(opts.json), from: opts.from === undefined ? null : opts.from };
}

const list = (arr) => (arr && arr.length ? arr.join(', ') : 'none');

// One line per item, then the header; bounded to MAX_LINES.
function summary(result) {
  const it = result.items;
  const i3 = it['3'] || {};
  const i6 = it['6'] || {};
  const i9 = it['9'] || {};
  const lines = [
    `maestro: restored from ${result.restored_from} (${result.kind}, ${result.ts}) sha256 ${result.sha256}`,
    `1 goal: ${(it['1'] || {}).path} sha256 ${(it['1'] || {}).sha256 || 'missing'}`,
    `2 lifecycle: state ${(it['2'] || {}).state}, plan ${(it['2'] || {}).plan}`,
    `3 phases: ${Object.keys(i3.phases || {}).length}, tasks: ${Object.keys(i3.tasks || {}).length}; current phase ${i3.current_phase || 'none'}, current task ${i3.current_task || 'none'}, last completed ${i3.last_completed_task || 'none'}`,
    `4 questions: open ${list((it['4'] || {}).open)}; resolved ${list((it['4'] || {}).resolved)}`,
    `5 decisions (last ${(it['5'] || []).length}): ${list((it['5'] || []).map((d) => d.id))}`,
    `6 in-flight delegations: ${list((i6.in_flight || []).map((d) => `${d.task}(${d.status})`))}`,
    `7 evidence files: ${(it['7'] || []).length}`,
    `8 session notes: ${((it['8'] || {}).notes || []).length}${result.session_notes_restored ? ' (rewritten to the session memory)' : ''}`,
    `9 next allowed: ${list(i9.next_transitions)}; blockers: ${list(i9.blockers)}`,
  ];
  return lines.slice(0, MAX_LINES);
}

function run(ctx) {
  const opts = parse(ctx.rest || []);
  const asJson = opts.json || cli.wantsJson(ctx);
  const root = paths.projectRoot();
  state.load(root); // not initialized → usage; TAMPER_DETECTED → exit 3
  const result = archive.restoreLatest(root, { from: opts.from });
  for (const skip of result.skipped) process.stderr.write(`${skip.code}: ${skip.path}: ${skip.reason} (skipped)\n`);
  if (!asJson) {
    const item8Warnings =
      result.ok && result.items && result.items['8'] && Array.isArray(result.items['8'].warnings)
        ? result.items['8'].warnings
        : [];
    const seen = new Set();
    for (const warning of [...(result.warnings || []), ...item8Warnings]) {
      if (seen.has(warning)) continue;
      seen.add(warning);
      process.stderr.write(`maestro: warning: ${warning}\n`);
    }
  }
  if (!result.ok) {
    if (result.code === 'RESTORE_FAILED') throw new Error(`restore failed: ${result.reason}`);
    throw history.gateError(result.code, result.reason);
  }
  if (asJson) {
    cli.printJson(result);
  } else {
    process.stdout.write(`${summary(result).join('\n')}\n`);
  }
  return 0;
}

module.exports = { name: 'restore', run, usage: USAGE };
