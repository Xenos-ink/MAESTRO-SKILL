# Prevention layers

Three layers keep the main agent out of the product code. Together they make a write by you
unlikely and visible. They do not make it impossible: there is no sandbox and no OS
permission boundary. Never claim complete prevention.

## Layer 1: behavioral policy

This doctrine (the governing rule in SKILL.md), the status that SessionStart injects at the
start of every session, and the Karpathy rules inside every contract and brief. It is the
only layer on a host without hooks.

## Layer 2: tool policy (the PreToolUse guard)

`hooks/core/guard.js` (with `guard-paths.js` and `guard-shell.js`), run by the
pre_tool_use hook.

- Guarded tools: Write, Edit, MultiEdit, NotebookEdit, ApplyPatch/apply_patch, an `mcp__*`
  tool whose name carries a write verb, any other tool whose name contains write, edit,
  patch, replace, create, delete, remove, move, rename, insert or append AND whose input
  names a path, and the shell tools. Read tools are never blocked.
- Targets: every `path`, `file_path`, `source`, `destination`, `target` or `files[]` value
  at any depth of the tool input (a move or rename checks its source and its destination);
  for a patch, every `*** Add|Update|Delete File:` and `*** Move to:` line of the Codex
  envelope, both sides of `diff --git a/x b/y`, and every `--- x` / `+++ y` header pair; a
  shell command that runs `apply_patch` writes the patch targets in its text.
- Each path is normalized before it is classified: NTFS stream suffixes (`::$DATA`,
  `:name`) and trailing dots and spaces are stripped from every segment, and the comparison
  is case-insensitive on Windows. The raw and the normalized spelling are both classified
  and the stricter verdict wins.
- Main context (no subagent id in the payload): a target outside `.maestro/` is denied with
  `MAIN_AGENT_PRODUCT_WRITE`.
- Inside `.maestro/` writes are allowed, except the files only the CLI and the hooks write
  (`project/state.json`, `project/history.jsonl`, `project/decisions.jsonl`,
  `project/memory.json`, `project/phases.json`, `session/current.json`,
  `session/active-runs.json`, everything under `archive/`, `audit/` and `host/`, and the raw
  relay output `evidence/<phase>/<task>/run/`): `CLI_ONLY_FILE`, for every actor.
- Shell heuristics. The command is lexed (quotes removed, so `re''move` is `remove`; text
  inside quotes and heredoc bodies is not read as redirects) and each simple command is
  checked. Denied with a non-`.maestro` target:
  - redirects `>`, `>>`, `>|`, `&>`, `<>`, `>&file`, `N>`, `*>`, also glued to a word
    (`x=>f`, `a->f`); `2>&1`, `/dev/null`, `NUL` and `$null` are not targets;
  - `tee`, `sed -i`, `truncate`, `dd of=<f>`, `install <src> <dst>` (and `-t <dir>`),
    `rm`, `cp` (destination, or the `-t <dir>`), `mv` (source and destination);
  - `Set-Content`, `Add-Content`, `Out-File`, `Set-Item`, `New-Item`, `Remove-Item`,
    `Copy-Item` (destination), `Move-Item` and `Rename-Item` (source and destination), with
    parameters matched by prefix (`-Pa`, `-Dest`, `-Path:x`) and comma-separated path lists
    split; the aliases `sc`, `ac`, `copy`, `cpi`, `del`, `erase`, `ren`, `mi`, `move`,
    `ni`, `si` behave like their full names;
  - `git apply`, `git restore`, `git checkout --`, `git checkout <ref>`,
    `git switch <ref>` (also with `-f`/`--force`), `git reset --hard|--merge|--keep`, and
    `git stash` except `stash list|show`, also after the global options `-C <dir>`,
    `-c k=v`, `--git-dir`, `--work-tree`; `git checkout -b <new>` and `git switch -c <new>`
    without a start point only create a branch and are allowed;
  - the inner command of `sh -c '...'`, `bash -c '...'` (any `-…c` cluster such as `-lc`),
    `cmd /c "..."` and `powershell|pwsh -c|-Command "..."` is scanned with these same rules.
- `maestro hooks remove`, `maestro hooks restore` and `maestro hooks install --advisory`
  are denied in a session (`HOOK_SELF_REMOVE`), whatever the quoting
  (`hooks "remove"`, `re''move`) and whether maestro is invoked as `maestro`,
  `node <path>/bin/maestro.js` or an unresolved variable (`& $m hooks remove` fails
  closed). `hooks status`, `hooks install` and `hooks install --dry-run` stay allowed.
- An unrecognized shell command is allowed.
- Subagent context (the payload carries a subagent id): product writes are allowed only
  while the mission is `executing` and a phase is `in_progress`; otherwise
  `PLAN_NOT_APPROVED`.
- CLI executor context (sha256 of `MAESTRO_EXECUTOR_TOKEN` equals the `token_sha256` of a run
  in `.maestro/session/active-runs.json`, written by `maestro delegate` for the relay it
  runs; the file never holds the token itself, and a raw `token` field is never matched): the
  actor is `cli:<engine>:<run_id>`; product writes follow the subagent rule, with the phase
  of that run. A token that matches no run is ignored (judged as the main agent) and logged
  as `EXECUTOR_TOKEN_UNKNOWN` with its sha256 only. See [delegation-tiers.md](delegation-tiers.md).
