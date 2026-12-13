# Test report — <project> — <YYYYMMDD-HHMM>

**Run:** `.maestro/test/<YYYYMMDD-HHMM>/`
**Target:** <branch> at <commit>
**Executed:** <YYYY-MM-DD HH:MM> (local time)
**Environment:** <OS>, Node <version>, <runtime> <version>, <browser/driver> <version>

## Summary

| Category | Total | Passed | Failed | Blocked | Pending | Manual |
|---|---|---|---|---|---|---|
| Automated | 0 | 0 | 0 | 0 | 0 | 0 |
| UI | 0 | 0 | 0 | 0 | 0 | 0 |
| Manual | 0 | 0 | 0 | 0 | 0 | 0 |
| **All** | **0** | **0** | **0** | **0** | **0** | **0** |

The plan is `TEST-PLAN.md`; the automated detail is `AUTOMATED.md`; the UI detail is
`UI.md`; the user's steps are `MANUAL.md`.

## Results

| id | category | status | evidence | notes |
|---|---|---|---|---|
| S-NNN | Automated | passed | `evidence/AUTOMATED-S-NNN/output.log` | exact match |

## Automated

### S-NNN <title>

- Command: `<the exact command>`
- Exit code: <n>
- Observed: <the exact observable result>
- Expected (exact): <the scenario's expected result>
- Evidence: `evidence/AUTOMATED-S-NNN/output.log`
- Status: <passed | failed | blocked>

## UI

### S-NNN <title>

- Tool and launch: <driver> — `<the exact launch command>`
- Observed: <the exact screen, message or transcript>
- Expected (exact): <the scenario's expected result>
- Evidence: `evidence/UI-S-NNN/shot-01.png`
- Status: <passed | failed | blocked>

## Manual

### S-NNN <title>

- Status: manual (the user runs it from `MANUAL.md`)
- The user's recorded result: <empty until the user records it>

## Failed and blocked

<For each failed or blocked scenario: the id, what happened, the exact observed value,
the cause if known, and whether it is a product defect or a test defect. A scenario that
fails because the intended behaviour is not implemented is a product defect: it stays
`failed`, the expected result from intent is quoted unchanged, and it is handed to
`/maestro-review` or `/maestro`. Do not reclassify a failure to pass, and never edit the
expected result to match the observed value. Every known failure stays traceable: record
its S-id here, and state that the fix mission removes the known-failure mark of that
S-id and the test must then pass (a guard command that asserts the exact wrong value
exits non-zero once the defect is fixed).>

## Not covered

<Every area or scenario left out, and why. A run that covered everything says so.>

## Coverage

<The areas mapped, the points enumerated, the scenarios per category, the commands
run, and the tools detected.>
