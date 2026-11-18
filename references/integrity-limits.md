# Integrity checks and their limits

What the CLI verifies on its own, and what it cannot prove. Read this before you tell the
owner that something is "guaranteed". Source: `lib/core/history.js`, `lib/core/phases.js`,
`lib/core/gates-plan.js`, `lib/core/audit.js`, `lib/core/archive.js`,
`lib/delegation/dispatch.js`, `hooks/install.js`.

## What is checked

| Check | Where | Refusal |
|---|---|---|
| `state.json`, the `history.jsonl` hash chain and `phases.json` agree: every CLI write of `phases.json` records the sha256 of the bytes it wrote in `state.json` (`phases_sha256`) and in its own history event | every stateful command, first | `TAMPER_DETECTED` |
| PLAN.md and every PHASE-NN.md still match the hashes `maestro plan freeze` recorded (a phase file added or removed counts too) | every transition into executing, `maestro phase start`, `maestro phase evidence`, `maestro phase close` | `PLAN_CHANGED_AFTER_FREEZE` |
| no acceptance test lives under `.maestro/` | `maestro phase start` | `TESTS_INVALID` |
| the acceptance tests still match the hashes taken at `maestro phase start` | `maestro phase close` | `TESTS_CHANGED` |
| the phase's verification commands pass, run by the CLI itself; a caller's `--verify-log` is only an attachment | `maestro phase evidence` | `VERIFY_FAILED` |
| at least one task, every task accepted | `maestro phase close` | `NO_TASKS`, `EVIDENCE_MISSING` |
| a question marked resolved has its decision in `decisions.jsonl` | `maestro questions check`, `maestro plan approve` | `QUESTION_UNDECIDED` |
| task and review work only while executing with the task's phase in_progress | `maestro task add`, `maestro review ...`, `maestro task accept` | `PLAN_NOT_APPROVED` |
| an archive is used only if an `ARCHIVED` record in `.maestro/audit/audit.jsonl` names its sha256 | `maestro restore` | `ARCHIVE_UNRECORDED` |
| the hook backup still has the sha256 recorded at install | `maestro hooks restore` | `BACKUP_TAMPERED` |
| the relay root is not inside the project, and the relay matches its `UPSTREAM.json` sha256 | `maestro delegate` (CLI path) | `RELAY_ROOT_INSIDE_PROJECT`, `RELAY_UNVERIFIED` |
| every changed path (committed since `maestro init`, working tree, git-ignored files modified since then) has an audit line recording its current content sha256 | `maestro audit verify` | `UNATTRIBUTED` (exit 1) |

## Limits

**The hash chain detects naive edits, not forgeries.** A hand edit of `state.json`,
`history.jsonl` or `phases.json` is caught. Code that recomputes every hash (the chain,
`phases_sha256`, an archive's `item_sha` and its `ARCHIVED` line, an audit line's content
sha256) produces files that verify. No secret is possible on a local disk that the same
user can read, so the chain is tamper-evident against mistakes and casual edits, not
tamper-proof against a determined process. The same holds for `state.json` fields outside
the chain (`frozen`, `audit_baseline`) and for the host records under `.maestro/host/`:
the guard denies direct writes to them, but a shell or an interpreter can still rewrite
them.

**Writes by other processes during a delegation window are attributed to that run.** A CLI
run's audit line lists every file whose content changed between the snapshot taken just
before the relay starts and the one taken just after it returns. Anything else that writes
in the project during that window (an editor, a watcher, another agent) is attributed to
the run's actor. Run delegations one at a time and keep other writers quiet while a run is
in flight.

**Reviewer ids are self-declared.** The only rule the CLI enforces is that the reviewer id
differs from the implementer id (the task's, or any accepted task's for the final audit).
It cannot prove who wrote a report. So never write the review yourself: obtain the
independent review through a delegation, a review task whose contract asks a read-only
reviewer (a specialized native subagent, or another CLI engine in read-only mode) to write
its report to a file. That report is evidence produced by another executor, not your own
words, and you record it with `maestro review independent` or `maestro audit final`.

**Content attribution has its own limits.** Git-ignored files count only when their
modification time is after the `maestro init` baseline (minus a 2-second tolerance for
coarse filesystem clocks); a forged timestamp hides one. A project without git has no
`maestro audit verify`.

**The relay root override exists for tests.** `MAESTRO_RELAY_ROOT` outside the project is
honored and recorded as `relay_root_override` in `run/dispatch.json` and in the delegate
audit line; it is verified against its own `UPSTREAM.json` only when it has one. Treat any
`relay_root_override` in real evidence as a finding.

The tool-policy limits of the guard are in [prevention-layers.md](prevention-layers.md).
