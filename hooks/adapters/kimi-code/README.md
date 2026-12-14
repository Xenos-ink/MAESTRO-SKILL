# Kimi Code adapter

Install: `maestro hooks install --host kimi-code`. Remove: `maestro hooks remove --host kimi-code`.

> **NOT LOADED on Kimi Code 2.5.3 (live-verified 2026-11-18, finding F-4).** Kimi Code 2.5.3
> loads hooks only from the user config `~/.kimi-code/config.toml`. `kimi doctor` lists no
> project file, and a live kimi session in a project with `.kimi-code/local.toml` installed by
> `maestro hooks install --host kimi-code` ran no hook: product writes and shell writes went
> through, and no session-start context was injected. The installer still writes the project
> file and prints a one-line WARNING saying this. Installing the hooks at user scope is an
> owner decision; MAESTRO does not write the user config. Until the owner decides, a Kimi
> session has the behavioral layer and `maestro audit verify` only (see "Hosts without hooks"
> in `references/hooks.md`).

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
- Kimi Code 2.10.0 exports `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` into every
  Bash tool child (see "Verified vs assumed" below), so the CLI refuses the owner-only
  commands (`maestro -d`, `maestro delegation native`) in a Kimi session even though no
  hook runs.

## Verified vs assumed

- VERIFIED (reference adapter): the `[[hooks]]` block shape and text-level merge (install.js:177-195, 589-704); exactly four fields per block (README:5-8); the event list (README:10-19, minus user_prompt_submit); PreCompact return ignored; Git Bash on Windows.
- VERIFIED LIVE (2026-11-18, Kimi Code 2.5.3): the project file `.kimi-code/local.toml` is not loaded; hooks come only from `~/.kimi-code/config.toml`. This contradicts the earlier assumption that the reference adapter's project-level `local.toml` is read.
- VERIFIED (static, 2026-12-13, Kimi Code 2.10.0): the spawn code of the installed binary puts `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` into every Bash tool child, so the CLI sees a Kimi session and refuses the owner-only commands; `KIMI_SESSION_ID` is kept for older builds. A live env check is still pending.
- NOT VERIFIED: the newer-archive restore at the next SessionStart (no hook ran in the live session, so it could not be checked).
- ASSUMPTION: `timeout` is in seconds (60).
