'use strict';

// P9 — pre_tool_use: the product-code guard (§6.9). Every deny and every
// owner escape is logged to .maestro/audit/guard.log, and so is an
// MAESTRO_EXECUTOR_TOKEN that matches no active run (EXECUTOR_TOKEN_UNKNOWN;
// only its sha256 is logged). A malformed payload throws; maestro-hook.js
// turns that into a fail-closed deny for write and shell tools.
//
// The delivered call is also recorded for the project monitor (native tool
// activity, .maestro/session/monitor-events.jsonl): a start for an allowed
// call, a failed finish for a denied one — a denied call never runs, so it is
// never shown as running. A read of a native subagent is recorded too, with
// its safe metadata only. The recording never changes the verdict.

const { sha256 } = require('../../../lib/core/fsx.js');
const guard = require('../guard.js');
const monitor = require('./monitor_activity.js');

function run(ctx) {
  if (!ctx.payload) throw new Error('payload is not a JSON object');
  const root = ctx.root();
  const verdict = guard.evaluate(ctx.payload, root, ctx.env, { host: ctx.host });
  const base = {
    host: ctx.host,
    event: ctx.event,
    tool: ctx.payload.tool_name,
    actor: verdict.actor ? verdict.actor.label : undefined,
    agent_id: ctx.payload.agent_id,
    session_id: ctx.payload.session_id,
  };
  if (verdict.actor && verdict.actor.tokenUnknown) {
    guard.logGuard(root, {
      ...base,
      decision: 'ignored',
      code: 'EXECUTOR_TOKEN_UNKNOWN',
      token_sha256: sha256(String(ctx.env.MAESTRO_EXECUTOR_TOKEN)),
    });
  }
  if (verdict.decision === 'deny' || verdict.escape) {
    guard.logGuard(root, {
      ...base,
      decision: verdict.decision,
      code: verdict.escape || verdict.code,
      overridden: verdict.escape ? verdict.code : undefined,
      targets: verdict.targets,
    });
  }
  // The native activity of the delivered call. The guard's own actor label is
  // the identity: a call the guard does not classify (a read) is recorded only
  // for a native subagent that delivered its agent id. A main read is skipped.
  const actor = verdict.actor ? verdict.actor.label : monitor.readActor(ctx);
  monitor.run(ctx, {
    actor,
    stage: verdict.decision === 'deny' ? 'finish' : 'start',
    ok: verdict.decision !== 'deny',
  });
  return verdict;
}

module.exports = { run };
