# Architectural Constraints

## Architectural Constraints

Every change to MAESTRO-SKILL must keep these constraints. A task that cannot satisfy one
stops and reports the conflict instead of bypassing the rule.

1. **The core owns the state.** Only `lib/core/` writes `.maestro/project/*`, and every
   write is atomic (`lib/core/fsx.js:36`) and, where an id or a sequence is minted, under
   the project lock (`lib/core/lock.js:105`, `lib/core/history.js:190`).
2. **No upward dependency.** `lib/core/` requires Node builtins and its own siblings only.
3. **The monitor never writes.** `lib/monitor/safe.js:12`; every read is bounded and
   contained (`lib/monitor/safe.js:10`, `lib/monitor/reader.js:13`).
4. **No shell spawn.** `lib/core/run.js:49`, `lib/delegation/dispatch.js:361`.
5. **Every spawned vendored file is hash-verified first.** `lib/delegation/dispatch.js:120`
   for the relay; the same rule applies to `lib/delegation/discover.js:42`.
6. **The only listener is loopback.** `lib/monitor/web.js:17`, `lib/monitor/web.js:165`.
7. **A guarded `pre_tool_use` call fails closed.** `hooks/core/maestro-hook.js:125`.
8. **Owner-only commands stay owner-only.** `--cli`, `update`, `uninstall`, `link`,
   `unlink`, `mission shelve|resume`, `setup protection on|off`
   (`hooks/core/guard.js:403`), and the `MAESTRO_OWNER_TERMINAL` escape
   (`hooks/core/guard.js:458`).
9. **Setup protection stays on.** `.maestro/setup/` is written through `maestro setup` or
   by the main agent while the manifest is not active; subagent and executor writes are
   always refused (`hooks/core/guard.js:429`, `hooks/core/guard.js:440`).
10. **Exit codes are stable.** 0 success, 1 runtime failure, 2 usage, 3 gate refusal
    (`lib/cli/main.js:4`, `lib/cli/main.js:61`).
11. **Versioned schemas are not edited in place.** `maestro-dispatch.v1`
    (`lib/delegation/dispatch.js:419`), `maestro-monitor.v1`
    (`lib/monitor/snapshot.js:21`), `maestro-shelf.v1` (`lib/core/shelf.js:30`): a shape
    change is a new version.
12. **No runtime dependency** (`package.json:34`).
13. **Documentation and code move together.** A behaviour change updates the
    `references/*.md` that describes it and the test that pins it.
14. **Secrets are never copied.** A credential, token or personal value becomes
    `<REDACTED>` in every document, log and reply.

### Forbidden practices

- Writing a state file from `lib/commands/`, `lib/monitor/` or `hooks/` outside the core
  (`lib/commands/session.js:195`, `lib/commands/mission.js:264`).
- A second lock implementation (`lib/commands/hooks.js:104`) or a second id minter
  outside the lock (`lib/core/memory.js:93`).
- A non-atomic write to a file whose hash is pinned (`lib/core/audit.js:314`,
  `lib/core/shelf.js:328`).
- `process.exit` inside a command (`lib/commands/monitor.js:270`).
- A raw `Promise` returned from a command (`lib/cli/main.js:140`).
- A duplicated helper that already has an owner: usage error, option parser, exit-code
  mapping, status classifier, host list, session-marker list.
- Weakening a check, deleting a test, or editing `manifest.json`, `policy.json` or
  `protection.json` by hand.
- Turning protection off, or turning CLI delegation on, from an agent session.
- Serving a file from disk in the monitor, or binding anything but loopback.

### Changes that require approval

Each of these needs an accepted ADR before the change is made:

- A new runtime or development dependency, or a new vendored script.
- A new layer, or a new dependency direction between existing layers.
- A new state file, or a change to an existing state or schema shape.
- A change to the hook payload or verdict contract, or a new host.
- A change to the exit-code contract or to a refusal code word.
- A change to the guard's actor classification or to the owner-only command set.
- A change that removes a test or weakens an assertion.
- Splitting or merging a module that owns a rule (see ADR-006).

## Architecture Decision Records (ADRs)

ADRs live in `.maestro/setup/adrs/ADR-NNN-<slug>.md`. A new ADR starts as `proposed` and
stays pending until the owner accepts it with
`maestro setup adr approve ADR-NNN --by owner --note "<words>"`. A task that depends on a
pending ADR stops and waits.

| ADR | Title | Domain | Status | Resolves |
|---|---|---|---|---|
| ADR-001 | One CLI helper layer and a strict command contract | architecture | proposed | deviations 2 to 13 |
| ADR-002 | The core owns every state file and the only lock | architecture | proposed | deviations 1, 14, 15, 16, 17, 18 |
| ADR-003 | One typed error taxonomy with stable exit codes | architecture | proposed | deviations 3, 11, 20 |
| ADR-004 | One monitor safety boundary and one status classifier | architecture | proposed | deviations 22, 23, 24, 35, 36, 37, 38, 39 |
| ADR-005 | Harden the guard and verify spawned vendored files | security | proposed | deviations 28, 31, 41 |
| ADR-006 | Split the oversized modules by responsibility | architecture | proposed | deviations 25, 26, 27, 43, 44 |

The deviation numbers refer to `brownfield-analysis.md`. An accepted ADR supersedes a
conflicting earlier decision, and the affected numbered documents are updated to match it.
