# Phases

A phase is an independent, verifiable objective, not a list of files or tasks. Its proof
is named before it starts.

| Phase | Objective | Proof |
|---|---|---|
| 01 | Build the delegation layer | relay tests |
| 02 | Memory system | restore tests |
| 03 | Review system | real review reports |
| 04 | Integration | integration tests |

## Sizing and order

A phase has one objective and one to five atomic tasks, and each task touches a few files.
Split a phase that needs more, or whose verification needs more than one feature to be
true. Order the phases by risk retired: phase 01 defines the tests, then the phase that
retires the largest risk or unknown, then its dependents. Each phase lists what it
depends on with a `Depends on: PHASE-NN | none` line under Scope, and each risk in
PLAN.md names the phase that retires it, or "accepted" with the owner's decision id.
Before the freeze, check that every phase can be verified by its own commands without a
later phase.

## The PHASE file

Template `templates/PHASE.md`. Required `##` sections (the CLI refuses a file missing one
with `PHASE_INVALID`): Objective, Scope, Out of scope, Owned files, Acceptance tests,
Verification commands, Atomic tasks, Evidence. An optional `## Review group` section (or
`--group <name>` on `maestro phase new` / `maestro phase revise`) assigns the phase to a
multi-phase review group used in `medium` effort; group names start with a letter or digit
and contain only letters, digits, `.`, `_`, or `-`. The status is kept by the CLI in
`.maestro/project/phases.json`, never in the markdown; checked boxes mean nothing to a gate.

Every phase also has a `## Goal criteria` section citing at least one `SC-NN` id from
GOAL.md, and every GOAL.md criterion is cited by at least one phase. `maestro goal check`
refuses `GOAL_UNTRACED` when a criterion is cited by no phase, or when a non-accepted
phase cites an unknown id or has no such section.

Register every phase during planning, before the freeze:
`maestro phase new NN --file <draft> [--group <name>]`. After `maestro plan freeze` it is
refused with `PLAN_FROZEN`.

## Acceptance tests come first

Acceptance tests are written before the phase is executed, not after.
`maestro phase start NN` refuses with `TESTS_MISSING` unless every path under
"Acceptance tests" exists on disk, and with `TESTS_INVALID` when a path lies under
`.maestro/` (acceptance tests are product files). The path is judged by where the file
really is: it is resolved with the real-path call of the operating system (symbolic links,
junctions and 8.3 short names such as `MAESTR~1` followed), and the resolved file must lie
inside the project and outside `.maestro/`, else `TESTS_INVALID`. The CLI records the
sha256 of that resolved file. `maestro phase evidence NN` re-hashes the tests before it runs
the verification commands and again after they ran, and `maestro phase close NN` re-hashes
them once more: a test changed (or re-pointed elsewhere) since the start refuses
`TESTS_CHANGED`, so a test can be neither weakened to make the phase pass nor swapped just
for the evidence run and put back before the close.

The plan freeze covers the PHASE files: after `maestro plan freeze`, a change to PLAN.md or
to any `.maestro/project/phases/PHASE-NN.md` (or a phase file added or removed) refuses the
transition into executing, `maestro phase start`, `maestro phase evidence` and
`maestro phase close` with `PLAN_CHANGED_AFTER_FREEZE`.

The tests are product files, so an executor writes them, never you. Plan it this way:

- The tests for phase NN+1 are an atomic task of phase NN (a test-writing task, heavy tier),
  and the reviewer confirms they fail for the missing behaviour before NN+1 starts.
- Phase 01 cannot get its tests from an earlier phase. Make phase 01 the test-definition
  phase: its tasks write the acceptance tests of the later phases, and its own "Acceptance
  tests" entry names a test file that already exists in the repository and must keep
  passing. If the repository has no test file at all, that is a decision for the owner:
  put it in QUESTIONS.md.
- Subagent writes to product files are allowed by the guard only while the mission is
  `executing` and a phase is `in_progress`, so no test can be written by an agent before
  execution starts.

## Running a phase

