# Phases

A phase is an independent, verifiable objective, not a list of files or tasks. Its proof
is named before it starts.

| Phase | Objective | Proof |
|---|---|---|
| 01 | Build the delegation layer | relay tests |
| 02 | Memory system | restore tests |
| 03 | Review system | real review reports |
| 04 | Integration | integration tests |

## The PHASE file

Template `templates/PHASE.md`. Required `##` sections (the CLI refuses a file missing one
with `PHASE_INVALID`): Objective, Scope, Out of scope, Owned files, Acceptance tests,
Verification commands, Atomic tasks, Evidence. The status is kept by the CLI in
`.maestro/project/phases.json`, never in the markdown; checked boxes mean nothing to a gate.

Register every phase during planning, before the freeze:
`maestro phase new NN --file <draft>`. After `maestro plan freeze` it is refused with
`PLAN_FROZEN`.

## Acceptance tests come first

Acceptance tests are written before the phase is executed, not after.
`maestro phase start NN` refuses with `TESTS_MISSING` unless every path under
"Acceptance tests" exists on disk, and it records their sha256.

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
2. One contract per atomic task; `maestro task add NN <task-id> --contract <file>`.
3. Delegate, collect, review, accept each task ([review-gate.md](review-gate.md)).
4. A phase is never complete because all tasks are checked. When every task is accepted,
   run the phase's verification commands yourself and write the verify log, one line per
   command and a final overall line:

   ```
   exit 0 node --test tests/delegation.test.js
   exit 0 npm test
   exit 0
   ```

   The last line must be exactly `exit 0`; it is `exit 1` when any command failed. Write
   the log under `.maestro/evidence/NN/` from the real exit codes you observed.
5. Write the phase report from `templates/PHASE-REPORT.md` (Results, Tasks, Evidence
   references, Deviations, Known limits).
6. `maestro phase evidence NN --verify-log <log> --report <report>`; the CLI stores both
   with their hashes and refuses a log whose last line is not `exit 0` (`VERIFY_FAILED`).
7. `maestro phase close NN`; it requires every task of the phase accepted and the intact
   evidence record (`EVIDENCE_MISSING` otherwise).

This is stricter than orvex: a closed checklist proves nothing; only the evidence you
re-ran does.
