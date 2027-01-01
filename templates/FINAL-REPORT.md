# FINAL REPORT — <mission title>

<!-- Write to .maestro/project/FINAL-REPORT.md while the mission state is
reporting, after the final independent audit. Then run
`maestro archive --reason final` (it performs reporting -> archived itself; never
`maestro state transition archived`). Reference evidence by path; do not paste logs. -->

## Results
- <what the mission delivered, one line per GOAL.md success criterion>

| Success criterion (GOAL.md) | Result | Evidence |
|---|---|---|
| <criterion> | met / not met | <path to the verify log, report or test output> |

## Phases
| Phase | Objective | Status | Phase report |
|---|---|---|---|
| 01 | <objective> | accepted | .maestro/evidence/01/PHASE-REPORT.md |

## Evidence references
- Final audit: .maestro/project/FINAL-AUDIT.md (reviewer: <id>; findings by severity)
- Full test run by the main agent: <path to the log> (ends with `exit 0`)
- Decision log: .maestro/project/decisions.jsonl
- History: .maestro/project/history.jsonl (head <sha>)
- Audit: `maestro audit verify` output: <all attributed / list>

## Learning
Reference relevant lessons and evidence digests. Stored learning prose is
English only. Use `maestro learning` / `maestro_memory_search` for guidance.
Leave pending global proposals to owner review.

## Deviations
- <deviation from the frozen plan, why, and who decided; or "none">

## Known limits
- <what is not proven, not covered, or only contract-tested; or "none">
- <open findings from the final audit that the owner accepted, with the decision id>
