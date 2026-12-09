'use strict';

// P7 — `maestro [-d] delegate --contract <file> --tier light|specialized|heavy
//        [--mode write|read-only] [--cli <key>] [--timeout <t>] [--accept-limitation]`
// (master mission §6.2, §6.4, §6.6).
//
// Order: usage (--cli <key> in the engine matrix on BOTH routes,
// UNSUPPORTED_ENGINE exit 2) -> chain check (state.load) -> contract valid for the tier
// (CONTRACT_INVALID) -> task registered and contract unchanged -> plan gate
// (PLAN_NOT_APPROVED: executing, plan approved|frozen, the task's phase
// in_progress) -> route (lib/delegation/tiers.js; CLI only for heavy with
// -d or a session recorded by bare `maestro -d`) -> CLI pre-checks
// (UNSUPPORTED_ENGINE, READ_ONLY_UNSUPPORTED) -> only then brief.md and
// contract.json are written to .maestro/evidence/<phase>/<task>/ and the task
// moves to delegated. Native: print a launch instruction (<=20 lines); the
// task comes back with `maestro task returned <id> --report <the report the
// brief names>` (Track S2 N11). CLI: lib/delegation/dispatch.js spawns the
// relay and marks the task returned on completion.

const fs = require('node:fs');
const path = require('node:path');

const contract = require('../core/contract.js');
const evidence = require('../core/evidence.js');
const { sha256 } = require('../core/fsx.js');
const { gateError } = require('../core/history.js');
const { isTestPath } = require('../core/testpaths.js');
const paths = require('../core/paths.js');
const phases = require('../core/phases.js');
const state = require('../core/state.js');
const capabilities = require('../delegation/capabilities.js');
const dispatch = require('../delegation/dispatch.js');
const tiers = require('../delegation/tiers.js');
const session = require('./session.js');

const USAGE =
  'usage: maestro [-d] delegate --contract <file> --tier light|specialized|heavy [--mode write|read-only] [--cli <key>] [--model <m>] [--variant <v>] [--timeout <t>] [--accept-limitation]';
const MODES = ['write', 'read-only'];

function parse(args) {
  const opts = { mode: 'write', acceptLimitation: false };
  const valued = {
    '--contract': 'contract',
    '--tier': 'tier',
    '--mode': 'mode',
    '--cli': 'cli',
    '--model': 'model',
    '--variant': 'variant',
    '--timeout': 'timeout',
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--accept-limitation') opts.acceptLimitation = true;
    else if (valued[args[i]] && i + 1 < args.length) opts[valued[args[i]]] = args[++i];
    else throw state.usageError(`maestro delegate: unexpected argument "${args[i]}"\n${USAGE}`);
  }
  if (!opts.contract || !opts.tier) throw state.usageError(USAGE);
  if (!contract.TIERS.includes(opts.tier)) throw state.usageError(`maestro delegate: unknown tier "${opts.tier}"\n${USAGE}`);
  if (!MODES.includes(opts.mode)) throw state.usageError(`maestro delegate: unknown mode "${opts.mode}"\n${USAGE}`);
  // --cli is checked against the engine matrix on BOTH routes (audit2 F5): a
  // native delegation never silently ignores an unsupported engine.
  if (opts.cli !== undefined) capabilities.assertSupported(opts.cli);
  return opts;
}

const list = (items) => items.map((item) => `- ${item}`).join('\n');

function renderBrief(doc, { tier, mode, reportRel, rework }) {
  const lines = [
    `# Brief — task ${doc.task_id} (tier ${tier}, mode ${mode})`,
    '',
    '## 1. Task ID',
    doc.task_id,
    '',
    '## 2. Objective',
    doc.objective,
    '',
    '## 3. Context & References',
    doc.context,
    '',
    '## 4. Scope (allowed files)',
    doc.scope.length ? list(doc.scope) : '- none: read and analysis only, write no product files',
    '',
    '## 5. Constraints & Non-Goals',
    doc.constraints,
    '',
    '## 6. Assumptions',
    doc.assumptions,
    '',
    '## 7. Acceptance Tests / Verification Commands',
    list(doc.verification),
    '',
    '## 8. Expected Output & Evidence Path',
    doc.expected_output,
    `Write your full report to ${reportRel}.`,
    '',
    '## 9. Completion Criteria',
    list(doc.completion_criteria),
    '',
    '## Working rules (Karpathy)',
    '- State your assumptions explicitly before acting; if something is unclear, say so instead of guessing.',
    '- Choose the simplest solution that meets the objective; no speculative features or abstractions.',
    '- Make surgical changes: touch only the files in scope and only the lines the task needs.',
    '- Verify with the commands listed in section 7 and report their actual output.',
    '',
  ];
  if (rework) {
    lines.push('## Rework Instructions');
    if (rework.reason) lines.push(`- Reason: ${rework.reason}`);
    if (rework.reviewRel) lines.push(`- Review report to address: read \`${rework.reviewRel}\` and fix every blocking finding.`);
    lines.push('');
  }
  lines.push(
    '## Reply',
    `Put the full report in ${reportRel}; reply with a summary of at most 20 lines.`,
    'If your host does not let you write that file (some hosts tell a subagent to return findings as text), reply with the full report instead; the orchestrator saves your reply verbatim at that path.',
    '',
  );
  return lines.join('\n');
}

