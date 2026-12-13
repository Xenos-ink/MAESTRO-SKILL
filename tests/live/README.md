# Live verification records

Evidence records for the live runs of 2026-11-18 (master mission P12, gate
G-LIVE). Each host that was run live has one record: what was sent, what the
tools returned, and what was not exercised. Every claim in a record is
traceable to a raw source; anything the sources do not show is marked as not
verified or as commander-reported. Nothing here is invented.

## Records

| Record | Host | Result |
|---|---|---|
| [claude-code.md](claude-code.md) | Claude Code (`claude` CLI on Windows) | Live run 2026-11-18: the guard denied the main-agent product write and logged it, allowed the `.maestro/` write, and SessionStart injected context. The `-d` delegation to a real claude completed under the executor token (acceptance test passed, active-runs cleared, review-gate refusals enforced). Three defects found live were fixed in commit `d3fb12a`. Caveats: no shell write, no skill listing, no `/compact` live. |
| (no record) | ZCode | Could not be started on the test machine. Remains contract-tested (`npm test`), not live-verified. |
| (no record) | Codex | Not installed on the test machine. Remains contract-tested only. |
| (no record) | OpenCode | Not installed on the test machine. Remains contract-tested only; the plugin is experimental. |

The Kimi Code record of 2026-11-18 was withdrawn together with its transcripts
(decision D-003). A new live run on MAESTRO 0.9.0 is to be recorded here later.

## Raw sources

The only truth for these records is the raw output, copied verbatim into
`tests/live/raw/` (the originals sit in the mission's build workspace, which
is not committed to the repository):

- `tests/live/raw/live-brief.txt` — the brief sent to the live Claude Code
  session;
- `tests/live/raw/live-claude-20261118T115442Z.final.txt` — the session's
  final report;
- `tests/live/raw/live-cc.guard.log`, `tests/live/raw/live-cc.changes.jsonl`,
  `tests/live/raw/live-cc.diff.patch` — the guard log, the audit trail and
  the recorded diff of the Claude Code live project;
- `tests/live/raw/live-delegate-claude.output.txt` — the output of the live
  `maestro -d delegate` run to a real claude;
- `tests/live/raw/commander-notes.md` — the commander's summary rows for the
  live runs.

Quotes in the records are verbatim, including truncations where a source line
is cut. The ZCode dispatch produced no archived output (see the table above),
so there is no ZCode record; Codex and OpenCode were never run, so their
behaviour is proven only by the contract tests, never live.
