'use strict';

// P3 — plan submit / approve / freeze (master mission §6.3). state.json's
// `plan` field moves draft -> approved -> frozen; freeze also records the
// sha256 of PLAN.md and of every .maestro/project/phases/PHASE-NN.md there.

const fs = require('node:fs');
const path = require('node:path');

const { sha256, writeJson } = require('./fsx.js');
const gates = require('./gates-plan.js');
const { gateError } = require('./history.js');
const paths = require('./paths.js');
const questions = require('./questions.js');
const setup = require('./setup.js');
const state = require('./state.js');

// Refuses (exit 3) unless PLAN.md exists and QUESTIONS.md, when present,
// passes the check (no QUESTIONS.md yet = zero questions). Validation only:
// the planning -> questions_open transition stays explicit and its gate
// requires QUESTIONS.md.
function submit(root) {
  state.load(root);
  const verdict = gates.planReady(root, { questionsOptional: true });
  if (verdict !== true) {
    const [code, ...rest] = verdict.split(': ');
    throw gateError(code, rest.join(': '));
  }
  // D-002: architecture compliance blocks only under the opt-in strict policy.
  if (setup.getPolicy(root) === 'strict') setup.verifySetup(root);
  return { open: questions.openIds(root) };
}

// discussing -> plan_approved, plan field approved. A question marked resolved
// without a decision refuses QUESTION_UNDECIDED (H3).
function approve(root, note) {
  const { state: current } = state.load(root);
  questions.assertDecided(root);
  const open = questions.openIds(root);
  if (current.state === 'discussing' && open.length > 0) {
    throw gateError('QUESTIONS_OPEN', `${open.length} open question(s) must be answered first: ${open.join(', ')}`);
  }
  // A1-09: the plan field rides in the transition's one state.json write.
  return gates.performing('approve', () =>
    state.transition(root, 'plan_approved', `plan approved by owner: ${note}`, 'owner', { plan: 'approved' }),
  );
}

// plan_approved -> plan_frozen, plan field frozen, hashes recorded.
function freeze(root) {
  const { state: current } = state.load(root);
  if (current.state !== 'plan_approved' || current.plan !== 'approved') {
    throw gateError(
      'PLAN_NOT_APPROVED',
      `the plan must be approved first (state ${current.state}, plan ${current.plan}); run "maestro plan approve --by owner --note ..."`,
    );
  }
  const planFile = gates.planPath(root);
  if (!fs.existsSync(planFile)) throw gateError('PLAN_MISSING', '.maestro/project/PLAN.md is missing');
  const frozen = { plan_sha256: sha256(fs.readFileSync(planFile)), phases_sha256: {} };
  for (const name of gates.phaseFiles(root)) {
    frozen.phases_sha256[name] = sha256(fs.readFileSync(path.join(gates.phasesDir(root), name)));
  }
  return gates.performing('freeze', () => state.transition(root, 'plan_frozen', 'plan frozen', undefined, { plan: 'frozen', frozen }));
}

// plan_frozen | executing -> planning (owner decision, recorded with the
// owner's words). The frozen PLAN.md, every PHASE-NN.md and the freeze
// hashes are archived under .maestro/archive/plans/rev-<n>/; the plan field
// goes back to draft without freeze hashes; every phase that is not accepted
// goes back to pending (accepted phases, tasks and evidence stay). Refuses
// while a CLI run is in flight.
function revise(root, note) {
  const { state: current } = state.load(root);
  if (!['plan_frozen', 'executing'].includes(current.state) || current.plan !== 'frozen') {
    throw gateError(
      'ILLEGAL_TRANSITION',
      `plan revise reopens a frozen plan (state plan_frozen or executing); now state ${current.state}, plan ${current.plan}`,
    );
  }
  const { readActiveRuns } = require('./audit.js');
  const runs = readActiveRuns(root);
  if (runs.length) {
    throw gateError('RUN_IN_FLIGHT', `${runs.length} CLI run(s) in flight (${runs.map((r) => r.run_id).join(', ')}); wait for them to return first`);
  }
  const n = (current.plan_revision || 0) + 1;
  const dest = path.join(paths.maestroDir(root), 'archive', 'plans', `rev-${n}`);
  fs.mkdirSync(path.join(dest, 'phases'), { recursive: true });
  const planFile = gates.planPath(root);
  if (fs.existsSync(planFile)) fs.copyFileSync(planFile, path.join(dest, 'PLAN.md'));
  for (const name of gates.phaseFiles(root)) fs.copyFileSync(path.join(gates.phasesDir(root), name), path.join(dest, 'phases', name));
  writeJson(path.join(dest, 'frozen.json'), { revision: n, note, frozen: current.frozen || null, ts: new Date().toISOString() });

  require('./phases.js').reopenForRevision(root, `plan revision ${n}: ${note}`);
  gates.performing('revise', () =>
    state.transition(root, 'planning', `plan revision ${n} requested by owner: ${note}`, 'owner', {
      plan: 'draft',
      plan_revision: n,
      frozen: undefined,
    }),
  );
  return { revision: n, archive: dest };
}

module.exports = { submit, approve, freeze, revise };
