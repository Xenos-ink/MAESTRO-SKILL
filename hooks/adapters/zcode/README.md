# ZCode adapter

Install: `maestro hooks install --host zcode`. Remove: `maestro hooks remove --host zcode`.

## Config written

`.zcode/config.json`. The installer sets `hooks.enabled = true` and adds entries to the
`hooks.events` map. Each entry is a process entry with an argument vector (no shell):

```json
{ "type": "process", "command": "node",
  "args": ["<this checkout>/hooks/core/maestro-hook.js", "--host", "zcode", "--event", "pre_tool_use"],
  "timeoutMs": 60000, "matcher": "^(Write|Edit|ApplyPatch|Bash)$" }
```

`remove` takes out only our entries. It leaves `hooks.enabled` as it is; `restore` puts back the original value.

## Events wired

SessionStart (session_start), PreToolUse (pre_tool_use, guard), PostToolUse and
PostToolUseFailure (audit), Stop (stop, checkpoint).

## Events the host lacks / limits

- **No PreCompact.** The archive is the rolling Stop checkpoint, not a pre-compact archive. Work done after the last Stop before a compaction is not in the archive.
- **No SessionEnd.** The session record is closed by the last Stop checkpoint.
- Post-compact restore: SessionStart `compact` injects `additionalContext` only.

## Verified vs assumed

- VERIFIED (reference adapter): `hooks.enabled=true`, the `hooks.events` map, and `type:"process"` entries with `command` + `args` (install.js:176-180, 262-264; README:5-7, 18-19); no PreCompact and no SessionEnd (README:22-24; mission §6.7 row); SessionStart `compact`.
- ASSUMPTION: the PreToolUse matcher text. Written as the mission's `^(Write|Edit|ApplyPatch|Bash)$`; the reference uses `^(Task|Agent|Write|Edit|ApplyPatch|Read|Bash)$` (test assumption A5). The matcher sits on the process entry.
- ASSUMPTION: `timeoutMs` 60000 is enough for the Stop checkpoint.
