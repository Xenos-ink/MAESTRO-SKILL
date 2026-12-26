# Design Patterns

## Design Patterns

### Patterns in use

| Pattern | Where applied | Engineering need | How it is applied |
|---|---|---|---|
| Command registry | `lib/cli/registry.js:14`, `lib/cli/main.js:139` | One command per module without a hand-written switch | The registry requires every file in `lib/commands/` and keys it by the exported `name`; the handler is always `run(ctx)` |
| Gate registry with predicates | `lib/core/state.js:51`, `lib/core/state.js:61`, `lib/core/gates-phases.js:13` | A transition must be refused for a stated reason, and gates must be addable without editing the state machine | `registerGate(from, to, predicate)` keyed `"from->to"`; gate modules self-register by filename scan |
| Typed refusal factory | `lib/core/history.js:29` | The CLI must map a refusal to an exit code and a code word | `gateError(gate, message)` mints an `Error` with `code='GATE'` and `gate`; the CLI maps it to exit 3 (`lib/cli/main.js:66`) |
| Atomic write | `lib/core/fsx.js:36`, `lib/core/fsx.js:41` | A crash must never leave a half-written state file | Temporary file plus rename, with a busy retry for Windows |
| Re-entrant project lock | `lib/core/lock.js:105`, `lib/core/lock.js:108` | Two processes must not interleave a transition | `withLock(root, fn)` with a holder token and stale-holder clearing (`lib/core/lock.js:47`) |
| Append-only hash chain | `lib/core/history.js:73`, `lib/core/history.js:172` | The lifecycle log must be tamper-evident and recoverable | Each line carries `prev_sha` and its own `sha`; `recover` rolls back or forward (`lib/core/history.js:152`) |
| Staged two-file commit | `lib/core/phases.js:178`, `lib/core/phases.js:179`, `lib/core/phases.js:180` | `phases.json` and the history must never disagree | Stage `phases.json.next`, append the event with the new hash, then rename |
| Content-addressed evidence | `lib/core/evidence.js:39` | A reviewer must be able to prove what was inspected | Every evidence record is `{ path, sha256 }` |
| Capability table plus adapter | `lib/delegation/capabilities.js:28`, `lib/delegation/dispatch.js:337` | Each engine CLI has its own read-only flag and model syntax | A frozen table describes the engine; the argv is assembled from it; the per-engine adapter is the vendored relay |
| Snapshot and view separation | `lib/monitor/snapshot.js:21`, `lib/monitor/views.js:523`, `lib/monitor/terminal.js:141` | Two renderers must show the same facts | One versioned read model, then terminal and web views |
| Sanitisation boundary | `lib/monitor/safe.js:12`, `lib/monitor/safe.js:113`, `lib/monitor/snapshot.js:713` | Untrusted project text reaches a terminal and a browser | One module strips control sequences, masks credential shapes and bounds every read; the snapshot ends in `sanitizeDeep` |
| Fail-closed guard | `hooks/core/maestro-hook.js:125`, `hooks/core/maestro-hook.js:126` | An unevaluable guarded call must not become a write | A guard error on `pre_tool_use` denies with `GUARD_ERROR` |
| Per-host adapter | `hooks/install.js:47`, `hooks/core/emit.js:35`, `hooks/core/emit.js:53` | Six hosts, six verdict shapes | One install specification and one verdict renderer that switches on the host |

### Rules for adding a pattern

- Add a pattern only for an engineering need; "we always use it" is not a need.
- A pattern that changes a layer boundary or a dependency rule needs an approved ADR.
- When a pattern is removed, update this document and the affected numbered documents
  together.
- A pattern must have one owner module. The duplicated shapes the analysis found — the
  usage-error helper, the option parser, the exit-code mapping, the status classifier and
  the lock — are not patterns; they are copies, and the To-Be architecture collapses each
  into one owner.
- A pattern that reads state must go through the core; a pattern that renders state must
  go through the monitor snapshot.
