# ADR-001: One CLI helper layer and a strict command contract

- **Status:** accepted
- **Domain:** architecture
- **Date:** 2026-12-24

## Context

The command layer has no single owner for its shared behaviour. The usage-error helper
exists in the core (`lib/core/state.js:81`) and in at least seven command modules
(`lib/commands/config.js:29`, `lib/commands/hooks.js:44`, `lib/commands/link.js:488`,
`lib/commands/monitor.js:70`, `lib/commands/setup.js:34`, `lib/commands/update.js:48`,
`lib/commands/uninstall.js:54`). The option parser is copied five times
(`lib/commands/review.js:21`, `lib/commands/memory.js:18`, `lib/commands/phase.js:23`,
`lib/commands/questions.js:20`, `lib/commands/task.js:46`). The exit-code mapping exists
twice (`lib/cli/main.js:61` and `lib/cli/wizard.js:295`), and a non-numeric return — which
includes a raw Promise — becomes exit 0 (`lib/cli/main.js:140`). `--version` bypasses the
documented `{ name, run }` contract (`lib/cli/main.js:117`), `monitor` exits the process
itself (`lib/commands/monitor.js:270`), a dead router branch promises a message that can
never print (`lib/cli/main.js:125`), per-command `--help` works on two commands only
(`lib/commands/monitor.js:94`, `lib/commands/setup.js:237`), `--json` is not a global flag
(`lib/cli/args.js:11`), JSON output is compact in some commands
(`lib/commands/restore.js:64`) and indented in others (`lib/commands/doctor.js:85`), a
refusal prints no JSON (`lib/commands/setup.js:126`, `lib/commands/restore.js:58`), and a
cancelled uninstall returns 1 (`lib/commands/uninstall.js:432`).

## Decision

Introduce one CLI helper module that owns the usage error, the option parser, the JSON
printer and the exit-code mapping, and require every command module to take `ctx`, honour
`--help`, return a number and never call `process.exit`; the registry rejects a module
that does not follow the shape.

Rejected alternative: keep the copies and fix them case by case. It leaves seven parsers
and eight usage-error helpers to drift, and it cannot make `--json` refusals uniform.

## Consequences

- Easier: one place to change an output shape, one place to change an exit code, a
  uniform `--help` and `--json` contract, and no silent exit 0 from an async command.
- Harder: every command module must be touched once, and the registry gains a shape check
  that can refuse a new module.
- Updates `03-design-patterns.md` (one owner per rule), `04-project-structure.md` (where
  a new command lives), `06-communication-and-contracts.md` (the command contract and the
  JSON refusal shape) and `07-engineering-standards.md` (coding standards).

## Approval

- **Approved by:** owner
- **Approval note:** Approved
