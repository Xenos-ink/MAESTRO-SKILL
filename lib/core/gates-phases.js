'use strict';

// P4 — phase evidence gate of the §6.3 lifecycle, picked up by
// state.loadGates():
//   executing -> final_audit   every registered phase (phases.json) is accepted

const phases = require('./phases.js');
const { registerGate } = require('./state.js');

registerGate('executing', 'final_audit', ({ root }) => {
  const entries = Object.entries(phases.load(root).phases);
  if (entries.length === 0) return 'PHASES_NOT_ACCEPTED: no phase is registered';
  const open = entries.filter(([, p]) => p.status !== 'accepted').map(([id, p]) => `${id} (${p.status})`);
  return open.length === 0 || `PHASES_NOT_ACCEPTED: phase(s) not accepted: ${open.join(', ')}`;
});
