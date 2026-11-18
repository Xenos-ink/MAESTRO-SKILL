# Prevention layers

Three layers keep the main agent out of the product code. Together they make a write by you
unlikely and visible. They do not make it impossible: there is no sandbox and no OS
permission boundary. Never claim complete prevention.

## Layer 1: behavioral policy

This doctrine (the governing rule in SKILL.md), the status that SessionStart injects at the
start of every session, and the Karpathy rules inside every contract and brief. It is the
only layer on a host without hooks.

## Layer 2: tool policy (the PreToolUse guard)

`hooks/core/guard.js`, run by the pre_tool_use hook.

- Main context (no subagent id in the payload): Write, Edit, MultiEdit, NotebookEdit,
  ApplyPatch, an `mcp__*` tool whose name carries a write verb, or a shell write, whose
  target lies outside `.maestro/`, is denied with `MAIN_AGENT_PRODUCT_WRITE`. Read tools are
  never blocked.
- Inside `.maestro/` writes are allowed, except the files only the CLI and the hooks write
  (`project/state.json`, `project/history.jsonl`, `project/decisions.jsonl`,
  `project/memory.json`, `session/current.json`, `session/active-runs.json`, `archive/`,
  `audit/`): `CLI_ONLY_FILE`.
- Shell heuristics deny `>` and `>>` redirects, `tee`, `sed -i`, `Set-Content`, `Out-File`,
  `Add-Content`, `cp`, `mv`, `rm`, `Copy-Item`, `Move-Item`, `Remove-Item` with a
  non-`.maestro` target, `git apply`, `git restore`, `git checkout --`, and
  `maestro hooks remove` (`HOOK_SELF_REMOVE`). An unrecognized shell command is allowed.
- Subagent context (the payload carries a subagent id): product writes are allowed only
  while the mission is `executing` and a phase is `in_progress`; otherwise
  `PLAN_NOT_APPROVED`.
- CLI executor context (`MAESTRO_EXECUTOR_TOKEN` matches a run in
  `.maestro/session/active-runs.json`, set by `maestro delegate` for the relay it runs): the
  actor is `cli:<engine>:<run_id>`; product writes follow the subagent rule, with the phase
  of that run. A token that matches no run is ignored (judged as the main agent) and logged
  as `EXECUTOR_TOKEN_UNKNOWN`. See [delegation-tiers.md](delegation-tiers.md).
- A guard error on a write or shell tool denies the call (`GUARD_ERROR`, fail-closed).
- Owner controls, never yours to use: `MAESTRO_ALLOW_MAIN_WRITE=1` lifts
  `MAIN_AGENT_PRODUCT_WRITE` (each use allowed and logged); `MAESTRO_HOOK_DISABLE=1` turns
  every hook off (logged). `maestro hooks install --advisory` records an advisory flag in
  `.maestro/host/<host>.json`, but the guard does not read it: it still enforces.

Every deny and every escape is a line in `.maestro/audit/guard.log`. When the guard denies
you, the answer is a delegation, never a workaround.

## Layer 3: audit policy

Every change is attributed to its executor.

- PostToolUse and PostToolUseFailure write `{ts, tool, paths, actor, ok}` to
  `.maestro/audit/changes.jsonl`, with actor `main`, `subagent:<id>`, or
  `cli:<engine>:<run_id>` for a CLI implementer carrying a valid run token.
- A CLI delegation appends one line with actor `cli:<key>:<run-id>` whose paths are the
  files new, modified or deleted between a content snapshot (sha256 of every tracked and
  untracked file, without `.maestro/` and `.git/`) taken just before the relay starts and
  one taken just after it ends. The relay's own `touchedFiles` (raw `git status` lines,
  which include files the owner left untracked before the run) stays in `run/result.json`
  as a review aid only. `run/dispatch.json` records git HEAD before and after.
