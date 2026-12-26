# Brownfield Analysis — MAESTRO-SKILL

Analysis of the architecture MAESTRO-SKILL is actually built on, taken from the working
tree on disk. Every claim carries a `file:line` anchor that was re-opened before it was
written here. No product code was changed, moved or renamed during this analysis; every
needed change is a To-Be item or an Architecture Decision Record.

## As-Is Architecture

MAESTRO-SKILL is a single-process Node.js CommonJS CLI (`bin/maestro.js:18` sets the
process exit code from one `run()` call) with no runtime dependency in its manifest
(`package.json:34` declares exactly one script, the test runner). It is a layered
modular monolith: an entry and CLI layer, a command layer, a domain core, and three
satellite layers — delegation, monitor and host hooks — that sit beside the core and
call down into it.

### Entry, CLI and command layer

- `bin/maestro.js` requires `run` from the CLI (`bin/maestro.js:6`) and installs an EPIPE
  guard (`bin/maestro.js:11`); the only exit assignment is
  `process.exitCode = run(process.argv.slice(2))` (`bin/maestro.js:18`).
- `lib/cli/main.js` parses arguments (`lib/cli/main.js:104`), short-circuits `--help`
  (`lib/cli/main.js:109`), builds the command registry (`lib/cli/main.js:114`) and calls
  the handler with `{ flags, command, rest }` (`lib/cli/main.js:139`).
- The registry loads every `*.js` file directly inside `lib/commands/` and keys it by the
  module's exported `name` (`lib/cli/registry.js:14`, `lib/cli/registry.js:15`). The
  documented command shape is `{ name, run }` (`lib/cli/registry.js:5`).
- Commands print their own output: JSON on stdout (`lib/commands/state.js:35`) and
  `maestro: `-prefixed success lines (`lib/commands/state.js:41`).
- Exit codes are decided in one function: `USAGE` → 2, `GATE` → 3, anything else → 1
  (`lib/cli/main.js:61`, `lib/cli/main.js:64`, `lib/cli/main.js:68`,
  `lib/cli/main.js:71`); a gate refusal is printed as `GATE_NAME: message` on stderr
  (`lib/cli/main.js:67`).
- Global flags (`-d`, `-h`, `--help`, `--version`, host shortcuts, `--cli`, `-ls`) are
  parsed in `lib/cli/args.js:11`, `lib/cli/args.js:15`, `lib/cli/args.js:58` and
  `lib/cli/args.js:63`; a global flag a command does not use is refused before the
  command runs (`lib/cli/main.js:77`, `lib/cli/main.js:91`, `lib/cli/main.js:136`).

### Domain core

- Mission state is a transition table plus a gate registry keyed `"from->to"`
  (`lib/core/state.js:31`, `lib/core/state.js:51`); gates self-register by filename scan
  (`lib/core/state.js:61`) and a transition runs under the project lock
  (`lib/core/state.js:144`).
- Refusals are typed: `gateError(gate, message)` mints an `Error` with `code='GATE'`
  (`lib/core/history.js:29`, `lib/core/history.js:30`); usage errors carry
  `code='USAGE'` (`lib/core/state.js:81`, `lib/core/state.js:83`).
- Persistence is file-based under `.maestro/`: `state.json` (`lib/core/paths.js:146`),
  `history.jsonl` (`lib/core/paths.js:147`) and `phases.json`
  (`lib/core/history.js:92`). Writes are atomic — temporary file plus rename
  (`lib/core/fsx.js:36`, `lib/core/fsx.js:41`); the history is an append-only,
  hash-chained log (`lib/core/history.js:73`, `lib/core/history.js:172`) written under
  the lock (`lib/core/history.js:190`).
- `phases.json` is committed in two steps — stage `phases.json.next`
  (`lib/core/history.js:113`), append the event, then rename (`lib/core/phases.js:178`,
  `lib/core/phases.js:179`, `lib/core/phases.js:180`) — with a disk-hash guard before the
  write (`lib/core/phases.js:161`).
- One project lock, re-entrant, with stale-holder clearing (`lib/core/lock.js:105`,
  `lib/core/lock.js:108`, `lib/core/lock.js:47`); one project-root rule shared with the
  hooks (`lib/core/paths.js:137`, `lib/core/paths.js:142`); one external-program runner
  that never uses a shell (`lib/core/run.js:49`).
- Evidence is content-addressed (`lib/core/evidence.js:39`), and the stateless document
  validators (`lib/core/goal.js:72`, `lib/core/contract.js:122`, `lib/core/questions.js:105`,
  `lib/core/findings.js:183`) refuse through the same gate error.
