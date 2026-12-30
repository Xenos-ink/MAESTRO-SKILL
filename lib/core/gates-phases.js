'use strict';

// P4 — phase evidence gate of the §6.3 lifecycle, picked up by
// state.loadGates():
//   executing -> final_audit   every registered phase (phases.json) is accepted
//                              and `maestro audit verify` is clean (Track S2
//                              N11, AUDIT_NOT_CLEAN via audit.assertClean)

const audit = require('./audit.js');
const guardPause = require('./guard-pause.js');
const phases = require('./phases.js');
const { registerGate } = require('./state.js');

registerGate('executing', 'final_audit', ({ root, state: current }) => {
  guardPause.assertNotPaused(root, 'executing -> final_audit');
  const entries = Object.entries(phases.load(root).phases);
  if (entries.length === 0) return 'PHASES_NOT_ACCEPTED: no phase is registered';
  const open = entries.filter(([, p]) => p.status !== 'accepted').map(([id, p]) => `${id} (${p.status})`);
  if (open.length) return `PHASES_NOT_ACCEPTED: phase(s) not accepted: ${open.join(', ')}`;
  audit.assertClean(root, current, 'executing -> final_audit');
  return true;
});
