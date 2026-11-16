'use strict';

// P7 — delegation tiers (master mission §6.6): three separate layers.
//
//   | tier        | executor                                                    |
//   | light       | native economical subagent (never a CLI)                    |
//   | specialized | native specialized subagent (never a CLI)                   |
//   | heavy       | native subagent by default; CLI implementer only when       |
//   |             | delegation is enabled (-d on the invocation or the session) |
//
// route() decides the executor from the tier and the delegation flag ONLY. The
// native route names a subagent class and never reads CLI config; choosing the
// CLI engine is lib/delegation/dispatch.js's job and never picks a subagent.
//
// Plan gate: a heavy delegation, and any tier whose field 4 "scope" lists
// product files to write, needs plan ∈ {approved, frozen}, mission state
// executing AND the task's phase in_progress (the rule hooks/core/guard.js
// applies to subagent writes); otherwise PLAN_NOT_APPROVED (exit 3).

const { TIERS } = require('../core/contract.js');
const { gateError } = require('../core/history.js');

const SUBAGENT_CLASS = Object.freeze({
  light: 'economical — cheapest model able to do the task',
  specialized: 'specialized',
  heavy: 'general-purpose — the strongest native model for the task',
});

const APPROVED_PLANS = ['approved', 'frozen'];

function assertTier(tier) {
  if (TIERS.includes(tier)) return;
  const err = new Error(`maestro delegate: --tier must be one of ${TIERS.join('|')} (got "${tier}")`);
  err.code = 'USAGE';
  throw err;
}

// {executor: 'native', subagent} | {executor: 'cli'}
function route(tier, delegationEnabled) {
  assertTier(tier);
  if (tier === 'heavy' && delegationEnabled) return { executor: 'cli' };
  return { executor: 'native', subagent: SUBAGENT_CLASS[tier] };
}

// Throws PLAN_NOT_APPROVED when the tier/scope writes product files but the
// mission (state.json object) is not executing with an approved|frozen plan,
// or the task's phase (phaseId, status phaseStatus) is not in_progress.
function assertPlanGate(stateObj, tier, doc, { phaseId, phaseStatus }) {
  const writes = Array.isArray(doc.scope) && doc.scope.length > 0;
  if (tier !== 'heavy' && !writes) return;
  const why = tier === 'heavy' ? 'the heavy tier' : `tier ${tier} with product files in scope`;
  if (stateObj.state !== 'executing' || !APPROVED_PLANS.includes(stateObj.plan)) {
    throw gateError(
      'PLAN_NOT_APPROVED',
      `${why} needs plan approved|frozen and state executing (now plan ${stateObj.plan}, state ${stateObj.state})`,
    );
  }
  if (phaseStatus !== 'in_progress') {
    throw gateError(
      'PLAN_NOT_APPROVED',
      `${why} needs phase ${phaseId} in_progress (now ${phaseStatus}); run "maestro phase start ${phaseId}"`,
    );
  }
}

module.exports = { SUBAGENT_CLASS, route, assertPlanGate };
