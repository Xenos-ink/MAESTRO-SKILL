# Engineering Standards

## Coding Standards

- **CommonJS, `'use strict'` first, one `module.exports` object last**
  (`lib/monitor/safe.js:1`, `lib/monitor/safe.js:366`).
- **A header comment states the module's responsibility and the decision it implements**
  (`hooks/core/guard.js:3`, `lib/core/paths.js:14`).
- **Node builtins are imported with the `node:` prefix** (`lib/delegation/discover.js:10`).
- **Constants are SCREAMING_SNAKE, functions camelCase, refusal code words UPPER_SNAKE**
  (`lib/core/setup.js:38`, `lib/delegation/dispatch.js:99`).
- **Every state write is atomic** (`lib/core/fsx.js:36`) and every id is minted under the
  project lock (`lib/core/history.js:190`); a module that writes a file it does not own is
  a defect.
- **No `process.exit` outside `bin/maestro.js`** (`bin/maestro.js:18`);
  `lib/commands/monitor.js:270` is the defect to remove.
- **No shell spawn** (`lib/core/run.js:49`, `lib/delegation/dispatch.js:361`).
- **Comments must match the code.** A comment that states an invariant the code does not
  keep (`lib/core/memory.js:35`, `lib/core/history.js:13`,
  `lib/monitor/reader.js:5`) is fixed with the code or removed.
- **A duplicated helper is a defect.** The usage-error helper, the option parser, the
  exit-code mapping, the status classifier and the lock each have one owner in the To-Be
  architecture.

### Engineering principles

- **Refuse with a reason.** Every refusal carries a code word and a message a human can
  act on (`lib/core/history.js:29`, `lib/cli/main.js:67`).
- **Fail closed for writes, fail open for reads.** The guard denies an unevaluable
  guarded call (`hooks/core/maestro-hook.js:125`); the monitor degrades to warnings
  (`lib/monitor/reader.js:52`).
- **Evidence over assertion.** Acceptance is content-addressed
  (`lib/core/evidence.js:39`) and the history is hash-chained
  (`lib/core/history.js:73`).
- **One owner per rule.** A rule implemented in two modules drifts; the analysis found
  seven copies of the option parser and eight copies of the usage-error helper.
- **Smallest surface.** No runtime dependency, no listener beyond loopback, no build step
  (`package.json:34`, `lib/monitor/web.js:17`).

## Security Guidelines

- **The guard is the write boundary.** It classifies the tool
  (`hooks/core/guard.js:385`), refuses a product write by the main agent
  (`hooks/core/guard.js:600`), refuses CLI-only files (`hooks/core/guard.js:555`) and
  refuses a subagent launch without a MAESTRO brief (`hooks/core/guard.js:352`).
- **Owner-only commands are refused in a session.** `--cli`, `update`, `uninstall`,
  `link`, `unlink`, `mission shelve|resume` and `setup protection on|off`
  (`hooks/core/guard.js:403`) plus the `MAESTRO_OWNER_TERMINAL` escape
  (`hooks/core/guard.js:458`). The match must survive quoting: today a quoted subcommand
  word is not matched (`hooks/core/guard.js:506`).
- **Actor classification must be correct.** Any non-empty `agent_id` is treated as a
  subagent (`hooks/core/guard.js:288`, `hooks/core/guard.js:305`), which misclassifies a
  host that marks its main agent; the classification decides whether a write is refused.
- **Setup protection stays on.** Subagent and executor writes under `.maestro/setup/` are
  always refused and main-agent writes are refused once the manifest is active
  (`hooks/core/guard.js:429`, `hooks/core/guard.js:440`). Only the owner turns protection
  off, from their own terminal.
- **Every spawned vendored file is hash-verified.** The relay is verified before the
  spawn (`lib/delegation/dispatch.js:120`); the discovery script must be verified the
  same way (`lib/delegation/discover.js:42`, `delegates/UPSTREAM.json:25`).
- **The child environment is scrubbed.** `MAESTRO_OWNER_TERMINAL`,
  `MAESTRO_HOOK_DISABLE` and `MAESTRO_ALLOW_MAIN_WRITE` are removed and only the executor
  token is added (`lib/delegation/dispatch.js:350`); the token is stored as a digest only
  (`lib/core/audit.js:60`).
- **The monitor is loopback-only with a strict CSP** (`lib/monitor/web.js:17`,
  `lib/monitor/web.js:18`), serves no file from disk (`lib/monitor/web.js:72`) and
  sanitises everything it publishes (`lib/monitor/safe.js:113`,
  `lib/monitor/snapshot.js:713`).
- **Secrets are never copied.** A credential, token or personal value is replaced by
  `<REDACTED>` in any document, log or reply; a found secret is treated as compromised
  and reported, never quoted.
- **Paths are canonicalised before a decision.** Every spelling is classified
  (`hooks/core/guard-paths.js:51`, `hooks/core/guard-paths.js:100`) and the monitor
  resolves symlinks and junctions before containment (`lib/monitor/safe.js:219`).

## Testing Strategy

- **Runner.** `node:test` with explicit file paths and a stripped child environment
  (`scripts/run-tests.js:43`, `scripts/run-tests.js:63`); the run fails if the global
  link changed (`scripts/run-tests.js:80`).
- **Isolation.** Every test builds a temporary project and a temporary home
  (`tests/helpers.js:31`, `tests/acceptance/r1802-p06-relays.test.js:27`); no test
  touches the real home, a real engine CLI or this repository's `.maestro/`.
- **Shape.** Top-level suites are `<area>.test.js`; phase acceptance suites are
  `pNN-<topic>.test.js` under `tests/acceptance/`; fixtures live in `tests/fixtures/`;
  evidence records live in `tests/live/`.
- **Coverage rule.** Every new refusal code word, every new state field and every new
  guard rule needs a test that fails without the change. A guard rule needs a negative
  case and a quoting variant.
- **The vendored tree is verified in the run.** `scripts/verify-delegates.js:53` must be
  part of the test run, and the tree-comparison test must not skip silently
  (`tests/delegates-vendor.test.js:58`).
- **A known flake is tracked, not hidden.** The concurrent-append test
  (`tests/monitor-hooks.test.js:648`) is recorded as a known limit
  (`.maestro/project/FINAL-AUDIT.md:26`) and stays visible until it is deterministic.
- **Tests assert what the code guarantees.** A test that requires behaviour the code does
  not promise (`hooks/core/events/monitor_activity.js:299`) is fixed on one side or the
  other, never left to flake.
