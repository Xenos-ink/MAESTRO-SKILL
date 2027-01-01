# Review gate

You never accept an executor's claim that it ran the tests, that the build passes or that it
stayed in scope. You check the real artifacts and run the project gates yourself. Source:
`lib/core/review.js`, `lib/commands/review.js`, `lib/commands/task.js`, `lib/core/evidence.js`.

## Review records

| Step | Command | What the CLI does itself |
|---|---|---|
| Actual diff | `maestro review diff <task-id> [--against-head]` | when the task has a captured `baseline_tree` (and `--against-head` is not passed), diffs `baseline_tree` against a temporary `git write-tree` snapshot of the current state (excluding `.maestro/` and out-of-scope untracked files) so staged, committed, working-tree and in-scope untracked edits are isolated to this task; with `--against-head` (or no `baseline_tree`), diffs against `HEAD` (or the index) plus in-scope untracked hunks; lists by name the paths the delegated runs touched outside the scope (the task record's `out_of_scope` set) and unexplained out-of-scope untracked paths; stores `diff.patch` and its sha256 |
| Verification | `maestro review verify <task-id>` | runs every contract field-7 command with the project root as cwd using `verification_shell` (`"default"` uses the system shell; `"pwsh"` runs `pwsh -NoProfile -NonInteractive -Command`, falling back to `powershell.exe` on Windows when `pwsh` is missing); stores `verify.log` with each command's `exit <code> <command>`, full `stdout:` and `stderr:` output (capped at 1 MiB combined per command, preserving the smaller stream intact when only one overflows), and a final `exit <overall>`; exit 1 and `VERIFY_FAILED` when any command fails |
| Diff + Verify combined | `maestro review gate <task-id> [--against-head]` | runs `review diff` then `review verify` in one call, recording both artifacts even if verify fails |
| Independent review | `maestro review independent <task-id> --reviewer <id> --report <file>` | stores the reviewer's report as `review.md`; refuses `REVIEWER_NOT_INDEPENDENT` when the reviewer equals the contract's `implementer` |
| Phase review | `maestro review phase <NN> --reviewer <id> --report <file>` | stores the phase-level independent review as `.maestro/evidence/<NN>/phase-review.md` (`PHASE_REVIEW`); refuses `REVIEWER_NOT_INDEPENDENT` if the reviewer implemented any task in phase `<NN>` |
| Group review | `maestro review group <name> --reviewer <id> --report <file>` | stores the group-level independent review as `.maestro/evidence/groups/<name>/review.md` (`GROUP_REVIEW`); refuses `REVIEWER_NOT_INDEPENDENT` if the reviewer implemented any task in any phase of group `<name>` |

## Effort-scaled review gates

The effective MAESTRO Effort level (`maestro effort [status]`, backed by
`.maestro/project/effort.json` and `EFFORT_CHANGED`, defaulting to `medium`) sets when
independent review is required; automated `diff`, `verify`, `PreToolUse` guards, plan
freeze, and `final_audit` stay enforced at every level:

| Effort | Required task artifacts (`task accept`) | Independent review gate (`phase close`) |
|---|---|---|
| `max` | `diff`, `verify`, `independent` | Per-task `maestro review independent` required before `task accept`; `phase close` promotes directly to `accepted` |
| `high` | `diff`, `verify` (`independent` optional per task) | Requires `maestro review phase <NN>` (or intact per-task `independent` review on every task in the phase) before `accepted` |
| `medium` (default) | `diff`, `verify` (`independent` optional per task) | Grouped phases hold in `under_review` until the final phase closes with `maestro review group <name>` (or per-task reviews on every task in the group); ungrouped phases act as single-phase groups requiring `maestro review phase <NN>` (D-002) |
| `low` | `diff`, `verify` (`independent` optional per task) | Phases hold in `under_review` until pre-delivery `maestro audit final` (`openCritical === 0` promotes them atomically to `accepted`) |

Under `high` and `medium`, if every task in a phase or review group already carries an
intact per-task `independent` review, that satisfies the phase/group gate (strictly
stronger than a single phase/group review). When a review finds defects in a phase held in
`under_review`, run `maestro phase rework <NN> --reason "<why>"` to clear its evidence and
review (and the enclosing group review, if grouped) and move `under_review -> rework`.

Per-task review steps (`review diff`, `review verify`, `review gate`, `review independent`)
and `maestro task accept` run only while the mission is `executing` and the task's phase is
`in_progress`; otherwise they are refused with `PLAN_NOT_APPROVED` before anything is read
or written (no review before execution, none after the phase evidence is recorded).
`maestro review phase <NN>` runs while `executing` (else `PLAN_NOT_APPROVED`) with phase
`<NN>` in `in_progress`, `evidence_collected`, or `under_review` (else
`ILLEGAL_TRANSITION`). `maestro review group <name>` runs while `executing` (else
`PLAN_NOT_APPROVED`) when at least one phase belongs to `<name>` (else `REVIEW_INCOMPLETE`)
and not all phases in the group are already `accepted` (else `ILLEGAL_TRANSITION`).

When all required artifacts are recorded (`diff`, `verify`, and `independent` in `max`;
`diff` and `verify` in `high`/`medium`/`low`), the task moves to `reviewed`. Then:

- `maestro task accept <task-id>`: refused with `REVIEW_INCOMPLETE` (naming the missing
  record), `VERIFY_FAILED` (the stored log does not end with `exit 0`), `NOT_DELEGATED`
  (the task never came back from a delegation) or `OUT_OF_SCOPE` (the task carries an
  `out_of_scope` path: a path a delegated run touched outside contract field 4 `scope`, or
  any path touched by a `--mode read-only` run). A record whose file changed since it was
  stored counts as missing. The flagged paths live on the task record
  (`.maestro/project/phases.json`), not only in a run's `dispatch.json`: every run adds
  its flagged paths, failed or completed, and a run that flags a path again refreshes
  that path's flag, so a later run that does not touch the path, a missing or an edited
  `dispatch.json` cannot clear the gate and a run that touches a resolved path flags it
  again. An `out_of_scope` path stays unresolved until `maestro task rework <task-id>`
  (which clears the set and `baseline_tree`) or an owner `maestro task recontract` that
  changes the contract and leaves the path inside the new scope: a path outside the scope
  needs the recontract to add that flagged path (a recontract adds flagged paths only, so
  any other widening is refused), while a `--mode read-only` flag on a path already inside
  the scope is resolved by any owner recontract, even one that only rewords the objective;
  the refusal names them. A task comes back from a delegation only through
  `maestro delegate`: the CLI route marks it `returned` when the relay completes; on the
  native route you run `maestro task returned <task-id> --report <the report path the
  brief names>` once the subagent has written that report (refused `NOT_DELEGATED` without
  the delegation and its brief, `REPORT_INVALID` for any other path). Reviewing a task you
  never delegated is possible, accepting it is not.
- `maestro task rework <task-id> --reason "<what failed>"`: clears the review records,
  `returned`, `out_of_scope`, and `baseline_tree`, and records which evidence caused this
  round's rework (`review.md`, `verify.log`, `diff.patch`); allowed from `reviewed` or
  from `delegated` when no live run exists for the task (`RUN_IN_FLIGHT`). The next
  delegate brief cites exactly that evidence, never a stale review.

## What you check, in order

1. **The diff.** Read the stored `diff.patch` (its size, the touched paths, then the hunks
   that matter). Every touched path must be inside contract field 4 `scope`; nothing from
   field 5 may be touched; no unrelated refactoring; the style matches. For a CLI run also
   compare `run/dispatch.json` HEAD before and after: a new commit by the executor is a
   change you did not ask for. The patch names the paths the runs touched outside the
   scope (the task record's `out_of_scope` set) and the untracked paths outside the scope
   that a run touched and that no owner attribution or accepted task explains: a touched
   path outside the scope (or any path touched by a `--mode read-only` run) blocks `task
   accept` with `OUT_OF_SCOPE` until rework or an owner recontract that leaves the path
   inside the new scope (a path outside the scope needs the recontract to add it). A file
   no run touched (the owner's own notes) is not listed and is not the executor's
   business; on the native route no run exists, so the files the subagent wrote are the
   ones `maestro audit verify` reports as `UNATTRIBUTED`.
2. **The gates, run by you.** `maestro review verify` (or `maestro review gate`) runs
   field 7 with the contract's `verification_shell` (`"default"` or `"pwsh"`). Also run
   the project's build or full test command yourself when the task could affect it, and
   keep its exit code. Read the real logs (`verify.log` — which holds each command's full
   stdout and stderr up to 1 MiB combined — and `run/stderr.txt`), not the executor's
   summary.
3. **Attribution.** `maestro audit verify` lists changed paths whose current content no
   audit line attributes (`UNATTRIBUTED <path>`): changes committed since `maestro init`,
   the working tree, and git-ignored files modified since then. A file rewritten after its
   audit line no longer matches the recorded content sha256 and is listed again. An audit
   line by actor `main` is never an attribution: a path whose current content only such a
   line records is listed `MAIN_WRITE <path>`. A tracked file flagged skip-worktree or
   assume-unchanged in the git index (hidden from `git status`) is listed
   `HIDDEN_FROM_GIT <path>`. An unexplained change blocks acceptance, and the CLI enforces it
   where it matters most: `maestro phase close` and `executing -> final_audit` run the same
   check and refuse `AUDIT_NOT_CLEAN` on any finding.
4. **The independent review, through a delegation (at the active effort's boundary).**
   Follow the effort table above (`max`: per-task via `maestro review independent <task-id>`;
   `high` or ungrouped `medium`: per-phase via `maestro review phase <NN>`; grouped `medium`:
   per-group via `maestro review group <name>` on the group's final phase; `low`: deferred
   to `final_audit` via `maestro audit final`). Never write the review yourself: fill in
   `templates/REVIEW-BRIEF.md` (the contract(s), `diff.patch`, `verify.log`, the PHASE
   file(s) and executor report(s)) and delegate it to a reviewer that is not an implementer
   (a specialized native subagent, read-only, or a different CLI engine in read-only mode),
   asking it to write its findings to a file, for example
   `.maestro/session/reviews/<id>.md`. The template fixes the `Verdict:` line, the
   severity/blocking findings table (a `critical` finding blocks acceptance) and the
   final-audit table keyed by `SC-NN`. Record it with the matching command (`review
   independent`, `review phase`, `review group`, or `audit final`).
   Reviewer ids are self-declared: the CLI only enforces reviewer != implementer, so the
   report counts as evidence only because another executor produced it
   ([integrity-limits.md](integrity-limits.md)).
5. **Decide.** Accept only when the diff is in scope, verification passed, attribution is
   clean and the reviewer raised no blocking finding. Otherwise rework with a precise
   reason and delegate the correction.

## Final Independent Audit

The same rule closes the mission. In state final_audit a reviewer that implemented no
accepted task audits the whole mission and writes its report; use the final-audit section
of `templates/REVIEW-BRIEF.md` (one `SC-NN | met / not met / manual | evidence path` row per
goal criterion), obtain it through a delegated review task as above, then record it with
`maestro audit final --report <file> --reviewer <id> --open-critical <n>` (copied to
`.maestro/project/FINAL-AUDIT.md`, `REVIEWER_NOT_INDEPENDENT` when the reviewer implemented
an accepted task). `final_audit -> reporting` needs that record with 0 open critical
findings (`AUDIT_MISSING`, `AUDIT_OPEN_CRITICAL`). The final report
`.maestro/project/FINAL-REPORT.md` must exist and be non-empty before archiving:
`maestro archive --reason final` (reporting -> archived) is refused with `REPORT_MISSING`
otherwise. Source: `lib/core/gates-final.js`, `lib/commands/audit.js`.

## Git note

When a task has a captured `baseline_tree` (written by `maestro delegate` via a temporary
`GIT_INDEX_FILE` without touching the real index or working tree), `maestro review diff`
isolates that task's changes even if other commits or staged changes happened before or
during it. Pass `--against-head` to diff against `HEAD` (or the index) instead. Review one
task before the next task changes the tree; if a task's diff mixes other changes, say so in
the review. When `git diff` fails (no git, not a repository) `maestro review diff` exits 1
with the reason, and the task cannot be accepted.

## Learning review

For automatic project-lesson confirmation, record an ordinary named review
after diff and passing verification. The reviewer name must differ from the
contract implementer. Names are self-declared and can be forged. The gate
cannot authenticate reviewer identity. An optional `review request` provides
a brief and structured disposition for the requested report.

A failed verification captures an English project candidate with the verify
log digest. Rework correlates the next attempt with the same candidate.
Passing verification alone leaves it unconfirmed. A current, distinct named
review with a passing verdict can confirm it. Raw logs, reports and rework
reasons are never copied into the learning journal. Learning failures do not
change review gate results.

Diff and verification record raw scope hashes. Learning confirmation checks
the current task, return, report, review sequence, scope and exact diff and
verification runs. Rework, recontracting and reruns require fresh review
evidence. Git redirection and configured conversion or filter drivers are
refused. See learning.md and integrity-limits.md for limits.
