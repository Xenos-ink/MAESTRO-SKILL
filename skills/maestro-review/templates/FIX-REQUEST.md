# Fix request — <YYYYMMDD-HHMM>

Folder: `.maestro/review/<YYYYMMDD-HHMM>/`

This folder holds the findings of a MAESTRO review. Fix them through `/maestro`, under
its normal gates: goal, plan, contracts, delegation, independent review, evidence. Do
not fix them by hand outside that mission, and do not edit the finding files to make a
problem disappear.

## Fix order

Fix in this order: severity (critical, high, medium, low), then id. One line per finding;
the list must agree with `INDEX.md`.

- F-NNN <severity> — <short title>

## Constraints

- A fix must not weaken or delete an existing test to make the finding go away.
- A fix must keep the behaviour that the finding's "Fix direction" preserves.
- A fix for a leaked secret must rotate it; removing the line is not enough.
- One finding may become one task, or a group of related findings one task; the plan
  states which.
- Re-run the finding's verification and record it as evidence; a fix without that proof
  is not done.

## Not verified (not findings)

Candidates the review could not prove against the code, each with the reason and every
secret or personal value redacted as in the findings. They are not findings: do not turn
one into a task without a fresh proof.

- none
