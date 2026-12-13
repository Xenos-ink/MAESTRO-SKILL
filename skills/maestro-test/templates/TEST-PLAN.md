# Test plan — <project> — <YYYYMMDD-HHMM>

**Run:** `.maestro/test/<YYYYMMDD-HHMM>/`
**Project:** <project name>
**Target:** <branch> at <commit>
**Created:** <YYYY-MM-DD HH:MM> (local time)
**Validator:** `maestro testplan check .maestro/test/<YYYYMMDD-HHMM>/TEST-PLAN.md`

## How this plan was built

The code was mapped first (entry points, public functions, CLI commands, routes, UI
screens, state transitions, error paths, boundaries, existing tests). Every testable
point became one or more scenarios, each with a stable id `S-NNN`, one category, one
path / entry point, exact preconditions, synthetic test data, numbered steps, one exact
expected result, the evidence it leaves, and a status. Each scenario is written from
`templates/SCENARIO.md`; no placeholder is left in a filled scenario. Every expected
result comes from the intended behaviour (the README and docs, the contract or types,
`GOAL.md`, the user's words, an existing passing test), never from running the current
code; a scenario that fails because the product is wrong stays `failed` and is handed to
`/maestro-review` or `/maestro`.

## Categories

| Category | Meaning | Who runs it | Record |
|---|---|---|---|
| Automated | A code test decides it without a human and without the full program. | this skill | AUTOMATED.md; results in REPORT.md |
| UI | It needs the running program, driven through a browser, desktop or terminal tool. | this skill | UI.md; results in REPORT.md |
| Manual | No available tool can drive it, or it needs a human judgement or the real world. | the user | MANUAL.md; results in REPORT.md |

## Status values

`pending` — not run yet. `passed` — ran and matched the exact expected result.
`failed` — ran and differed (the report has the observed value). `blocked` — could not
run (the report has the cause). `manual` — handed to the user in MANUAL.md.

## Scenario index

| id | category | title | status |
|---|---|---|---|
