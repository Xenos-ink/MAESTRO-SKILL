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
  code of the installed binary; a live env check is still pending), so the
  CLI's own owner-terminal check still refuses `maestro -d` and `maestro delegation native`
  in a Kimi session. The guard's host rule covers the hosts whose markers are not verified
  (antigravity, codex, zcode); claude-code is live-verified, opencode and kimi-code are
  verified statically.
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
  refuses the agent's own `maestro -d` itself (`OWNER_ESCAPE`). When the owner has already
  turned CLI delegation on for the conversation (a `/maestro -d` grant), the refusal says
  so and points at the command without `-d` (`maestro delegate --contract <file> --tier
  heavy`), which runs in CLI mode under the grant; otherwise it names the owner as the one
  who runs it from their own terminal.
- Live runs of 2026-11-18: Claude Code live-verified (guard deny, `.maestro`
  write allow, SessionStart context; the caveats above), ZCode could not be
  started on the test machine, and Codex and OpenCode are not installed. The
  Claude Code record lives in tests/live/; the Kimi record was withdrawn with
  its transcripts (D-003), pending a new 0.9.0 run.

## What each event does

| Normalized event | Behaviour |
|---|---|
| session_start | after a compaction (source compact, or a newer archive on kimi-code, antigravity and Codex without a source): restore the newest valid archive and inject the 9 items (bounded) plus file references. Otherwise: status, next action, and every `HOOK_ARCHIVE_FAILED` since the last restore. Opens the session record; a new conversation starts `delegation: native` (an owner chat grant does not carry over; a fresh conversation that reuses a `session_id` also clears that session's grant), the owner's `project/delegation.json` setting still applies when its `DELEGATION_ENABLED` event records the file's sha256. A chat grant for another session is named `GRANT_OTHER_SESSION` and a missing session id `GRANT_SESSION_UNVERIFIED`. |
| user_prompt_submit | names the effective delegation mode (cli/native) in a project. A prompt that invokes `/maestro` with `-d` or `--delegate` in its leading flags (`/maestro -d`, `/maestro -h -d`, `/maestro --delegate`) is the owner's chat grant: it writes `delegation: "cli"`, `set_by: "owner-chat"` into the per-session grant file `.maestro/session/grants.json` and mirrors it in the session record for the payload's `session_id`, and appends the chained `DELEGATION_GRANTED` event (session id and the grant body's sha256) the grant is trusted by. A `-d` later in the text (a question about `-d`, or an instruction not to use it), a prompt merely mentioning `-d`, and a payload without a `session_id` grant nothing; a prompt without a session id where a valid grant exists is told `GRANT_SESSION_UNVERIFIED`, and a session that is not the grant's is told `GRANT_OTHER_SESSION`. Grants are stored per session, so concurrent conversations hold their own. The grant is bound to that conversation: a new conversation resets it and `SessionStart` `resume` keeps it only for the same `session_id`. |
| pre_compact | write the 9-item archive and verify its hash. On failure: exit non-zero, `ARCHIVE_FAILED` with the reason on stderr, `HOOK_ARCHIVE_FAILED` in the history |
| pre_tool_use | the product-code guard (see [prevention-layers.md](prevention-layers.md)). An allowed shell command that runs a maestro command with a non-empty payload `session_id` also mints one command-bound attestation the CLI claims to prove the calling session (see Session identity and attestations below). |
| post_tool_use, post_tool_use_failure | one audit line `{ts, tool, paths, actor: main or subagent:<id>, ok, sha256}` in `.maestro/audit/changes.jsonl`; `sha256` is the content sha256 of each path right after the call (`null` when absent) |
| stop | rolling checkpoint (the same 9-item archive, kind checkpoint); respects `stop_hook_active`; never asks to continue |
| session_end | close the session record, final checkpoint |

Errors fail open (exit 0, nothing printed), except pre_tool_use when the guard cannot evaluate
the call: a write, shell or subagent tool (a subagent launch included), an unparsable
payload, or a tool whose classification throws, fails closed (`GUARD_ERROR`, denied and
logged); a tool the guard knows is none of the three fails open. Kill switch for the owner:
`MAESTRO_HOOK_DISABLE=1`, logged to `.maestro/audit/guard.log`.

## Session identity and attestations

Delegation decisions for a caller's session (D-002, D-003):

- The owner's terminal setting `.maestro/project/delegation.json`, backed by its
  chained `DELEGATION_ENABLED` event, applies to every session, including other and
  unproven ones.
- A chat grant (`set_by: "owner-chat"`, chained `DELEGATION_GRANTED`) is stored per
  session in `.maestro/session/grants.json` (mirrored in `session/current.json`) so
  concurrent conversations keep their own grants. It applies only when the caller's
  session is proven equal to the grant's `session_id`: a proven other session is
  native with `GRANT_OTHER_SESSION`, a missing or unproven session is native with
  `GRANT_SESSION_UNVERIFIED`.
- The session id is read only from the host payload (`payload.session_id`;
  antigravity's `conversationId` is normalized to it). No host environment variable
  is assumed to carry the session identity, so a shell child of the host is not
  trusted on its own.
- PreToolUse mints the attestation: when the guard allows a shell command whose tool
  input runs a maestro command (`delegate`, `session`, `status` or bare `maestro`)
  and the payload carries a non-empty `session_id`, the hook writes one JSON file
  under `.maestro/session/attestations/`: `{session_id, subcommand, binding, cwd,
  expires_at}`. `binding` is the sha256 of the contract file's bytes for `delegate`
  and the sha256 of the JSON argument list otherwise; `cwd` is the canonical working
  directory; `expires_at` is an ISO time at most 30 seconds ahead. A call with no
  `session_id`, an empty one, a denied command or a non-maestro command mints
  nothing.
- The CLI (`delegate`, `session`, `status`, bare `maestro`) claims one matching
  unexpired attestation atomically. It is single-use: a replay, expiry, wrong
  subcommand, wrong binding, wrong cwd or several unclaimed matches from different
  session ids yields no session (`GRANT_SESSION_UNVERIFIED`).
- Protection: `.maestro/session/attestations` is a CLI-only directory
  (`hooks/core/guard-paths.js` `CLI_ONLY_DIRS`), and `session/grants.json` and
  `project/delegation.json` are CLI-only files; an agent write or shell write into
  them is denied `CLI_ONLY_FILE`.

Per-host session id evidence:

| Host | Session id source | Status |
|---|---|---|
| claude-code | `session_id` in the hook payload | the host always sends it (live-verified) |
| antigravity | `conversationId` in the payload, normalized to `session_id` | contract-tested; PreInvocation documents no prompt field, so the chat grant is normally inert there |
| opencode | `session_id` forwarded by the generated plugin from `input.sessionID` | experimental; payload mapping assumed, contract-tested only |
| codex, kimi-code, zcode | no verified `session_id` field in the hook payloads | unproven (`GRANT_SESSION_UNVERIFIED`); the owner's terminal setting and its persistent `project/delegation.json` remain the reliable switch (kimi-code also does not load project hooks) |

The owner's hook list, and where each item lives:

- SessionStart, load session memory: session_start.
- PreCompact, archive important context: pre_compact (zcode: Stop checkpoint).
- PostCompact or SessionStart after compaction, restore and check integrity: session_start
  with hash-verified restore.
- UserPromptSubmit, name the delegation mode and record a `/maestro -d` chat grant: user_prompt_submit.
- PreToolUse, block the main agent from editing project code: pre_tool_use guard.
- PostToolUse, document important tool results: post_tool_use audit line.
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
