# PHASE-NN — <title>

<!-- Register with `maestro phase new <NN> --file <this file> [--group <name>]`
before `maestro plan freeze`. `maestro phase start <NN>` refuses (TESTS_MISSING)
unless every path under "Acceptance tests" exists on disk, and records their
sha256. List paths one per item, relative to the project root, backticks
optional. Status lives in .maestro/project/phases.json, never in this file.
`## Review group` is optional: in `medium` effort, phases sharing a group name
hold in `under_review` until the final phase closes and share one
`maestro review group <name>` review; ungrouped phases act as single-phase
groups requiring `maestro review phase <NN>` (D-002). Leave `## Review group`
empty (or omit it) if not grouped — do not place comments inside that section,
as the first non-empty line is parsed as the group id. -->

## Objective
<What this phase delivers, in one or two sentences.>

## Goal criteria
- SC-NN: <the GOAL.md success criterion this phase serves>

## Scope
- <what is in scope>
- Depends on: PHASE-NN | none

## Out of scope
- <what is deliberately excluded>

## Owned files
- <path/of/a/file/this/phase/owns>

## Acceptance tests
- <tests/path/to/acceptance.test.js>

## Verification commands
- <node --test tests/path/to/acceptance.test.js>

## Atomic tasks
- <t1>: <one task, one contract>

## Evidence
- .maestro/evidence/<NN>/

## Review group

