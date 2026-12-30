# Hooks

Project-level hooks, installed per project by `maestro -h` or `maestro hooks install`. One
core script, `hooks/core/maestro-hook.js --host <id> --event <normalized>`, reads the host's
payload on stdin and answers in the host's format. Source: `hooks/install.js`,
`hooks/core/`, `hooks/adapters/<host>/README.md`.

## Host table

| Host id | Config file | Events wired (native names) | Post-compact restore | Test level |
|---|---|---|---|---|
| claude-code | `.claude/settings.json` | SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop, PreCompact, SessionEnd | SessionStart with source compact | live-verified 2026-11-18 (tests/live/claude-code.md); shell write, /compact and skill listing not exercised live |
| codex | `.codex/hooks.json` | SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop, SessionEnd | SessionStart with source compact, newer archive fallback only when source is missing | Codex CLI 0.178.0 loaded seven hooks in a trusted test project. Hook execution requires separate approval. |
| kimi-code | `.kimi-code/local.toml` | SessionStart, PreToolUse, PostToolUse, PostToolUseFailure, Stop, PreCompact, SessionEnd | next session start when a newer archive exists | contract-tested; project hooks NOT LOADED on Kimi Code 2.5.3 (live-verified 2026-11-18) |
| zcode | `.zcode/config.json` | SessionStart, PreToolUse, PostToolUse, PostToolUseFailure, Stop | SessionStart with source compact; the archive comes from the last Stop checkpoint | contract-tested; could not be started on the test machine |
| opencode | `.opencode/plugins/maestro.js` | tool.execute.before (pre_tool_use), tool.execute.after (post_tool_use) | none: run `maestro restore` by hand | contract-tested only; experimental |
| antigravity | `.agents/hooks.json` | SessionStart, PreInvocation (user_prompt_submit), PreToolUse, PostToolUse, Stop | next session start when a newer archive exists | contract-tested only |

Matchers: claude-code guards `Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|Task|Agent|mcp__.*`;
zcode guards `^(Write|Edit|ApplyPatch|Bash)$`; codex and kimi-code get no matcher, and the
guard classifies the tool itself.

Limits per host:

- zcode has no PreCompact and no SessionEnd hook. The archive it restores from is the
  rolling Stop checkpoint, so work done after the last Stop before a compaction is not in it.
- kimi-code: Kimi Code 2.5.3 does NOT load project hooks (live-verified 2026-11-18). It
  reads hooks only from the user config `~/.kimi-code/config.toml`: `kimi doctor` lists no
  project file, and a live session in a project with `.kimi-code/local.toml` installed by
  `maestro hooks install --host kimi-code` ran no hook (product writes and shell writes went
  through, no session-start context). The installer prints a WARNING saying so. Putting the
  hooks in the user config is an owner decision; MAESTRO does not write it. Until then a
  Kimi session has the behavioral layer and `maestro audit verify` only, as a host without
  hooks.
- kimi-code runs PreCompact for its side effect only (its return value is ignored), and its
  SessionStart has no compact source; hooks run through Git Bash on Windows.
- kimi-code exports no project hooks, but Kimi Code 2.10.0 does put `KIMI_CODE_SESSION_ID`
  and `KIMI_CODE_WORKSPACE_ID` into every Bash tool child (verified statically in the spawn
  code of the installed binary; a live env check is still pending), so the CLI's own
  owner-terminal check still refuses `maestro -d`, `maestro delegation native`,
  `maestro guard pause`, and `maestro guard resume` in a Kimi session. The guard's host
  rule covers the hosts whose markers are not verified (antigravity, codex, zcode);
  claude-code is live-verified, opencode and kimi-code are verified statically.
- codex has no PostToolUseFailure. Its hooks run only after two manual steps the installer
  prints: set `features.hooks = true` in the Codex config, then run `/hooks` in a Codex
  session and trust the project hooks.
- opencode has no session, stop or compaction hook: no automatic archive or restore. The
  generated plugin is experimental and does guard and audit only.
- antigravity has no PreCompact or SessionEnd hook (checkpoints run on Stop, and restore
  uses the newer-archive check at SessionStart). PreInvocation fires before every model
  call, so the hook injects context only on `invocationNum === 0`; camelCase toolCall
  payloads are normalized in `hooks/core/maestro-hook.js`.
