# Architectural Constraints

TODO: replace this scaffold with the constraints of {{PROJECT}}, the forbidden practices and the changes that require approval. Remove this instruction before running `maestro setup check`.

## Architectural Constraints

TODO: list the decisions and constraints every task must follow. `manifest.json` is `cli_only`; describe each constraint here and never edit the manifest by hand.

| Id | Constraint | Blocking | Scope | Domains |
|---|---|---|---|---|
| C-001 | Dependencies only point inward toward the domain layer | no | src/ | architecture, backend |
| C-002 | Direct SQL from transport or domain code is forbidden | yes | src/ | backend, database |
| C-003 | Schema changes and new runtime dependencies require an approved ADR | yes | src/ | architecture, database |

Each constraint mirrors an optional `manifest.json` entry `{ "id", "rule", "blocking", "scope"?, "domains"? }`. A blocking constraint stops a conflicting task and is reported to MAESTRO instead of bypassed.

### Forbidden practices

TODO: name the practices that are never allowed and why.

### Changes that require approval

TODO: state which architectural changes require an approved ADR before work starts.

## Architecture Decision Records (ADRs)

TODO: link the current ADRs and state the rule for adding one.

```
.maestro/setup/adrs/ADR-NNN-<slug>.md
```

- Record every significant decision as an ADR with status `proposed` or `accepted`.
- Create one with `maestro setup adr new "<title>" --domain <domain>`; it starts `proposed`.
- The owner accepts it with `maestro setup adr approve ADR-NNN --by owner --note "<words>"`; acceptance bumps the manifest patch version.
- A proposed ADR remains pending; a task that depends on it stops and waits.
- An accepted ADR supersedes conflicting earlier decisions and the affected architecture documents are updated to match it.

| ADR | Title | Status | Domain |
|---|---|---|---|
| ADR-NNN | Title | proposed or accepted | Domain |
