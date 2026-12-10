# Review gate

You never accept an executor's claim that it ran the tests, that the build passes or that it
stayed in scope. You check the real artifacts and run the project gates yourself. Source:
`lib/core/review.js`, `lib/commands/review.js`, `lib/commands/task.js`.

## The three records

| Step | Command | What the CLI does itself |
|---|---|---|
| Actual diff | `maestro review diff <task-id>` | runs `git diff` in the project root; stores `diff.patch` and its sha256 |
| Verification | `maestro review verify <task-id>` | runs every contract field-7 command with the project root as cwd; stores `verify.log` (one `exit <code> <command>` line each, then `exit <overall>`); exit 1 and `VERIFY_FAILED` lines when any command fails |
| Independent review | `maestro review independent <task-id> --reviewer <id> --report <file>` | stores the reviewer's report as `review.md`; refuses `REVIEWER_NOT_INDEPENDENT` when the reviewer equals the contract's `implementer` |

Every review step, and `maestro task accept`, runs only while the mission is `executing`
and the task's phase is `in_progress`; otherwise it is refused with `PLAN_NOT_APPROVED`
before anything is read or written (no review before execution, none after the phase
evidence is recorded).

When all three are recorded the task moves to `reviewed`. Then:

- `maestro task accept <task-id>`: refused with `REVIEW_INCOMPLETE` (naming the missing
  record), `VERIFY_FAILED` (the stored log does not end with `exit 0`) or `NOT_DELEGATED`
  (the task never came back from a delegation). A record whose file changed since it was
  stored counts as missing. A task comes back from a delegation only through
  `maestro delegate`: the CLI route marks it `returned` when the relay completes; on the
  native route you run `maestro task returned <task-id> --report <the report path the
  brief names>` once the subagent has written that report (refused `NOT_DELEGATED` without
  the delegation and its brief, `REPORT_INVALID` for any other path). Reviewing a task you
  never delegated is possible, accepting it is not.
- `maestro task rework <task-id> --reason "<what failed>"`: clears the review records and
  records which evidence caused this round's rework (`review.md`, `verify.log`,
  `diff.patch`); the next delegate brief cites exactly that evidence, never a stale review.
  The task must be delegated and reviewed again.

## What you check, in order

1. **The diff.** Read the stored `diff.patch` (its size, the touched paths, then the hunks
   that matter). Every touched path must be inside contract field 4 `scope`; nothing from
   field 5 may be touched; no unrelated refactoring; the style matches. For a CLI run also
   compare `run/dispatch.json` HEAD before and after: a new commit by the executor is a
   change you did not ask for.
2. **The gates, run by you.** `maestro review verify` runs field 7. Also run the project's
   build or full test command yourself when the task could affect it, and keep its exit
   code. Read the real logs (`verify.log`, `run/stderr.txt`), not the executor's summary.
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
4. **The independent review, through a delegation.** Obtain it as a review task, never by
   writing it yourself: fill in `templates/REVIEW-BRIEF.md` (the contract, `diff.patch`,
   `verify.log`, the PHASE file and the executor's report) and delegate it to a reviewer
   that is not the implementer (a specialized native subagent, read-only, or a different
   CLI engine in read-only mode), asking it to write its findings to a file, for example
   `.maestro/session/reviews/<task-id>.md`. The template fixes the `Verdict:` line, the
   severity/blocking findings table (a `critical` finding blocks acceptance) and the
   final-audit table keyed by `SC-NN`. Record it with
   `maestro review independent <task-id> --reviewer <its id> --report <that file>`.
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

`maestro review diff` stores the whole working-tree diff against the index. Review one
task before the next task changes the tree; if a task's diff mixes other changes, say so in
the review. When `git diff` fails (no git, not a repository) `maestro review diff` exits 1
with the reason, and the task cannot be accepted.
