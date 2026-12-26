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
// D-003: an allowed shell call that runs a maestro command (delegate, session,
// status, or bare maestro) with a non-empty payload session_id mints one
// short-lived, command-bound attestation (lib/core/attest.js) the CLI claims to
// prove the calling session; a call without a session id mints nothing.

const { sha256 } = require('../../../lib/core/fsx.js');
const attest = require('../../../lib/core/attest.js');
const guard = require('../guard.js');
const monitor = require('./monitor_activity.js');

function shellCommandOf(input) {
  if (!input || typeof input !== 'object') return null;
  for (const value of [input.command, input.cmd, input.CommandLine]) {
    if (typeof value === 'string' && value !== '') return value;
    if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string')) return value;
  }
  return null;
}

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
  // D-003: an allowed shell call that runs a maestro command with a non-empty
  // payload session_id mints one short-lived, command-bound attestation the
  // CLI claims to prove the calling session. A call without a session id, or
  // one the guard denied, mints nothing.
  if (verdict.decision === 'allow' && guard.toolClass(ctx.payload.tool_name, ctx.payload.tool_input) === 'shell') {
    const sessionId = ctx.payload.session_id;
    if (typeof sessionId === 'string' && sessionId !== '') {
      const cwd = typeof ctx.payload.cwd === 'string' && ctx.payload.cwd !== '' ? ctx.payload.cwd : root;
      try {
        attest.mintForCommand(root, { sessionId, command: shellCommandOf(ctx.payload.tool_input), cwd });
      } catch {
        // an attestation that cannot be written changes no verdict
      }
    }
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
