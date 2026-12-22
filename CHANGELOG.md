# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.9.5] - 2026-12-22

### Added

- `maestro monitor`: a read-only, project-scoped live view of the mission. In a terminal
  it opens an interactive TUI with the Overview, Agents, Activity, Files, Plan, Tasks and
  Help views (`1`..`6`, `Tab`/`Shift-Tab`, `?`, arrows, `Enter`, `Esc`, `r`, `space`,
  `f`, `q`/`Ctrl-C`), clickable tabs, rows and footer buttons, wheel scrolling and SGR
  mouse tracking (off with `--no-mouse`, colors off with `NO_COLOR` or `TERM=dumb`).
  Piped or redirected it prints one readable snapshot; `--once` prints the plain summary,
  `--json` one JSON object without ANSI, `--interval <ms>` sets the 250..10000 ms refresh
  (default 1000), and `--help` lists the keys, sources and limitations. A usage error
  exits 2; outside a project it exits 1 and creates no file.
- `lib/monitor/`: the synchronous `readSnapshot(root)` model and the `startMonitor`
  TUI. It reads `.maestro/project/` (`state.json`, `phases.json`, `history.jsonl`,
  `delegation.json`, `PLAN.md`, phase files), task contracts and briefs under
  `.maestro/evidence/`, `.maestro/audit/changes.jsonl`, `.maestro/session/`
  (`current.json`, `active-runs.json`, `monitor-events.jsonl`) and run records
  (`dispatch.json`, `result.json`, `events.jsonl`). It writes nothing, shows only
  allowlisted metadata (no message, reasoning, tool argument, command line, environment
  value or token), masks credential-like text, confines every path to the project, and
  reports missing, partial or corrupt files as warnings.
- Native tool events recorded by the hooks in `.maestro/session/monitor-events.jsonl`:
  host, actor, stage, tool name and file paths only, with no change to guard or audit
  decisions.
- README (both languages), SKILL.md and `references/cli.md` document the monitor
  command, its views, keys, options, sources and limitations.

### Changed

- Version 0.9.5; the release assertion in `tests/acceptance/p06-refs-license.test.js`
  checks VERSION and `package.json`.

## [0.9.1] - 2026-12-17

### Added

- `maestro -ls` lists hook hosts, CLI implementers, detected tools and the saved default.
- Use `-h` with `-c`, `-k`, `-a`, `-z`, `-o` or `-cl` to select Codex, Kimi Code,
  Antigravity, ZCode, OpenCode or Claude Code respectively.
- `maestro --cli <engine>` sets the owner's global default implementer. The existing
  `delegate --cli <engine>` option still applies to one task only.

### Fixed

- Install and inspect grouped Codex hooks, migrate old MAESTRO entries, register
  UserPromptSubmit and respect the three-second SessionEnd limit.
- Require a brief for Codex subagent launches and catch redirects hidden by
  ambiguous quoting in shell commands. Clarify how to use read-only research
  briefs before plan approval.

## [0.9.0] - 2026-12-13

The guard, the state store, the planning doctrine and CLI delegation are hardened, the two
review and test skills ship, and MAESTRO is MIT licensed.

### Added

- `maestro goal check <file>` validates a GOAL.md (the eight sections and `SC-NN`
  criteria) and refuses `GOAL_INVALID`; `goal_defined` and `plan submit` are hard
  gates. Every phase carries a `## Goal criteria` section citing at least one `SC-NN`,
  the plan index lists the ids, and an accepted phase's citations always count
  (`GOAL_UNTRACED` otherwise).
- `maestro delegation native` turns CLI delegation off from the owner's terminal.
  `maestro -d` records a persistent setting in `.maestro/project/delegation.json` whose
  sha256 is chained into a `DELEGATION_ENABLED` event; `/maestro -d` in the chat grants
  it for that conversation only, bound to its session id by a chained
  `DELEGATION_GRANTED` event. The agent's own `-d` and `delegation native` are refused
  `OWNER_TERMINAL_REQUIRED`.
- The `/maestro-review` skill: a read-only deep review of the owner's categories, written
  to `.maestro/review/<YYYYMMDD-HHMM>/` (INDEX.md with coverage, F-NNN.md findings,
  FIX-REQUEST.md), with secrets and personal data redacted. `maestro findings check <dir>`
  validates the folder.
