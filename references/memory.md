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

## Learning

Learning is not a memory scope and not mission state. Two independent stores keep verified
lessons (`lib/core/paths.js` owns both paths):

| Store | Location | Applies to |
| --- | --- | --- |
| Project Learning | `.maestro/learning/` | the current repository, across missions and sessions |
| Global Learning | `$MAESTRO_HOME/learning/` (default `~/.maestro/learning/`) | the owner's machine, across projects |

The project store is project-level like `.maestro/setup/`, `.maestro/review/` and
`.maestro/test/`: `maestro mission shelve` and `maestro mission resume` leave it in place,
and neither store is part of the 9-item archive or restore. A shelf whose `mission/` holds
`learning` (or a case alias such as `Learning`) or a symlink, junction or special entry is
refused before any move and stays intact for deliberate recovery, so the live stores stay
byte-identical. Restore keeps the nine-item shape but drops learning-store references from
the restorable fields (item 7 evidence paths, item 8 notes and warnings), never writes to a
store or overwrites newer lesson bytes, and refuses a linked, junctioned or hard-linked
destination (`RESTORE_FAILED`). `maestro init` lists
`.maestro/learning/` in `.git/info/exclude`, and an older project gets the line when init
runs again (the same idempotent check is reused before the first project learning write);
it never writes `.gitignore` and never rewrites the Git index, so a learning file the owner
already tracks stays tracked. `.maestro/setup/` remains the only shareable `.maestro/`
folder. Reading a store never creates it.

Lifecycle retention: `maestro update`, `maestro link` and `maestro unlink` never read,
move or delete either store, so lessons and project-local pending or deferred proposals
stay byte-identical. `maestro uninstall` discloses both stores in its plan, dry run
included, before any confirmation or deletion: the Global Learning store
`$MAESTRO_HOME/learning/` is deleted with `MAESTRO_HOME` (step 4) and kept with
`--keep-config` or when an unreadable or malformed project registry keeps `MAESTRO_HOME`
for recovery; the Project Learning store `.maestro/learning/` is kept with the project
data unless `--project-data` deletes the current project's `.maestro/` (step 5), so
other projects' stores and project-local proposals stay. Before anything changes the
plan is refused (`OVERLAPPING_PATHS`) when a deletion tree (the skill folder,
`MAESTRO_HOME` or the project data) would remove or lie inside a path the plan
promises kept (the kept `MAESTRO_HOME`, the kept project data or either
learning store), compared lexically and by real-path aliases, and `--dry-run`
reports the same refusal, so the disclosure can never promise retention while
a deletion destroys it.

Before a project learning write, core calls `assertProjectLearningWritable(root)` from
`lib/core/paths.js`. It reuses `ensureGitExcludes(root)` so an older initialized project
gets `.maestro/learning/` added, then verifies with `git check-ignore --no-index --
.maestro/learning/` that the store directory itself is effectively ignored (a
higher-priority `.gitignore` rule, a later negation in `.git/info/exclude`, or a rule that
ignores only one child path can defeat the line), and refuses when any `.maestro/learning/`
path is already Git-tracked. Outside a Git repository (no `.git` marker at the project root
or an ancestor) the check passes; a `.git` marker whose repository state cannot be read
(missing Git, ownership refusal) is refused. Ordinary `maestro init` runs only the additive
helper, so it still succeeds with an already tracked learning file and never changes the
index. The helper refuses a symlinked or junctioned `.git`, `.git/info` or exclude path and
a hard-linked exclude file (`nlink > 1`).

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
