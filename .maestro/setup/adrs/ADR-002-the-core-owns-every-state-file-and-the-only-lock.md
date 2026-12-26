# ADR-002: The core owns every state file and the only lock

- **Status:** accepted
- **Domain:** architecture
- **Date:** 2026-12-24

## Context

State is written outside the core. `lib/commands/session.js:258` and
`lib/commands/session.js:274` write `session/current.json`,
`lib/commands/mission.js:264` writes the same file through another command's helper, and
`lib/commands/session.js:195` writes `project/delegation.json`; no core module owns either
file. `maestro init` uses `process.cwd()` instead of the project-root rule
(`lib/commands/init.js:60`, `lib/core/paths.js:137`). A second lock implementation guards
the project registry (`lib/commands/hooks.js:104`, timeout constant at
`lib/commands/hooks.js:78`) next to the core lock (`lib/core/lock.js:105`). Decision ids
are minted from a line count in a module that requires no lock
(`lib/core/memory.js:93`, `lib/core/memory.js:97`) while the history sequence is minted
under `withLock` (`lib/core/history.js:190`), so two concurrent runs can write the same id
and `decisionFor` takes the last match (`lib/core/questions.js:120`). Two
integrity-bearing files are written non-atomically (`lib/core/audit.js:314`,
`lib/core/shelf.js:328`) against the `writeAtomic` convention (`lib/core/fsx.js:36`), and
one torn JSONL line makes every archive restore fail without a diagnostic
(`lib/core/fsx.js:65`, `lib/core/archive.js:333`, `lib/core/archive.js:358`) although the
sibling reader skips torn lines (`lib/core/audit.js:190`).

## Decision

Every state file, every id and every lock moves behind a core function: the core owns
`session/current.json`, `project/delegation.json` and the project registry, the single
`withLock` guards every write that mints an id or a sequence, every integrity-bearing
write uses the atomic writer, and one JSONL reader tolerates a torn line with a
diagnostic instead of throwing.

Rejected alternative: keep the command-layer writers and add a review rule. A rule that
is not enforced by the module boundary has already failed three times in this codebase.

## Consequences

- Easier: one lock, one id minter, one writer, one reader; a crash cannot leave a torn
  snapshot or a torn shelf manifest; a corrupt log line degrades one record instead of
  every restore.
- Harder: the core grows, and the command modules that write state must change to call it.
- Updates `01-system-architecture.md` (the state boundary), `05-layer-architecture.md`
  (commands must not write state) and `07-engineering-standards.md` (atomic writes and
  locked id minting).

## Approval

- **Approved by:** owner
- **Approval note:** Q-01 خيار A: يقبل ADR الذي تحتاجه كل مرحلة قبل بدايتها مباشرة — ابدأ التنفيذ وفق المعمارية المحددة ولقد اجبت على الاسئلة ال 3