- The `/maestro-test` skill: exhaustive discovery of every testable point into
  `.maestro/test/<YYYYMMDD-HHMM>/` (TEST-PLAN.md, AUTOMATED.md, UI.md, MANUAL.md,
  REPORT.md); expected results come from intended behaviour, never from current output.
  `maestro testplan check <file>` validates the plan.
- `maestro link`, `unlink` and `doctor` also link every `skills/*/SKILL.md` next to
  maestro in the host's skills folder, keeping every user-added or user-changed file.
- MIT `LICENSE` (Copyright (c) 2026 Ali Nasser); `package.json` declares
  `"license": "MIT"`, and both READMEs have a license section.

### Changed

- The guard's shell parser is harder to bypass: `${...}` is read inside the expression, a
  quote desync fails closed, `<%ae>` and `<a@b>` are not redirects, and a
  backtick-newline is read both as a PowerShell continuation and as a bash substitution.
  The documented false denials are gone, and the honest limits stay in
  references/prevention-layers.md.
- The guard reads deleters and downloaders (`rd`/`rmdir`, `unlink`, `shred`,
  `Clear-Content`, `curl`, `wget`, `iwr`/`irm`) and detects hook removal with a read-only
  exemption.
- State writes take an exclusive project lock (`.maestro/project/.lock`, 10 s
  `LOCK_TIMEOUT`, stale recovery by pid and age, re-entrant); a lock file the folder
  refuses to create fails at once with `EPERM`/`EACCES`.
- `state.json` is committed by one rename, plan approve/freeze/revise write one transition
  patch, `phases.json` saves are staged and locked, and `history.recover` logs a rollback
  or rollforward as `RECOVERED`; an interrupted `phase start` or `phase close` resumes
  through every gate.
- Briefs carry "Why this task exists" (the phase objective, `SC-NN` ids and the GOAL.md
  path) and a fixed "Report format"; a rework brief cites this round's review, failed
  verify log and diff. New BRIEF.md and REVIEW-BRIEF.md templates; the heavy label reads
  "cheapest able".
- The conflict check is generic: a foreign `PreToolUse` hook covering Agent or Task is
  reported with neutral wording, and MAESTRO's own hook is not.
- `npm test` runs every `tests/acceptance/*.test.js` file after the top-level tests.
- The planning doctrine captures intent first (the literal ask, the underlying need, and a
  choice to ask now, open QUESTIONS.md, or decide), replies in the user's language while
  headings, markers, keys and code words stay English, and limits a phase to one to five
  tasks ordered by risk with a `Depends on` line; the FINAL-REPORT order and the CONTRACT
  example are corrected.
- The Credits sections credit delegate-skills and the Karpathy guidelines with their
  licenses, and the entry that named another orchestrator was removed.
- The 0.8.1 Antigravity hooks adapter and owner-only command guard are included; its
  conversation-bound delegation record and prompt-set mode are replaced by the owner setting
  and the chained chat grant.
- The doctrine and the prompt reminder no longer tell the agent to run `maestro -d delegate`:
  the agent runs `maestro delegate --contract <file> --tier heavy`, which routes the task to a
  CLI implementer when the owner has turned CLI delegation on and prints a native brief
  otherwise. The agent never adds `-d`. The README points at the same command.
- The guard's refusal of the agent's own `maestro -d` under an owner grant names the grant and
  points at the command without `-d` (`maestro delegate --contract <file> --tier heavy`).
- `maestro testplan check` refuses a scenario whose field is left empty (a trailing `---` or a
  heading is not a value), and a value may be written as a paragraph after a blank line: a `#`
  comment and a `---` line inside a fenced code block belong to the value. The plan is split at
  the `## S-NNN` headings before the fences are read, so a fence never crosses a scenario
  heading: a stray fence can no longer hide the next scenario from the check, and only a bare
  fence closes a block.

### Fixed

- A1-03: resuming from `suspended` is checked against the hash chain, so an edited
  `previous_state` is refused `TAMPER_DETECTED`.
- A1-06: admin-share UNC spellings of CLI-only files are classified by their drive form.
- A1-11: a task id that differs only in case is refused `TASK_ID_CONFLICT` before any
  write.
- Rework status and evidence are saved in one commit, and stale evidence is not cited
  after a recontract.