- The setup governance module owns `manifest.json`, `policy.json` and `protection.json`
  (`lib/core/setup.js:519`) and edits `.git/info/exclude` atomically
  (`lib/core/setup.js:221`).

### Delegation

- A frozen capability table describes each engine, including its read-only class
  (`lib/delegation/capabilities.js:28`); `kimi` has no CLI-enforced read-only mode
  (`lib/delegation/capabilities.js:31`).
- The tier decides the executor (`lib/delegation/tiers.js:39`); dispatch assembles the
  relay argv (`lib/delegation/dispatch.js:337`), scrubs three environment variables and
  adds the executor token (`lib/delegation/dispatch.js:350`), and spawns without a shell
  (`lib/delegation/dispatch.js:354`, `lib/delegation/dispatch.js:361`).
- The relay bytes are verified against `UPSTREAM.json` before the spawn
  (`lib/delegation/dispatch.js:120`); the run result contract is `run/stdout.txt`
  (`lib/delegation/dispatch.js:343`), `run/stderr.txt`
  (`lib/delegation/dispatch.js:409`), the relay's `result.json`
  (`lib/delegation/dispatch.js:412`) and `dispatch.json` with
  `schema: 'maestro-dispatch.v1'` (`lib/delegation/dispatch.js:419`).

### Monitor

- The monitor is a read model, not a writer: its file layer deliberately avoids the
  writing loaders (`lib/monitor/reader.js:5`) and routes every read through a containment
  gate (`lib/monitor/reader.js:13`).
- `lib/monitor/safe.js` is the safety boundary: it never writes
  (`lib/monitor/safe.js:12`), bounds every read (`lib/monitor/safe.js:10`,
  `lib/monitor/safe.js:17`), strips control sequences (`lib/monitor/safe.js:35`,
  `lib/monitor/safe.js:41`), masks nine credential shapes (`lib/monitor/safe.js:45`) and
  deep-sanitises the snapshot (`lib/monitor/safe.js:113`, `lib/monitor/snapshot.js:713`).
- The snapshot is one versioned read model, `maestro-monitor.v1`
  (`lib/monitor/snapshot.js:21`); the terminal renders it through a row-diff renderer
  (`lib/monitor/terminal.js:141`, `lib/monitor/terminal.js:150`) and the web monitor
  serves it on loopback only (`lib/monitor/web.js:17`, `lib/monitor/web.js:165`) with a
  strict CSP (`lib/monitor/web.js:18`), GET and HEAD only (`lib/monitor/web.js:57`) and a
  loopback Host check (`lib/monitor/web.js:62`).

### Host hooks

- One entry point is installed into every host (`hooks/core/maestro-hook.js:7`); the
  payload is read from stdin (`hooks/core/maestro-hook.js:30`) and the event handler is
  required by name (`hooks/core/maestro-hook.js:72`).
- The guard classifies the tool (`hooks/core/guard.js:385`, `hooks/core/guard.js:386`),
  resolves the actor and judges the call; a subagent launch must name a MAESTRO brief
  (`hooks/core/guard.js:319`, `hooks/core/guard.js:352`) and a heavy brief may not run on
  a subagent while CLI delegation is on (`hooks/core/guard.js:360`).
- Verdicts are rendered per host: block JSON for claude-code (`hooks/core/emit.js:35`),
  deny JSON for antigravity (`hooks/core/emit.js:38`), `permissionDecision` for codex
  (`hooks/core/emit.js:44`), exit 2 with a reason elsewhere (`hooks/core/emit.js:53`).
- A guarded `pre_tool_use` call fails closed (`hooks/core/maestro-hook.js:125`,
  `hooks/core/maestro-hook.js:126`); setup protection refuses writes under
  `.maestro/setup/` for subagents and executors always, and for the main agent once the
  manifest is active (`hooks/core/guard.js:429`, `hooks/core/guard.js:430`,
  `hooks/core/guard.js:440`).
- Installation is a per-host specification (`hooks/install.js:47`) over six hosts
  (`hooks/install.js:29`); `maestro doctor` reports six states including `disabled`
  (`hooks/doctor.js:64`).

### Tests

`scripts/run-tests.js` collects the test files (`scripts/run-tests.js:25`), strips
`npm_config_*` from the child environment (`scripts/run-tests.js:43`) and runs
`node --test` with explicit paths (`scripts/run-tests.js:63`); it also fails the run when
the global link changed underneath it (`scripts/run-tests.js:80`). Tests use `node:test`
with temporary projects (`tests/helpers.js:31`) and drive the CLI through one helper
(`tests/helpers.js:90`).

