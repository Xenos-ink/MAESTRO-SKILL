# Kimi Code adapter

Install: `maestro hooks install --host kimi-code`. Remove: `maestro hooks remove --host kimi-code`.

## Config written

`.kimi-code/local.toml`: one `[[hooks]]` array-of-tables block per event. Each block holds only the
four fields Kimi allows: `event`, `matcher` (optional, not written today), `command`, `timeout`.
The installer writes this small TOML subset by hand (no parser). Merging is text-level: our blocks
(command contains `maestro-hook.js` and `--host kimi-code`) are replaced and every other line is kept.

```toml
[[hooks]]
event = "PreToolUse"
command = "node <this checkout>/hooks/core/maestro-hook.js --host kimi-code --event pre_tool_use"
timeout = 60
```

## Events wired

SessionStart, PreToolUse (guard), PostToolUse, PostToolUseFailure (audit), Stop (checkpoint),
PreCompact (archive), SessionEnd.

## Events the host lacks / limits

- PreCompact is side-effect only: Kimi ignores its return. The archive is written, but nothing can be injected at that point.
- SessionStart has no `compact` source. Restore runs on the next SessionStart when the archive is newer than the last restore.
- Hooks run through Git Bash on Windows, so the command uses forward slashes.
- No `user_prompt_submit` (MAESTRO does not use it).

## Verified vs assumed

- VERIFIED (reference adapter): the `[[hooks]]` block shape and text-level merge (install.js:177-195, 589-704); exactly four fields per block (README:5-8); the event list (README:10-19, minus user_prompt_submit); PreCompact return ignored; Git Bash on Windows.
- ASSUMPTION: the newer-archive restore at the next SessionStart works live (to be checked in P12).
- ASSUMPTION: `timeout` is in seconds (60).