- A guard error on a write or shell tool denies the call (`GUARD_ERROR`, fail-closed).
- Owner controls, never yours to use: `MAESTRO_ALLOW_MAIN_WRITE=1` lifts
  `MAIN_AGENT_PRODUCT_WRITE` (each use allowed and logged); `MAESTRO_HOOK_DISABLE=1` turns
  every hook off (logged). `maestro hooks install --advisory` records an advisory flag in
  `.maestro/host/<host>.json`, but the guard does not read it: it still enforces.

Every deny and every escape is a line in `.maestro/audit/guard.log`. When the guard denies
you, the answer is a delegation, never a workaround.

## Layer 3: audit policy

Every change is attributed to its executor.

- PostToolUse and PostToolUseFailure write `{ts, tool, paths, actor, ok, sha256}` (the
  content sha256 of each path right after the call) to
  `.maestro/audit/changes.jsonl`, with actor `main`, `subagent:<id>`, or
  `cli:<engine>:<run_id>` for a CLI implementer carrying a valid run token.
- A CLI delegation appends one line with actor `cli:<key>:<run-id>` whose paths are the
  files new, modified or deleted between a content snapshot (sha256 of every tracked and
  untracked file, without `.maestro/` and `.git/`) taken just before the relay starts and
  one taken just after it ends. The relay's own `touchedFiles` (raw `git status` lines,
  which include files the owner left untracked before the run) stays in `run/result.json`
  as a review aid only. `run/dispatch.json` records git HEAD before and after.
- `maestro audit` shows the last 20 lines; `maestro audit verify` collects every changed
  path outside `.maestro/` and `.git/`: files changed by commits since the baseline
  `maestro init` recorded in `state.json` (`audit_baseline`, the HEAD at init; every file of
  HEAD when there was no commit then), working-tree changes (`git status`, untracked files
  included), and git-ignored or excluded files whose modification time is no older than
  2 seconds before the baseline. A path is attributed only when its current content sha256
  (absent for a deleted file) equals a sha256 some audit line recorded for that path;
  naming the path is not enough. It prints `UNATTRIBUTED <path>` for every other one and
  exits 1. That catches a shell or MCP bypass after the fact, even one committed or hidden
  in an ignored file. Run it before accepting work. Limits: an ignored file whose timestamp
  is older than that 2-second window (or forged to look so) is not seen; a project without
  git cannot be verified; and like every command it first checks integrity, so a project
  whose `phases.json` was written before this hardening (no recorded `phases_sha256`) is
  refused with `TAMPER_DETECTED`.

## Honest limits

These are the known ways around the layers. Each one is real; none is fixed by wording.

The shell scan is a heuristic. It recognizes the write forms listed above only; renamed
binaries or aliases you define, interpreters (`node -e`, `python -c`, `perl -e`), `touch`,
`mkdir`, scripts that write files, `find -exec`/`xargs`, other wrappers (`zsh -c`,
`powershell -EncodedCommand`, `powershell` without `-c`/`-Command`), and git commands that
rewrite files but are not listed (`merge`, `rebase`, `pull`, `cherry-pick`, `revert`,
`clean`, `rm`, `mv`, `am`) get through and are caught, if at all, by `maestro audit verify`
later. It does not follow `cd` or expand variables: a relative target is resolved against
the session directory, so such a command is judged by the spelling it carries.

MCP write verbs outside the guard regex get through. An `mcp__*` tool is treated as a write
only when its name contains a known verb (write, edit, create, update, delete, remove, move,
rename, patch, insert, replace, append, upload, apply, save); any other name is allowed.
Another tool is guarded only when its name contains write, edit, patch, replace, create,
delete, remove, move, rename, insert or append and its input names a path under one of the
keys above; a tool that names its file under another key (`uri`, `filename`, …) gets
through. Such non-`mcp__` tools are guarded but leave no PostToolUse audit line, so a
permitted write through them shows as `UNATTRIBUTED` in `maestro audit verify`.

Hosts without PreToolUse have no tool policy at all. A host with no hooks installed, or with
no PreToolUse event, gets the behavioral and the after-the-fact audit layers only.

OpenCode is experimental: its plugin guard and audit go through `tool.execute.before` and
`tool.execute.after`, the payload mapping is an assumption, and it is contract-tested only.

A deleted or renamed hook config defeats the guard. If `.claude/settings.json` (or another
host's config) loses our entries, nothing is guarded; `maestro doctor` reports it as
`not-installed` or `broken`, but only when someone runs it.

The markdown files under `.maestro/` can be edited from the shell. The history hash chain
detects a hand edit of `state.json`, `history.jsonl` or `phases.json` (`TAMPER_DETECTED`)
and stored evidence is hash-checked, though code that recomputes the hashes can forge them
([integrity-limits.md](integrity-limits.md)), but prose files such as PLAN.md before the freeze, QUESTIONS.md or GOAL.md are not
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
