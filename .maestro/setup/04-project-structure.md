# Project Structure

## Project Structure

### Folder layout

```
bin/
  maestro.js                     process entry
lib/
  cli/                           argument parsing, registry, dispatch, wizard
  commands/                      one module per CLI command
  core/                          domain: state, gates, persistence, validators, governance
  delegation/                    engine capabilities, tiers, discovery, dispatch
  monitor/                       read model, safety boundary, terminal and web renderers
hooks/
  core/                          hook entry, guard, shell analysis, verdict emitter
  core/events/                   one handler per normalized host event
  adapters/                      per-host documentation and probes
  install.js  doctor.js          hook installation and diagnosis
scripts/                         test runner and vendored-tree verification
skills/                          the bundled companion skills (SKILL.md each)
references/                      doctrine and reference documents
templates/                       mission document templates
delegates/                       vendored relay scripts pinned by UPSTREAM.json
tests/                           node:test suites, fixtures, acceptance suites, live records
.maestro/                        this project's own mission state and setup folder
```

### Responsibilities by folder

| Folder | Responsibility | May contain |
|---|---|---|
| `bin/` | The executable entry only (`bin/maestro.js:18`) | Entry shims |
| `lib/cli/` | Argument parsing, command lookup, dispatch, exit codes, interactive prompts | No business rules, no state writes |
| `lib/commands/` | One module per command: validate input, call the core, print output | No state writes, no lifecycle rules |
| `lib/core/` | Lifecycle, gates, persistence, evidence, audit, review, memory, archive, shelf, setup governance | The only writers of `.maestro/project/*` |
| `lib/delegation/` | Everything about running a task on an external engine CLI | Spawn and relay verification |
| `lib/monitor/` | The read model and its two renderers | No writes at all |
| `hooks/` | The host protocol, the guard and the installer | Audit-log appends through the core |
| `scripts/` | Maintenance commands that are not part of the CLI surface | Standalone scripts |
| `skills/`, `references/`, `templates/` | Doctrine, prompts and mission document templates | Markdown only |
| `delegates/` | Vendored third-party relay code | Only files listed in `delegates/UPSTREAM.json:25` |
| `tests/` | Automated verification, fixtures and evidence records | No product code |

### Where things live

- **A new command** is a new file in `lib/commands/` whose name equals its exported `name`
  (`lib/cli/registry.js:15`); it takes `ctx = { flags, command, rest }`
  (`lib/cli/main.js:139`).
- **A new lifecycle rule** is a gate module in `lib/core/` named `gates-*.js`
  (`lib/core/state.js:61`), or a predicate inside an existing gate module.
- **A new state file** belongs in `lib/core/` next to its siblings, with its path in
  `lib/core/paths.js` and its write through `writeAtomic` (`lib/core/fsx.js:36`).
- **A new engine** is a row in the capability table (`lib/delegation/capabilities.js:28`)
  plus a vendored relay; no other layer learns the engine's flags.
- **A new monitor view** is a function in `lib/monitor/views.js` or
  `lib/monitor/layout.js` reading the snapshot; it never reads a project file directly.
- **A new host** is an entry in the install specification (`hooks/install.js:47`) and in
  the single host table the To-Be architecture introduces.
- **Tests** live in `tests/<area>.test.js`; a phase acceptance suite lives in
  `tests/acceptance/pNN-<topic>.test.js`; fixtures live in `tests/fixtures/`.
- **Documentation** for a topic lives in one `references/<topic>.md`; a mission document
  template lives in `templates/`.

## Naming Conventions

| Item | Convention | Example |
|---|---|---|
| Module files | lowercase kebab-case (`hooks/core/guard-paths.js`, `lib/core/gates-final.js`) | `lib/monitor/web-ui.js` |
| Hook event handlers | snake_case, named after the normalized event (`hooks/core/maestro-hook.js:71`) | `hooks/core/events/monitor_activity.js` |
| Command files | lowercase, identical to the exported `name` (`lib/cli/registry.js:15`) | `lib/commands/testplan.js` |
| Exported functions | camelCase, verb-first (`read*`, `build*`, `assert*`, `sanitize*`) | `lib/monitor/safe.js:113` |
| Constants | SCREAMING_SNAKE, including regular expressions (`lib/core/setup.js:38`) | `lib/core/phases.js:72` |
| Refusal code words | UPPER_SNAKE, prefixed into the message (`lib/delegation/dispatch.js:99`) | `RELAY_UNVERIFIED` |
| On-disk schemas | versioned lowercase string | `maestro-dispatch.v1` (`lib/delegation/dispatch.js:419`) |
| Snapshot fields | camelCase; a snake_case field is a defect (`lib/monitor/snapshot.js:102`) | `pendingAdrs` |
| Test files | `<area>.test.js`, acceptance `pNN-<topic>.test.js` | `tests/acceptance/p14-p05.test.js` |
| Documentation | one topic per `references/*.md`, code words in backticks | `references/prevention-layers.md` |

Every module opens with `'use strict'` and a header comment naming its responsibility,
and ends with a single `module.exports` object (`lib/monitor/safe.js:1`,
`lib/monitor/safe.js:366`).