### Observed dependency direction

```mermaid
flowchart TD
  Host[Host agent] -->|stdin JSON| Hook[hooks/core/maestro-hook.js]
  Hook --> Guard[hooks/core/guard.js]
  Hook --> Events[hooks/core/events/*]
  Guard --> Core[lib/core/*]
  Events --> Core
  Bin[bin/maestro.js] --> CLI[lib/cli/main.js]
  CLI --> Registry[lib/cli/registry.js]
  Registry --> Cmd[lib/commands/*]
  Cmd --> Core
  Cmd --> Del[lib/delegation/*]
  Cmd --> Mon[lib/monitor/*]
  Cmd --> HooksInstall[hooks/install.js + hooks/doctor.js]
  Del --> Core
  Del -.->|dispatch.js:59| CLI
  CLI -.->|wizard.js:26| Del
  Mon --> Core
  Core --> FS[(.maestro/ JSON + JSONL)]
  Del -->|spawnSync, no shell| Relay[vendored relay + engine CLI]
  Mon -->|127.0.0.1 only| Browser[Browser]
```

```mermaid
sequenceDiagram
  participant H as Host agent
  participant K as maestro-hook.js
  participant G as guard.js
  participant C as lib/core
  H->>K: PreToolUse payload on stdin
  K->>G: evaluate(payload, root, env)
  G->>C: state / setup / audit reads
  C-->>G: facts
  G-->>K: allow or deny(code, reason)
  K-->>H: host-specific verdict + exit code
```

### Naming and standards actually followed

- Module files are lowercase, mostly kebab-case (`hooks/core/guard-paths.js`,
  `lib/core/gates-final.js`, `lib/monitor/web-ui.js`); hook event handlers are snake_case
  (`hooks/core/events/monitor_activity.js`).
- Every module opens with `'use strict'` and ends with a single `module.exports` object
  (`lib/monitor/safe.js:1`, `lib/monitor/safe.js:366`); exports are camelCase and
  constants are SCREAMING_SNAKE (`lib/core/phases.js:72`, `lib/core/setup.js:38`).
- Refusal code words are UPPER_SNAKE and prefixed into the message
  (`lib/delegation/capabilities.js:46`, `lib/delegation/dispatch.js:99`); on-disk schemas
  are versioned strings (`lib/delegation/dispatch.js:419`, `lib/monitor/snapshot.js:21`).
- Tests are `<area>.test.js` at the top level and `pNN-<topic>.test.js` under
  `tests/acceptance/` (`tests/acceptance/p14-p05.test.js:38`).

### Practices that are deliberate and defensible

- Fail-closed guard for a guarded `pre_tool_use` call (`hooks/core/maestro-hook.js:125`).
- Owner-only protection of `.maestro/setup/` (`hooks/core/guard.js:430`,
  `hooks/core/guard.js:440`).
- Atomic writes and content addressing for state, history and evidence
  (`lib/core/fsx.js:36`, `lib/core/history.js:73`, `lib/core/evidence.js:39`).
- Loopback-only web monitor with a strict CSP and no filesystem serving
  (`lib/monitor/web.js:17`, `lib/monitor/web.js:18`, `lib/monitor/web.js:72`).
- A registry failure never changes the outcome of the hooks command; it is reported on
  stderr and documented as such (`lib/commands/hooks.js:222`,
  `lib/commands/hooks.js:231`).

## Discovered Deviations

Each deviation is a fact about the code with evidence and its impact. A deliberate
decision is marked as such.

1. **`maestro init` ignores the project-root rule.** `lib/commands/init.js:60` uses
   `process.cwd()` while every other command uses `paths.projectRoot()`
   (`lib/core/paths.js:137`). Impact: running `maestro init` in a subdirectory of an
   initialized project creates a second nested `.maestro/` instead of reporting the
   existing project.
2. **A dead branch in the router.** The "no project initialized" fallback at
   `lib/cli/main.js:125` and `lib/cli/main.js:126` is unreachable because a `default`
   command always registers (`lib/commands/default.js:66`); an uninitialized bare
   `maestro` instead prints a "not initialized" line and exits 0
   (`lib/commands/default.js:45`).
3. **Exit-code mapping is duplicated for async commands.** The mapping lives in
   `lib/cli/main.js:61` and again in `lib/cli/wizard.js:295`, `lib/cli/wizard.js:302` and
   `lib/cli/wizard.js:305`; `lib/cli/main.js:140` also turns any non-numeric return —
   including a raw Promise — into 0. Impact: an async command's real code is applied after
   `bin/maestro.js:18` already set the exit code, and a future command that returns a
   Promise silently exits 0.
