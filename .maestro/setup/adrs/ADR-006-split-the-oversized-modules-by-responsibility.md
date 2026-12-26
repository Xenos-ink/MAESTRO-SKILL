# ADR-006: Split the oversized modules by responsibility

- **Status:** accepted
- **Domain:** architecture
- **Date:** 2026-12-24

## Context

Four modules carry more than one responsibility. `lib/core/setup.js` (1288 lines) mixes
scaffolding, `.git/info/exclude` editing (`lib/core/setup.js:221`), manifest validation,
compliance and ADR governance. `lib/core/phases.js` mixes two state machines, the
`phases.json` store (`lib/core/phases.js:159`), a markdown parser and the phase and task
commands (`lib/core/phases.js:793`). `lib/core/audit.js` also owns the active-run registry
(`lib/core/audit.js:59`) and the tree snapshot (`lib/core/audit.js:310`).
`lib/monitor/web-ui.js` holds the shell (`lib/monitor/web-ui.js:14`), the stylesheet
(`lib/monitor/web-ui.js:40`) and the client script (`lib/monitor/web-ui.js:743`) in one
2798-line module. Around them, dead exports read as contract
(`lib/core/state.js:163`, `lib/core/setup.js:1286`, `lib/monitor/views.js:1033`,
`lib/monitor/reader.js:247`, `hooks/core/events/monitor_activity.js:489`,
`hooks/core/guard.js:626`), comments state invariants the code does not keep
(`lib/core/memory.js:35`, `lib/core/history.js:13`, `lib/monitor/reader.js:5`), gate
registration depends on a filename pattern (`lib/core/state.js:61`,
`lib/core/gates-phases.js:13`), and `audit.findings` (`lib/core/audit.js:453`) collides in
name with the unrelated validator module `lib/core/findings.js`.

## Decision

Split each of these modules along its responsibilities — governance versus scaffolding,
store versus commands, registry versus snapshot, shell versus stylesheet versus client —
remove the dead exports, and make the comment invariants true or delete them; a gate module
must state its registration explicitly instead of relying on the filename scan.

Rejected alternative: leave the modules as they are and rely on review. The mixed
responsibilities are the reason the duplicated helpers and the false invariants survived.

## Consequences

- Easier: a change touches one responsibility, dead surface disappears, and the invariants
  in comments become checkable.
- Harder: a one-time refactor with a wide diff, and every import of a moved function must
  be updated; the gate registration change needs its own test.
- Updates `03-design-patterns.md` (one owner per rule), `04-project-structure.md` (where a
  new module lives) and `05-layer-architecture.md` (layer responsibilities).

## Approval

- **Approved by:** owner
- **Approval note:** اختار A مع اضافة بند الرجوع الي عند حصول تغيير قد يجعل التعديل ينحرف عن الهدف المراد الوصول اليه