- A native PostCompact event is not wired on any host; restore runs at SessionStart.
- On a host whose session markers are not verified (antigravity, codex, zcode), the guard
  refuses the agent's own `maestro -d` and `maestro delegation native` itself
  (`OWNER_ESCAPE`), and refuses `maestro guard pause|resume` with
  `OWNER_TERMINAL_REQUIRED`.
- Live runs of 2026-11-18: Claude Code live-verified (guard deny, `.maestro` write allow,
  SessionStart context; the caveats above), ZCode could not be started on the test machine,
  and Codex and OpenCode are not installed. The Claude Code record lives in tests/live/; the
  Kimi record was withdrawn with its transcripts (D-003), pending a new 0.9.0 run.

## What each event does

| Normalized event | Behaviour |
|---|---|
| session_start | after a compaction (source compact, or a newer archive on kimi-code, antigravity and Codex without a source): restore the newest valid archive and inject the 9 items (bounded) plus file references. Otherwise: status, next action, and every `HOOK_ARCHIVE_FAILED` since the last restore. Clears this session's prompt-hook debounce entry on compact, archive restore, or fresh `startup`/`clear` so the next prompt re-emits once. Reports the effective effort (`effort: <level> (<source>)`, flagging any unbacked `project/effort.json` missing its chained `EFFORT_CHANGED` event). Reports `guard: PAUSED by owner ...` when `project/guard-pause.json` is active (verified by its chained `GUARD_PAUSED` event); otherwise reports the terminal-only delegation mode from `project/delegation.json` (backed by `DELEGATION_ENABLED`). |
| user_prompt_submit | silent outside a project (no `.maestro/project/state.json`) and **silent when the mission state is `archived`**. Debounced via `.maestro/session/prompt-state.json` keyed by `session_id` (or `_default`): emits context only on the first prompt of a conversation, when delegation mode changes, when guard-pause state changes, when effective `effort` changes, or after compaction/archive restore/fresh `startup`/`clear`. Emits a `MAESTRO effort: <level> (<source>).` line alongside either the guard-pause notice (when `project/guard-pause.json` is active) or the short reminder of the terminal-only delegation mode (`cli` or `native`). Chat `/maestro -d` prompts are ignored: CLI delegation is terminal-only. |
| pre_compact | write the 9-item archive and verify its hash. On failure: exit non-zero, `ARCHIVE_FAILED` with the reason on stderr, `HOOK_ARCHIVE_FAILED` in the history |
| pre_tool_use | the product-code guard (see [prevention-layers.md](prevention-layers.md)). During a verified `maestro guard pause` (`project/guard-pause.json`), product-write, `SUBAGENT_WITHOUT_BRIEF`, and delegation-mode guards are lifted while `CLI_ONLY_FILE`, `SETUP_PROTECTED`, `HARDLINK_TARGET`, `HOOK_ENTRY_INVOKED`, `HOOK_SELF_REMOVE`, `GIT_TAMPER`, `OWNER_ESCAPE`, and `OWNER_TERMINAL_REQUIRED` stay enforced. |
| post_tool_use, post_tool_use_failure | one audit line `{ts, tool, paths, actor: main or subagent:<id>, ok, sha256}` in `.maestro/audit/changes.jsonl`; `sha256` is the content sha256 of each path right after the call (`null` when absent). When the resolved actor is `main` and a verified guard pause is active (`project/guard-pause.json`), `actor` is recorded as `owner-bypass`. |
| stop | rolling checkpoint (the same 9-item archive, kind checkpoint); respects `stop_hook_active`; never asks to continue |
| session_end | close the session record, final checkpoint |

Errors fail open (exit 0, nothing printed), except pre_tool_use when the guard cannot evaluate
the call: a write, shell or subagent tool (a subagent launch included), an unparsable
payload, or a tool whose classification throws, fails closed (`GUARD_ERROR`, denied and
logged); a tool the guard knows is none of the three fails open. Kill switch for the owner:
`MAESTRO_HOOK_DISABLE=1`, logged to `.maestro/audit/guard.log`.

## Terminal-only delegation

CLI delegation (`-d`) is **terminal-only**: chat `/maestro -d` grants are retired/removed.
The sole switch is `.maestro/project/delegation.json` written by the owner running
`maestro -d` or `maestro delegation native` from their own terminal, trusted only when
backed by its matching hash-chained `DELEGATION_ENABLED` event (sha256 match). It applies
to every session in the project; there is no per-conversation chat grant, no session
attestation mechanism, and no `session_id`-bound grant enforcement.

