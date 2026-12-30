'use strict';

// P2 — `maestro status`: at most 20 lines — state, plan, last transition,
// next allowed transitions, and the number of shelved missions (P29) when
// there is at least one. Verifies the history chain first.

const paths = require('../core/paths.js');
const effort = require('../core/effort.js');
const guardPause = require('../core/guard-pause.js');
const phases = require('../core/phases.js');
const audit = require('../core/audit.js');
const shelf = require('../core/shelf.js');
const state = require('../core/state.js');
const setup = require('../core/setup.js');
const session = require('./session.js');

const MAX_LINES = 20;

// One concise architecture line (D-003/D-004, ADR-008): the configured state
// plus the setup version state (outdated/newer/invalid) when it is not current.
function architectureLine(root) {
  try {
    const manifest = setup.readManifest(root);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return 'architecture: not configured (missing .maestro/setup/) — run `maestro setup init --mode greenfield|brownfield`';
    }
    const parts = [
      `v${manifest.version || '?'}`,
      manifest.mode || 'unknown mode',
      `status ${manifest.status || '?'}`,
      `policy ${setup.getPolicy(root)}`,
      `protection ${setup.getProtection(root) ? 'on' : 'off'}`,
    ];
    return `architecture: configured at .maestro/setup/ (${parts.join(', ')})${setup.setupVersionNote(setup.setupVersionState(root))}`;
  } catch {
    return 'architecture: not configured (missing .maestro/setup/)';
  }
}

function run() {
  const root = paths.projectRoot();
  const { state: current, lines } = state.load(root);
  const last = [...lines].reverse().find((line) => line.to !== undefined);
  const suspendedFrom = current.state === state.SUSPENDED ? ` (from ${current.previous_state})` : '';
  const next = state.allowedNext(current);

  // ADR-009 (D-001): when and how CLI delegation was turned on, so an enable
  // the owner did not make is visible. Only a setting with its chained
  // DELEGATION_ENABLED event counts; a forged file is reported and ignored.
  const mode = session.effective(root);
  let delegation = `delegation: ${mode.delegation}`;
  if (mode.setBy) delegation += ` (set by ${mode.setBy}${mode.event ? ` at ${mode.event.ts}` : ''})`;
  if (mode.ignored) delegation += mode.setBy ? `; ${mode.ignored}` : ` (${mode.ignored})`;
  const eff = effort.status(root);
  const effortLine = `effort: ${eff.effort} (${eff.source})${eff.ignored ? ` — ${eff.ignored}` : ''}`;
  const gp = guardPause.status(root);
  const out = [
    `root: ${root}`,
    delegation,
    effortLine,
    ...(gp.paused
      ? [`guard: paused (by owner${gp.ts ? ` at ${gp.ts}` : ''}${gp.note ? ` — ${gp.note}` : ''})`]
      : gp.ignored
        ? [`guard: active (${gp.ignored})`]
        : []),
    architectureLine(root),
    `state: ${current.state}${suspendedFrom}`,
    `plan: ${current.plan}`,
    `last transition: ${last.from || '(none)'} -> ${last.to} at ${last.ts} by ${last.actor}: ${last.reason}`,
    `next allowed: ${next.length ? next.join(', ') : '(none; terminal)'}`,
  ];
  const store = phases.load(root);
  const active = audit.readActiveRuns(root).filter((run) => run && run.task_id);
  const priority = (id, task) => active.some((run) => run.task_id === id) ? 0 : task.status === 'open' ? 2 : 1;
  const tasks = Object.entries(store.tasks)
    .filter(([, task]) => store.phases[task.phase]?.status === 'in_progress' && task.status !== 'accepted')
    .sort((a, b) => priority(...a) - priority(...b));
  for (const [id, task] of tasks.slice(0, 4)) {
    const run = active.find((r) => r.task_id === id);
    const owner = run ? ` (active record: ${run.engine}, started ${run.started_at})` : '';
    out.push(`task: ${id} ${task.status}${owner} — .maestro/evidence/${task.phase}/${id}/`);
  }
  if (tasks.length > 4) out.push(`other pending tasks: ${tasks.length - 4}`);
  const shelves = shelf.list(root).length;
  if (shelves > 0) out.push(`shelved: ${shelves} (maestro mission list)`);
  process.stdout.write(`${out.slice(0, MAX_LINES).join('\n')}\n`);
  return 0;
}

module.exports = { name: 'status', run };