function run(ctx) {
  const opts = parse(ctx.rest || []);
  const root = paths.projectRoot();
  const { state: current } = state.load(root);

  const file = path.resolve(opts.contract);
  if (!fs.existsSync(file)) throw state.usageError(`maestro delegate: --contract ${opts.contract}: no such file`);
  const doc = contract.validate(contract.readContract(file), opts.tier);
  const registry = phases.load(root);
  const task = phases.getTask(registry, doc.task_id);
  if (task.contract && task.contract.sha256 !== sha256(fs.readFileSync(file))) {
    throw gateError('CONTRACT_INVALID', `${opts.contract} differs from the contract registered for task ${task.id} (${task.contract.path})`);
  }
  const phase = phases.getPhase(registry, task.phase);
  tiers.assertPlanGate(current, opts.tier, doc, { phaseId: task.phase, phaseStatus: phase.status });

  const cliMode = Boolean(ctx.flags && ctx.flags.delegate) || session.delegationEnabled(root, session.hostSessionId());
  // With -d coding belongs to a CLI implementer: a native contract may write
  // test files only (light tests under the main agent's direction).
  const code = cliMode && opts.tier !== 'heavy' ? (doc.scope || []).filter((p) => !isTestPath(p)) : [];
  if (code.length) {
    throw gateError(
      'CLI_REQUIRED',
      `CLI delegation is on (-d): a ${opts.tier} task may write test files only, and ${code.join(', ')} is code. Send the coding through a CLI implementer: maestro -d delegate --contract ${opts.contract} --tier heavy`,
    );
  }
  const route = tiers.route(opts.tier, cliMode);
  const plan = route.executor === 'cli' ? dispatch.prepare(root, opts) : null;

  const dir = evidence.taskDir(root, task.phase, task.id);
  const briefFile = path.join(dir, 'brief.md');
  const reportRel = evidence.rel(root, evidence.reportPath(root, task.phase, task.id));
  const reviewFile = path.join(dir, 'review.md');
  const rework =
    task.status === 'rework'
      ? {
          reason: task.rework_reason || null,
          reviewRel: fs.existsSync(reviewFile) ? evidence.rel(root, reviewFile) : null,
        }
      : null;
  evidence.storeContent(root, briefFile, renderBrief(doc, { tier: opts.tier, mode: opts.mode, reportRel, rework }));
  evidence.store(root, file, path.join(dir, 'contract.json'));
  if (task.status !== 'delegated') {
    const store = phases.load(root);
    // A reviewed task delegated again (R7): its old review predates the new work.
    if (task.status === 'reviewed') store.tasks[task.id].review = {};
    phases.setTaskStatus(root, store, task.id, 'delegated', `tier ${opts.tier} via ${route.executor}`);
  }

  if (plan) return dispatch.dispatch(root, task, { brief: briefFile, plan, timeout: opts.timeout });

  const lines = [
    `maestro: task ${task.id} (phase ${task.phase}) delegated — tier ${opts.tier}, native subagent, mode ${opts.mode}`,
    `subagent: ${route.subagent}`,
    `brief: ${evidence.rel(root, briefFile)}`,
    `contract: ${evidence.rel(root, path.join(dir, 'contract.json'))}`,
    `launch: start the ${opts.tier} subagent with the brief above as its instructions`,
    `the subagent must write its full report to ${reportRel} and reply with a summary of at most 20 lines`,
    `then: maestro task returned ${task.id} --report ${reportRel} (task accept refuses NOT_DELEGATED without it)`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

module.exports = { name: 'delegate', run, renderBrief };
