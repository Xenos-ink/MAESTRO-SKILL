'use strict';

// P3 — plan gates of the §6.3 lifecycle, picked up by state.loadGates().
//   planning       -> questions_open  PLAN.md exists, QUESTIONS.md passes questions check
//   discussing     -> plan_approved   0 open questions, performed by `maestro plan approve`
//   plan_approved  -> plan_frozen     performed by `maestro plan freeze`
//   plan_frozen    -> executing       a .maestro/project/phases/PHASE-NN.md whose
//                                     "## Acceptance tests" lists a test (NO_PHASES);
//                                     whether those files exist is checked by P4 `phase start`
// "Performed by" is an in-process authorization: the plan command opens it
// around its own state.transition call, so a raw `maestro state transition`
// (a separate process) never carries it.
// Track S D4 — verifyFreeze(): once frozen, PLAN.md and the set and bytes of
// every PHASE-NN.md must still match state.json.frozen, else
// PLAN_CHANGED_AFTER_FREEZE (exit 3). Run by every transition into executing
// and by `phase start|evidence|close`.

const fs = require('node:fs');
const path = require('node:path');

const { sha256 } = require('./fsx.js');
const goal = require('./goal.js');
const { gateError } = require('./history.js');
const paths = require('./paths.js');
const questions = require('./questions.js');
const { registerGate } = require('./state.js');

const PHASE_FILE = /^PHASE-\d+\.md$/;

let authorized = null;

// Runs fn with the given plan action ('approve' | 'freeze' | 'revise') authorized.
function performing(action, fn) {
  authorized = action;
  try {
    return fn();
  } finally {
    authorized = null;
  }
}

const planPath = (root) => path.join(paths.projectDir(root), 'PLAN.md');
const phasesDir = (root) => path.join(paths.projectDir(root), 'phases');

// Sorted PHASE-NN.md file names (absent dir → []).
function phaseFiles(root) {
  const dir = phasesDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => PHASE_FILE.test(name)).sort();
}

// True when the file has a "## Acceptance tests" section with a list item.
function declaresAcceptanceTests(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const at = lines.findIndex((line) => /^##\s+Acceptance tests\s*$/i.test(line));
  if (at === -1) return false;
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    if (/^\s*[-*]\s+\S/.test(line)) return true;
  }
  return false;
}

// true, or the reason PLAN.md / GOAL.md / QUESTIONS.md are not ready for
// review. With questionsOptional a missing QUESTIONS.md counts as zero
// questions. D-001: the plan is submitted only over a goal that passes
// `maestro goal check` (GOAL_INVALID / GOAL_UNTRACED).
function planReady(root, { questionsOptional = false } = {}) {
  const plan = planPath(root);
  if (!fs.existsSync(plan) || fs.readFileSync(plan, 'utf8').trim() === '') {
    return 'PLAN_MISSING: .maestro/project/PLAN.md is missing or empty';
  }
  const goalFile = paths.goalPath(root);
  if (!fs.existsSync(goalFile)) return 'GOAL_INVALID: .maestro/project/GOAL.md is missing or empty';
  try {
    goal.check(root, goalFile);
  } catch (err) {
    if (err.code !== 'GATE') throw err;
    return `${err.gate}: ${err.message}`;
  }
  if (questionsOptional && !fs.existsSync(questions.questionsPath(root))) return true;
  try {
    questions.check(root);
  } catch (err) {
    if (err.code !== 'GATE') throw err;
    return `${err.gate}: ${err.message}`;
  }
  return true;
}

registerGate('planning', 'questions_open', ({ root }) => planReady(root));

registerGate('discussing', 'plan_approved', ({ root }) => {
  if (authorized !== 'approve') {
    return 'plan approval is performed only by `maestro plan approve --by owner --note "<owner words>"`';
  }
  const open = questions.openIds(root);
  return open.length === 0 || `QUESTIONS_OPEN: ${open.length} open question(s): ${open.join(', ')}`;
});

registerGate('plan_approved', 'plan_frozen', () => {
  return authorized === 'freeze' || 'the plan is frozen only by `maestro plan freeze`';
});

// Throws PLAN_CHANGED_AFTER_FREEZE when the plan is frozen (stateObj.frozen)
// and PLAN.md or any PHASE-NN.md differs from its freeze hash, or a phase
// file was added or removed since. No-op before the freeze.
function verifyFreeze(root, stateObj) {
  const frozen = stateObj.frozen;
  if (!frozen) return;
  const planFile = planPath(root);
  const changed = [];
  if (!fs.existsSync(planFile) || sha256(fs.readFileSync(planFile)) !== frozen.plan_sha256) changed.push('PLAN.md');
  const recorded = frozen.phases_sha256 || {};
  const names = new Set([...Object.keys(recorded), ...phaseFiles(root)]);
  for (const name of [...names].sort()) {
    const file = path.join(phasesDir(root), name);
    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== recorded[name]) changed.push(`phases/${name}`);
  }
  if (changed.length) {
    throw gateError(
      'PLAN_CHANGED_AFTER_FREEZE',
      `${changed.join(', ')} changed since "maestro plan freeze"; restore the frozen bytes or re-plan with a new owner approval`,
    );
  }
}

for (const from of ['plan_frozen', 'executing']) {
  registerGate(from, 'planning', () => {
    return authorized === 'revise' || 'a frozen plan is reopened only by `maestro plan revise --by owner --note "<owner words>"`';
  });
}

registerGate('plan_frozen', 'executing', ({ root, state: current }) => {
  verifyFreeze(root, current);
  const ok = phaseFiles(root).some((name) => declaresAcceptanceTests(path.join(phasesDir(root), name)));
  return ok || 'NO_PHASES: no .maestro/project/phases/PHASE-NN.md declares acceptance tests';
});

registerGate('final_audit', 'executing', ({ root, state: current }) => {
  verifyFreeze(root, current);
  return true;
});

module.exports = { performing, planPath, phasesDir, phaseFiles, planReady, verifyFreeze };
