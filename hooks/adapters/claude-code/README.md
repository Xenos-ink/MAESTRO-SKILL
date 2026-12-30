# Claude Code adapter

Install: `maestro hooks install --host claude-code` (or bare `maestro -h` with Claude Code detected).
Remove: `maestro hooks remove --host claude-code` (from your own terminal; the guard denies it inside a session).

## Config written

`.claude/settings.json` (project level). Top-level `hooks` map of grouped entries
`{matcher?, hooks: [{type: "command", command, timeout}]}`; `timeout` is in seconds (60).
Every entry runs `node <this checkout>/hooks/core/maestro-hook.js --host claude-code --event <normalized>`.

## Events wired

| Native event | Normalized | Behaviour |
|---|---|---|
| SessionStart | session_start | `source=compact` restores the 9-item archive; otherwise status + next action (plus `guard: PAUSED` notice when `project/guard-pause.json` is active) and clears the session's prompt-hook debounce entry on compact/restore/startup/clear |
| UserPromptSubmit | user_prompt_submit | debounced one-line reminder naming the terminal-only delegation mode (`cli` from `project/delegation.json`, else `native`) or the `MAESTRO guard: PAUSED` notice when paused; emitted once per conversation, on mode/pause change, or after compaction/archive restore. Silent outside a project and when the mission state is `archived`. Chat `/maestro -d` prompts are ignored |
| PreToolUse (matcher `Write\|Edit\|MultiEdit\|NotebookEdit\|Bash\|PowerShell\|Task\|Agent\|mcp__.*`) | pre_tool_use | product-code guard and delegation routing (a subagent launch needs a maestro brief); a deny is a `{"decision":"block"}` reply. During a verified `maestro guard pause`, product-write and delegation guards are lifted while CLI-only, setup, and owner protections stay enforced |
| PostToolUse | post_tool_use | audit line (`owner-bypass` actor for `main` writes during a verified guard pause) |
| PostToolUseFailure | post_tool_use_failure | audit line (`ok: false`, `owner-bypass` actor for `main` writes during a verified guard pause) |
| Stop | stop | rolling checkpoint + evidence reminder |
| PreCompact | pre_compact | the verified 9-item archive |
| SessionEnd | session_end | close the session record, final checkpoint |

## Events the host lacks / limits

- `UserPromptSubmit` is silent outside a MAESTRO project and when the mission state is
  `archived`, and debounces reminders via `.maestro/session/prompt-state.json` so repeated
  prompts in the same mode stay silent. CLI delegation is terminal-only (`maestro -d` /
  `maestro delegation native` from the owner's terminal): chat `/maestro -d` grants are
  retired/removed.
- A native `PostCompact` event is **not** wired. Post-compact restore runs on SessionStart `compact`.

## Verified vs assumed

- VERIFIED (reference adapter): the `.claude/settings.json` grouped-entry shape (README:42-51), timeout in seconds (README:75), the matcher vocabulary (README:46), SessionStart `compact` restore.
- VERIFIED (mission §6.7 row): the seven events wired above.
- ASSUMPTION: a native `PostCompact` event. Not checked in P10: the worker may not run the `claude` CLI (no nested agent CLIs), and the local docs were not readable from its sandbox. It stays unwired until P12 confirms it live.
- ASSUMPTION: a 60-second timeout is enough for the pre_compact archive.
