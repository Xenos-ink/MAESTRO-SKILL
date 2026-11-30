'use strict';

// P9 — `maestro audit` prints the last attribution lines (at most 20);
// `maestro audit verify` lists every changed path (outside .maestro/ and
// .git/) — committed since the `maestro init` baseline, in the working tree,
// or git-ignored and modified since the baseline — whose current content no
// audit line attributes (lib/core/audit.js verify), one `UNATTRIBUTED <path>`
// per line (`MAIN_WRITE <path>` when only an actor `main` line records it),
// plus `HIDDEN_FROM_GIT <path>` per skip-worktree/assume-unchanged index
// entry, and exits 1 when there is any, 0 otherwise. Both verify the
// project integrity first (TAMPER_DETECTED, exit 3).
// P12 — `maestro audit final --report <file> --reviewer <id> --open-critical <n>`
// records the independent final audit (lib/core/gates-final.js): exit 3
// REVIEWER_NOT_INDEPENDENT when <id> implemented an accepted task.

const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const gatesFinal = require('../core/gates-final.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

const USAGE = [
  'usage: maestro audit',
  '       maestro audit verify',
  '       maestro audit final --report <file> --reviewer <id> --open-critical <n>',
  '       maestro audit attribute <path>... --run <run-id> --by owner --note "<owner words>"',
].join('\n');

// {rels, run, note} from the `audit attribute` arguments; usage error otherwise.
function parseAttribute(args) {
  const opts = {};
  const rels = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (name === null) rels.push(args[i]);
    else if (['run', 'by', 'note'].includes(name) && i + 1 < args.length && !(name in opts)) opts[name] = args[++i];
    else throw state.usageError(`maestro audit attribute: unexpected argument "${args[i]}"\n${USAGE}`);
  }
  if (rels.length === 0 || !opts.run || opts.by !== 'owner' || !opts.note || !opts.note.trim()) {
    throw state.usageError(`maestro audit attribute: <path>..., --run <run-id>, --by owner and a non-empty --note are required\n${USAGE}`);
  }
  return { rels, run: opts.run, note: opts.note };
}
const MAX_LINES = 20;

// {report, reviewer, openCritical} from the `audit final` arguments; usage
// error on anything else.
function parseFinal(args) {
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (!['report', 'reviewer', 'open-critical'].includes(name) || i + 1 >= args.length || name in opts) {
      throw state.usageError(`maestro audit final: unexpected argument "${args[i]}"\n${USAGE}`);
    }
    opts[name] = args[i + 1];
  }
  if (!opts.report || !opts.reviewer || !opts.reviewer.trim() || opts['open-critical'] === undefined) throw state.usageError(USAGE);
  const report = path.resolve(opts.report);
  if (!fs.existsSync(report) || !fs.statSync(report).isFile() || fs.readFileSync(report, 'utf8').trim() === '') {
    throw state.usageError(`maestro audit final: --report ${opts.report} must be an existing, non-empty file`);
  }
  if (!/^\d+$/.test(opts['open-critical'])) {
    throw state.usageError(`maestro audit final: --open-critical must be a non-negative integer (got "${opts['open-critical']}")`);
  }
  return { report, reviewer: opts.reviewer, openCritical: Number(opts['open-critical']) };
}

function run(ctx) {
  const [sub, ...args] = ctx.rest || [];
  const root = paths.projectRoot();
  const { state: current } = state.load(root);

  if (sub === undefined) {
    const lines = audit.readChanges(root).slice(-MAX_LINES);
    const out = lines.map((l) => `${l.ts} ${l.actor} ${l.tool} ok=${l.ok} ${(l.paths || []).join(' ')}`);
    process.stdout.write(`${out.length ? out.join('\n') : 'maestro: no audit lines yet'}\n`);
    return 0;
  }
  if (sub === 'verify' && args.length === 0) {
    const result = audit.verify(root, current.audit_baseline);
    const out = audit.findings(result);
    if (out.length === 0) {
      process.stdout.write(`maestro: audit verify: ${result.changed.length} changed path(s), all attributed\n`);
      return 0;
    }
    const bad = result.unattributed.length + result.mainWrites.length;
    out.push(`maestro: audit verify: ${bad} of ${result.changed.length} changed path(s) have no attribution`);
    if (result.hidden.length) out.push(`maestro: audit verify: ${result.hidden.length} tracked path(s) hidden from git status by an index flag`);
    process.stdout.write(`${out.join('\n')}\n`);
    return 1;
  }
  if (sub === 'attribute') {
    const { rels, run: runId, note } = parseAttribute(args);
    const line = audit.attributeToRun(root, rels, runId, note);
    process.stdout.write(`maestro: ${line.paths.length} path(s) attributed to ${line.actor} by the owner: ${line.paths.join(', ')}\n`);
    return 0;
  }
  if (sub === 'final') {
    const rec = gatesFinal.recordFinalAudit(root, parseFinal(args));
    process.stdout.write(
      `maestro: final audit by ${rec.reviewer} recorded (${rec.path} sha256 ${rec.sha256}); ${rec.open_critical} open critical finding(s)\n`,
    );
    return 0;
  }
  throw state.usageError(USAGE);
}

module.exports = { name: 'audit', run };
