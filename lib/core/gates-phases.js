'use strict';

// P4 — phase evidence gate of the §6.3 lifecycle, picked up by
// state.loadGates():
//   executing -> final_audit   under max/high/medium, every registered phase
//                              (phases.json) is accepted; under low, phases
//                              may be accepted or under_review (with >=1 task,
//                              every task accepted, and intact phase evidence
//                              whose verify_log ends "exit 0"), and
//                              `maestro audit verify` is clean (Track S2 N11,
//                              AUDIT_NOT_CLEAN via audit.assertClean)

const fs = require('node:fs');
const path = require('node:path');

const audit = require('./audit.js');
const effort = require('./effort.js');
const evidence = require('./evidence.js');
const guardPause = require('./guard-pause.js');
const phases = require('./phases.js');
const { registerGate } = require('./state.js');

registerGate('executing', 'final_audit', ({ root, state: current }) => {
  guardPause.assertNotPaused(root, 'executing -> final_audit');
  const store = phases.load(root);
  const entries = Object.entries(store.phases);
  if (entries.length === 0) return 'PHASES_NOT_ACCEPTED: no phase is registered';
  const level = effort.effective(root);
  if (level !== 'low') {
    const open = entries.filter(([, p]) => p.status !== 'accepted').map(([id, p]) => `${id} (${p.status})`);
    if (open.length) return `PHASES_NOT_ACCEPTED: phase(s) not accepted: ${open.join(', ')}`;
  } else {
    const open = entries
      .filter(([, p]) => p.status !== 'accepted' && p.status !== 'under_review')
      .map(([id, p]) => `${id} (${p.status})`);
    if (open.length) return `PHASES_NOT_ACCEPTED: phase(s) not accepted: ${open.join(', ')}`;
    for (const [id, phase] of entries) {
      if (phase.status !== 'under_review') continue;
      const tasks = Object.entries(store.tasks || {}).filter(([, t]) => t.phase === id);
      if (tasks.length === 0) return `PHASES_NOT_ACCEPTED: phase ${id} has no task`;
      const openTasks = tasks.filter(([, t]) => t.status !== 'accepted').map(([tid, t]) => `${tid} (${t.status})`);
      if (openTasks.length) return `PHASES_NOT_ACCEPTED: phase ${id} has task(s) not accepted: ${openTasks.join(', ')}`;
      const ev = phase.evidence || {};
      const logOk = evidence.intact(root, ev.verify_log)
        && evidence.verifyLogPassed(fs.readFileSync(path.join(root, ev.verify_log.path), 'utf8'));
      if (!logOk || !evidence.intact(root, ev.report)) {
        return `EVIDENCE_MISSING: phase ${id} has no intact evidence record (CLI-run verify log ending "exit 0" plus PHASE-REPORT)`;
      }
    }
  }
  audit.assertClean(root, current, 'executing -> final_audit');
  return true;
});