1. `maestro phase start NN`.
2. One contract per atomic task; `maestro task add NN <task-id> --contract <file>` (only
   while the mission is executing and phase NN is in_progress, else `PLAN_NOT_APPROVED`).
3. Delegate, collect, review, accept each task ([review-gate.md](review-gate.md)), all
   while the phase is in_progress. Every task goes through `maestro delegate` (on the native
   route followed by `maestro task returned <task-id> --report <the report path the brief
   names>`); `maestro task accept` refuses `NOT_DELEGATED` otherwise.
4. A phase is never complete because all tasks are checked. When every task is accepted,
   write the phase report from `templates/PHASE-REPORT.md` (Results, Tasks, Evidence
   references, Deviations, Known limits).
5. `maestro phase evidence NN --verify-log <log> --report <report>`. The CLI runs the
   PHASE file's "Verification commands" itself, from the project root, and stores THAT
   log as `.maestro/evidence/NN/verify.log`, one line per command and a final overall line:

   ```
   exit 0 node --test tests/delegation.test.js
   exit 0 npm test
   exit 0
   ```

   Any command that exits non-zero refuses `VERIFY_FAILED` and records nothing (the log is
   kept for diagnosis). An acceptance test that differs from its start hash, before or after
   the run, refuses `TESTS_CHANGED` and records nothing. A passing run for a phase with no
   accepted task refuses `NO_TASKS` and records nothing (no `verify.log` either): the phase
   stays in_progress, so you can still add, delegate and accept its tasks. Record the
   evidence only after the tasks are accepted; every task step (`task add`, `delegate`,
   `task returned`, review, `task accept`) needs the phase in_progress, so a task left open
   when the evidence is recorded can no longer be finished. The `--verify-log` you pass is
   stored only as the attachment `verify.caller.log`; it never satisfies the gate.
6. `maestro audit verify`, then `maestro phase close NN`; the close requires the freeze
   intact, the acceptance tests unchanged (`TESTS_CHANGED`), every task of the phase
   accepted and the intact CLI-run evidence (`EVIDENCE_MISSING`), at least one task
   (`NO_TASKS`), an unpaused guard (`GUARD_PAUSED`), and a clean `maestro audit verify`
   (`AUDIT_NOT_CLEAN`: any `UNATTRIBUTED`, `MAIN_WRITE` or `HIDDEN_FROM_GIT` path, or
   verify could not run). The acceptance tests themselves are product files, so their audit
   lines must come from the executor that wrote them.

## Effort-aware closing and rework

`accepted` strictly means reviewed-and-passed. How `maestro phase close NN` transitions
from `evidence_collected` depends on the effective MAESTRO Effort level (`maestro effort`,
`.maestro/project/effort.json`, default `medium`):

- `max`: promotes `under_review -> accepted` once all tasks already passed per-task
  `maestro review independent`.
- `high`: requires an intact `maestro review phase NN` (or per-task `independent` review on
  every task) before promoting to `accepted`.
- `medium`: phases sharing a `Review group` (`--group <name>`) hold in `under_review`
  until the final phase in the group closes; that close requires an intact
  `maestro review group <name>` (or per-task reviews on every task in the group),
  re-verifies waiting siblings' tests and evidence, and promotes the whole group to
  `accepted`. Ungrouped phases act as single-phase groups requiring
  `maestro review phase NN` (D-002).
- `low`: holds the phase in `under_review` until `maestro audit final` passes with zero
  open critical findings, which promotes pending `under_review` phases to `accepted`
  atomically.

If an independent phase/group review fails while a phase is held in `under_review`, run
`maestro phase rework NN --reason "<why>"`. It clears phase evidence, phase review, and any
enclosing group review atomically and moves `under_review -> rework`, ready for
`maestro phase start NN` to re-enter `in_progress`.

A closed checklist proves nothing, and neither does a log you wrote; only the verification
the CLI re-ran does.

Phase preparation and delegation use the shared bounded learning search. Consult
included brief guidance before searching again. Capture distinct failures with
safe English summaries and evidence digests. Independent review confirms fixes
through the existing review gate. Record application only when observed. Global
promotion and architectural acceptance remain owner decisions.
