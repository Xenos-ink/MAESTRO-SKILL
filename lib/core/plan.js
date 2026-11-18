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
  const next = gates.performing('approve', () =>
    state.transition(root, 'plan_approved', `plan approved by owner: ${note}`, 'owner'),
  );
  const written = { ...next, plan: 'approved' };
  writeJson(paths.statePath(root), written);
  return written;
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
  const next = gates.performing('freeze', () => state.transition(root, 'plan_frozen', 'plan frozen'));
  const written = { ...next, plan: 'frozen', frozen };
  writeJson(paths.statePath(root), written);
  return written;
}

module.exports = { submit, approve, freeze };
