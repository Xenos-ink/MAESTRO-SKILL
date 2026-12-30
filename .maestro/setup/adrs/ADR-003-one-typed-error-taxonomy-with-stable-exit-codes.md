# ADR-003: One typed error taxonomy with stable exit codes

- **Status:** accepted
- **Domain:** architecture
- **Date:** 2026-12-24

## Context

The same condition is typed differently across layers. "No project initialized" is a
usage error in one place (`lib/core/state.js:105`) and a plain `Error` in another
(`lib/core/history.js:193`). Delegation throws `USAGE`
(`lib/delegation/capabilities.js:48`), gate errors (`lib/delegation/dispatch.js:98`) and
bare `Error`s (`lib/delegation/dispatch.js:186`). The CLI maps only `USAGE` and `GATE`
(`lib/cli/main.js:61`), so a bare `Error` becomes exit 1
(`lib/cli/main.js:71`) and a script cannot distinguish a typo from a crash. Failure
classes also use different conventions: archive and verify print a code word and return 1
(`lib/commands/archive.js:39`, `lib/commands/review.js:50`) while validators throw a gate
and exit 3 (`lib/core/findings.js:185`, `lib/core/setup.js:1035`), and a gate can be
downgraded to a warning (`lib/commands/hooks.js:231`).

## Decision

Define one taxonomy — `USAGE`, `GATE` and a runtime class — with a fixed exit code each,
require every throw site in the core, delegation and hooks to use it, and require a
machine-readable refusal when `--json` was requested.

Rejected alternative: keep the mapping in the CLI only. A throw site that does not
classify its error cannot be mapped correctly by any caller.

## Consequences

- Easier: a caller can branch on the exit code and on the code word; refusals are uniform
  for humans and for machines; a swallowed gate must still name its condition.
- Harder: every throw site is touched, and the JSON refusal shape becomes part of the
  contract.
- Updates `06-communication-and-contracts.md` (error handling strategy) and
  `08-architectural-constraints.md` (the exit-code constraint).

## Approval

- **Approved by:** owner
- **Approval note:** Approved