4. **`--version` and unknown commands pay for the whole registry.** The registry is built
   at `lib/cli/main.js:114` before the version branch at `lib/cli/main.js:116`, and built
   a second time by the default command (`lib/commands/default.js:25`). Impact: every
   command module loads for `maestro --version` and for a typo.
5. **`--version` bypasses the command contract.** `lib/cli/main.js:117` calls
   `versionLine()` instead of `run`, an export the documented `{ name, run }` contract
   (`lib/cli/registry.js:5`) does not mention.
6. **Ten copies of the usage-error helper.** The shared one is `lib/core/state.js:81`;
   local copies exist at `lib/commands/config.js:29`, `lib/commands/hooks.js:44`,
   `lib/commands/link.js:488`, `lib/commands/monitor.js:70`,
   `lib/commands/setup.js:34`, `lib/commands/update.js:48` and
   `lib/commands/uninstall.js:54`. Impact: a change to the message shape must be repeated
   everywhere.
7. **Five copies of the option parser.** The same `parse(args, allowed)` body exists at
   `lib/commands/review.js:21`, `lib/commands/memory.js:18`, `lib/commands/phase.js:23`,
   `lib/commands/questions.js:20` and `lib/commands/task.js:46`, with two near-copies at
   `lib/commands/audit.js:32` and `lib/commands/mission.js:78`. Impact: a fix to
   repeated-flag handling must be applied seven times.
8. **Per-command `--help` is a coin flip.** Only `monitor` (`lib/commands/monitor.js:94`)
   and `setup` (`lib/commands/setup.js:237`) honour it; `doctor` rejects every argument
   except `--json` (`lib/commands/doctor.js:73`) and `init` rejects any extra argument
   (`lib/commands/init.js:57`).
9. **`--json` is not a global flag and its shape is not uniform.** The known global flags
   omit `--json` (`lib/cli/args.js:11`); JSON output is compact in
   `lib/commands/restore.js:64` and `lib/commands/config.js:63` but indented in
   `lib/commands/doctor.js:85`, `lib/commands/monitor.js:277` and
   `lib/commands/setup.js:45`, and `restore --json` drops the `ok` field
   (`lib/commands/restore.js:63`).
10. **A refusal prints no JSON.** `maestro setup verify --json` verifies before the JSON
    branch (`lib/commands/setup.js:126`, `lib/commands/setup.js:127`) and
    `maestro restore --json` throws before its JSON branch (`lib/commands/restore.js:58`,
    `lib/commands/restore.js:62`). Impact: under strict policy a machine caller gets an
    empty stdout and exit 3.
11. **Failure classes use different codes.** Archive and verify failures print a code
    word and return 1 (`lib/commands/archive.js:39`, `lib/commands/archive.js:41`,
    `lib/commands/review.js:50`, `lib/commands/review.js:54`) while document validators
    throw a gate and exit 3 (`lib/core/findings.js:185`, `lib/core/setup.js:1035`).
    Impact: a caller cannot treat "validation refused" uniformly.
12. **A cancelled uninstall is reported as a failure.** Answering "no" prints
    "uninstall cancelled; nothing changed" and returns 1
    (`lib/commands/uninstall.js:431`, `lib/commands/uninstall.js:432`).
13. **A hard process exit inside a command.** `lib/commands/monitor.js:270` calls
    `process.exit(1)`, skipping the EPIPE guard at `bin/maestro.js:11` and any cleanup in
    `lib/cli/main.js`.
14. **A second lock implementation in the command layer.** `lib/commands/hooks.js:104`
    implements its own registry lock with its own timeout constant
    (`lib/commands/hooks.js:78`) next to the core lock (`lib/core/lock.js:105`,
    `lib/core/lock.js:20`). The deliberate part — a registry failure only warns
    (`lib/commands/hooks.js:222`, `lib/commands/hooks.js:231`) — means `maestro -h` can
    exit 0 while the project registry was not updated.
15. **Session state is written from three places.** `lib/commands/session.js:258` and
    `lib/commands/session.js:274` write `session/current.json`, and
    `lib/commands/mission.js:264` writes the same file through another command's helper;
    `lib/commands/session.js:195` writes `project/delegation.json` directly. No core
    module owns these files. Impact: the record's invariants live in a command module that
    other commands mutate.
16. **Decision ids are minted without the project lock.** `lib/core/memory.js:93` derives
    `D-NNN` from the current line count and appends (`lib/core/memory.js:97`) in a module
    that requires no lock, while the history sequence is minted under `withLock`
    (`lib/core/history.js:172`, `lib/core/history.js:190`). Impact: two concurrent runs
    can write the same id, and `decisionFor` takes the last match
    (`lib/core/questions.js:120`), so a citation can silently rebind.
