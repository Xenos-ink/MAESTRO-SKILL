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
  tool whose name contains a write verb anywhere (a case-insensitive substring, so
  `fileWrite`, `overwrite_file` and `writeFile` all count), any other tool whose name
  contains write, edit, patch, replace, create, delete, remove, move, rename, insert or
  append AND whose input names a path, and the shell tools. Read tools are never blocked.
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
  `MAIN_AGENT_PRODUCT_WRITE`, except scratch under the OS temp directory outside the
  project root (see Honest limits). The `.maestro/` boundary is the project root's own
  `.maestro/` only. The hooks and the CLI share one root rule: the nearest ancestor of the
  session directory whose `.maestro/` is a project's (it holds `project/state.json` or
  `project/history.jsonl`, as `maestro init` makes it), else the git toplevel, else the
  session directory. A bare or partial `.maestro/` (a planted `src/.maestro/`, even with
  the session directory inside `src/`) is not a root, and any `.maestro/` strictly between
  the root and a target is part of the target's path, so it is product code. A project
  nested inside another project (a monorepo parent with its own `.maestro/`) is judged at
  the nested project when the session directory is inside it: its plan gate and its
  CLI-only files apply, never the enclosing project's.
- Inside `.maestro/` writes are allowed, except the files only the CLI and the hooks write
  (`project/state.json`, `project/history.jsonl`, `project/decisions.jsonl`,
  `project/memory.json`, `project/phases.json`, `project/delegation.json`,
  `project/effort.json`, `project/guard-pause.json`, `project/audit-ignore` (what the audit's
  content snapshot skips is the owner's call), `session/current.json`,
  `session/active-runs.json`, `setup/manifest.json`, `setup/policy.json`,
  `setup/protection.json`, everything under `archive/`, `audit/`, `host/` and `shelves/`,
  and the raw relay output: every `run*` directory under `evidence/` at any depth, so `run/`
  and the renamed earlier output `run-<id>-previous/`): `CLI_ONLY_FILE`, for every actor.
  The ancestor directories of those CLI-only paths (`.maestro/project`, `.maestro/session`,
  `.maestro/evidence`, `.maestro/evidence/<NN>`, `.maestro/evidence/<NN>/<task>`) are
  CLI-only for delete, move and rename, so `rm -rf .maestro/project` and a move or copy
  into one are denied `CLI_ONLY_FILE` too.
- Hard links (every actor): a Write/Edit-class target is resolved with
  `fs.realpathSync.native`; when it is an existing file with more than one hard link the
  call is denied with `HARDLINK_TARGET`, even when every link is inside `.maestro/` (that
  cannot be proven cheaply). A hard link under `.maestro/` to a product file would
  otherwise let the Write tool change product code. A shell write (redirect, `tee`, `cp`
  destination, …) whose target is under `.maestro/` and is an existing file with more than
  one hard link is denied the same way.
- Shell heuristics. The shell scan protects the main agent, so it over-approximates: a
  false denial of an unusual harmless command is preferred to a missed write. Two passes
  read the same tables:
  - the segment pass lexes the command (quotes removed, so `re''move` is `remove`; heredoc
    bodies skipped) and checks each simple command;
  - the raw pass, run on every main-agent shell command, deletes every quote, backtick and
    caret, does not skip heredoc bodies, and checks the text again. No lexer state
    (quotes, comments, heredocs, escapes) can hide text from it: `# it's⏎echo x > f`,
    `echo it\'s; echo x > f`, `true # <<EOF⏎…`, `` echo `"; sc f x `` are all denied.
    The raw pass reads redirects and write commands inside quotes, comments and heredoc
    bodies too, so `echo "a > b"`, `git commit -m "fix; rm old"` or
    `node -e "[1].map(x => x)"` are denied.

  `; & | ( ) { }` and newlines separate commands (script blocks `&{…}`, `.{…}`, `%{…}` are
  scanned inside), and `$x = <command>` is read as `<command>`. Denied with a
  non-`.maestro` target:
  - redirects `>`, `>>`, `>|`, `&>`, `<>`, `>&file`, `N>`, `*>`, also glued to a word
    (`x=>f`, `a->f`); `2>&1`, `/dev/null`, `NUL` and `$null` are not targets;
  - `tee`, `sed -i` (also `--in-place` and its abbreviations such as `--in-pl`),
    `truncate`, `dd of=<f>`, `install <src> <dst>` (and `-t <dir>`), `rm`, `cp`
    (destination, or the `-t <dir>`), `mv` (source and destination), `ln` (both ends);
    GNU options are also read in a cluster (`-vt <dir>`, `-Dt <dir>`, `-tDIR`) and as an
    abbreviated long option (`--targ=<dir>`);
  - `robocopy <src> <dst>` and `xcopy <src> [<dst>]`: the second positional argument is the
    destination (the session directory when `xcopy` names none); `/MIR`, `/E`, `/Y`,
    `/LOG:f` and other `/` switches are not arguments;
  - archive extraction: `tar` when extracting (`-x` in an option cluster or the old-style
    first word such as `xf`, `--extract`, `--get`) writes every `-C`/`--directory` value,
    else the session directory; `unzip` writes its `-d` value, else the session directory;
    `Expand-Archive` writes its `-DestinationPath`, else the positional after the archive,
    else the session directory;
  - `Set-Content`, `Add-Content`, `Out-File`, `Tee-Object`, `Set-Item`, `Remove-Item`,
    `Copy-Item` (destination), `Move-Item` and `Rename-Item` (source and destination), with
    the path parameters `-Path`, `-LiteralPath`, `-PSPath`, `-LP`, `-FilePath`,
    `-Destination` matched by prefix (`-Pa`, `-Dest`) and in the colon form
    (`-PSPath:x`), and comma-separated path lists split; the aliases `sc`, `ac`, `copy`,
    `cpi`, `del`, `erase`, `ri`, `ren`, `rni`, `mi`, `move`, `ni`, `si` behave like their
    full names, and `cp`, `mv`, `rm` are read under both the GNU and the PowerShell rule
    (`cp -Destination f -Path x` is denied);
  - `New-Item`: `-Path` (or the first positional) joined with `-Name` (`-Path .maestro\notes
    -Name ..\..\src\x.js` is `src\x.js`), or `-Name` alone; with `-ItemType
    HardLink|SymbolicLink|Junction` also `-Value`/`-Target`, so a link is a write to both
    ends. For `-ItemType File`, `-Value` is content, not a target;
  - link creation: `mklink` (`/H`, `/J`, `/D` are switches; both ends are targets),
    `ln`, `fsutil hardlink create <new> <existing>`, `cp -l`, `cp --link` and any `cp`
    option cluster holding `l` (`cp -al`): denied when either end is a product path, so
    `cmd /c "mklink /J .maestro\j src && …"` and `cp -l src/app.js .maestro/notes/x` are
    denied;
  - `git apply`, `git restore`, `git checkout --`, `git checkout <ref>`,
    `git switch <ref>` (also with `-f`/`--force`), `git reset --hard|--merge|--keep`, and
    `git stash` except `stash list|show`, also after the global options `-C <dir>`,
    `-c k=v`, `--git-dir`, `--work-tree`, `--namespace`, `--config-env`,
    `--super-prefix`, `--attr-source`; `git checkout -b <new>` and `git switch -c <new>`
    without a start point only create a branch and are allowed;
  - wrappers, whose inner command is scanned with these same rules: `sh|bash -c '...'`
    (any `-…c` cluster such as `-lc`; `--` and other options after it are skipped),
    `cmd /c|/k|/r "..."` (also glued: `cmd /c"..."`), `powershell|pwsh -c|-Command|/c
    "..."`, and `powershell|pwsh -EncodedCommand|-enc|-e|-ec <base64>`, which is decoded
    (UTF-16LE) and scanned; an undecodable value is denied.
- A Codex command array (`["cp", ".maestro/it's.js", "src/app.js"]`) is scanned as a
  shell-quoted join (an element with whitespace or a shell metacharacter is
  double-quoted), never a bare join, so an apostrophe in an element cannot hide the rest.
- Hook management in a session is an allowlist: only `maestro hooks status` and
  `maestro hooks install` (any options except `--advisory`, e.g. `--host <id>`,
  `--dry-run`), as the whole command, are allowed. Any other command whose normalized text
  (quotes, backticks, carets and backslash escapes removed) contains the word `hooks`
  together with a maestro invocation (`maestro`, `node <path>/bin/maestro.js`), a variable
  (`$a`, `%A%`) or `xargs` is denied (`HOOK_SELF_REMOVE`), for every actor:
  `hooks re\move`, ``hooks re`move``, `cmd /c maestro hooks re^move`,
  `a=remove; maestro hooks $a`, `echo remove | xargs maestro hooks`,
  `maestro hooks $(echo remove)`, `& $m hooks remove`, and also a harmless
  `cd x && maestro hooks status` or `git diff $(…) -- hooks`.
- Dynamic maestro invocations (main agent): any simple command that names the maestro CLI
  (`maestro`, `bin/maestro.js`, or a glob that matches either) is denied with
  `HOOK_SELF_REMOVE` when any of its words is computed by the shell rather than literal —
  outside quotes a glob `* ? [`, `$`, a backtick, `( )`, `{ }`, `+`, `,`, `@`, `%`, `^`, `#`
  or a backslash before anything but a path character; inside double quotes `$`, a
  backtick or a backslash; a typographic quote or an unterminated quote anywhere — or when
  input is piped into it or it runs under `xargs`. So `node bin/maestro.js ho*s remove`,
  `hook? remove`, `printf "hooks\nremove" | xargs node bin/maestro.js`,
  `$a="hoo"+"ks"; node bin\maestro.js $a remove`, `node bin\maestro.js ("hoo"+"ks") remove`,
  `node bin/maestro.js $(printf hoo)ks remove` and `h${x}ooks` are all denied.
- One static maestro invocation is data, not shell syntax: a command line that is exactly
  one `maestro ...` or `node <path>/maestro.js ...` with no operator, redirect or dynamic
  word anywhere is allowed without the raw pass, so its single-quoted (or plain
  double-quoted) argument values may hold `>`, `;`, `|` or `->`
  (`maestro state transition analyzing --reason 'a > b; c'` is allowed). Its hook
  management is still judged by the allowlist above. Anything chained to it (`;`, `&&`,
  `|`, a redirect) makes the whole line go through the normal two-pass scan.
- Hook entry (main agent): any command naming `maestro-hook.js` (or `maestro-hook`, also
  with quotes, backticks, carets or backslashes inside, or a glob that matches it) is
  denied with `HOOK_ENTRY_INVOKED`. Only the host runs the hook entry; a payload fed to it
  by hand would forge an audit attribution. A harmless `grep maestro-hook …` is denied too.
- Git tampering (main agent), `GIT_TAMPER`: `git replace` (any form), `git config` that sets,
  unsets, adds, renames or edits anything (only `--get*`, `--list`/`-l`, `git config get|list`
  and a single-key read are allowed), `git update-index --skip-worktree|--assume-unchanged|
  --really-refresh`, `core.fsmonitor` or `core.hooksPath` given with `-c` or
  `--config-env`, and a `GIT_CONFIG*` environment assignment. These change how git reports
  the tree; the audit no longer trusts git for them anyway (layer 3).
- CLI delegation without `-d` (main agent and subagents), `CLI_DELEGATION_DISABLED`: while
  `.maestro/session/current.json` does not record `delegation: "cli"` (only `maestro -d`
  records it), a shell command that launches an engine CLI is denied: `claude`, `codex`,
  `kimi`, `opencode` or `zcode` (any path, `.exe`/`.cmd`/`.ps1`) with any argument other
  than a lone `--version`/`-v`/`-V`/`--help`/`-h`; the same engine through `npx`, `bunx`,
  `pnpx`, `pnpm dlx`, `yarn dlx` (`@openai/codex`, `@anthropic-ai/claude-code`,
  `opencode-ai`) or `Start-Process`/`start`; `node`/`bun`/`deno` running a delegate script
  (a path with `<name>-delegate/scripts/`, such as the vendored relays or another delegate
  skill, or a file named `relay.mjs` or `dispatch.mjs`); and any of these inside `sh -c`,
  `powershell -Command` or `cmd /c`. Reading those files and native subagent tools are not
  affected. A missing or unreadable session record counts as no `-d`. With `-d` the
  supported route is still `maestro delegate`.
- Direct engine launch with `-d` (main agent and subagents), `CLI_DIRECT_LAUNCH`: the same
  launches are denied under `-d` too; the only route to a CLI implementer is
  `maestro delegate --contract <file> --tier heavy` (never add `-d` yourself).
- Subagent launch (Task, Agent; every mode), `SUBAGENT_WITHOUT_BRIEF`: the tool input must
  name an existing `.maestro/evidence/<NN>/<task>/brief.md` or `.maestro/session/briefs/*.md`.
  Under `-d` a brief whose first line says `tier heavy` is denied `CLI_DELEGATION_REQUIRED`.
- Subagent product writes under `-d`, `CLI_DELEGATION_REQUIRED`: a subagent writes test
  files only; any other product file is coding for a CLI implementer.
- An unrecognized shell command is allowed.
- False denials. Because of the over-approximation you may be denied an unusual but
  harmless shell command (a commit message holding `;` or `>`, a `--reason` holding them in
  a chained command line, an inline script with `=>` or `>`, a `hooks` path next to a
  `$(…)`, a maestro argument holding `$` or a glob, a listing such as `unzip -l a.zip`,
  which is read as an extraction into the session directory). Run a maestro command with such text as
  its own tool call. Do not rephrase it to slip past the scan: use a read-only command, the
  Read/Grep tools, the Write tool for files under `.maestro/`, or delegate the step.
- Owner-terminal commands are also refused by the CLI itself (it holds however the command
  line was spelled): `maestro -d` (and the `delegate` command with `-d`) when CLI delegation is not
  already on, `maestro delegation native`, `maestro effort <level>` (and `--global`),
  `maestro guard pause`, `maestro guard resume`,
  `maestro hooks remove`, `maestro hooks restore`, `maestro hooks install --advisory`,
  `maestro setup protection on`, `maestro setup protection off`, `maestro --cli`,
  `maestro link`, `maestro unlink`, `maestro update`, `maestro uninstall`,
  `maestro mission shelve`, and `maestro mission resume` exit 3
  `OWNER_TERMINAL_REQUIRED` when the process
  runs inside an agent session, detected by any non-empty one of the environment markers
  `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_THREAD_ID`,
  `KIMI_SESSION_ID`, `KIMI_CODE_SESSION_ID`, `KIMI_CODE_WORKSPACE_ID`,
  `ZCODE_SESSION`, `OPENCODE` or `MAESTRO_EXECUTOR_TOKEN`. The owner runs
  them from their own terminal; `MAESTRO_OWNER_TERMINAL=1` is the owner's escape (logged
  to `guard.log` as `MAESTRO_OWNER_TERMINAL`), never yours to set. The guard also denies
  (`OWNER_ESCAPE`) a shell command that sets or names `MAESTRO_OWNER_TERMINAL`, and any
  shell command line that runs `maestro` with `-d`, `--delegate` or `delegation native`
  unless the whole line is one static maestro invocation. A lone invocation inherits the
  session markers, so the CLI refuses it itself. Gating the invocation, rather than
  enumerating the ways to clear a marker, covers `env -u`/`env -i` (also abbreviations
  and clusters), `NAME=`, `export -n`, `declare +x`/`typeset +x`, `unset` with globs,
  braces, backslashes, loops or a marker after another operand, `exec -c`, cmd `set`,
  PowerShell `$env:NAME = …`, `Remove-Item`/`Clear-Item Env:`, `gci env: | … | ri`,
  `[Environment]::SetEnvironmentVariable(...)`, and wrappers (`bash -c`, `cmd /c`,
  `Start-Process`). What remains is a script file or an interpreter the agent runs, whose
  contents the scan cannot see, and `sudo` on Linux and macOS (`env_reset` drops the
  markers): the honest limits below. CLI delegation is **terminal-only**: chat
  `/maestro -d` grants are retired/removed. The sole switch is
  `.maestro/project/delegation.json` (`set_by: "owner-terminal"`, backed by its chained
  `DELEGATION_ENABLED` event recording the file's sha256), which applies to every session
  until the owner runs `maestro delegation native` from their own terminal.
- **Guard pause boundaries** (`maestro guard pause` / `maestro guard resume`, owner-terminal
  only). For small standalone tweaks, the owner may pause enforcement from their own
  terminal, writing the CLI-only file `.maestro/project/guard-pause.json` backed by a
  hash-chained `GUARD_PAUSED` event (sha256 match). A `guard-pause.json` without a
  matching `GUARD_PAUSED` event is ignored. While a verified pause is active:
  - Lifted: product-write guards (`MAIN_AGENT_PRODUCT_WRITE`), `SUBAGENT_WITHOUT_BRIEF`,
    and delegation-mode checks (`CLI_DELEGATION_REQUIRED`, `CLI_DELEGATION_DISABLED`,
    `CLI_DIRECT_LAUNCH`).
  - Still enforced: `CLI_ONLY_FILE` (including `project/guard-pause.json`,
    `project/effort.json`, and `project/delegation.json`), `SETUP_PROTECTED`, `HARDLINK_TARGET`,
    `HOOK_ENTRY_INVOKED`, `HOOK_SELF_REMOVE`, `GIT_TAMPER`, `OWNER_ESCAPE`, and
    `OWNER_TERMINAL_REQUIRED` (so the agent cannot self-resume or tamper with state).
  - Audit: `post_tool_use` records `main` writes during a verified pause with actor
    `owner-bypass`. On `maestro guard resume`, changes since the pre-pause snapshot
    (`.maestro/audit/guard-pause-snapshot.json`) are attributed to actor `owner`,
    `GUARD_RESUMED` is appended, and the pause files are removed.
  - Lifecycle gates: `phase close`, `executing -> final_audit`, `maestro audit final`,
    `final_audit -> reporting`, and `reporting -> archived` / `archive --reason final`
    refuse `GUARD_PAUSED` (exit 3) until the owner runs `maestro guard resume`.
- **Effort tamper fallback (`project/effort.json`).** Only owner-terminal
  `maestro effort <level>` mutates `.maestro/project/effort.json` (read-only
  `maestro effort [status]` is allowed in agent sessions). Every write appends a
  hash-chained `EFFORT_CHANGED` event recording `data.effort_sha256`. When
  `project/effort.json` is missing, resolution silently falls back to global
  `config.json` `effort` or `medium` (`ignored: null`). When the file is corrupt,
  unbacked by `EFFORT_CHANGED`, or has a mismatched `effort_sha256` / level, it is
  ignored, surfaced via `ignored` in `maestro effort status`, and falls back to
  global `config.json` `effort` or `medium`.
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

Every deny and every escape is a line in `.maestro/audit/guard.log`, written only when the
project root already has a `.maestro/`: the hook never creates one (a payload without a
session directory, or one outside any project, is still judged, just not logged). When
the guard denies you, the answer is a delegation, never a workaround.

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
  path outside `.maestro/` and `.git/`. The primary check does not ask git: `maestro init`
  writes a content snapshot to `.maestro/audit/snapshot.json` (CLI-only; the sha256 of every
  file under the project root except `.git/` at any depth, the root's `.maestro/` and the
  entries of `.maestro/project/audit-ignore`, default `node_modules/`; a file over 20 MB is
  recorded by size and modification time instead) and pins its sha256 in `state.json`
  (`audit_baseline.snapshot_sha256`); verify compares it with the current tree, so a
  change git has been talked out of seeing (a replace ref, an fsmonitor hook, an index
  flag) is still listed, and a missing or altered snapshot is reported
  `SNAPSHOT_INVALID`. Secondary, git's view, run hardened (`GIT_NO_REPLACE_OBJECTS=1`,
  `GIT_CONFIG_NOSYSTEM=1`, no `GIT_CONFIG*` from the environment, `-c core.fsmonitor=false
  -c core.untrackedCache=false -c core.hooksPath=/dev/null`, the index refreshed first; the
  review's `git diff` runs the same way): files changed by commits since the baseline
  `maestro init` recorded in `state.json` (`audit_baseline`, the HEAD at init; every file of
  HEAD when there was no commit then), working-tree changes (`git status`, untracked files
  included), and git-ignored or excluded files whose modification time is no older than
  2 seconds before the baseline. A path is attributed only when its current content sha256
  (absent for a deleted file) equals a sha256 some audit line recorded for that path;
  naming the path is not enough. It prints `UNATTRIBUTED <path>` for every other one and
  exits 1. That catches a shell or MCP bypass after the fact, even one committed or hidden
  in an ignored file. Run it before accepting work. A clean verify gates `maestro phase
  close`, `executing -> final_audit`, `maestro audit final`, `final_audit -> reporting` and
  `reporting -> archived` (`AUDIT_NOT_CLEAN`). Limits: a file under an audit-ignore entry,
  or a file over 20 MB rewritten with its size and modification time restored, is seen only
  through git; a project initialized before this hardening has no snapshot and gets the
  git view only; a project without
  git cannot be verified; and like every command it first checks integrity, so a project
  whose `phases.json` was written before this hardening (no recorded `phases_sha256`) is
  refused with `TAMPER_DETECTED`.

## Honest limits

These are the known ways around the layers. Each one is real; none is fixed by wording.

The shell scan is a heuristic. It recognizes the write forms listed above only; renamed
binaries or aliases you define, interpreters (`node -e`, `python -c`, `perl -e`,
`[IO.File]::WriteAllText`), `touch`, `mkdir`, scripts that write files,
`find -exec`/`xargs` (except together with `hooks` or a maestro invocation), other
wrappers (`zsh -c`, `eval`, `iex`, `bash <<< '...'`, `echo '...' | bash`, `powershell`
without `-c`/`-Command`/`-EncodedCommand`, `-File`), `sed 's/x/y/w f'`, `patch`, and git
commands that rewrite files but are not listed (`merge`, `rebase`, `pull`, `cherry-pick`,
`revert`, `clean`, `rm`, `mv`, `am`, `checkout-index`, `update-index` without the hiding
flags, an alias defined with `-c alias.x=`), archive creation and other archivers (`tar -c`
and its `-f` file, `zip`, `Compress-Archive`, `7z`, `gunzip`, `bsdtar` by that name), and
`robocopy /LOG:<file>` get through and are caught, if at all, by
`maestro audit verify` later. It does not
follow `cd` or expand variables or command substitutions: a relative target is resolved
against the session directory, so such a command (`D=..; echo x > .maestro/$D/src/a.js`)
is judged by the spelling it carries. A maestro invocation whose command word itself is
computed (`$m ho*s remove` with `$m` holding `maestro`) names no maestro word and is not
caught by the dynamic-invocation rule; `OWNER_TERMINAL_REQUIRED` still stops it removing
the hooks, because that command does not clear the markers. For `-d` that backstop does
not hold when the same line clears them: the gate denies a computed word together with a
marker-clearing form it recognizes (`env -u`, `unset`, `export -n`, `declare +x`,
`Remove-Item Env:`, `$env:X =`, …), and any other such spelling is a documented limit
below. The raw pass and the round-3 rules (dynamic maestro
invocations, the hook entry, git tampering) run for the main agent only; a subagent or
CLI executor gets the segment pass, which a comment or an escaped quote can still
desynchronize. Hard links are checked for Write/Edit-class targets and for shell write
targets under `.maestro/`; a link created by an interpreter is not seen until such a write
touches it, and a shell write through a link whose name the scan cannot read gets through.

Downloads and deletes are read only in the forms the scan knows: `rm`, `rmdir`/`rd`,
`unlink`, `shred`, `Clear-Content`/`clc`, `curl -o`/`--output`/`--output-dir`/`-O`,
`wget` (its `-O`, `-P` or the current directory, and its log file) and
`Invoke-WebRequest`/`Invoke-RestMethod -OutFile`. Other downloaders and copiers (`scp`,
`rsync`, `aria2c`, `certutil -urlcache`, `bitsadmin`, `Start-BitsTransfer`, a
`Net.WebClient` call), a curl `-o` hidden in a cluster after an option that takes a value
(`-Xo f`), the other curl options that write a file (`-D`/`--dump-header`,
`-c`/`--cookie-jar`, `--libcurl`, `--trace`, `--trace-ascii`, `--stderr`, `--etag-save`,
`--hsts`, `--alt-svc`), and options read from a file (`curl -K`, `wget -e`, a `.curlrc`)
get through. A cmd switch-like name (`rmdir /name`) is read as a switch, not a path. Any
target that resolves, links followed, under the OS temp directory (`os.tmpdir()`) and
outside the project root is treated as scratch, not product code, so writes there are
allowed for every actor; a temp path that resolves back into the project is still guarded.
The path is judged when the command is scanned, so a link that the same command creates
first is not followed: `cp -s <proj>/src/a.js <tmp>/l.js; echo x > <tmp>/l.js` writes the
product file, and so does an archive member with an absolute path (`tar -xP`,
`--absolute-names`, `unzip -:`) extracted under temp or `.maestro/`. The temp directory is
the hook process's TEMP/TMP/TMPDIR, so a host whose temp variable names a broad folder
exempts everything under it outside the project.
A maestro or MAESTRO-SKILL word that is an operand of a command that only changes
directory, lists or reads (`cd`, `ls`, `dir`, `cat`, `type`, `head`, `tail`,
`Get-ChildItem`, `Get-Content`, ...) does not count as a maestro invocation; for the
readers and listers (everything but the `cd` family) only on a command line with no `|`,
`<`, `>`, `( )`, `{ }` or backtick, since their output could feed an interpreter
(`cat bin/maestro.js | node - …` is denied); a lone `%`
(git's `--format=%h`) is not read as a variable, only `%NAME%` is. Such a word after any
other command (`git -C …/MAESTRO-SKILL log -- hooks`) is still denied, and cmd's delayed
expansion (`!M! hooks remove`) is not read as a variable.
The subagent and CLI executor also get a raw scan when a backtick opens a comment
and quoting may be misread. These forms can still hide a write from the segment pass:
a backtick or `$( )` inside double quotes, and a backtick or `$( )` inside an unquoted
heredoc body or a PowerShell `@"…"@` here-string body. The main agent's raw pass denies them.
Two harmless forms are denied for the main agent as a fail-safe, because a possible quote
desync makes the raw pass keep an XML tag and read it as a redirect: a command with a
`<tag>` or `<a@b>` and a trailing `# comment` (`grep "<div>" f # note`,
`git commit --author="A <a@b>" -m x # note`), and a single-quoted PowerShell here-string
holding both a `<tag>` and an apostrophe (`@'⏎<div> it's⏎'@`). Drop the comment or write
the command another way.

Terminal-only delegation relies on `.maestro/project/delegation.json` backed by its
hash-chained `DELEGATION_ENABLED` event. Because the directory has no OS permission
boundary, a process started by the agent can still edit files or recompute the hash chain
(see [integrity-limits.md](integrity-limits.md)). Chat `/maestro -d` grants and session
attestations are retired/removed; only the owner's persistent terminal setting turns CLI
delegation on.

The project root is chosen from the session directory by a file test, not by proof. A
process that can write product files (a subagent while the phase is in progress, or an
interpreter) can create `<dir>/.maestro/project/state.json` inside the project; a later
session whose directory is inside `<dir>` then treats `<dir>` as its root, so
`<dir>/.maestro/**` is no longer product code for it and the enclosing project's plan gate
no longer applies there. The main agent cannot plant it with a guarded write (the target
is product code of the enclosing project), and `maestro audit verify` at the enclosing
root lists the planted files and every later write under `<dir>` as changed paths
(`UNATTRIBUTED` unless an audit line recorded their content). A target in a nested project addressed from
the enclosing project's directory (not from inside the nested one) is judged as the
enclosing project's product code, so a subagent of an executing enclosing project may
write it; the nested project's history chain detects a changed `state.json`,
`history.jsonl` or `phases.json` (`TAMPER_DETECTED`).

Interpreter-level writes combined with interpreter-level forging cannot be prevented
without a sandbox. A process the main agent starts (`node -e`, `python -c`, a script) can
write product code and then make the audit agree with it: spawn the hook entry itself with
a forged payload, append a line to `.maestro/audit/changes.jsonl`, or rewrite the content
snapshot together with the pinned sha256 in `state.json`. The guard denies the visible
spellings (`HOOK_ENTRY_INVOKED`, `CLI_ONLY_FILE`, `GIT_TAMPER`), but not what an
interpreter does inside its own process. The owner-terminal rule — for hook removal,
  update, uninstall, link, unlink, mission shelve/resume, `maestro --cli`, `maestro -d` and `maestro delegation native` —
  rests on environment markers: Claude Code's `CLAUDECODE` and `CLAUDE_CODE_ENTRYPOINT`
  are known; the markers for the other hosts are best effort. The guard denies any shell
  command line that runs the REAL `maestro` with `-d`/`--delegate`/`delegation native`
  unless it is one lone static invocation (the bare command, `npx maestro-skill`, or
  `node <the skill's>/bin/maestro.js` — a file merely named `maestro` is not the CLI and
  gets no exemption). It also decodes a PowerShell `-EncodedCommand`/`-enc`/`-e` payload
  (base64 UTF-16LE) and reads the common evaluator wrappers (`eval`, `source`, `.`,
  `dash`/`zsh`/`ksh`/`fish`, `iex`/`Invoke-Expression`, `[scriptblock]::Create`,
  `git -c alias.x='!…'`). That covers the common spellings only. Still judged an owner
  terminal: a command line that computes a command word or argument when the scan does
  not recognize its marker-clearing form, a script file the agent starts, a planted shell
  profile or `.claude/settings*.json` `env` (`NODE_OPTIONS=--require …`), an interpreter
  (`node -e "delete process.env.CLAUDECODE; …"`), or `sudo` on Linux and macOS
  (`env_reset`). The same interpreter can write `.maestro/project/delegation.json` or call
  `lib/commands/session.js` `enableOwner` directly. Every enable or disable through the
  CLI appends a hash-chained `DELEGATION_ENABLED`/`DELEGATION_DISABLED` event (setter,
  time, and the setting file's sha256); a setting file without a matching enable is
  ignored, and `maestro status`/`maestro session` name it as an unrecorded change.
  `enableOwner` itself writes the event, so an interpreter that calls it makes a visible
  enable. Recomputing the whole hash chain is still possible with local code
  ([integrity-limits.md](integrity-limits.md)).

MCP write verbs outside the guard list get through. An `mcp__*` tool is treated as a write
only when its name contains a known verb as a substring (write, edit, create, update,
delete, remove, move, rename, patch, insert, replace, append, upload, apply, save); any
other name (`put_file`, `copy_file`) is allowed. Because it is a substring, a read tool
whose name merely contains a verb (`get_credits` contains `edit`) is guarded too and may
be denied.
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

An active-run record is pruned by parent-PID liveness and expiry (`pid` and `expires_at`).
`maestro delegate` writes its own `pid` (`process.pid`) and an `expires_at` bound into
`.maestro/session/active-runs.json` under the project lock and removes the record in a
`finally` block. If the `maestro` process is killed hard (SIGKILL, closed terminal, Node
crash), `maestro run cleanup` (and live-run gates such as `guard pause`, `recontract`, and
`rework` from `delegated`) prune records whose parent `pid` is no longer alive or whose
`expires_at` has passed. Honest limits of parent-PID liveness: if the OS reuses a dead
parent's PID, a stale record can look live until `expires_at`; if a relay child survives
its killed parent as an orphan, the record is treated as stale even though the child may
still write; and legacy records without `pid` and `expires_at` stay treated as live until
removed manually.

Updates to `active-runs.json` run under the project lock (`withLock`), preventing lost
updates between concurrent `maestro delegate` / `maestro run cleanup` calls.

Kimi Code 2.5.3 does not load project hooks (live-verified 2026-11-18). It reads hooks
only from the user config `~/.kimi-code/config.toml`; the `.kimi-code/local.toml` that
`maestro hooks install --host kimi-code` writes is never run, so a Kimi session has no
tool policy and no PostToolUse audit lines: product and shell writes go through. The
installer prints a WARNING. User-scope hooks are an owner decision that MAESTRO does not
make; until then only the behavioral layer and `maestro audit verify` apply.

Hook prevention is not a sandbox. Hooks cannot stop every write: shell, MCP and
unmonitored tools can still change files. Real prevention needs a sandbox or OS
permissions, which MAESTRO does not provide.

Both learning stores are protected from direct tool writes, including by
executors and subagents. The guard checks project and configured global paths,
existing symlink aliases and ancestor operations. Use the learning CLI for
validated capture and management. The guard also refuses recognizable owner
learning commands in session shells, and the CLI checks the owner terminal
for owner-only actions. Shell scanning is heuristic. Arbitrary scripts,
unobserved tools, disabled hooks and processes running as the same OS user can
still modify files or alter their environment. Use OS permissions or a sandbox
when a stronger boundary is needed.