- The owner-only commands are refused inside a Kimi Code session: Kimi Code 2.10.0 exports
  `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` into every Bash tool child (verified
  statically in the installed binary; the live env check is still pending), and the
  CLI reads them as session markers.
- The guard refuses the owner-only delegation switches itself on the hosts whose session
  markers are not verified (antigravity, codex, zcode); claude-code is live-verified, and
  opencode and kimi-code are verified statically, so they keep the CLI's own refusal.
- A bare `maestro` run no longer drops the chat grant of the conversation.

### Removed

- The live records of the withdrawn Kimi run and its raw transcript files; a new live run
  is to be recorded on 0.9.0.

## [0.8.1] - 2026-12-09

### Added

- Antigravity hooks adapter (`maestro hooks install --host antigravity`,
  `.agents/hooks.json`): session start, PreInvocation (mode reminder),
  PreToolUse guard, PostToolUse audit, Stop checkpoint; camelCase payloads
  normalized (pull request #4 by MeoDaking).

### Fixed

- The delegation mode is tied to the conversation that set it. `maestro [-d]`
  records the host's conversation id with the mode (`delegation_session`);
  the guard, `maestro delegate`, the prompt reminder and session start count
  `cli` only for that conversation. Before, the record was one per project
  folder: a resumed or parallel conversation could show another one's `-d`.
- A prompt that starts with `/maestro` sets the mode at once from the user's
  words (`-d`: cli, none: native) instead of waiting for the agent to run
  `maestro`.
- `maestro mission shelve` reset the mode to native and `resume` brought back
  the shelved mission's mode; both now keep the conversation's mode.
- The guard refuses `maestro update`, `maestro uninstall` and
  `maestro mission shelve|resume` in a session by name
  (`OWNER_TERMINAL_REQUIRED`), also on hosts whose session markers the CLI
  does not know.

## [0.8.0] - 2026-12-02

The owner sometimes stops a mission in the middle to work on something else in the same
project folder. Until now the only way back was to rename or delete `.maestro/`, which
threw away the state, the plan, the evidence and the audit trail.

### Added

- `maestro mission shelve <name> --by owner --note "<owner words>"`: puts the whole
  current mission aside under `.maestro/shelves/<name>/` (a manifest with the state,
  the plan, the first line of `GOAL.md`, the git HEAD and the sha256 of every file,
  plus the whole `.maestro/` of the mission) and starts a fresh mission exactly like
  `maestro init` does. The owner's `.maestro/project/audit-ignore` comes back,
  everything else is new, the session record starts as `native`, and the new history
  holds a `MISSION_SHELVED` event. The owner's act: inside an agent session it
  refuses `OWNER_TERMINAL_REQUIRED` and nothing changes; refused `RUN_IN_FLIGHT`
  while a CLI run is alive and `SHELF_EXISTS` when the shelf is there.
- `maestro mission resume <name> --by owner --note "<owner words>" [--shelve-as <other>]`:
  verifies every file of the shelf against its manifest first (a hand-edited shelf is
  refused `TAMPER_DETECTED` and nothing changes), then shelves the mission that is
  active now (a fresh mission nobody touched is discarded) and moves the shelved
  mission back: state, plan, phases, tasks, evidence, history, memory and audit lines
  exactly as they were. What the outgoing mission attributed is carried over into the
  restored mission (one `mission-resume` audit line, actor `mission:<outgoing-name>`),
  so the restored audit stays clean; the rest stays unattributed for
  `maestro audit attribute`. The new history holds a `MISSION_RESUMED` event. Refused
  `RUN_IN_FLIGHT` and `SHELF_NOT_FOUND`.
- `maestro mission list`: one line per shelf (name, state, ts, the first line of the
  goal, the note). Allowed anywhere, also inside an agent session.
- `maestro status` prints `shelved: <n> (maestro mission list)` when at least one
  mission is shelved.
- The guard denies every write under `.maestro/shelves/` (`CLI_ONLY_FILE`): a shelved
  mission is written by the CLI only.
- The owner-terminal rule moved to `lib/core/owner.js`, shared by `hooks remove`,
  `hooks restore`, `hooks install --advisory`, `update`, `uninstall` and the new
  `mission shelve`/`mission resume` (same behaviour, same `MAESTRO_OWNER_TERMINAL=1`
  escape).
- SKILL.md: a section listing which commands the agent runs, which it runs only on
  the owner's decision, and which only the owner runs from their own terminal.

### Fixed

- The guard did not stop an agent from setting the owner escape itself
  (`MAESTRO_OWNER_TERMINAL=1 maestro update`, `export ...`, `$env:...`): any shell
  command in a session that names `MAESTRO_OWNER_TERMINAL` is now denied
  (`OWNER_ESCAPE`, every actor).
- `maestro init` lists `.maestro/shelves/` in `.git/info/exclude` with the other
  private folders.

## [0.7.3] - 2026-12-01

Field report (LogicPayroll p02t2): a verification command written with bash
single quotes failed on cmd.exe every time, so a correct task could never be
accepted and its phase never closed; nothing could replace the contract.

### Added

- `maestro task recontract <task-id> --contract <file> --by owner --note "..."`:
  replaces the contract of a task that is not accepted or delegated. It keeps
  the task id and implementer, never widens the scope, requires a valid,
  shell-portable contract, keeps the previous one as `contract.rev-<n>.json`,
  and clears every review record so diff, verify and the independent review
  run again against the new contract. Logged with both sha256 values, the
  changed fields and the owner's words.

### Fixed

- On Windows, `maestro task add` (and `task recontract`) refuse a
  verification command that quotes an argument with single quotes outside
  double quotes (`CONTRACT_INVALID`): cmd.exe passes them literally, so such
  a check could never pass. Commands run by `powershell`/`pwsh` are exempt.

## [0.7.2] - 2026-11-30

### Changed

- `maestro phase retest` also accepts a phase in `evidence_collected`: a
  reviewed task of a later phase that extended an earlier phase's acceptance
  test no longer leaves that phase unable to close (`TESTS_CHANGED`). The
  status does not change; the history event carries the owner's note, the
  old and new hashes and `evidence_predates_retest: true`.

## [0.7.1] - 2026-11-30

### Changed

- `maestro audit attribute <path>... --by owner --note "..."` works without
  `--run`: the files are recorded as the owner's (actor `owner`). As with a
  run, only their current content is covered, so a later edit is reported
  again by `maestro audit verify`.

## [0.7.0] - 2026-11-30

Fixes from a field report (LogicPayroll, D365).

### Fixed

- Lost update on `.maestro/project/phases.json`: `maestro phase evidence`
  (and `maestro review verify`) saved the copy they read before their long
  verification run, silently dropping `phase start`, `task add` or
  `review independent` made meanwhile. Both now continue from the current
  file after the run, and any save over a file changed since it was read is
  refused (`CONCURRENT_UPDATE`, nothing written).
- A CLI run whose relay reports an engine preflight failure (the kimi relay's
  10 s `kimi --version` bound after an idle machine) with nothing changed is
  retried once; the first attempt is kept as `run-<id>-preflight`.
- Guard false denials: a shell path built from a literal assignment in the
  same command line (`S=/tmp/x; ... > $S/out`) is resolved, Git Bash drive
  paths (`/c/...`) are read as Windows paths, and writes inside the system
  temp directory (outside the project) are scratch, not product code.
- The brief tells a native subagent that its host refuses report files from
  (Claude Code: "Subagents should return findings as text") to reply with
  the full report; SKILL.md tells the orchestrator to save it verbatim.
- README: restored the backslashes of the Windows paths in Troubleshooting.

### Added

- `maestro phase retest <NN> --by owner --note "..."`: records the
  acceptance-test hashes again after a reviewed task changed a test on purpose.
- `maestro audit attribute <path>... --run <run-id> --by owner --note "..."`:
  attributes files a past CLI run wrote but never recorded; never reassigns a
  main-agent write.
- `TASK_EXISTS` suggests a phase prefix (task ids are unique across phases).

## [0.6.0] - 2026-11-28

Three community fixes (pull requests #1, #2, #3 by MeoDaking).

### Added

- OpenCode model: the wizard asks for one when `opencode` is chosen
  (`--model <provider/model[#variant]>` headless), `maestro config model
  <engine> <model> [--variant <v>]` changes it, and `maestro -d delegate`
  takes `--model` / `--variant` for one run. The model is passed to the
  relay and recorded in the run.
- `flutter`, `dart` and `gradlew` count as runnable verification commands.

### Fixed

- `maestro -d delegate` to `opencode` always failed: its relay requires
  `--model` on a fresh run and MAESTRO never passed one.
- A verification command written in backticks passed the contract check but
  ran with the backticks (`review verify`, `phase evidence`). It now runs
  unwrapped.
- Re-delegating a task after `maestro task rework` gave the implementer the
  same brief: it now carries the rework reason and the path of review.md.
- A `#variant` in `--model` for an engine without variants is refused
  instead of being dropped silently.

## [0.5.0] - 2026-11-27

A frozen plan can be revised without starting over, and the audit fits
projects whose build writes into the tree (D365). Field report: an agent
asked the owner twice to rename `.maestro` and run `maestro init` again.

### Added

- `maestro plan revise --by owner --note "<owner words>"`: from
  `plan_frozen` or `executing` back to `planning`, with the frozen plan
  archived under `.maestro/archive/plans/rev-<n>/`. Every phase that is not
  accepted returns to pending; accepted work, evidence and history stay.
  Refused while a CLI run is in flight (`RUN_IN_FLIGHT`).
- `maestro phase revise <NN> --file <PHASE.md>`: replaces a pending phase
  while the plan is draft.
- SKILL.md: never ask the owner to delete `.maestro/` or re-init.

### Fixed

- `maestro audit verify` reported git-ignored build output (`bin/`,
  `XppMetadata/`, `.vs/`) even when `.maestro/project/audit-ignore` listed
  it: the git scan never read audit-ignore. It now skips git-ignored files
  that audit-ignore lists; tracked files are never skipped.
- A CLI run that ended in timeout, failure or interruption did not record
  the files it changed, so they showed as unattributed. They are now
  recorded with the run's actor and `ok: false`.

## [0.4.2] - 2026-11-26

### Fixed

- Running the test suite with `npm test` could break the real global
  `maestro` command (`Cannot find module ...node_modules\maestro-skill\bin\maestro.js`).
  `npm test` exports `npm_config_prefix` pointing at the real global npm
  folder; one link test removed the key from its own overrides but
  inherited it back from `process.env`, so `npm link` ran against the real
  prefix with a temp skill folder that was deleted afterwards.
  `scripts/run-tests.js` now removes every inherited `npm_config_*` key
  before any test runs, the link tests drop them too, and the runner fails
  loudly if the real global maestro link changed during the run.

## [0.4.1] - 2026-11-26

Field fixes: a MAESTRO session could not delegate from the first try.

### Fixed

- The guard denied the Claude desktop app's own task-list tool
  (`mcp__ccd_turn__update_plan`) as a product write. Host UI MCP tools
  (`mcp__ccd_*`, widgets, the browsers, scheduled tasks, the connector
  registry) are no longer treated as writes.
- The guard denied read-only shell commands whose grep or sed pattern held
  XML tags (`grep "<Name>\|<Table>" f.xml`): its raw pass read the `>` of
  the tag as a redirect. Tag tokens are now ignored there; real redirects,
  unquoted `<in>out` included, are still denied.
- An MCP tool whose name says `generate` now counts as a write.

### Added

- `maestro doctor` and the session-start context report setups that block
  delegation: the Agent tool listed in `permissions.deny` of a Claude Code
  settings file (another orchestrator can add it, so no native subagent can
  run), and another orchestrator's hooks in the same project.
  `doctor --json` carries them under `conflicts`.

## [0.4.0] - 2026-11-24

With `-d`, coding goes only to a CLI implementer; subagents keep the work
around it. The principle follows delegate-skills
(https://github.com/amElnagdy/delegate-skills).

### Changed

- Tiers: light covers web research and evidence gathering; specialized
  covers planning, review of returned work and light tests; heavy is all
  coding, heavy tests included.
- `maestro delegate` under `-d` refuses a light or specialized contract
  whose scope lists a non-test file (`CLI_REQUIRED`, exit 3).
- Guard (with hooks):
  - a subagent launch (Task, Agent) must name an existing maestro brief
    (`SUBAGENT_WITHOUT_BRIEF`, every mode);
  - under `-d`, a subagent run of a heavy brief, or a subagent write to a
    non-test product file, is denied `CLI_DELEGATION_REQUIRED`;
  - a direct engine or relay launch is denied under `-d` too
    (`CLI_DIRECT_LAUNCH`): the only route is `maestro -d delegate`.
- Claude Code: a new UserPromptSubmit hook adds one line naming the
  delegation mode on every prompt. The PreToolUse matcher now covers Task
  and Agent. Run `maestro -h` again in each project to pick this up.

## [0.3.4] - 2026-11-23

`-d` belongs to the conversation that gives it, and the agent trusts the
recorded mode.

### Fixed

- The agent could ignore a `-d` the user had given: SKILL.md told it to
  trust only the invocation it could see, so after a compaction it
  disregarded `delegation: "cli"` in the session record. The record is
  now the truth for the agent and the guard alike.
- A `-d` from an earlier conversation could carry over into a new one.
  With hooks installed, SessionStart now starts every new conversation
  (source startup or clear) as `native`; compaction and resume keep the
  recorded mode.

### Documentation

- README (both languages): where `-d` is given, `maestro session`, and
  troubleshooting for `Cannot find module ...maestro-skillinmaestro.js`
  (a global command left pointing at a removed folder) and for `~` in
  PowerShell.

## [0.3.3] - 2026-11-22

Without `-d`, no external engine CLI runs.

### Fixed

- A session started with `-h` but without `-d` could still delegate to
  an external engine: SKILL.md only said heavy work goes to a CLI "with
  -d", and the guard did not watch engine launches. The guard now denies,
  with `CLI_DELEGATION_DISABLED`, any shell command of the main agent or
  a subagent that launches claude, codex, kimi, opencode or zcode
  (directly, through npx/bunx/pnpm dlx/yarn dlx or Start-Process), or a
  delegate relay script, while the session has no `-d`.

### Changed

- SKILL.md and references/delegation-tiers.md state the rule outright:
  without `-d` every task runs on native subagents; only the user turns
  `-d` on, and a saved preference such as `coding_cli` never does.
- The session-start context names the delegation mode.

## [0.3.2] - 2026-11-22

Windows: the `maestro` command runs again instead of opening in an
editor, and `doctor` explains the state of the global command.

### Fixed

- On Windows, running `maestro` could open `bin/maestro.js` in an editor
  (for example VS Code) instead of running it. The global shims had been
  generated by npm from an older copy without the node shebang, so they
  call `maestro.js` directly and Windows opens it with its file
  association; updating the folder does not rewrite shims. `maestro
  doctor` now reports the command state (`command: ok`, `not linked`, or
  `STALE` with the one-line fix `node <skill folder>/bin/maestro.js
  link`), and `maestro link` refuses to finish when the shim it generated
  does not call node. README troubleshooting covers it.

### Changed

- `maestro doctor --json` now prints an object
  `{hosts: [...], command: {state, shim, fix}}` instead of a bare array.

## [0.3.1] - 2026-11-22

Piping: the `maestro` command and the hook entry point survive readers that
close the pipe early.

### Fixed

- Piping `maestro` output into a reader that closes early (`maestro | head -1`,
  PowerShell `| Select-Object -First 1`) no longer crashes with an unhandled
  EPIPE error and a stack trace; the command stops writing and exits with its
  own exit code. The hook entry point got the same handling, so a host closing
  the pipe early cannot replace a hook verdict's exit code.

## [0.3.0] - 2026-11-22

Uninstall: remove MAESTRO from every project and the machine in one
confirmed command; plus a link check that no longer fails on redacted npm
output.

### Added

- `maestro uninstall [--dry-run] [--yes] [--keep-config] [--project-data]`:
  removes MAESTRO hooks from every recorded project and the current one
  (other hooks untouched), unlinks the command, removes the skill (through
  the skills CLI, or by deleting the validated skill folder), deletes the
  global config unless `--keep-config`, and deletes the current project's
  `.maestro/` only with `--project-data`. It lists every path first, asks
  for confirmation unless `--yes`, refuses without a terminal and without
  `--yes`, and runs only from the owner's terminal. The project registry is
  `MAESTRO_HOME/projects.json`, written by `maestro hooks install` and
  pruned by `maestro hooks remove`.

### Fixed

- `maestro link` (and `maestro update` step 2) reported a false
  `link failed` when the npm prefix path contained a UUID- or token-shaped
  segment, because npm redacts such segments in its output as `***`; the
  prefix now comes from `npm_config_prefix` when set, and redacted output
  gives a clear warning instead of a failure.

## [0.2.0] - 2026-11-22

Install and update: the `maestro` command reaches PATH, runs after install,
and stays current.

### Added

- `maestro link` / `maestro unlink`: put the `maestro` command on PATH by
  running `npm link` inside the skill folder (the folder holding the running
  `bin/maestro.js`, never the cwd). The global command is a symlink, so it
  follows the folder; `link` also checks that the global package resolves to
  the skill folder and prints the npm prefix bin directory, and `unlink`
  removes the global link again.
- `maestro update` (with `--dry-run`): update the skill in one command — the
  owner's act, refused inside an agent session (`OWNER_TERMINAL_REQUIRED`).
  Five steps, one line each; a failed step stops the run with exit 1: update
  the skill (`git pull --ff-only` in a git checkout, else
  `skills update maestro` when the skills lock file lists maestro), relink,
  verify (`maestro --help` and `scripts/verify-delegates.js`), refresh the
  project hooks for every host whose config already carries MAESTRO entries,
  and report `maestro <old> -> <new>` from VERSION. `--dry-run` prints the
  same steps and changes nothing.
- `maestro --version` / `maestro version`: print the version from VERSION.
- README: the install is now two required steps with npx (install the skill,
  then make the `maestro` command available), plus project-structure and
  how-it-works diagrams.

### Fixed

- `bin/maestro.js` shipped without its `#!/usr/bin/env node` shebang, so the
  `maestro` command did not run after install.

## [0.1.0] - 2026-11-16

Initial version: the MAESTRO-SKILL doctrine, the `maestro` CLI, project-level
hooks for five hosts, the vendored delegation relays, and the test suite.

### Added

- Repository scaffold: `package.json`, `.gitattributes`, `VERSION`, `CHANGELOG.md`.
- Test harness: `scripts/run-tests.js` (wired as `npm test`), `tests/helpers.js`
  (`mkProject`, `withHome`, `runCli`, `cleanupAll`), `tests/fixtures/README.md`,
  and the first harness tests in `tests/harness.test.js`.
- CLI and flags: the `maestro` command accepts `-d` and `-h` in any order or
  repetition (`-d -h` = `-h -d` = `-d -d -h`), refuses an unknown flag with
  exit 2 and the known flags named, rejects clusters such as `-dh`, and prints
  the usage on `--help` or `maestro help`. The one-time configuration wizard
  lists only the CLIs really discovered on the machine and records every
  engine's read-only class separately from the user's default choice; it never
  asks twice.
- Lifecycle and gates: the mission state machine (`initialized` through
  `archived`, plus `suspended`) with gate refusals that exit 3 and name their
  code (`ILLEGAL_TRANSITION`, `PLAN_NOT_APPROVED`, `QUESTIONS_OPEN`,
  `TAMPER_DETECTED`, ...). Every transition appends one hash-chained line to
  `history.jsonl`; any inconsistency is refused with `TAMPER_DETECTED`. Plan
  approval records the owner's words and requires zero open questions; the
  freeze records the sha256 of PLAN.md and every PHASE-NN.md.
- QUESTIONS negotiation: each question carries a reason, three options with
  pros and cons, and a custom slot (a block missing any part is rejected);
  `questions add|check|answer|none`; a resolved question is refused when
  raised again (`QUESTION_ALREADY_RESOLVED`), and `questions none` records
  that no decision needs the owner.
- Phases with evidence: acceptance tests must exist on disk before a phase
  starts, and a phase cannot close without recorded verification evidence
  (`EVIDENCE_MISSING`), even when every task is checked.
- 9-field delegation contracts: the validator rejects a contract missing any
  of the nine fields (Task ID through Completion Criteria), a light tier that
  writes product files, an empty Assumptions field, and completion criteria
  without a runnable command.
- Three delegation tiers — light, specialized, heavy — kept separate. Heavy
  runs a native subagent by default or, with `-d`, a CLI implementer through
  the vendored, hash-pinned delegate-skills v0.5.0 relays (commit `3aa72d6`,
  per-file sha256 checked by `node scripts/verify-delegates.js`). Dispatch
  runs the relay as a child process with no shell, records git HEAD before and
  after plus the run output, and surfaces failures (status, exit code, stderr
  tail, run path) instead of swallowing them. A read-only request against an
  engine whose read-only class is `none` is refused.
- Review gate: `review diff`, `review verify` and `review independent` are
  produced by the CLI itself — the diff includes executor-created new files
  without touching the index, the verification commands are run by the CLI,
  and a reviewer equal to the implementer is refused. A task cannot be
  accepted without all three (`REVIEW_INCOMPLETE`, `REVIEWER_NOT_INDEPENDENT`).
- Memory: four types (user preferences, project, session, execution evidence)
  across Global, Project and Session scopes, with promotion across scopes,
  a decision log, and partial retrieval (`evidence show` is bounded; more
  needs `--full`).
- Verified archive/restore: the 9-item archive is written through a temp file,
  re-read, and accepted only after every hash is recomputed and compared
  (`HOOK_ARCHIVE_FAILED` and a non-zero exit on any failure); restore picks
  the latest valid archive and skips and reports invalid ones.
- Project-level hooks for five hosts (claude-code, codex, kimi-code, zcode,
  opencode): an idempotent installer that touches only its own entries and
  backs the original config up once, a guarded restore that refuses after
  foreign edits, a read-only doctor, the product-code guard
  (`MAIN_AGENT_PRODUCT_WRITE` and friends, fail-closed on write and shell
  tools), the audit trail (`.maestro/audit/changes.jsonl`, `guard.log`,
  `audit verify` with unattributed-change listing), and the executor token
  that lets a `-d` CLI implementer write product files under installed hooks
  as `cli:<engine>:<run>`.
- Doctrine and documentation: `SKILL.md`, the reference files under
  `references/`, the templates (PLAN, QUESTIONS, PHASE, CONTRACT,
  PHASE-REPORT, FINAL-REPORT), `README.md` and `README.ar.md`.
- Live verification records (`tests/live/`): the Claude Code live run of
  2026-11-18 (guard deny with a guard.log line, `.maestro` write allow,
  SessionStart context; caveats recorded), the `-d` delegation to a real
  claude (executor token, acceptance test passed, active-runs cleared,
  `REVIEW_INCOMPLETE` and `REVIEWER_NOT_INDEPENDENT` enforced live), and the
  Kimi finding that Kimi Code 2.5.3 does not load project hooks. ZCode could
  not be started on the test machine; Codex and OpenCode are not installed —
  those three stay contract-tested only. The three defects found in the live
  runs (empty diff for new files, over-attribution, no CLI path for zero
  questions) were fixed before the release, with regression tests written
  first (`tests/live-regressions.test.js`).

### Known limits

- Hook prevention is not a sandbox: the shell scan is a heuristic, MCP write
  verbs outside the guard regex pass, and a deleted or renamed hook config
  disables the guard. `maestro audit verify` catches such changes after the
  fact (see `references/prevention-layers.md`).
- The plan-approval gate records the owner's words but cannot prove a human
  approved.
- Hosts that do not mark subagents in the hook payload cannot tell main from
  subagent; the guard falls back to guarding everyone.
- No native PostCompact event is wired on any host; restore runs at
  SessionStart.
- ZCode has no PreCompact and no SessionEnd hook, so its archive is the
  rolling Stop checkpoint; it could not be started on the test machine and is
  contract-tested only.
- Kimi Code ignores the PreCompact return value and has no compact source at
  SessionStart; restore runs at the next SessionStart when a newer archive
  exists. Kimi Code 2.5.3 does not load project hooks (live-verified
  2026-11-18); the installer prints a WARNING and MAESTRO does not write the
  user config.
- Codex needs two manual steps the installer prints (`features.hooks = true`,
  then `/hooks` trust) and, with OpenCode, is contract-tested only; the
  OpenCode plugin is experimental (guard and audit only, restore by hand).
- An active-run record can be left behind if `maestro delegate` is killed
  hard, and concurrent dispatches update `.maestro/session/active-runs.json`
  without a lock.
- `maestro hooks install --advisory` is recorded but the guard does not read
  it yet.
- The CLI does not gate `final_audit -> reporting` or `reporting ->
  archived`; the doctrine makes the agent check the audit and the report
  itself. After the plan freeze no phase can be added, so a final-audit
  finding that needs code goes back to the owner.
