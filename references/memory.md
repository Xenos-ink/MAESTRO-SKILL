# Memory

Memory is external and structured, never the conversation. Four types, each with a clear
scope the user can change. Source: `lib/core/memory.js`, `lib/commands/memory.js`,
`lib/core/archive.js`.

| # | Type | Scope | Store | Written by |
|---|---|---|---|---|
| 1 | User Preferences | global (persistent, every project) | `$MAESTRO_HOME/preferences.json` (default `~/.maestro/`), plus the wizard's `config.json` | `maestro memory set ... --scope global`, the wizard |
| 2 | Project Memory | project | `.maestro/project/memory.json` | `maestro memory set ... --scope project` |
| 3 | Session Memory | session | `.maestro/session/default/notes.jsonl` (one `{ts, key, value}` line per note; the last one for a key wins) | `maestro memory set ... --scope session` |
| 4 | Execution Evidence | per task, artifact-based | `.maestro/evidence/<NN>/<task>/` | executors, `maestro review ...`, `maestro evidence record` |

Beside them the CLI keeps the lifecycle record: `state.json`, `history.jsonl` (every state
transition), `decisions.jsonl` (every decision), `phases.json`, `session/current.json`.

## Commands

```
maestro memory set <key> <value> [--scope global|project|session]    (default scope: project)
maestro memory get <key> [--scope global|project|session]
maestro memory promote <key> --from <scope> --to <scope>              (moves the key, logs a decision)
maestro evidence record <task-id> --file <f> --as <name>
maestro evidence show <task-id> [--full]
```

Values are strings. There is no list command: read `preferences.json` and
`.maestro/project/memory.json` directly at session start (they are small).

## Keys

Use these names so every session finds them.

| Type | Key | Example value |
|---|---|---|
| User Preferences | `preferred_implementer` | `codex` |
| User Preferences | `coding_cli` | `codex` (the engine used when the session has `-d`; it never turns `-d` on) |
| User Preferences | `default_subagent` | `economical` |
| User Preferences | `required_mcp` | `<mcp-name>,<mcp-name>` (comma-separated) |
| User Preferences | `research_subagent` | `economical` |
| User Preferences | `cli_fallback` | `only-if-current-fails` |
| User Preferences | `subagent.<topic>` | `subagent.review.xpp` = `specialized` |
| Project Memory | `project_type`, `framework` | `web-api`, `express` |
| Project Memory | `constraints` | `preserve_existing_patterns,no_unrelated_refactoring` |
| Session Memory | `pending_decisions`, `directive.<name>` | `Q-03`, a directive for this session only |

`default_cli` itself lives in the wizard's `config.json` (`maestro config show`). To change
it: `maestro config --reset-wizard`, then `maestro config wizard --answer default-cli=<key>`.
For one delegation, pass `--cli <key>` instead.

The session fields the owner listed (session id, current phase, current task, last verified
phase) are not hand-kept notes: the CLI derives them from `state.json`, `phases.json` and
`session/current.json`, and the archive (below) stores them.

## Standing user directives

The user never repeats a choice. When they state one, record it at once at the scope they
mean, confirm it in one line, and apply it from then on:

| The user says | You run |
|---|---|
| "Always use the X MCP" | `maestro memory set required_mcp "X" --scope global` |
| "All coding via Codex" | `maestro memory set coding_cli codex --scope global` (and use `-d` with `--cli codex`) |
| "Research via an economical subagent" | `maestro memory set research_subagent economical --scope global` |
| "A specialized agent when reviewing X++" | `maestro memory set subagent.review.xpp specialized --scope global` |
| "No other CLI unless the current one fails" | `maestro memory set cli_fallback only-if-current-fails --scope global` |
| "In this project, keep the existing patterns" | `maestro memory set constraints preserve_existing_patterns --scope project` |
| "For now, skip the docs task" | `maestro memory set directive.skip_docs true --scope session` |

Unclear scope: record it at session scope and ask once whether it should hold for the
project or always; then `maestro memory promote <key> --from session --to global`. The user
can change or drop any preference; overwrite it with `maestro memory set`.

Put the relevant preferences into each contract's `context` or `constraints` (for example
"use the X MCP for documentation lookups"), because executors do not read your memory.

## Execution evidence

Raw results, diffs, test reports, outputs and logs stay in files. Never stuff them into
your context; retrieve only what the next decision needs:
`maestro evidence show <task-id>` prints at most 20 lines (header, file paths, `summary.md`);
`--full` prints at most 200 lines.

## The 9-item archive (pre-compaction and checkpoints)

Not an ordinary summary: structured, verifiable, restorable state. `maestro archive` (and
the PreCompact, Stop and SessionEnd hooks) writes:

1. the goal (path and sha256);
2. the lifecycle (state, plan, history head);
3. phases and tasks: the current phase, the current task, the last completed task, and
   every status (what is not done);
4. questions: open and resolved ids, QUESTIONS.md sha256;
5. the last 20 decisions (the user's important decisions);
6. in-flight delegations and the last task delegated, with implementer, contract and run path;
7. the evidence index (paths only: references to execution results);
8. session memory (notes and session directives);
9. next allowed action and blockers (the last safe stopping point).

Write protocol: write a temp file, fsync, rename, re-read, recompute every hash and compare;
only then report success (`maestro: archived <kind> <path> sha256 <sha>`). On any failure
the temp file is removed, the command exits 1 with `ARCHIVE_FAILED`, and a
`HOOK_ARCHIVE_FAILED` event is appended to the history; the next SessionStart reports it.

Restore (`maestro restore [--from <file>] [--json]`) takes the newest archive whose hashes
verify AND whose sha256 is named by an `ARCHIVED` record the CLI appended to
`.maestro/audit/audit.jsonl`. It skips and reports a corrupt archive (`ARCHIVE_CORRUPT`) and
one without that record (`ARCHIVE_UNRECORDED`: a file someone placed there, even with
correctly recomputed hashes); with `--from` either one is refused (exit 3). It then rebuilds
the nine items and records `restored_from`. Restore tolerates corrupt note lines in
`.maestro/session/default/notes.jsonl`: it keeps an existing file with valid notes untouched,
moves a file with only invalid lines to `notes.jsonl.corrupt-<stamp>` before rewriting, and
reports warnings; session memory commands skip invalid lines with a warning and never drop them.
Golden rule: after a compaction restore from these files, never from the summary alone.
The record proves the CLI wrote the archive, not that no process could forge both
([integrity-limits.md](integrity-limits.md)).