17. **Integrity-bearing files are written non-atomically.** The audit snapshot
    (`lib/core/audit.js:314`) and the shelf manifest (`lib/core/shelf.js:328`) use
    `fs.writeFileSync` against the `writeAtomic` convention (`lib/core/fsx.js:36`).
    Impact: a crash mid-write leaves a snapshot that fails its pinned hash, so
    `SNAPSHOT_INVALID` (`lib/core/audit.js:458`) refuses every audit gate; a torn shelf
    manifest makes the shelf unreadable (`lib/core/shelf.js:361`) after the mission was
    already moved out (`lib/commands/mission.js:304`).
18. **One torn audit line blocks every archive restore.** `readJsonl` throws on any
    non-JSON line (`lib/core/fsx.js:65`), the archive path swallows that error
    (`lib/core/archive.js:333`) and then reports every archive as unrecorded
    (`lib/core/archive.js:358`), while the sibling audit reader explicitly skips torn
    lines (`lib/core/audit.js:190`). Impact: one corrupt line in
    `.maestro/audit/audit.jsonl` makes every restore fail with no diagnostic.
19. **Scope matching is case-sensitive while the audit folds case.** `inScope` compares
    raw strings (`lib/core/phases.js:575`, `lib/core/phases.js:578`) although the same
    module defines `fold` (`lib/core/phases.js:118`) and the audit folds every key
    (`lib/core/audit.js:430`); callers pass git-reported paths (`lib/core/review.js:135`,
    `lib/delegation/dispatch.js:221`). Impact: on Windows a contract scope entry whose
    case differs from disk is judged out of scope, producing an `OUT_OF_SCOPE` refusal
    (`lib/core/review.js:217`).
20. **The same condition has different error types.** "No project initialized" is a usage
    error (`lib/core/state.js:105`) in one place and a plain `Error`
    (`lib/core/history.js:193`) in another; delegation mixes `USAGE`
    (`lib/delegation/capabilities.js:48`), gate errors
    (`lib/delegation/dispatch.js:98`) and bare `Error`s
    (`lib/delegation/dispatch.js:186`). Impact: exit 1 instead of 2 or 3
    (`lib/cli/main.js:71`), so a script cannot distinguish a typo from a crash.
21. **A layering inversion between delegation and the CLI.**
    `lib/delegation/dispatch.js:59` requires `lib/cli/wizard.js`, while
    `lib/cli/wizard.js:26` requires `lib/delegation/capabilities.js`. Impact: the
    delegation layer cannot load without the CLI layer.
22. **The monitor's architecture block bypasses its own safety layer.**
    `lib/monitor/snapshot.js:19` requires `lib/core/setup.js` and reads through helpers
    that use `lstatSync` plus an unbounded `readFileSync` (`lib/core/setup.js:332`,
    `lib/core/setup.js:334`), contradicting the monitor's own rules
    (`lib/monitor/safe.js:10`, `lib/monitor/reader.js:13`).
23. **A stated invariant is false as written.** `lib/monitor/reader.js:5` says the
    monitor never uses the CLI's own loaders, yet `lib/monitor/snapshot.js:19` requires
    one. The functions used are read-only, so nothing is written, but the invariant does
    not hold.
24. **Status classification exists three times and the copies disagree.**
    `lib/monitor/status.js:34` trims and lowercases and separates phase review from task
    review (`lib/monitor/status.js:18`, `lib/monitor/status.js:21`); the terminal
    lowercases without trimming and folds task review into the active phase
    (`lib/monitor/views.js:159`, `lib/monitor/layout.js:78`, `lib/monitor/views.js:39`);
    the browser trims and uses `phaseReview` (`lib/monitor/web-ui.js:977`,
    `lib/monitor/web-ui.js:982`). Phase progress also differs: 50 for an active phase
    with no tasks in the terminal (`lib/monitor/views.js:165`) against 0 or 100 in the
    browser (`lib/monitor/web-ui.js:1003`). Impact: two monitors can report different
    state and different progress for the same project.
25. **Dead exports read as contract.** `STATES` (`lib/core/state.js:163`),
    `isProtectedSetupActive` (`lib/core/setup.js:1286`, while the guard calls
    `getProtection` at `hooks/core/guard.js:430`), `views.items`
    (`lib/monitor/views.js:1033`, defined at `lib/monitor/views.js:514`),
    `reader.planPath` and `reader.goalPath` (`lib/monitor/reader.js:247`,
    `lib/monitor/reader.js:248`), `EVENTS_REL`
    (`hooks/core/events/monitor_activity.js:489`) and the guard's
    `classify`/`collectTargets`/`guardLogPath` (`hooks/core/guard.js:626`,
    `hooks/core/guard.js:632`) have no consumer.
