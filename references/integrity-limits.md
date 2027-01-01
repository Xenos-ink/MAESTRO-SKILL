# Integrity checks and their limits

What the CLI verifies on its own, and what it cannot prove. Read this before you tell the
owner that something is "guaranteed". Source: `lib/core/history.js`, `lib/core/phases.js`,
`lib/core/review.js`, `lib/core/gates-phases.js`,
`lib/core/gates-plan.js`, `lib/core/audit.js`, `lib/core/archive.js`,
`lib/delegation/dispatch.js`, `hooks/install.js`.

## What is checked

| Check | Where | Refusal |
|---|---|---|
| `state.json`, the `history.jsonl` hash chain and `phases.json` agree: every CLI write of `phases.json` records the sha256 of the bytes it wrote in `state.json` (`phases_sha256`) and in its own history event; `state.json` `history_seq` equals the seq of the last history line (= the line count), so dropped trailing lines are caught | every stateful command, first | `TAMPER_DETECTED` |
| PLAN.md and every PHASE-NN.md still match the hashes `maestro plan freeze` recorded (a phase file added or removed counts too) | every transition into executing, `maestro phase start`, `maestro phase evidence`, `maestro phase close` | `PLAN_CHANGED_AFTER_FREEZE` |
| no acceptance test lives under `.maestro/` or outside the project, judged by its real path (`fs.realpathSync.native`: symlinks, junctions, 8.3 short names); the resolved file is what gets hashed | `maestro phase start` | `TESTS_INVALID` |
| the acceptance tests still resolve to, and match, the files hashed at `maestro phase start` | `maestro phase evidence` (before and after it runs the commands), `maestro phase close` | `TESTS_CHANGED` |
| the phase's verification commands pass, run by the CLI itself; a caller's `--verify-log` is only an attachment | `maestro phase evidence` | `VERIFY_FAILED` |
| at least one task, every task accepted | `maestro phase close` | `NO_TASKS`, `EVIDENCE_MISSING` |
| the task came back from `maestro delegate` (status `returned`, set only by the CLI route on completion or by `maestro task returned` with the brief on disk and the report the brief named); `maestro task rework` clears the record, so a reworked task is delegated again before it can be accepted (delegating a reviewed task again also clears its old review) | `maestro task accept`, `maestro task returned` | `NOT_DELEGATED`, `REPORT_INVALID` |
| `maestro audit verify` is clean: no `UNATTRIBUTED`, `MAIN_WRITE`, `HIDDEN_FROM_GIT` or `SNAPSHOT_INVALID` finding (a verify that cannot run counts as not clean) | `maestro phase close`, `executing -> final_audit`, `maestro audit final`, `final_audit -> reporting`, `reporting -> archived` | `AUDIT_NOT_CLEAN` |
| hook removal or weakening (`maestro hooks remove`, `hooks restore`, `hooks install --advisory`) runs outside an agent session (no non-empty `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_THREAD_ID`, `KIMI_SESSION_ID`, `KIMI_CODE_SESSION_ID`, `KIMI_CODE_WORKSPACE_ID`, `ZCODE_SESSION`, `OPENCODE`, `MAESTRO_EXECUTOR_TOKEN`), unless the owner sets `MAESTRO_OWNER_TERMINAL=1` (logged) | `maestro hooks ...` | `OWNER_TERMINAL_REQUIRED` |
| a question marked resolved has its decision in `decisions.jsonl` | `maestro questions check`, `maestro plan approve` | `QUESTION_UNDECIDED` |
| task and review work only while executing with the task's phase in_progress | `maestro task add`, `maestro review ...`, `maestro task accept` | `PLAN_NOT_APPROVED` |
| an archive is used only if an `ARCHIVED` record in `.maestro/audit/audit.jsonl` names its sha256 | `maestro restore` | `ARCHIVE_UNRECORDED` |
| the hook backup still has the sha256 recorded at install | `maestro hooks restore` | `BACKUP_TAMPERED` |
| the relay root is not inside the project, and the relay matches its `UPSTREAM.json` sha256 | `maestro delegate` (CLI path) | `RELAY_ROOT_INSIDE_PROJECT`, `RELAY_UNVERIFIED` |
| every changed path has a non-`main` audit line recording its current content sha256; a line by actor `main` is never an attribution; no tracked file is flagged skip-worktree or assume-unchanged. Changed means, first, different from the content snapshot `maestro init` wrote to `.maestro/audit/snapshot.json` (sha256 of every file outside `.git/`, the root's `.maestro/` and the `.maestro/project/audit-ignore` entries, default `node_modules/`; size and mtime for a file over 20 MB), which does not ask git; and second, git's view (committed since `maestro init`, working tree, git-ignored files modified since then) run with replace refs, fsmonitor, the untracked cache, hooks, the system config and `GIT_CONFIG*` environment config all disabled | `maestro audit verify` | `UNATTRIBUTED`, `MAIN_WRITE`, `HIDDEN_FROM_GIT`, `SNAPSHOT_INVALID` (exit 1) |
| an honored relay-root override is shown, not only recorded | `maestro delegate` (CLI path) output | `RELAY ROOT OVERRIDE: <path>` line |

## Limits

**The hash chain detects naive edits, not forgeries.** A hand edit of `state.json`,
`history.jsonl` or `phases.json` is caught. Code that recomputes every hash (the chain,
`phases_sha256`, an archive's `item_sha` and its `ARCHIVED` line, an audit line's content
sha256) produces files that verify. No secret is possible on a local disk that the same
user can read, so the chain is tamper-evident against mistakes and casual edits, not
tamper-proof against a determined process. `history_seq` catches a truncated history whose
last sha was copied back into `state.json`, but not one where `history_seq` was edited
too. The same holds for `state.json` fields outside the chain (`frozen`, `audit_baseline`,
`history_seq`) and for the host records under `.maestro/host/`: the guard denies direct
writes to them, but a shell or an interpreter can still rewrite them. `previous_state` is
checked against the chain: while suspended it must equal the `from` of the transition into
suspended (`TAMPER_DETECTED` otherwise). A `state.json`
written by an earlier version without `history_seq` is refused `TAMPER_DETECTED`.

**The project lock covers transitions, history events and `phases.json` writes.**
`state.transition`, `history.appendEvent` and `phases.save` hold `.maestro/project/.lock`, so
parallel maestro commands no longer break the chain. The `state.json` rename is the commit
point of each write: `plan approve`/`freeze`/`revise` set the `plan` field in the
transition's own `state.json` write, and `phases.save` stages `phases.json.next` before the
commit and renames it after. On the next load a write a crashed command left half done is
recovered under the lock and recorded as a `RECOVERED` history event: one valid history
line past `history_seq` that chains onto `history_head` is removed (rolled back), and a
`phases.json.next` whose sha256 is the committed `phases_sha256` is renamed into place
(rolled forward) when the chain's last `phases_sha256` is that value too. Nothing else is
accepted: any other mismatch is still `TAMPER_DETECTED`. A crash between a recovery and its
`RECOVERED` append leaves a consistent project with no `RECOVERED` line. `phases.save`
recovers under the lock before it stages, and refuses `CONCURRENT_UPDATE` (exit 3, nothing
written; run the command again) when `phases.json` is no longer the bytes the command read,
so a stale store never overwrites another command's save.
`maestro audit final` (`lib/core/gates-final.js`) writes `state.json` a second time after
its event, from a read taken outside the lock. If another command commits in between, that
write moves `history_head` back one line, and the next load rolls the other command's
committed line back as interrupted (recorded only as `RECOVERED`). Do not run another
maestro command while `audit final` runs. Still not one step: `maestro audit final`, and
`task recontract` (`contract.rev-<n>.json` and the new `contract.json` are written before its
`phases.json` save); a crash there leaves a registered contract whose sha256 no longer
matches, refused `TAMPER_DETECTED` until the previous bytes (kept in `contract.rev-<n>.json`)
are put back.
A partly written last history line (a kill inside the append itself) is not repaired. A
reader that reads `state.json` and `history.jsonl` without the lock can, in a rare race,
still see a live writer's append as `TAMPER_DETECTED`; running the command again passes. A stale-lock break races only when
two commands find the same dead lock at the same instant. A waiter gives up after 10 s
(`LOCK_TIMEOUT`); a folder that refuses to create the lock (read-only, denied) fails at once
with its `EPERM`/`EACCES`. A lock whose pid still runs is broken after 60 s, and the holder
never refreshes it, so a locked step slower than 60 s (a gate's git audit on a huge tree) can
let a second writer in. The pid check works only on one machine: on a network or shared
folder, a lock held by a process on another host looks dead and is removed at once, so do
not run maestro on the same project from two machines.

**A custom share of the project folder is not resolved.** On Windows the guard classifies
an admin-share spelling (`\\<host>\X$\...`, `\\?\UNC\<host>\X$\...`) by its drive form, so
a CLI-only file reached that way is still `CLI_ONLY_FILE`. A share the user created (for
example `C:\Users` shared as `Users`, reached as `\\localhost\Users\...\.maestro\project\state.json`)
is not mapped back to its folder: it is classified `product`, so a subagent while executing,
or the main agent with the owner escape, can write a CLI-only file through it. The hash chain
still catches the result as `TAMPER_DETECTED`.

**Interpreters and variable paths are not seen before the fact.** A write made by
`node -e`, `python -c`, a script, or a shell command whose target is built from a variable
or a command substitution reaches the disk; the guard judges only the spelling it can read
([prevention-layers.md](prevention-layers.md)). What closes the gap after the fact is the
audit: such a write has no attribution, so `maestro phase close`, the move to
final_audit, `maestro audit final`, the move to reporting and the final archive refuse
`AUDIT_NOT_CLEAN` until a delegated executor rewrites the file or it is reverted. The same
holds for a file changed and then hidden from git: with
`git update-index --skip-worktree|--assume-unchanged` (`HIDDEN_FROM_GIT`), behind a
`git replace` ref, or behind a `core.fsmonitor` hook that reports no change. The content
snapshot sees those files without asking git, and the audit's own git calls ignore replace
refs and fsmonitor.

**Interpreter-level writes plus interpreter-level forging are not preventable without a
sandbox.** The guard denies the main agent's visible spellings of the forging steps:
running `hooks/core/maestro-hook.js` itself (`HOOK_ENTRY_INVOKED`), writing the CLI-only
files (`CLI_ONLY_FILE`), and the git commands that hide changes (`GIT_TAMPER`). A process
it starts (`node -e`, a script) is opaque: it can write product code and then spawn the
hook entry with a forged payload (the hook takes the actor from its stdin), append a line
to `changes.jsonl` with a subagent actor and the real content sha256, or rewrite
`.maestro/audit/snapshot.json` together with `audit_baseline.snapshot_sha256` in
`state.json`. All of these then verify. Only a sandbox or OS permissions would stop it.

**The content snapshot has its own bounds.** A file under an `audit-ignore` entry is
compared through git only; a file over 20 MB is compared by size and modification time,
so a rewrite that restores both is seen through git only. A project initialized before
round 3 has no pinned snapshot and is compared through git only. The snapshot is taken
once, at `maestro init`.

**The owner-terminal rule rests on environment markers.** `maestro hooks remove`,
`hooks restore` and `hooks install --advisory` refuse `OWNER_TERMINAL_REQUIRED` in an agent
session however the command line was spelled, because the CLI checks its own environment.
Claude Code's markers are known; those for the other hosts are best effort, and a process
that starts the CLI with a cleared environment (or with `MAESTRO_OWNER_TERMINAL=1`) is
judged an owner terminal. Every use of the escape is logged to `.maestro/audit/guard.log`.

**`maestro task returned` proves a delegation, not who wrote the report.** It needs a task
that `maestro delegate` moved to delegated and the report at the path its brief named, but
that path is under `.maestro/evidence/`, which you can write. What makes the report evidence
is the rest of the gate: the product changes must be attributed to a subagent or a CLI run
(`AUDIT_NOT_CLEAN` otherwise), and the review is your own `maestro review diff|verify` plus
an independent reviewer.

**An audit line's actor comes from the host.** A line counts as an attribution when its
actor is a subagent (the host's `agent_id`) or a CLI run (the executor token). A host that
puts an `agent_id` on a main-agent call, or does not mark subagents at all, weakens that
distinction. A change the owner makes through `MAESTRO_ALLOW_MAIN_WRITE` is recorded with
actor `main` and reported `MAIN_WRITE`; it blocks the close until it is reverted or
rewritten by an executor.

**The PHASE file contents are the owner's.** The CLI hashes the acceptance tests and runs
the verification commands the owner-approved PHASE file names. It cannot judge whether those
commands actually exercise the tests (a verification command `node -e "process.exit(0)"`
passes), so read the PHASE file's Verification commands before the owner approves the plan.

**Writes by other processes during a delegation window are attributed to that run.** A CLI
run's audit line lists every file whose content changed between the snapshot taken just
before the relay starts and the one taken just after it returns. Anything else that writes
in the project during that window (an editor, a watcher, another agent) is attributed to
the run's actor. Run delegations one at a time and keep other writers quiet while a run is
in flight.

**Ordinary reviewer ids are self-declared.** The ordinary review gate checks that the reviewer id
differs from the implementer id (the task's, or any accepted task's for the final audit).
It cannot prove who wrote a report. So never write the review yourself: obtain the
independent review through a delegation, a review task whose contract asks a read-only
reviewer (a specialized native subagent, or another CLI engine in read-only mode) to write
its report to a file. That report is evidence produced by another executor, not your own
words, and you record it with `maestro review independent` or `maestro audit final`.

**Content attribution has its own limits.** Git-ignored files count only when their
modification time is after the `maestro init` baseline (minus a 2-second tolerance for
coarse filesystem clocks); a forged timestamp hides one. A project without git has no
`maestro audit verify`, so its audit gate cannot pass: `maestro phase close` refuses
`AUDIT_NOT_CLEAN` there (fail closed). A line appended to `.maestro/audit/changes.jsonl` by
a shell or an interpreter, with a subagent actor and the file's real content sha256,
verifies like one the hook wrote; so does a line the real hook entry wrote from a payload
an interpreter fed it.

**Archives can be forged by recomputation, and replayed.** An archive whose every hash
and `ARCHIVED` record were recomputed by a process restores like a real one, and an older
recorded archive copied to a newer file name is picked first. Restore from the files only
when the history chain and `maestro status` agree with what you remember of the mission.

**The relay root override exists for tests.** `MAESTRO_RELAY_ROOT` outside the project is
honored, recorded as `relay_root_override` in `run/dispatch.json` and in the delegate
audit line, and printed in the delegate output as `RELAY ROOT OVERRIDE: <path>`; it is
verified against its own `UPSTREAM.json` only when it has one. A relay under that root is
trusted code: whatever it writes is attributed to the CLI run, and no gate refuses it.
Treat any printed override or `relay_root_override` in real evidence as a finding.

The tool-policy limits of the guard are in [prevention-layers.md](prevention-layers.md).

## Learning review attribution

Ordinary learning review compares the declared reviewer name with the
contract implementer name. Names are self-declared and can be forged. The
gate cannot authenticate reviewer identity or prove that a separate person or
agent performed the review. The task record binds the report to the contract,
attempt, raw scope snapshot and verification run.

The hook payload and local audit files have no cryptographic host
authentication. A same-user process can invoke the hook with fabricated
payloads, edit local files, change the executable, or disable hooks.
