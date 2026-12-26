# Communication and Contracts

## Component Communication

- **In-process calls.** A command calls the core synchronously and receives a value or a
  typed error (`lib/commands/state.js:6`, `lib/core/state.js:144`). There is no async
  message bus; the only asynchronous path is the interactive wizard
  (`lib/cli/wizard.js:295`).
- **Files as the integration medium between processes.** `.maestro/project/state.json`
  (`lib/core/paths.js:146`), `history.jsonl` (`lib/core/paths.js:147`), `phases.json`
  (`lib/core/history.js:92`), the evidence tree (`lib/core/evidence.js:39`) and the audit
  logs (`lib/core/audit.js:119`) are the contract between the CLI, the hooks, the monitor
  and a delegated engine. Every writer holds the project lock
  (`lib/core/lock.js:105`).
- **Process spawn.** Only three places spawn: the hardened program runner
  (`lib/core/run.js:49`), the engine relay (`lib/delegation/dispatch.js:354`) and the
  discovery script (`lib/delegation/discover.js:42`). All three pass `shell: false`.
- **Loopback HTTP.** The monitor serves four literal routes on `127.0.0.1`
  (`lib/monitor/web.js:17`, `lib/monitor/web.js:72`, `lib/monitor/web.js:165`), accepts
  GET and HEAD only (`lib/monitor/web.js:57`), validates the Host header
  (`lib/monitor/web.js:62`) and sends a strict CSP (`lib/monitor/web.js:18`).
- **Host protocol.** A host agent writes one JSON payload on stdin
  (`hooks/core/maestro-hook.js:30`); the hook writes a verdict on stdout only when it is
  non-empty and sets the exit code (`hooks/core/maestro-hook.js:148`,
  `hooks/core/maestro-hook.js:150`).

## Integration Contracts

**Command module.** `{ name, run }` where `run(ctx)` receives
`{ flags, command, rest }` and returns a number (`lib/cli/registry.js:5`,
`lib/cli/main.js:139`, `lib/cli/main.js:140`). Optional `order` and `onDefault` extend
the bare invocation (`lib/commands/default.js:29`). A command prints its own output
(`lib/commands/state.js:35`) and must not write state or call `process.exit`.

**Hook payload.** Fields the code reads: `cwd` (`hooks/core/maestro-hook.js:66`),
`tool_name` and `tool_input` (`hooks/core/guard.js:240`), `agent_id`
(`hooks/core/guard.js:288`), `session_id` (`hooks/core/guard.js:359`), `source`
(`hooks/core/events/session_start.js:161`), `prompt`
(`hooks/core/events/user_prompt_submit.js:61`), `stop_hook_active`
(`hooks/core/events/stop.js:15`), `invocationNum`, `toolCall`, `conversationId` and
`continuationActive` (`hooks/core/maestro-hook.js:50`,
`hooks/core/maestro-hook.js:104`), `fork_turns`, `task_name` and `message`
(`hooks/core/guard.js:370`), the shell keys `command`, `cmd` and `CommandLine`
(`hooks/core/guard.js:230`) and the patch keys `patch`, `input` and `command`
(`hooks/core/guard.js:141`). A field the code reads must be documented in
`references/hooks.md`.

**Hook verdict.** `allow` prints nothing and exits 0 (`hooks/core/emit.js:29`); `deny` is
`{"decision":"block"}` for claude-code (`hooks/core/emit.js:35`),
`{"decision":"deny"}` for antigravity (`hooks/core/emit.js:38`),
`hookSpecificOutput.permissionDecision` for codex (`hooks/core/emit.js:44`) and exit 2
with a reason on stderr for every other host (`hooks/core/emit.js:53`); `fail` exits 1
(`hooks/core/emit.js:74`).

**Dispatch result.** `run/stdout.txt` (`lib/delegation/dispatch.js:343`),
`run/stderr.txt` (`lib/delegation/dispatch.js:409`), the relay's `result.json`
(`lib/delegation/dispatch.js:412`) and `dispatch.json` with
`schema: 'maestro-dispatch.v1'` (`lib/delegation/dispatch.js:419`). Status resolution is
`result.status`, else `timeout`, else `INTERRUPTED`
(`lib/delegation/dispatch.js:416`); out-of-scope paths are flagged and persisted on the
task record (`lib/delegation/dispatch.js:406`, `lib/delegation/dispatch.js:481`).

**Monitor snapshot.** `schema: 'maestro-monitor.v1'` (`lib/monitor/snapshot.js:21`),
camelCase fields, warnings capped (`lib/monitor/snapshot.js:710`) and the whole document
sanitised (`lib/monitor/snapshot.js:713`). The session id and the executor token hash are
never published (`lib/monitor/reader.js:85`, `lib/monitor/reader.js:98`).

**Evidence record.** `{ path, sha256 }` (`lib/core/evidence.js:39`).

**Vendored delegates.** `delegates/UPSTREAM.json` maps every vendored path to a sha256
(`delegates/UPSTREAM.json:25`); the relay argv is fixed
(`lib/delegation/dispatch.js:337`).

**Setup governance.** `manifest.json`, `policy.json` and `protection.json` are written
only by `maestro setup` (`lib/core/setup.js:519`); the eight numbered documents carry the
sixteen topics (`lib/core/setup.js:47`); an ADR file is `ADR-NNN-<slug>.md` with a
`# ADR-NNN: <title>` heading and a status word (`lib/core/setup.js:620`).

## Error Handling Strategy

- **Typed refusals.** A gate refusal is an `Error` with `code='GATE'` and `gate`
  (`lib/core/history.js:29`, `lib/core/history.js:30`); a usage error carries
  `code='USAGE'` (`lib/core/state.js:83`). The To-Be architecture adds one runtime class
  so that no throw site uses a bare `Error` for a caller-visible condition.
- **Exit codes.** 0 success, 1 runtime failure, 2 usage, 3 gate refusal
  (`lib/cli/main.js:4`, `lib/cli/main.js:61`); a refusal prints `GATE: message` on stderr
  (`lib/cli/main.js:67`). A machine caller that passes `--json` must still receive a JSON
  refusal — today it does not (`lib/commands/setup.js:126`,
  `lib/commands/restore.js:58`).
- **Fail closed where a write is at stake.** A guard error on a guarded `pre_tool_use`
  call denies (`hooks/core/maestro-hook.js:125`, `hooks/core/maestro-hook.js:126`); every
  other event fails open. The audit gate fails closed on any error
  (`lib/core/audit.js:470`).
- **Result objects where a caller cannot act on an exception.** Archive and shelf return
  `{ ok: false, reason }` instead of throwing (`lib/core/archive.js:277`,
  `lib/core/shelf.js:361`).
- **The monitor never throws for data problems.** Readers append to `warnings`
  (`lib/monitor/reader.js:52`) and the snapshot caps them
  (`lib/monitor/snapshot.js:710`); a frame that cannot be drawn writes the reason on the
  last line (`lib/monitor/tui.js:173`).
- **Crash consistency.** Atomic writes (`lib/core/fsx.js:36`), a hash-chained log with
  recovery (`lib/core/history.js:152`) and the staged `phases.json` commit
  (`lib/core/phases.js:178`). Every integrity-bearing file must use the atomic writer.
- **A swallowed gate is a defect.** A gate error that is downgraded to a warning
  (`lib/commands/hooks.js:231`) or converted into a plain result
  (`lib/core/archive.js:333`) must still name the condition in its output.
