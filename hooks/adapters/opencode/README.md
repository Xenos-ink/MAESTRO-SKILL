# OpenCode adapter (EXPERIMENTAL)

Install: `maestro hooks install --host opencode`. Remove: `maestro hooks remove --host opencode`
(this deletes the generated plugin).

## Config written

OpenCode has no hooks config. The installer generates the plugin `.opencode/plugins/maestro.js`
(an ES module). It is labelled experimental in its header. For each tool call it shells out to
`node <this checkout>/hooks/core/maestro-hook.js --host opencode --event <normalized>`, passing
`{hook_event_name, session_id, cwd, tool_name, tool_input}` on stdin.

## Events wired

| Plugin hook | Normalized | Behaviour |
|---|---|---|
| `tool.execute.before` | pre_tool_use | product-code guard; exit 2 from the core throws, which blocks the tool |
| `tool.execute.after` | post_tool_use | audit line |

## Events the host lacks / limits

- No session start, stop, session end or compaction hook. MAESTRO writes no checkpoint or archive automatically.
- **No compaction hook, so restore is manual:** run `maestro restore` yourself after a compaction.
- The guard and the audit are the only automatic layers. The doctrine (SKILL.md) and the CLI carry the rest.

## Verified vs assumed

- VERIFIED (reference adapter, labelled experimental): the plugin file location and the `tool.execute.before/after` hooks (README:1-40; mission §6.7 row, open question 4 answer B).
- ASSUMPTION: the payload mapping (`input.tool`, `input.sessionID`, `output.args`) and that a thrown error in `tool.execute.before` blocks the tool.
- ASSUMPTION: OpenCode runs plugins under Bun, so the plugin calls `node` by name (not `process.execPath`) and needs `node` on PATH.
- Test level: contract-tested only.
