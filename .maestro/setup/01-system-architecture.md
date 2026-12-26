# System Architecture

## System Architecture

### Architectural style

MAESTRO-SKILL is a **layered modular monolith that runs as one Node.js process**, with two
deliberate boundary adapters: the host-hook adapter that lets an agent host call the
guard, and the vendored relay that lets a task run on an external engine CLI. The style
is kept because the product is a local developer tool: it must start in milliseconds, work
offline, keep its state in files a human can read and diff, and refuse an action with a
precise reason. A service-oriented or event-driven split would add process and network
boundaries the product does not need.

The layers are: entry and CLI (`bin/maestro.js`, `lib/cli/`), commands
(`lib/commands/`), domain core (`lib/core/`), and the three satellite layers delegation
(`lib/delegation/`), monitor (`lib/monitor/`) and host hooks (`hooks/`). The core is the
only layer that owns state; every other layer calls down into it.

### Components and responsibilities

| Component | Responsibility | Owns | Does not own |
|---|---|---|---|
| `bin/maestro.js` | Process entry: install the stream guard and set the exit code from `run()` (`bin/maestro.js:11`, `bin/maestro.js:18`) | The process exit code | Argument parsing, command logic |
| `lib/cli/` | Argument parsing (`lib/cli/args.js:15`), command registry (`lib/cli/registry.js:14`), dispatch (`lib/cli/main.js:139`), exit-code mapping (`lib/cli/main.js:61`), interactive wizard (`lib/cli/wizard.js:295`) | The command surface and the exit-code contract | Business rules, state |
| `lib/commands/` | One module per command: parse its own arguments, call the core, print its own output (`lib/commands/state.js:35`) | Command-level input validation and output | State files, lifecycle rules |
| `lib/core/` | Lifecycle state machine and gates (`lib/core/state.js:31`, `lib/core/state.js:51`), typed refusals (`lib/core/history.js:29`), atomic persistence (`lib/core/fsx.js:36`), project lock (`lib/core/lock.js:105`), evidence, audit, review, memory, archive, shelf, setup governance (`lib/core/setup.js:519`) | Every state file and every lifecycle rule | Presentation, host protocols |
| `lib/delegation/` | Engine capability table (`lib/delegation/capabilities.js:28`), tier decision (`lib/delegation/tiers.js:39`), dispatch with a verified relay (`lib/delegation/dispatch.js:120`, `lib/delegation/dispatch.js:337`) | The contract with an external engine CLI | The task's content, the lifecycle state |
| `lib/monitor/` | Read-only snapshot (`lib/monitor/snapshot.js:21`), safety boundary (`lib/monitor/safe.js:12`), terminal renderer (`lib/monitor/terminal.js:141`), loopback web server (`lib/monitor/web.js:17`, `lib/monitor/web.js:165`) | Presentation of the read model | Any write, any lifecycle decision |
| `hooks/` | Host adapter: one entry point (`hooks/core/maestro-hook.js:7`), event handlers (`hooks/core/maestro-hook.js:72`), the guard (`hooks/core/guard.js:385`), per-host install and doctor (`hooks/install.js:47`, `hooks/doctor.js:64`) | The host protocol and the guard verdict | State mutation beyond the audit log |
| `delegates/` | Vendored relay and discovery scripts, pinned by `delegates/UPSTREAM.json:25` | The engine-side adapter | Project state |
| `tests/`, `scripts/` | `node:test` suites and the runner (`scripts/run-tests.js:63`), delegate verification (`scripts/verify-delegates.js:53`) | Verification | Product behaviour |

### Boundaries

- **Host boundary.** A host agent talks to `hooks/core/maestro-hook.js` over stdin JSON
  and receives a host-specific verdict plus an exit code (`hooks/core/maestro-hook.js:30`,
  `hooks/core/emit.js:35`, `hooks/core/emit.js:53`). Nothing else in the product may
  assume a host's payload shape.
- **Engine boundary.** Only `lib/delegation/dispatch.js` spawns an engine relay
  (`lib/delegation/dispatch.js:354`), always without a shell
  (`lib/delegation/dispatch.js:361`) and always after a hash check
  (`lib/delegation/dispatch.js:120`).
- **State boundary.** Only `lib/core/` writes `.maestro/project/*`. The monitor reads
  through its own containment gate (`lib/monitor/reader.js:13`).
- **Network boundary.** The only listener is the loopback monitor
  (`lib/monitor/web.js:17`, `lib/monitor/web.js:165`).
- **Governance boundary.** `.maestro/setup/` is written by the `maestro setup` CLI and,
  while the manifest is not active, by the main agent; protection refuses subagent and
  executor writes always (`hooks/core/guard.js:429`).

## Architectural Diagrams

Component dependency direction as it is today, with the two edges the To-Be architecture
removes (the delegation/CLI cycle and the command-layer state writes):

```mermaid
flowchart TD
  Host[Host agent] -->|stdin JSON| Hook[hooks/core/maestro-hook.js]
  Hook --> Guard[hooks/core/guard.js]
  Hook --> Events[hooks/core/events/*]
  Guard --> Core[lib/core]
  Events --> Core
  Bin[bin/maestro.js] --> CLI[lib/cli]
  CLI --> Cmd[lib/commands]
  Cmd --> Core
  Cmd --> Del[lib/delegation]
  Cmd --> Mon[lib/monitor]
  Cmd --> Install[hooks/install.js + hooks/doctor.js]
  Del --> Core
  Mon --> Core
  Core --> State[(.maestro/ files)]
  Del -->|spawnSync, shell false| Relay[vendored relay]
  Relay --> Engine[engine CLI]
  Mon -->|127.0.0.1| Browser[Browser]
```

Delegation data flow, from a brief to an accepted task:

```mermaid
sequenceDiagram
  participant C as lib/commands/delegate.js
  participant D as lib/delegation/dispatch.js
  participant K as lib/core
  participant R as vendored relay
  C->>K: task + contract scope
  C->>D: dispatch(root, task, brief, scope)
  D->>D: verify relay sha256 against UPSTREAM.json
  D->>K: snapshot tree (before)
  D->>R: spawn node relay.mjs --brief ... --cd root --out-dir run
  R-->>D: result.json + stdout.txt + stderr.txt
  D->>K: snapshot tree (after), append audit line, mark task returned
  D-->>C: exit code + OUT_OF_SCOPE flags
```

Hook decision flow:

```mermaid
flowchart LR
  P[PreToolUse payload] --> C{tool class}
  C -->|null| A[allow]
  C -->|subagent| S{brief named?}
  S -->|no| D1[deny SUBAGENT_WITHOUT_BRIEF]
  S -->|yes| H{heavy and -d on?}
  H -->|yes| D2[deny CLI_DELEGATION_REQUIRED]
  H -->|no| A
  C -->|write or shell| W{judge}
  W -->|product write| D3[deny MAIN_AGENT_PRODUCT_WRITE]
  W -->|owner-only command| D4[deny OWNER_TERMINAL_REQUIRED]
  W -->|setup protected| D5[deny SETUP_PROTECTED]
  W -->|clean| A
```