## Owner-terminal guard pause

The owner may temporarily pause product-write and delegation guards from their own
terminal with `maestro guard pause [--note <text>]` and restore them with
`maestro guard resume [--note <text>]`. Pause state lives in the CLI-only file
`.maestro/project/guard-pause.json`, trusted only when backed by its matching
hash-chained `GUARD_PAUSED` event (sha256 match). While paused:

- `session_start` and `user_prompt_submit` report the paused notice (debounced per
  session on `user_prompt_submit`).
- `pre_tool_use` lifts product-write and delegation-mode checks (including
  `SUBAGENT_WITHOUT_BRIEF`), while keeping `CLI_ONLY_FILE` (including
  `project/effort.json`, modified only via owner-terminal `maestro effort <level>` with
  a hash-chained `EFFORT_CHANGED` event), `SETUP_PROTECTED`,
  `HARDLINK_TARGET`, `HOOK_ENTRY_INVOKED`, `HOOK_SELF_REMOVE`, `GIT_TAMPER`,
  `OWNER_ESCAPE`, and `OWNER_TERMINAL_REQUIRED` enforced.
- `post_tool_use` and `post_tool_use_failure` rewrite actor `main` to `owner-bypass` in
  `.maestro/audit/changes.jsonl`.
- `maestro guard resume` diffs the pre-pause snapshot
  (`.maestro/audit/guard-pause-snapshot.json`) against the working tree, attributes those
  changes to actor `owner`, appends `GUARD_RESUMED`, and removes the pause files.

The owner's hook list, and where each item lives:

- SessionStart, load session memory: session_start.
- PreCompact, archive important context: pre_compact (zcode: Stop checkpoint).
- PostCompact or SessionStart after compaction, restore and check integrity: session_start
  with hash-verified restore.
- UserPromptSubmit, debounced reminder of terminal-only delegation mode or guard-pause
  notice (silent when `archived`): user_prompt_submit.
- PreToolUse, block the main agent from editing project code: pre_tool_use guard.
- PostToolUse, document important tool results (with `owner-bypass` during guard pause):
  post_tool_use audit line.
- Stop, check the session state was saved: stop checkpoint.
- SessionEnd, close and archive the session: session_end.

## Installer

```
maestro hooks install [--host <id>] [--dry-run] [--advisory]
maestro hooks status  [--host <id>]
maestro hooks remove  [--host <id>]
maestro hooks restore [--host <id>]
maestro doctor [--json]
```

- Host: `--host` on the hooks command or an explicit host shortcut with `-h`, else `MAESTRO_HOST`, else claude-code. Bare `maestro -h` installs for that
  host; on another host pass `--host`. An unknown host is refused with `UNSUPPORTED_ENGINE`.
- Our entries are those whose command contains `maestro-hook.js` and `--host <id>`. Install
  is idempotent; other hooks are never touched.
- The first install backs the original config up once to `.maestro/host/backups/`.
  `maestro hooks restore` puts it back and refuses with `FOREIGN_DRIFT` if someone else
  changed the config since.
- Install refuses the home directory and a filesystem root.
- `maestro hooks remove` is denied by the guard inside a session (`HOOK_SELF_REMOVE`): the
  owner runs it from their own terminal.
- Project registry: every successful install (also bare `maestro -h`) records the project
  in `<MAESTRO_HOME>/projects.json`, `{"projects": [{"root": "<project root>", "hosts":
  [...]}]}`, one entry per project and each host once. `maestro hooks remove` drops the
  host, and the entry when no host is left. `maestro uninstall` reads it to remove the
  hooks of every recorded project that still exists.
- `maestro doctor` is read-only: per host one of `installed`, `not-installed`, `broken`,
  `disabled`, `foreign-contaminated`, `backup-pending`, plus the vendored delegate-skills
  hash status.

## Hosts without hooks

A host that does not run hooks gets the doctrine and the CLI only. Then you do the hook work
by hand: `maestro restore` at session start and after a compaction,
`maestro archive --reason compact` before a compaction you can foresee,
`maestro archive --reason checkpoint` at safe stopping points, and `maestro audit verify`
before accepting work. The guard does not exist there: the behavioral layer is all there is.
