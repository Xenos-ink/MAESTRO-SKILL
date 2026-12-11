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
| SessionStart | session_start | `source=compact` restores the 9-item archive; otherwise status + next action |
| UserPromptSubmit | user_prompt_submit | one line of context naming the delegation mode (cli with -d, else native) and its routing; a `/maestro -d` (or `/maestro -h -d`) prompt records the owner's chat grant for that conversation (`session_id`) and appends its chained `DELEGATION_GRANTED` event |
| PreToolUse (matcher `Write\|Edit\|MultiEdit\|NotebookEdit\|Bash\|PowerShell\|Task\|Agent\|mcp__.*`) | pre_tool_use | product-code guard and delegation routing (a subagent launch needs a maestro brief); a deny is a `{"decision":"block"}` reply |
| PostToolUse | post_tool_use | audit line |
| PostToolUseFailure | post_tool_use_failure | audit line (`ok: false`) |
| Stop | stop | rolling checkpoint + evidence reminder |
| PreCompact | pre_compact | the verified 9-item archive |
| SessionEnd | session_end | close the session record, final checkpoint |

## Events the host lacks / limits

- `UserPromptSubmit` adds the delegation-mode reminder on every prompt in a MAESTRO project and nothing elsewhere. In a MAESTRO project, a prompt whose leading `/maestro` flags include `-d`/`--delegate` also records the per-conversation chat grant; the host always sends the `session_id` that binds it.
- A native `PostCompact` event is **not** wired. Post-compact restore runs on SessionStart `compact`.

## Verified vs assumed

- VERIFIED (reference adapter): the `.claude/settings.json` grouped-entry shape (README:42-51), timeout in seconds (README:75), the matcher vocabulary (README:46), SessionStart `compact` restore.
- VERIFIED (mission §6.7 row): the seven events wired above.
- ASSUMPTION: a native `PostCompact` event. Not checked in P10: the worker may not run the `claude` CLI (no nested agent CLIs), and the local docs were not readable from its sandbox. It stays unwired until P12 confirms it live.
- ASSUMPTION: a 60-second timeout is enough for the pre_compact archive.
