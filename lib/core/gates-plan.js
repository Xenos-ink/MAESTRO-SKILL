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

const fs = require('node:fs');
const path = require('node:path');

const paths = require('./paths.js');
const questions = require('./questions.js');
const { registerGate } = require('./state.js');

const PHASE_FILE = /^PHASE-\d+\.md$/;

let authorized = null;

// Runs fn with the given plan action ('approve' | 'freeze') authorized.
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

// true, or the reason PLAN.md / QUESTIONS.md are not ready for review. With
// questionsOptional a missing QUESTIONS.md counts as zero questions.
function planReady(root, { questionsOptional = false } = {}) {
  const plan = planPath(root);
  if (!fs.existsSync(plan) || fs.readFileSync(plan, 'utf8').trim() === '') {
    return 'PLAN_MISSING: .maestro/project/PLAN.md is missing or empty';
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

registerGate('plan_frozen', 'executing', ({ root }) => {
  const ok = phaseFiles(root).some((name) => declaresAcceptanceTests(path.join(phasesDir(root), name)));
  return ok || 'NO_PHASES: no .maestro/project/phases/PHASE-NN.md declares acceptance tests';
});

module.exports = { performing, planPath, phasesDir, phaseFiles, planReady };