26. **Comments the code does not follow.** `lib/core/memory.js:35` says the session id
    stays `default` until a phase assigns real ones, but `session/current.json` is
    already written (`lib/commands/session.js:39`) while memory hardcodes `default`
    (`lib/core/memory.js:36`), so every session shares one notes file.
    `lib/core/history.js:13` calls `verifyIntegrity` "the ONE check every command runs
    first", while `lib/core/phases.js:136` only recovers.
27. **Gate registration depends on a filename pattern.** Only files matching
    `/^gates-.*\.js$/` are loaded (`lib/core/state.js:61`), and
    `lib/core/gates-phases.js:13` registers the `executing -> final_audit` gate as a side
    effect with no exports. Impact: renaming a gate file off the pattern silently stops
    gating a transition with no error.
28. **Quoting one word defeats the owner-terminal rule.** The guard removes every quoted
    run before matching `OWNER_ONLY` (`hooks/core/guard.js:506`, pattern at
    `hooks/core/guard.js:403`), so `maestro mission shelve x`,
    `maestro setup protection off` and `maestro update` are refused with
    `OWNER_TERMINAL_REQUIRED` while `maestro mission "shelve" x`,
    `maestro setup protection "off"` and `maestro "update"` are allowed (read-only
    evaluation of `hooks/core/guard.js:385`). The CLI's own gate is marker-based
    (`lib/core/owner.js:36`) and three hosts have no verified marker
    (`hooks/core/guard.js:105`), so on those hosts the guard is the only barrier —
    including for turning setup protection off, after which
    `hooks/core/guard.js:430` stops refusing writes under `.maestro/setup/`.
29. **Duplicated host and session-marker lists.** The six host ids exist twice
    (`hooks/install.js:29`, `hooks/core/events/monitor_activity.js:76`) and the session
    markers three times (`lib/core/owner.js:22`, `hooks/core/guard-shell.js:811`,
    `tests/helpers.js:56`). Impact: a new host or marker must be added in several places
    or the guard and the CLI disagree.
30. **Duplicated "pristine mission" file list.** `lib/commands/mission.js:145` and
    `hooks/core/events/monitor_activity.js:84` hold the same set, and the two
    "has content" checks differ in behaviour (`lib/commands/mission.js:163`,
    `hooks/core/events/monitor_activity.js:168`).
31. **Runtime verification covers one vendored file while the manifest covers the tree.**
    `lib/delegation/dispatch.js:120` verifies only the relay it is about to spawn, while
    `lib/delegation/discover.js:42` spawns the vendored `discover.mjs` with no hash check
    although the manifest lists it (`delegates/UPSTREAM.json:25`).
    `scripts/verify-delegates.js:53` checks every entry, but the only npm script is the
    test runner (`package.json:34`) and the tree-comparison test skips unless
    `MAESTRO_DELEGATES_SOURCE` is set (`tests/delegates-vendor.test.js:58`), which
    `scripts/run-tests.js` never sets. Impact: a tampered `discover.mjs` executes on
    discovery with no runtime check.
32. **Whole-tree hashing in dispatch is unbounded.** The dispatch snapshot reads and
    hashes every tracked and untracked file (`lib/delegation/dispatch.js:250`) before
    (`lib/delegation/dispatch.js:345`), after (`lib/delegation/dispatch.js:391`) and on
    the preflight retry (`lib/delegation/dispatch.js:401`), with a 256 MB `git ls-files`
    buffer (`lib/delegation/dispatch.js:231`), while the monitor bounds every read
    (`lib/monitor/safe.js:17`). Impact: delegation latency and memory scale with the
    repository, and a huge untracked file is read fully into memory.
33. **A test fixture environment variable is live in production code.**
    `lib/delegation/discover.js:37` reads `MAESTRO_DISCOVERED_FIXTURE` and parses the
    named file (`lib/delegation/discover.js:40`) with no containment check.
34. **`--timeout` reaches the relay unvalidated.** `lib/delegation/dispatch.js:333`
    stringifies the value and passes it on (`lib/delegation/dispatch.js:337`); the
    comment at `lib/delegation/dispatch.js:334` relies on the vendored relay to refuse a
    malformed value.
