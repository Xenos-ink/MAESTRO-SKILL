# Technology Stack

## Technology Stack

### Runtime and language

- **Node.js 18 or newer**, CommonJS (`package.json:31` declares `>=18`; every module uses
  `require` and a single `module.exports`, for example `lib/monitor/safe.js:1` and
  `lib/monitor/safe.js:366`).
- **JavaScript (CommonJS), no build step.** The published artefact is the source tree:
  `bin/maestro.js` is the executable (`bin/maestro.js:18`).
- Language features relied on: `node:` prefixed builtins
  (`lib/delegation/discover.js:10`), `crypto.randomUUID` and `crypto.randomBytes`
  (`lib/core/lock.js:62`, `lib/delegation/dispatch.js:344`), `fs` sync IO with a
  busy-retry rename (`lib/core/fsx.js:41`), `child_process.spawnSync`
  (`lib/core/run.js:59`), `node:test` (`scripts/run-tests.js:63`).

### Frameworks and libraries

- **No runtime dependency.** The manifest declares no dependency block; the only script
  is the test runner (`package.json:34`). This is a constraint, not an accident: the CLI
  is installed into other agents' machines and must not drag a dependency tree into them.
- **Node builtins only** for IO, hashing, spawning, HTTP and testing.
- **Vendored delegates** (`delegates/`) are the only third-party code; they are pinned by
  `delegates/UPSTREAM.json:25` and copied, never installed.

### Persistence and messaging

- **Files only.** JSON documents and JSONL append logs under `.maestro/`
  (`lib/core/paths.js:146`, `lib/core/paths.js:147`), written atomically
  (`lib/core/fsx.js:36`) and hash-chained where integrity matters
  (`lib/core/history.js:73`).
- **No database, no cache, no queue.** The state is small, human-readable and diffable;
  a database would hide it from review and add a dependency.
- **No message broker.** Cross-component coordination is a file lock
  (`lib/core/lock.js:105`) and in-process calls.

### Testing tools

- **`node:test` with `node:assert`** (`scripts/run-tests.js:63`, `tests/helpers.js:90`).
- **No coverage tool, no mocking framework**: stubs are real temporary projects and fake
  engine binaries (`tests/acceptance/r1802-p06-relays.test.js:28`).
- **`scripts/verify-delegates.js`** is the offline integrity check for the vendored tree
  (`scripts/verify-delegates.js:53`).

### External dependencies

- **Allowed without approval:** Node builtins; the vendored delegates as they are.
- **Allowed only with an approved ADR:** any new npm runtime dependency, any new
  development dependency, any new vendored script, and any new external program the CLI
  spawns.
- **External programs already used:** `git` through one hardened runner
  (`lib/core/paths.js:59`, `lib/core/run.js:49`), `npm` only by the test runner
  (`scripts/run-tests.js:50`), and the engine CLIs through the verified relay
  (`lib/delegation/dispatch.js:354`).

### Technologies to avoid

- **A runtime npm dependency** — the CLI is installed into other agents' environments; a
  dependency tree is a supply-chain and compatibility risk with no offsetting benefit.
- **A shell spawn (`shell: true`)** — the guard's shell analysis and the relay's argv
  contract both assume no shell (`lib/core/run.js:49`,
  `lib/delegation/dispatch.js:361`).
- **A database or an ORM** — state must stay reviewable in Git and readable by an agent.
- **A bundler or a TypeScript build step** — the artefact is the source; a build step
  would put an unverifiable artefact between the guard and the code it protects.
- **A network listener beyond loopback** — the monitor binds `127.0.0.1` only
  (`lib/monitor/web.js:17`).
- **A framework for the CLI or the monitor UI** — the surface is small and the CSP
  forbids inline script and style (`lib/monitor/web.js:18`).
