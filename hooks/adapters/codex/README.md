# Codex adapter

Install: `maestro hooks install --host codex`. Remove: `maestro hooks remove --host codex`.

## Config written

`.codex/hooks.json`: commands are grouped under `hooks.<event>[].hooks[]`. Each entry is
`{type: "command", command, timeout}` running
`node <this checkout>/hooks/core/maestro-hook.js --host codex --event <normalized>`.

## Manual steps (printed by the installer)

1. Use a trusted project and turn on the hooks feature flag `features.hooks = true` (key `hooks` in the `[features]` table of your Codex `config.toml`).
2. In a Codex session in this project, run `/hooks` and trust the project hooks.

Until both are done, Codex ignores the file.

## Events wired

SessionStart (session_start), UserPromptSubmit (user_prompt_submit), PreToolUse (pre_tool_use, guard), PostToolUse (post_tool_use, audit),
PreCompact (pre_compact, archive), Stop (stop, checkpoint), SessionEnd (session_end).

## Events the host lacks / limits

- No `PostToolUseFailure`: failed tool calls are not audited by a hook.
- No PreToolUse matcher is written. The guard classifies the tool itself and allows tools that are neither write nor shell tools.
- Post-compact restore: it is not known whether SessionStart carries a `compact` source. Restore relies on the newer-archive check at the next SessionStart, as with Kimi.

## Verified vs assumed

- On Windows, Codex CLI 0.178.0 listed all seven project hooks through `app-server` in a trusted test project. The handlers were untrusted. `maestro doctor` checks configuration only.
- Reinstalling migrates legacy flat MAESTRO entries. Foreign root events require manual review before migration.
- ASSUMPTION: the SessionStart `source` value after compaction (mission §6.7: "SessionStart source A").
- SessionEnd uses a three-second timeout. All other events use 60 seconds.
