'use strict';

// P9 — pre_tool_use: the product-code guard (§6.9). Every deny and every
// owner escape is logged to .maestro/audit/guard.log. A malformed payload
// throws; maestro-hook.js turns that into a fail-closed deny for write and
// shell tools.

const guard = require('../guard.js');

function run(ctx) {
  if (!ctx.payload) throw new Error('payload is not a JSON object');
  const root = ctx.root();
  const verdict = guard.evaluate(ctx.payload, root, ctx.env);
  if (verdict.decision === 'deny' || verdict.escape) {
    guard.logGuard(root, {
      host: ctx.host,
      event: ctx.event,
      decision: verdict.decision,
      code: verdict.escape || verdict.code,
      overridden: verdict.escape ? verdict.code : undefined,
      tool: ctx.payload.tool_name,
      targets: verdict.targets,
      agent_id: ctx.payload.agent_id,
      session_id: ctx.payload.session_id,
    });
  }
  return verdict;
}

module.exports = { run };
