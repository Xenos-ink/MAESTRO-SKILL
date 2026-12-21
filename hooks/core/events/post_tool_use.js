'use strict';

// P9 — post_tool_use / post_tool_use_failure: one attribution line in
// .maestro/audit/changes.jsonl per write or shell tool call (§6.7, §6.9
// layer 3): {ts, tool, paths, actor, ok}; actor is guard.resolveActor's
// main | subagent:<agent_id> | cli:<engine>:<run_id> (a CLI implementer whose
// MAESTRO_EXECUTOR_TOKEN matches an active run). Other tools leave no line.
// Never blocks; errors fail open.

const fs = require('node:fs');

const audit = require('../../../lib/core/audit.js');
const paths = require('../../../lib/core/paths.js');
const guard = require('../guard.js');

function run(ctx) {
  const { payload } = ctx;
  const cls = payload ? guard.toolClass(payload.tool_name) : null;
  if (cls !== 'write' && cls !== 'shell') return { decision: 'allow' }; // subagent launches change no file themselves
  const root = ctx.root();
  if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' }; // never create a .maestro/ outside a project
  let changed = [];
  try {
    changed = guard.targetPaths(payload, root).map((abs) => audit.projectRelative(root, abs));
  } catch {
    changed = []; // malformed tool_input: still record that the tool ran
  }
  audit.appendChange(root, {
    tool: payload.tool_name,
    paths: changed,
    actor: guard.resolveActor(payload, root, ctx.env).label,
    ok: ctx.event !== 'post_tool_use_failure' && !payload.error,
  });
  return { decision: 'allow' };
}

module.exports = { run };
