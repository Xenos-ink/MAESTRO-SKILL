'use strict';

// P9 — post_tool_use / post_tool_use_failure: one attribution line in
// .maestro/audit/changes.jsonl per write or shell tool call (§6.7, §6.9
// layer 3): {ts, tool, paths, actor: main | subagent:<agent_id>, ok}.
// Other tools leave no line. Never blocks; errors fail open.

const audit = require('../../../lib/core/audit.js');
const guard = require('../guard.js');

function run(ctx) {
  const { payload } = ctx;
  if (!payload || guard.toolClass(payload.tool_name) === null) return { decision: 'allow' };
  const root = ctx.root();
  let changed = [];
  try {
    changed = guard.targetPaths(payload, root).map((abs) => audit.projectRelative(root, abs));
  } catch {
    changed = []; // malformed tool_input: still record that the tool ran
  }
  const agentId = typeof payload.agent_id === 'string' && payload.agent_id !== '' ? payload.agent_id : null;
  audit.appendChange(root, {
    tool: payload.tool_name,
    paths: changed,
    actor: agentId ? `subagent:${agentId}` : 'main',
    ok: ctx.event !== 'post_tool_use_failure',
  });
  return { decision: 'allow' };
}

module.exports = { run };
