# Antigravity adapter

Install: `maestro hooks install --host antigravity`. Remove: `maestro hooks remove --host antigravity`.

## Config written

`.agents/hooks.json` (project level). Top-level `"maestro"` named-hook object containing:
- Flat arrays `[{type: "command", command, timeout}]` for `SessionStart`, `PreInvocation`, `Stop`.
- Grouped arrays `[{matcher, hooks: [{type: "command", command, timeout}]}]` for `PreToolUse` and `PostToolUse`.

`timeout` is in seconds (60). Every entry runs `node <this checkout>/hooks/core/maestro-hook.js --host antigravity --event <normalized>`.

## Events wired

| Native event | Normalized | Behaviour |
|---|---|---|
| SessionStart | session_start | Restores newest archive if newer than last restore; otherwise status + next action. A new conversation drops the chat grant; the owner's terminal setting still applies |
| PreInvocation | user_prompt_submit | On the first model call of a prompt (`invocationNum` 0), injects `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` with the delegation-mode reminder; follow-up invocations are silent. A leading `/maestro -d` is recorded as the chat grant only on that first call and only if the payload carries the user's `prompt`; Antigravity documents no prompt field on PreInvocation, so the chat grant is normally inert there and the owner's terminal `maestro -d` is the reliable switch |
| PreToolUse (matcher `write_to_file\|replace_file_content\|multi_replace_file_content\|write_file\|edit_file\|run_command\|invoke_subagent\|mcp__.*`) | pre_tool_use | Product-code guard and subagent brief enforcement; a deny emits `{"decision":"deny","reason":"..."}` with exit 0 |
| PostToolUse (matcher `*`) | post_tool_use | Audit line for write and shell tools |
| Stop | stop | Rolling checkpoint (skipped when `continuationActive: true`) |

## Events the host lacks / limits

- No `PreCompact` or `SessionEnd`: checkpoints run on `Stop`, and post-compact restore relies on the newer-archive check at the next `SessionStart` (same as Codex and Kimi).
- Antigravity exports no documented session marker. The PreToolUse guard therefore refuses a
  lone `maestro -d` / `maestro --delegate` / `maestro delegation native` itself
  (`OWNER_ESCAPE`) unless the owner setting is already on. The same rule covers codex and
  zcode, whose session markers are not verified; on claude-code, kimi-code and opencode the
  CLI's own marker check refuses it.
- No `PostToolUseFailure`: failed tool calls are reported via `PostToolUse` with an `error` field rather than a separate event.
- Antigravity payloads use camelCase (`toolCall.{name,args}`, `conversationId`, `continuationActive`, `CommandLine`, `TargetFile`, `Path`); `hooks/core/maestro-hook.js` normalizes them for the core handlers.
