# Layer Architecture

## Layer Responsibilities

| Layer | Responsibility | Must not |
|---|---|---|
| Entry (`bin/maestro.js`) | Install the stream guard and set the exit code (`bin/maestro.js:11`, `bin/maestro.js:18`) | Contain logic |
| CLI (`lib/cli/`) | Parse arguments, resolve the command, dispatch, map errors to exit codes, run interactive prompts | Read or write project state directly |
| Commands (`lib/commands/`) | Validate command input, call the core, render output | Write state files, spawn an engine, decide a lifecycle rule |
| Core (`lib/core/`) | Own the lifecycle state machine, the gates, every state file, evidence, audit, review, memory, archive, shelf and setup governance | Depend on any layer above it |
| Delegation (`lib/delegation/`) | Decide the executor, verify the relay, dispatch, collect the run result | Write state outside the core, depend on the command layer |
| Monitor (`lib/monitor/`) | Build the read model and render it in a terminal and on loopback | Write anything, decide anything |
| Hooks (`hooks/`) | Translate a host payload into a guard verdict and a host verdict into an exit code | Mutate state except through the core |
| Tests and scripts (`tests/`, `scripts/`) | Verify behaviour and the vendored tree | Ship in the runtime path |

The core is the only writer of `.maestro/project/*`. The current exceptions — commands
writing `session/current.json` (`lib/commands/session.js:258`,
`lib/commands/mission.js:264`) and `project/delegation.json`
(`lib/commands/session.js:195`) — are removed by the To-Be architecture.

## Dependency Rules

Allowed directions:

- Entry → CLI → Commands → Core.
- Commands → Delegation, Monitor, `hooks/install.js`, `hooks/doctor.js`.
- Delegation → Core. Monitor → Core. Hooks → Core.
- Core → Node builtins and its own siblings only (`lib/core/state.js:11`,
  `lib/core/history.js:23`).
- Every layer may use `lib/core/fsx.js`, `lib/core/paths.js` and `lib/core/run.js`.

Forbidden directions:

- Core must never require `lib/cli`, `lib/commands`, `lib/delegation`, `lib/monitor` or
  `hooks/`. This holds today and is a hard rule.
- Monitor must never require the command layer or write a file
  (`lib/monitor/safe.js:12`).
- Delegation must never require the command layer, and must not require the CLI layer:
  the current cycle (`lib/delegation/dispatch.js:59` → `lib/cli/wizard.js:26` →
  `lib/delegation/capabilities.js`) is a defect to remove.
- Commands must never write a state file, spawn an engine directly, or call
  `process.exit` (`lib/commands/monitor.js:270` is the defect to remove).
- No layer may read a project file except through the core (writers) or through the
  monitor's containment gate (readers, `lib/monitor/reader.js:13`); the monitor's
  architecture block (`lib/monitor/snapshot.js:19`) must go through a bounded adapter.
- The hook layer must never bypass the core to change state; its only writes are audit
  lines through the core (`hooks/core/guard.js:63`).

Review rule: before creating an integration between two components, check this table. A
new edge that is not listed needs an approved ADR.
