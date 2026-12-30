'use strict';

// P9 — post_tool_use / post_tool_use_failure: one attribution line in
// .maestro/audit/changes.jsonl per write or shell tool call (§6.7, §6.9
// layer 3): {ts, tool, paths, actor, ok}; actor is guard.resolveActor's
// main | subagent:<agent_id> | cli:<engine>:<run_id> (a CLI implementer whose
// MAESTRO_EXECUTOR_TOKEN matches an active run). Other tools leave no line.
// Never blocks; errors fail open.
//
// The ended call is also recorded for the project monitor (native tool
// activity, .maestro/session/monitor-events.jsonl). The audit line above keeps
// its own fields and its own paths; the monitor event carries only the paths
// that stay inside the project. A subagent launch and a read change no file,
// so they get no audit line: the monitor only sees that the call ended.

const fs = require('node:fs');

const audit = require('../../../lib/core/audit.js');
const guardPause = require('../../../lib/core/guard-pause.js');
const paths = require('../../../lib/core/paths.js');
const guard = require('../guard.js');
const monitor = require('./monitor_activity.js');

// The actor of a subagent launch: the guard's own resolution, so the launch
// ends under the same actor it started with. Best effort: an actor that
// cannot be resolved records nothing.
function launchActor(ctx, root, payload) {
  try {
    return guard.resolveActor(payload, root, ctx.env || {}).label;
  } catch {
    return null;
  }
}

function run(ctx) {
  const { payload } = ctx;
  if (!payload) return { decision: 'allow' };
  const cls = guard.toolClass(payload.tool_name);
  const root = ctx.root();
  if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' }; // never create a .maestro/ outside a project
  if (cls !== 'write' && cls !== 'shell') {
    // A subagent launch and a read change no file themselves: the audit keeps
    // no line for them. The monitor still sees the call end, so a delivered
    // launch never stays "running" and a native read shows up as recent work.
    const actor = cls === 'subagent' ? launchActor(ctx, root, payload) : monitor.readActor(ctx);
    monitor.run(ctx, {
      actor,
      stage: 'finish',
      ok: ctx.event !== 'post_tool_use_failure' && !payload.error,
    });
    return { decision: 'allow' };
  }
  let changed = [];
  let targets = [];
  try {
    targets = guard.targetPaths(payload, root);
    changed = targets.map((abs) => audit.projectRelative(root, abs));
  } catch {
    changed = []; // malformed tool_input: still record that the tool ran
  }
  const resolvedActor = guard.resolveActor(payload, root, ctx.env).label;
  const actor = resolvedActor === 'main' && guardPause.isPaused(root) ? 'owner-bypass' : resolvedActor;
  const ok = ctx.event !== 'post_tool_use_failure' && !payload.error;
  audit.appendChange(root, {
    tool: payload.tool_name,
    paths: changed,
    actor,
    ok,
  });
  // The native activity of the ended call. A CLI implementer is the run
  // record's truth and is never recorded here.
  monitor.run(ctx, { actor, stage: 'finish', paths: targets, ok });
  return { decision: 'allow' };
}

module.exports = { run };