35. **Secret masking is a fixed list while briefs and plans are published through it.**
    `lib/monitor/safe.js:45` masks nine credential shapes, and brief text
    (`lib/monitor/tasks.js:155`) and `PLAN.md` (`lib/monitor/tasks.js:223`) are served
    through it. Impact: a credential shape outside the list reaches the terminal and the
    loopback page.
36. **Raw-HTML helpers rely on caller discipline.** `kv()` escapes the key and
    concatenates the value raw (`lib/monitor/web-ui.js:1213`) and `emptyHTML()` inserts
    raw HTML (`lib/monitor/web-ui.js:1268`); every current caller passes literals or
    pre-escaped HTML, and the CSP limits script execution but not markup injection
    (`lib/monitor/web.js:18`).
37. **The absolute project root is published.** It is part of the snapshot
    (`lib/monitor/snapshot.js:685`) and printed by `monitor --json`
    (`lib/commands/monitor.js:277`).
38. **The monitor rebuilds everything on every poll.** Each request rebuilds the whole
    snapshot and walks the evidence tree (`lib/monitor/snapshot.js:266`,
    `lib/monitor/web.js:87`) at a one-second default interval
    (`lib/monitor/web-ui.js:10`), with no caching.
39. **One 2798-line module holds the web shell, the stylesheet and the client script.**
    `lib/monitor/web-ui.js:14`, `lib/monitor/web-ui.js:40` and
    `lib/monitor/web-ui.js:743` are exported together (`lib/monitor/web-ui.js:2798`),
    and the client re-implements the view layer that `lib/monitor/views.js` and
    `lib/monitor/layout.js` already implement for the terminal.
40. **A concurrency test asserts more than the code guarantees.**
    `tests/monitor-hooks.test.js:648` and `tests/monitor-hooks.test.js:683` require every
    concurrent appender to record its event, while
    `hooks/core/events/monitor_activity.js:299` drops an event when the lock wait expires
    and `hooks/core/events/monitor_activity.js:403` returns on a stale lock. The
    project's own audit records the test as a known flake
    (`.maestro/project/FINAL-AUDIT.md:26`).
41. **On the kimi-code host the main agent is classified as a subagent.** The hook
    payload carries `agent_id: "main"` (`.maestro/audit/guard.log:22`), and the guard
    treats any non-empty `agent_id` as a subagent (`hooks/core/guard.js:288`,
    `hooks/core/guard.js:305`). Impact: while protection is on, the main agent can never
    write under `.maestro/setup/` — the subagent branch denies it
    (`hooks/core/guard.js:429`) even though the main-agent branch allows an edit while
    the manifest is not active (`hooks/core/guard.js:436`) — and every subagent launch
    from the main agent is judged as a subagent launch. The documentation says only
    Claude Code and Codex are known to send `agent_id`
    (`references/prevention-layers.md:430`).
42. **Documentation drift.** Each pair below is a document claim against the code:
    - `references/hooks.md:119` lists five doctor states; `hooks/doctor.js:64` also
      returns `disabled`.
    - `references/hooks.md:74` describes the audit line without `sha256`;
      `lib/core/audit.js:119` writes it.
    - `references/hooks.md:78` says only a write or shell tool fails closed;
      `hooks/core/maestro-hook.js:88` treats any non-null class as guarded and
      `hooks/core/maestro-hook.js:86` an unparsable payload too.
    - `references/cli.md:336` says "the supported five"; `hooks/install.js:29` supports
      six hosts.
    - `references/cli.md:352` lists four guard deny words; `hooks/core/guard.js:372`
      also emits `SUBAGENT_CONTEXT`.
    - `SKILL.md:91` lists the CLI-owned files; `hooks/core/guard-paths.js:16` and
      `hooks/core/guard-paths.js:33` protect more files and directories.
    - `README.md:613` lists six templates; `templates/` holds nine.
    - `tests/fixtures/payloads/README.md:26` cites `hooks/core/lib/emit.js` (the file is
      `hooks/core/emit.js:1`), `:28` cites `references/host-hooks.md`, which does not
      exist, and `:38` states a zcode matcher that `hooks/install.js:70` does not install.
    - `hooks/adapters/kimi-code/README.md:47` and `hooks/adapters/zcode/README.md:31`
      cite `install.js` line ranges that do not match `hooks/install.js:262` and
      `hooks/install.js:288`.
    - `CHANGELOG.md:8` is 0.9.5 and `CHANGELOG.md:41` is 0.9.1; versions 0.9.2 to 0.9.4
      are absent.
