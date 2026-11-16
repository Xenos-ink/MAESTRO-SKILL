# Codex adapter

Install: `maestro hooks install --host codex`. Remove: `maestro hooks remove --host codex`.

## Config written

`.codex/hooks.json`: a flat event map at the JSON root (no wrapper key). Each entry is
`{type: "command", command, timeout}` running
`node <this checkout>/hooks/core/maestro-hook.js --host codex --event <normalized>`.

## Manual steps (printed by the installer)

1. Turn on the hooks feature flag `features.hooks = true` (key `hooks` in the `[features]` table of your Codex `config.toml`).
2. In a Codex session in this project, run `/hooks` and trust the project hooks.

Until both are done, Codex ignores the file.

## Events wired

SessionStart (session_start), PreToolUse (pre_tool_use, guard), PostToolUse (post_tool_use, audit),
PreCompact (pre_compact, archive), Stop (stop, checkpoint), SessionEnd (session_end).

## Events the host lacks / limits

- No `PostToolUseFailure`: failed tool calls are not audited by a hook.
- No PreToolUse matcher is written. The guard classifies the tool itself and allows tools that are neither write nor shell tools.
- Post-compact restore: it is not known whether SessionStart carries a `compact` source. Restore relies on the newer-archive check at the next SessionStart, as with Kimi.

## Verified vs assumed

- VERIFIED (reference adapter): the root-level event map (install.js:223-247), the event set without PostToolUseFailure (README:27), and the two manual steps (README:8-15; install.js:948-954).
- ASSUMPTION: the SessionStart `source` value after compaction (mission §6.7: "SessionStart source A").
- ASSUMPTION: `timeout` is in seconds (60), matching the reference seed shape.
- Test level: contract-tested only (no live Codex run in P10).