- `maestro audit` shows the last 20 lines; `maestro audit verify` compares
  `git status --porcelain` (outside `.maestro/`) with the attributed paths and prints
  `UNATTRIBUTED <path>` for each change no line explains, exiting 1. That catches a shell
  or MCP bypass after the fact. Run it before accepting work.

## Honest limits

These are the known ways around the layers. Each one is real; none is fixed by wording.

The shell scan is a heuristic. It recognizes common write forms only; renamed binaries,
interpreters (`node -e`, `python -c`), `touch`, scripts that write files, and other
unusual commands get through and are caught, if at all, by `maestro audit verify` later.

MCP write verbs outside the guard regex get through. An `mcp__*` tool is treated as a write
only when its name contains a known verb (write, edit, create, update, delete, remove, move,
rename, patch, insert, replace, append, upload, apply, save); any other name is allowed.

Hosts without PreToolUse have no tool policy at all. A host with no hooks installed, or with
no PreToolUse event, gets the behavioral and the after-the-fact audit layers only.

OpenCode is experimental: its plugin guard and audit go through `tool.execute.before` and
`tool.execute.after`, the payload mapping is an assumption, and it is contract-tested only.

A deleted or renamed hook config defeats the guard. If `.claude/settings.json` (or another
host's config) loses our entries, nothing is guarded; `maestro doctor` reports it as
`not-installed` or `broken`, but only when someone runs it.

The markdown files under `.maestro/` can be edited from the shell. The history hash chain
detects any change to the state (`TAMPER_DETECTED`) and stored evidence is hash-checked,
but prose files such as PLAN.md before the freeze, QUESTIONS.md or GOAL.md are not
hash-protected against a shell edit.

The plan-approval gate cannot prove a human approved. `maestro plan approve --by owner
--note "..."` records the owner's words, but any agent able to run the command could run
it. The doctrine forbids running it without the owner's explicit yes.

Hosts that do not mark subagents cannot tell the main agent from a subagent. Claude Code
and Codex are known to put a subagent id (`agent_id`) in the hook payload; for the other
hosts it is not verified. Where the id is missing the guard falls back to guarding
everyone as the main agent, so native subagents there are denied product writes too, and
the deny says `MAIN_AGENT_PRODUCT_WRITE`. If you see that, tell the owner: heavy work then
needs CLI delegation (`-d`) or the owner's decision on the hooks.

The executor run token is not a sandbox. A CLI implementer is recognized by the
`MAESTRO_EXECUTOR_TOKEN` in its process environment, so any tool or process inside that
implementer can act as the executor while its run is active. The main agent never sees the
token (it is not printed, nor written to the brief or the evidence), but this separates the
main agent from the implementer, not the implementer from its own tools.

An active-run record is left behind if the maestro process is killed hard. `maestro
delegate` removes its record from `.maestro/session/active-runs.json` in a finally block,
which does not run when the process is killed (SIGKILL, a closed terminal, a crash of
Node itself). The record's token then stays valid, and any process holding it is judged
as that CLI executor, until the record is removed from the file.

Concurrent dispatches update `active-runs.json` without a lock. Each `maestro delegate`
reads the file, adds or removes its record and writes it back, so two dispatches running
at the same time can overwrite each other's change: a live run can lose its record (its
writes are then judged as the main agent's) or a finished run's record can come back.

Kimi Code 2.5.3 does not load project hooks (live-verified 2026-11-18). It reads hooks
only from the user config `~/.kimi-code/config.toml`; the `.kimi-code/local.toml` that
`maestro hooks install --host kimi-code` writes is never run, so a Kimi session has no
tool policy and no PostToolUse audit lines: product and shell writes go through. The
installer prints a WARNING. User-scope hooks are an owner decision that MAESTRO does not
make; until then only the behavioral layer and `maestro audit verify` apply.

Hook prevention is not a sandbox. Hooks cannot stop every write: shell, MCP and
unmonitored tools can still change files. Real prevention needs a sandbox or OS
permissions, which MAESTRO does not provide.