43. **Mixed responsibilities in the largest modules.** `lib/core/setup.js` (1288 lines)
    mixes scaffolding, `.git/info/exclude` editing (`lib/core/setup.js:221`), manifest
    validation, compliance and ADR governance; `lib/core/phases.js` mixes two state
    machines, the store, a markdown parser and the phase and task commands
    (`lib/core/phases.js:159`, `lib/core/phases.js:793`); `lib/core/audit.js` also owns
    the active-run registry (`lib/core/audit.js:59`) and the tree snapshot
    (`lib/core/audit.js:310`).
44. **A name collision inside one layer.** `audit.findings` (`lib/core/audit.js:453`) is a
    report formatter that shares its word with the unrelated validator module
    `lib/core/findings.js`.
45. **The git-share report disagrees with the git-share plan.** The plan rewrites the
    exclude file only when a whole line is one of the `.maestro` rules
    (`lib/core/setup.js:164`), while the report computes the last ignore rule with
    `lastIndexOf` over the whole file text (`lib/core/setup.js:202`). Impact: an exclude
    file that ignores only `.maestro/evidence/` and `.maestro/session/` — nothing that
    covers `.maestro/setup/` — is reported as not shared ("setup exceptions are missing
    from the git exclude file"), so a correctly shareable folder reads as unshareable and
    invites a hand edit of a file the CLI owns.

## To-Be Architecture

The target keeps the layered modular monolith and the file-based, content-addressed
state; it removes the drift the deviations expose. Every change below names the
deviations it resolves; a change that alters an existing decision is proposed as an ADR
under `.maestro/setup/adrs/` and stays pending until the owner accepts it.

### Target shape

- **One CLI helper layer, one command contract.** A shared module owns the usage error,
  the option parser, the JSON printer and the exit-code mapping; every command takes
  `ctx`, honours `--help`, returns a number and never calls `process.exit`. Resolves
  deviations 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13.
- **State is owned by the core.** `session/current.json`, `project/delegation.json` and
  the project registry move behind core functions and the one core lock. Resolves
  deviations 1, 14, 15.
- **Core invariants are uniform.** Every integrity-bearing write is atomic, every id is
  minted under the lock, and one JSONL reader tolerates a torn line with a diagnostic
  instead of throwing. Resolves deviations 16, 17, 18.
- **One scope matcher, case-folded.** The dispatch, the review diff and the task gate
  share one definition that folds case on Windows. Resolves deviation 19.
- **One typed error taxonomy.** `USAGE`, `GATE` and a runtime class with stable exit
  codes, used by every throw site in core, delegation and hooks. Resolves deviation 20.
- **No cycle between delegation and the CLI.** The engine knowledge the wizard needs
  moves into the delegation layer, or into a neutral module both may require. Resolves
  deviation 21.
- **The monitor reads only through its safety layer and shares one classifier.** The
  architecture block goes through a bounded adapter, `lib/monitor/status.js` becomes the
  single status and progress classifier used by both renderers, and the web client stops
  re-implementing the view layer. Resolves deviations 22, 23, 24, 35, 36, 37, 38, 39.
- **The guard closes the owner-terminal gap, classifies the actor correctly and the
  vendored tree is verified at runtime.** `OWNER_ONLY` is matched on the quoted and
  unquoted forms, an `agent_id` that names the main agent is not treated as a subagent,
  and every vendored file that is spawned — `discover.mjs` included — is hash-checked
  before it runs. Resolves deviations 28, 31, 41.
- **One table per duplicated list.** Hosts, session markers and the pristine-mission file
  set each become a single exported table. Resolves deviations 29, 30.
- **Dispatch bounds its own work.** The tree snapshot skips or lazily hashes large files,
  the fixture environment variable leaves the production path, and `--timeout` is
  validated in the CLI. Resolves deviations 32, 33, 34.
- **Documentation and code move together.** The drift pairs in deviation 42 are
  corrected, and the existing doc-consistency tests are extended to cover them.
- **One rule matcher for the git-share plan and the git-share report.** Resolves
  deviation 45.
- **The largest modules are split by responsibility** once the boundaries above are
  settled. Resolves deviations 25, 26, 27, 43, 44.

### Proposed order

1. Correctness and security: deviations 28, 31, 41, 17, 18, 16.
2. Contract consolidation: deviations 1 to 15, 20, 21.
3. Monitor consolidation: deviations 22 to 24, 35 to 39.
4. Documentation drift: deviation 42.
5. Module splits and naming: deviations 25, 26, 27, 43, 44.

### What stays as it is

The fail-closed guard, owner-only setup protection, atomic and content-addressed state,
the staged `phases.json` commit, the loopback-only monitor with its strict CSP, the
`{ name, run }` command shape, the self-registering gate pattern and the `node:test`
suite with temporary projects are kept; they are defensible and evidenced above.
