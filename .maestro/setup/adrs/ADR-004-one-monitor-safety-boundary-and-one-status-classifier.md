# ADR-004: One monitor safety boundary and one status classifier

- **Status:** accepted
- **Domain:** architecture
- **Date:** 2026-12-24

## Context

The monitor states two invariants and breaks both. `lib/monitor/safe.js:10` says every
read is bounded and `lib/monitor/reader.js:13` says every read goes through the
containment gate, yet the architecture block requires the core setup module
(`lib/monitor/snapshot.js:19`) and reads through helpers that use `lstatSync` plus an
unbounded `readFileSync` (`lib/core/setup.js:332`, `lib/core/setup.js:334`).
`lib/monitor/reader.js:5` says the monitor never uses the CLI's own loaders, which the
same require contradicts. Status classification exists three times and the copies
disagree: `lib/monitor/status.js:34` trims and lowercases, the terminal lowercases without
trimming (`lib/monitor/views.js:159`, `lib/monitor/layout.js:78`), the browser trims and
uses `phaseReview` (`lib/monitor/web-ui.js:977`), and phase progress is 50 in the terminal
(`lib/monitor/views.js:165`) against 0 or 100 in the browser
(`lib/monitor/web-ui.js:1003`). The web client re-implements the view layer inside a
2798-line module that also holds the shell and the stylesheet
(`lib/monitor/web-ui.js:14`, `lib/monitor/web-ui.js:40`, `lib/monitor/web-ui.js:743`,
`lib/monitor/web-ui.js:2798`), every poll rebuilds the whole snapshot
(`lib/monitor/snapshot.js:266`, `lib/monitor/web.js:87`), the absolute project root is
published (`lib/monitor/snapshot.js:685`, `lib/commands/monitor.js:277`), masking is a
fixed list of nine shapes (`lib/monitor/safe.js:45`) while briefs and plans are served
through it (`lib/monitor/tasks.js:155`, `lib/monitor/tasks.js:223`), and two helpers
insert raw HTML (`lib/monitor/web-ui.js:1213`, `lib/monitor/web-ui.js:1268`).

## Decision

Make `lib/monitor/safe.js` the only read path — including a bounded adapter for the setup
files — make `lib/monitor/status.js` the single status and progress classifier used by
both renderers, and move the shared view logic out of the web client so that the terminal
and the browser cannot disagree.

Rejected alternative: keep three classifiers and document the differences. Two monitors
that report different state for one project is a correctness defect, not a presentation
choice.

## Consequences

- Easier: one bounded, contained read path; one state vocabulary; one progress formula;
  no raw-HTML helper that depends on caller discipline.
- Harder: the web client must be restructured, and the setup-file adapter must reproduce
  the core's read semantics without writing.
- Updates `01-system-architecture.md` (the monitor boundary),
  `05-layer-architecture.md` (monitor reads only through its gate) and
  `07-engineering-standards.md` (security guidelines for the monitor).

## Approval

- **Approved by:** owner
- **Approval note:** اختار A مع اضافة بند الرجوع الي عند حصول تغيير قد يجعل التعديل ينحرف عن الهدف المراد الوصول اليه
