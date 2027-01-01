# CLI reference

`maestro [-d] [-h] [<command> ...]`. Node 18 or later, no dependencies. Without the
command on PATH, run `node <skill directory>/bin/maestro.js`. The registry loads every
command from `lib/commands/`.

Every command acts on the project root: the nearest ancestor of the current directory
whose `.maestro/` holds `project/state.json` or `project/history.jsonl` (what `maestro init`
creates), else the git toplevel, else the current directory. The hooks use the same rule
for the session directory. A bare or partial `.maestro/` directory never makes a root.

## Learning

See the [bilingual operating guide](learning.md#operating-the-two-stores) for
owner review, local MCP permissions, retention, offline verification and recovery.
Examples use placeholders.

Use `maestro learning --help` for the available commands. Add `--json` before
the command for a single JSON result, for example `maestro --json learning list --project`.

| Command | Behavior |
| --- | --- |
| `learning search <query> [--stage <stage>] [--files <json-array>] [--limit <n>]` | Search applicable learning with the same selector as MCP. |
| `learning suggest --architecture` | Preview pending setup decisions from at least three distinct currently verified project tasks. Reads only. Use the explicit `setup adr new` and owner `setup adr approve` flow for changes. |
| `learning record --file <json>` | Capture a validated observation as a project candidate. |
| `learning verify <PL-id> --file <json> --preview` | Preview the current independently attributed review binding. |
| `learning verify <PL-id> --file <json>` | Checks the current named independent review and passing verification. Reviewer names are self-declared. |
| `learning outcome <PL-id> <action>` | Record a project outcome using retrieved, included, applicable, applied, ignored or violated. |
| `learning exception <GL-id> --project` | The owner records a project-local exception that withholds the selected global lesson. |
| `learning exceptions --project` | List project-local exceptions. |
| `learning promote <PL-id> --global [--file <json>]` | Draft a project-local proposal from a confirmed lesson. |
| `learning proposals [--limit <n>] [--cursor <token>]` | Page through active proposals with exact content and revision digests. |
| `learning review --file <json>` | Owner-terminal batch review of explicitly selected proposals. |
| `learning edit <id> [--digest <sha256>] --file <json>` | Owner-terminal revision of proposal wording. |
| `learning approve <id> --digest <sha256>` | Owner-terminal publication of the exact reviewed revision. |
| `learning reject\|defer <id> [--digest <sha256>]` | Owner-terminal decision on the current proposal. |
| `learning list [--project\|--global]` | List the selected scope, defaulting to project. |
| `learning show <id>` | Show a lesson using its PL- or GL- prefix. |
| `learning check\|recover [--project\|--global]` | Check or recover the selected store. Global recovery requires the owner terminal. |
| `learning export [--project\|--global] --file <directory>` | Owner-terminal backup of the selected scope. Returns its digest. |
| `learning import [--project\|--global] --file <directory> --digest <sha256>` | Owner-terminal restore into an empty matching scope using the retained digest. |
| `learning clear [--project\|--global] --confirm` | Owner-terminal clear of the selected scope. Moves active data into a retained recovery archive. |

`--stage verification` includes general lessons and lessons tagged
`stage-verification`. Without `--stage`, only general lessons are eligible.
See [learning](learning.md) for stage tags.

Global reads work outside a project. Global outcomes are currently refused
until project-local recording of global references is available. See
[learning](learning.md) for input and proof requirements.

`maestro mcp` serves the read-only `maestro_memory_search` tool over stdio
for the initialized project at launch. See [learning](learning.md) for details.

## Flags

| Flag | Meaning |
|---|---|
| `-d`, `--delegate` | CLI delegation for heavy tasks (terminal-only; chat `/maestro -d` grants are retired/removed). Owner's terminal: bare `maestro -d` persists `.maestro/project/delegation.json` (`set_by: "owner-terminal"`), applying to every session until `maestro delegation native` is run there. Every persistent enable appends a hash-chained `DELEGATION_ENABLED` history event with the setting file's sha256; only the matching event makes the file count. An agent's `-d` is refused `OWNER_TERMINAL_REQUIRED` when the owner setting is not already on. `maestro status` and `maestro session` show it and name a file without its event as ignored. |
| `-h`, `--hooks` | install the project hooks (bare `maestro -h`) |
| `-c`, `-k`, `-a`, `-z`, `-o`, `-cl` | with `-h` select codex, kimi-code, antigravity, zcode, opencode, claude-code respectively. One host per invocation, overriding MAESTRO_HOST. |
| `maestro -ls` | list hook hosts, supported CLI implementers, detected engines and saved default. Does not run setup or change the project. |
| `maestro --cli <engine>` | owner's terminal, set the global default CLI using the wizard's discovery checks. Can be combined with `-h -d -c` after initialization. Alone it neither grants delegation nor starts a task. `delegate --cli <engine>` still overrides one task only. |
| `--help` | usage; `maestro help` prints the same |
| `--version` | prints `maestro <VERSION>`; `maestro version` prints the same |

Flags come before the command. Order and repetition do not matter: `-d -h`, `-h -d` and
`-d -d -h` are the same. An unknown flag exits 2 with
`maestro: unknown flag "<x>". Known: -d, -h, --help, --version, -c, -k, -a, -z, -o, -cl, --cli, -ls`; a cluster such as `-dh` is refused
with the hint "use -d -h". `-h` never means help.
A global flag given with a command that ignores it is a usage error (exit 2) and the
command does not run: `-h`/`--hooks` belongs to the bare invocation, `-d`/`--delegate` to
the bare invocation and to `maestro delegate` (`maestro -h version` and `maestro -d init`
are refused, `maestro -d delegate ...` is not).

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | runtime or executor failure (relay failed, verification failed, archive failed, unattributed changes) |
| 2 | usage error (unknown flag, command or argument; `UNSUPPORTED_ENGINE`; init or install in home or root) |
| 3 | gate refusal: `<CODE>: <one-line reason>` on stderr |

## Commands

### Session

| Command | Does |
|---|---|
| `maestro [-d] [-h]` (bare) | runs the wizard while incomplete; records `.maestro/session/current.json` (`delegation: cli or native`, `hooks`) when `.maestro/` exists; with `-d` from the owner's terminal it first writes the persistent setting `.maestro/project/delegation.json` (`set_by: "owner-terminal"`). An agent's bare `maestro` never resets an active owner setting; an owner's bare `maestro` records the session record as `native` while the persistent `delegation.json` setting still applies. With `-h` installs hooks for the explicit shortcut, `MAESTRO_HOST` or claude-code; prints at most 20 status lines |
| `maestro delegation native` | owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing changes). Turns the persistent CLI-delegation setting off (`.maestro/project/delegation.json` becomes native), resets the session record to native, and appends a hash-chained `DELEGATION_DISABLED` history event (setter and time) |
| `maestro init` | creates `.maestro/{project,session,evidence,archive,audit,host}`, the initial state (with the audit baseline: git HEAD and time) and the genesis history line; adds `.maestro/{evidence,session,archive,host,shelves,review,test,project,audit,learning}/` to `.git/info/exclude` (every private folder; `.maestro/setup/` stays the only shareable one); idempotent; refused in the home directory or a filesystem root; takes no arguments, so an extra one (a path, a trailing `--help`) is a usage error (exit 2) and nothing is initialized |
| `maestro status` | root, delegation mode and (when cli) how and when it was turned on (`set by owner-terminal at <ts>` from the hash-chained event), effective effort level and source, guard pause state when paused, state (and "from" when suspended), plan, last transition, next allowed transitions; the architecture line carries the setup version state (`outdated`, `newer` or `invalid`) when it is not `current` |
| `maestro plan revise --by owner --note "<owner words>"` | reopens a frozen plan (state `plan_frozen` or `executing`): archives it under `.maestro/archive/plans/rev-<n>/`, state `planning`, plan `draft`, every non-accepted phase back to `pending`. `RUN_IN_FLIGHT`, `ILLEGAL_TRANSITION`. Never start over with a new `.maestro/` |
| `maestro phase revise <NN> --file <PHASE.md>` | replaces a pending phase's file while the plan is draft (after `plan revise`); `PLAN_FROZEN` otherwise |
| `maestro session` | prints the effective record: `delegation` (`cli` from the owner's `project/delegation.json` setting, else `native`), `set_by` (`owner-terminal` when cli) and `set_at` (the matching chained event's time), plus the session record `.maestro/session/current.json` (`hooks`, `session_id`, `started_at`). Only a setting backed by its `DELEGATION_ENABLED` event (sha256 match) counts; otherwise `delegation` is `native` and `ignored` names the unrecorded file. The owner terminal setting applies to every session and survives new conversations until `maestro delegation native` |
| `maestro state show` | prints `state.json` |
| `maestro state transition <to> --reason <text>` | one lifecycle transition (see [state-machine.md](state-machine.md)) |
| `maestro guard status [--json]` | read-only, allowed inside agent sessions. Reports whether the guard is `paused` or `active`, plus `set_by`, `ts`, `note`, `event_seq`, and `ignored` when a `guard-pause.json` lacks a matching `GUARD_PAUSED` event |
| `maestro run cleanup [--json]` | removes stale entries (dead parent `pid` or expired `expires_at`) from `.maestro/session/active-runs.json` under the project lock; live runs are never removed |

#### Terminal-only delegation setting

CLI delegation is controlled solely from the owner's terminal via
`.maestro/project/delegation.json`, backed by its hash-chained `DELEGATION_ENABLED` event
(sha256 match). It applies to every session in the project; there are no per-conversation
chat grants or session attestation files. A `delegation.json` file without its matching
`DELEGATION_ENABLED` event is ignored and named by `maestro status` and `maestro session`.

### Monitor

`maestro monitor` is a read-only, project-scoped view of the mission: it opens the
project's own records and writes nothing (not into the project, not into
`MAESTRO_HOME`). It resolves the project root from the current directory or a nested
directory; outside a project it exits 1 with a message naming the root and creates no
file.

| Invocation | Does |
|---|---|
| `maestro monitor` | with both stdin and stdout a TTY, opens the interactive monitor; piped or redirected, prints one readable text snapshot and exits |
| `maestro monitor --once` | prints one plain text snapshot and exits |
| `maestro monitor --json` | prints one JSON object without ANSI and exits (`version: "maestro-monitor.v1"`, `root` absolute, `state`, `plan` with `path`/`status`/`revision`/`source`/`text`, `host` or `null`, `hostSource`, `delegation`, `phases`, `tasks`, `agents`, `activity`, `files`, `warnings`, plus `session`, `runs`, `latestTransition`). Takes precedence over `--once` and the interactive view |
| `maestro monitor --interval <ms>` | refresh interval in milliseconds, integer 250..10000 (default 1000) |
| `maestro monitor --no-mouse` | do not enable SGR mouse tracking (`?1000h`/`?1006h` stay off) |
| `maestro monitor -web` / `--web` | starts the read-only web monitor bound strictly to `127.0.0.1`: serves `/` (HTML shell), `/app.css`, `/app.js` and `/api/snapshot` (legacy v1 JSON, `Cache-Control: no-store`; `?learning=1` opts into v2 with bounded, read-only learning counts and no lesson prose), prints the bound `http://127.0.0.1:<port>/` URL and opens the browser unless `--no-open`. Every response sets a strict `Content-Security-Policy` (`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`; a non-loopback `Host` gets `403`, non-`GET`/`HEAD` gets `405` (`Allow: GET, HEAD`), unknown paths `404` and `/favicon.ico` `204`. Cannot be combined with `--once` or `--json` (exit 2); SIGINT/SIGTERM shut down cleanly and nothing is written |
| `maestro monitor --port <n>` | web monitor port, integer 0..65535 (default 0: a free loopback port); an invalid value is a usage error (exit 2) |
| `maestro monitor --no-open` | with `-web`/`--web`, do not open the default browser |
| `maestro monitor --help` | prints usage, keys, sources and limitations (exit 0) |

An unknown option or an invalid `--interval` is a usage error (exit 2). `NO_COLOR`
(non-empty) or `TERM=dumb` disables color; `FORCE_COLOR` (non-empty) enables it.

Views: `Overview` (`1`), `Agents` (`2`), `Activity` (`3`), `Files` (`4`), `Plan` (`5`),
`Tasks` (`6`), `Help` (`7` or `?`) and `Learning` (`8`). `Tab` and `Shift-Tab` cycle the views. `Up`/`Down` select
a row or scroll a document, `Left`/`Right` focus the list or detail pane for the arrows
and the wheel (no on-screen marker), `PageUp`/`PageDown` scroll a page, `Home`/`End` jump
to the first or last row or line, `Enter`
opens the details of the selected row, `Esc` goes back, `r` refreshes now, `space` pauses
and resumes the refresh, `f` toggles follow of the newest activity entry, and `q` or
`Ctrl-C` quits and restores the terminal (raw mode off, mouse reporting off, cursor
shown, alternate screen left). With the mouse enabled, clicking a tab, a row or a footer
button (`Refresh`, `Pause`/`Resume`, `Follow`/`Unfollow`, `Help`, `Back`, `Quit`) acts
on it, and the wheel scrolls the pane under the pointer. The details show the task
objective, constraints, verification commands, review records and brief path; phase
details; agent engine, task, model, host, status, last tool and last stage; intended
tool use separately from recorded edits; touched files with actor and edit count; and
warnings.

Sources: `.maestro/project/` (`state.json`, `phases.json`, `history.jsonl`,
`delegation.json`, `PLAN.md`, `phases/PHASE-<NN>.md`), task contracts and briefs under
`.maestro/evidence/`, `.maestro/audit/changes.jsonl`, `.maestro/session/`
(`current.json`, `active-runs.json`, `monitor-events.jsonl` written by the native hook
instrumentation), and the run records (`dispatch.json`, `result.json`, `events.jsonl`)
under `.maestro/evidence/<phase>/<task>/run/`.

The interactive Learning view shows project and global lesson counts, recent project
lesson IDs and current-mission outcomes. Refresh with `r` to read the latest records.
Unavailable stores are reported separately. Lesson and proposal prose is omitted.

Limitations: the monitor reports what the project records say, never what a process is
doing right now. A host without hooks writes no native event, so a missing agent is
`unknown`, not idle. Only allowlisted metadata is read: no message, reasoning, raw tool
argument, command line, environment value, credential or executor token hash is shown,
and credential-like text in a directive is masked. Every path is confined to the
project (symlinks and junctions included), reads are bounded, and a missing, partial or
corrupt file yields a partial view plus a warning. The monitor has no edit action, runs
no init, archive, install or repair, and opens no file or external program on click.

### Missions (shelf)

The shelf puts a whole mission aside and brings it back exactly as it was. The shelf lives
in `.maestro/shelves/<name>/`: `manifest.json` (state, plan, the first line of `GOAL.md`,
the git HEAD and the sha256 of every file) plus `mission/`, the mission's `.maestro/`
contents. Only the CLI writes there: the guard denies every write under
`.maestro/shelves/`.

`.maestro/setup/`, `.maestro/review/`, `.maestro/test/` and `.maestro/learning/` are
project-level: they belong to the project, never to a mission, so a shelf never holds them
and every `shelve` or `resume` leaves them in place. Every other folder under `.maestro/`
(`project`, `session`, `evidence`, `archive`, `audit`, `host` and unknown entries) is
mission state and moves with the mission; `shelves/` never moves.

An old or hostile shelf is refused before anything moves: a shelf whose `mission/` holds a
project-level folder (`learning` or a case alias such as `Learning`) or a symlink, junction
or special entry fails `resume` with `TAMPER_DETECTED` and stays intact for deliberate
recovery; `shelve` refuses a symlink, junction or special entry that would enter the shelf
before any rename. Both learning stores stay where they are, byte-identical.

| Command | Does |
|---|---|
| `maestro mission shelve <name> --by owner --note "<owner words>"` | owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing changes). Moves every entry of `.maestro/` except `shelves/` and the project-level `setup/`, `review/`, `test/`, `learning/` into `.maestro/shelves/<name>/mission/`, writes the manifest, and starts a fresh mission exactly like `maestro init` (new state, new audit baseline, genesis history line); the owner's `.maestro/project/audit-ignore` comes back, everything else is new and the session record starts as `native`. History event `MISSION_SHELVED` in the new mission. Refused `RUN_IN_FLIGHT` (a CLI run is alive) and `SHELF_EXISTS` (the shelf exists); `TAMPER_DETECTED` on a broken chain. `<name>` is letters, digits, dot, dash and underscore, 1 to 64 characters (else exit 2) |
| `maestro mission resume <name> --by owner --note "<owner words>" [--shelve-as <other>]` | owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing changes). Verifies every file of the shelf against the manifest first (`TAMPER_DETECTED`, nothing changes), then shelves the mission that is active now (under `--shelve-as`, else `auto-<UTC yyyymmddThhmmss>`; a fresh mission nobody touched is discarded instead) and moves the shelved mission back to `.maestro/`, state, plan, phases, evidence, history, memory and audit lines exactly as they were. What the outgoing mission attributed is carried over into the restored mission (one `mission-resume` audit line, actor `mission:<outgoing-name>`); the rest stays unattributed for `maestro audit attribute`. History event `MISSION_RESUMED`. Refused `RUN_IN_FLIGHT` and `SHELF_NOT_FOUND` (no such shelf) |
| `maestro mission list` | one line per shelf: name, state, ts, the first line of the goal and the note. `no shelved missions` when there is none. Allowed anywhere, also inside an agent session |

### Architecture setup

`.maestro/setup/` is the project's Architectural Source of Truth: `INDEX.md`, the
nine numbered architecture documents (system architecture, technology stack, design
patterns, project structure, layer architecture, communication and contracts,
engineering standards, architectural constraints and `09-release-management.md`),
`SETUP-VERSION` (the document-set version, one `MAJOR.MINOR.PATCH` line),
`brownfield-analysis.md` for a Brownfield project, `adrs/ADR-NNN-<slug>.md`,
`decisions/DECISION-NNN-<slug>.md`, and the `cli_only` control files `manifest.json`,
`policy.json` and `protection.json`, which only `maestro setup` writes.
The folder is project-level (never moved by `shelve` or `resume`) and the only shareable
folder of `.maestro/`: every other `.maestro/` folder — `project`, `session`, `evidence`,
`archive`, `audit`, `host`, `shelves` and the project-level `review`, `test` and
`learning` — is private and listed in `.git/info/exclude` by `maestro init`. When an
exclude rule covers `.maestro/setup/`, `maestro setup init` rewrites a bare `.maestro/` rule
to `.maestro/*` and appends the exceptions (`!.maestro/setup/`, `!.maestro/setup/**`).
`/maestro-setup` is the bundled companion skill that fills the folder in.

The folder carries its own document-set version, separate from `manifest.json` `version`
(the content and ADR revision): `SETUP-VERSION` holds one `MAJOR.MINOR.PATCH` line, and a
legacy folder with no `SETUP-VERSION` reads as `1.0.0`. `maestro setup discover --json`,
`maestro setup check --json` and `maestro setup verify --json` report it as
`setup_version`, `current_setup_version` (the version this skill publishes), `setup_state`
(`current`, `outdated`, `newer` or `invalid`), `outdated`, `newer`, `missing_docs` (the
numbered documents not on disk) and `update_hint` (the next step, `null` while current).
`maestro status` and `maestro doctor` print the state when it is not `current`;
`maestro doctor --json` reports the same fields under `architecture` and leaves
`missing_docs` out while every document exists.

`maestro setup check` tells an outdated setup from an invalid one. A setup older than this
skill whose missing documents are all ones the version gap introduced (a `1.0.0` setup
missing only `09-release-management.md`) is refused `SETUP_OUTDATED` before the document
content is validated; a document its own version already required stays `SETUP_INVALID`,
and a `SETUP-VERSION` that is not one semver line is `SETUP_INVALID` too. A setup newer
than the skill is refused `SETUP_VERSION_NEWER`: update MAESTRO itself. There is no
`maestro setup upgrade` command: the update runs through `/maestro-setup`, which adds only
the missing documents and aligns `INDEX.md` and `SETUP-VERSION`, never with `--force`.

| Command | Does |
|---|---|
| `maestro setup init --mode greenfield or brownfield [--force] [--json]` | scaffolds `.maestro/setup/` (manifest, policy, protection, `SETUP-VERSION`, `INDEX.md`, the nine numbered documents, `brownfield-analysis.md` for brownfield, `adrs/`, `decisions/`) and fixes Git sharing; refused `SETUP_EXISTS` unless `--force`; never updates an existing setup in place — that is `/maestro-setup` |
| `maestro setup check [dir] [--finalize] [--json]` | validates the manifest, nine documents, nineteen topics, Mermaid diagrams, placeholders, the Brownfield three-way sections and `file:line` evidence, and every ADR file (`SETUP_MANIFEST_INVALID`, `SETUP_INVALID`, `SETUP_ADR_INVALID`); tells outdated from invalid: an older `SETUP-VERSION` whose only missing documents came with the version gap is refused `SETUP_OUTDATED` (reported before content validation), while a missing document at the same version stays `SETUP_INVALID`; a setup newer than this skill is refused `SETUP_VERSION_NEWER`; `--finalize` sets `manifest.status` to `active` |
| `maestro setup discover [--task <domain\|text>] [--json]` | read-only report: `configured`, path, version, mode, status, policy, protection, `git_share`, `required_docs` for the task, `pending_adrs`, `blocking_constraints`, and the setup version state `setup_version`, `current_setup_version`, `setup_state`, `outdated`, `newer`, `missing_docs` and `update_hint` |
| `maestro setup verify [--scope <path>] [--task <domain>] [--json]` | compliance check against the architecture; under the default `advisory` policy reports warnings and exits 0, under the opt-in `strict` policy exits 3 with `ARCHITECTURE_MISSING`, `ARCHITECTURE_INVALID`, `ARCHITECTURE_OUTDATED`, `ARCHITECTURE_PENDING_ADR` or `ARCHITECTURE_CONSTRAINT_BLOCKED` |
| `maestro setup adr new <title> [--status proposed\|accepted] [--domain <domain>] [--json]`, `maestro setup adr approve ADR-NNN [--by <who>] [--note "<words>"] [--json]`, `maestro setup adr list [--json]` | creates a new `ADR-NNN-<slug>.md` recorded in the manifest, accepts an ADR (bumping the manifest patch version) or lists the recorded ADRs |
| `maestro setup policy [show\|advisory\|strict] [--json]` | shows or sets the architecture policy; `advisory` is the default, `strict` is an opt-in that also makes `maestro plan submit`, `maestro phase start` and `maestro delegate` refuse on the `ARCHITECTURE_*` gates |
| `maestro setup protection [status\|on\|off] [--json]` | shows or sets owner-only protection (default `on`); `on` and `off` are refused `OWNER_TERMINAL_REQUIRED` inside an agent session |

### Configuration wizard

| Command | Does |
|---|---|
| `maestro config wizard --json` | the supported engines discovered on this machine (plus `model_required` and `models` when an engine such as `opencode` requires a model); writes nothing |
| `maestro config wizard --answer default-cli=<key> [--model <m>] [--variant <v>]` | completes the wizard (`<key>` a discovered engine, or `none`); `--model` is required for `opencode` |
| `maestro config wizard` | interactive prompt, terminal only (asks for the model too when `opencode` is chosen) |
| `maestro config model <engine> <model> [--variant <v>]` | sets or updates an engine's configured model (`provider/model` or `provider/model#variant`) in `config.json` without resetting the wizard |
| `maestro config show` | prints `config.json`: `wizard_completed`, `default_cli`, `clis`, `safety`, and `models` when configured |
| `maestro config --reset-wizard` | lets the wizard run again (the only way) |

The wizard runs once. It lists only engines really installed, and only the five supported
ones. A second run never asks.

### Memory

| Command | Does |
|---|---|
| `maestro memory set <key> <value> [--scope global or project or session]` | default scope project; global writes go to `MAESTRO_HOME` only |
| `maestro memory get <key> [--scope ...]` | prints the value; exit 1 if unset |
| `maestro memory promote <key> --from <scope> --to <scope>` | moves the key, logs a decision |

Learning is separate from these memory scopes: Project Learning is the project-level,
Git-excluded `.maestro/learning/` store and Global Learning is `$MAESTRO_HOME/learning/`;
neither moves with a mission or enters an archive ([memory.md](memory.md#learning)).
Before the first project learning write, core reuses init's exclusion helper, verifies
with `git check-ignore --no-index -- .maestro/learning/` that the store directory itself
is effectively ignored (a rule that ignores only one child path does not pass), refuses a
repository whose exclude file cannot be located despite a `.git` marker, and refuses when
learning files are already Git-tracked; `maestro init` itself still succeeds with a tracked
learning file and never changes the index.

### Plan and questions

| Command | Does |
|---|---|
| `maestro questions add --file <md>` | validates the blocks and appends the open ones to `.maestro/project/QUESTIONS.md`, renumbered; skips already-open duplicates |
| `maestro questions check` | validates QUESTIONS.md; a block marked resolved without its decision in `decisions.jsonl` is refused `QUESTION_UNDECIDED` (named) |
| `maestro questions answer <Q-NN> --choice A or B or C or custom [--text <t>]` | resolves the question, appends to `decisions.jsonl`; `custom` needs `--text` |
| `maestro questions none --reason <text>` | records that no decision needs the owner: writes QUESTIONS.md with that line and the reason (no question block; resolved blocks kept) and appends one entry to `decisions.jsonl`; refused with `QUESTIONS_OPEN` while a question is open |
| `maestro plan submit` | checks PLAN.md exists, GOAL.md passes `maestro goal check` (`GOAL_INVALID`, `GOAL_UNTRACED`) and QUESTIONS.md (if present) is valid |
| `maestro goal check <file>` | validates a GOAL.md: the eight sections, `## Success criteria` as `- SC-NN: ...` items with at least one runnable command (indented sub-bullets are not criteria; `(manual)` never counts as runnable), no duplicate `SC-NN`, and every criterion cited by some registered phase's `## Goal criteria` (`GOAL_INVALID`, `GOAL_UNTRACED`); an accepted phase still counts its citations but need not carry the section; with no phases registered only the goal is checked |
| `maestro plan approve --by owner --note "<owner words>"` | discussing -> plan_approved, plan approved; refused `QUESTION_UNDECIDED` or `QUESTIONS_OPEN` |
| `maestro plan freeze` | plan_approved -> plan_frozen, plan frozen, records PLAN.md and PHASE-NN.md sha256 |

### Phases, tasks and contracts

| Command | Does |
|---|---|
| `maestro phase new <NN> --file <PHASE.md> [--group <name>]` | validates the sections, copies to `.maestro/project/phases/PHASE-NN.md`, status pending; `--group <name>` (or `## Review group` in the file) assigns the phase to a multi-phase review group for `medium` effort |
| `maestro phase revise <NN> --file <PHASE.md> [--group <name>]` | replaces a pending phase's file while the plan is draft (after `plan revise`); `PLAN_FROZEN` otherwise; `--group <name>` updates the review group |
| `maestro phase start <NN>` | needs state executing, the freeze intact and every acceptance test on disk, its real path (links, junctions, 8.3 names resolved) inside the project and outside `.maestro/`; records the sha256 of each resolved file; status in_progress |
| `maestro phase retest <NN> --by owner --note "<owner words>"` | state executing and phase in_progress or evidence_collected: records the acceptance-test hashes again after a reviewed task (of this or a later phase) changed a test on purpose; the status does not change; the old and new hashes and the note go to the history, plus `evidence_predates_retest` for an evidence_collected phase |
| `maestro phase evidence <NN> --verify-log <f> --report <f>` | re-checks the acceptance-test hashes, runs the PHASE file's verification commands itself, re-checks the hashes again (`TESTS_CHANGED`), and stores that log as `verify.log` (refused `VERIFY_FAILED` on any non-zero exit); a passing run for a phase with no accepted task is refused `NO_TASKS` and records nothing (the phase stays in_progress); stores the report, and your log only as the attachment `verify.caller.log`; status evidence_collected |
| `maestro phase rework <NN> --reason "<why>"` | state executing and phase `under_review`: clears phase evidence, phase review, and enclosing group review (if grouped) atomically and moves `under_review -> rework` |
| `maestro phase close <NN>` | needs the freeze intact, the acceptance tests unchanged since start, every task accepted and the intact CLI-run evidence, at least one task, an unpaused guard (`GUARD_PAUSED`), and a clean `maestro audit verify` (`AUDIT_NOT_CLEAN`). Effort-aware promotion: `max` -> `accepted`; `high` requires `review phase` (or all tasks independently reviewed) -> `accepted`; `medium` holds earlier phases of a multi-phase group in `under_review` until the final phase closes with `review group` (ungrouped phases require `review phase`; D-002); `low` holds in `under_review` until `audit final` |
| `maestro contract check <file> [--tier light or specialized or heavy]` | validates a contract; reads no state. Optional metadata `implementer`, `domain` (a non-empty string or non-empty array of non-empty strings; any other value is refused `CONTRACT_INVALID`), and `verification_shell` (`"default"` or `"pwsh"`) are accepted |
| `maestro findings check <dir>` | validates a review folder `.maestro/review/<YYYYMMDD-HHMM>/`; reads no state. Exit 0 when every `F-NNN.md` has the ten sections, a severity in `critical`/`high`/`medium`/`low` and a `path:line` in `## Where (file:line)` (a bare file name such as `Makefile:12` counts; a clock time such as `12:30` does not), and `INDEX.md`'s table rows and the F-files name the same ids; refusal `FINDING_INVALID` (stderr names the file and section or citation) or `FINDINGS_INDEX_MISMATCH`. Parses only the table rows, so `## Coverage` is ignored and a folder with zero findings and an empty table is valid. Reads only regular files (a symlinked or directory `F-NNN.md` is refused), matches the file name case-insensitively but requires the spelling `F-NNN.md`, requires the first `# ` heading to start with the file's id, and refuses duplicate INDEX rows and an INDEX severity that differs from the file |
| `maestro testplan check <file>` | validates a test plan `.maestro/test/<YYYYMMDD-HHMM>/TEST-PLAN.md`; reads no state. Every `## S-NNN <title>` block carries the nine fields `ID`, `Category`, `Path / entry point`, `Preconditions`, `Test data`, `Steps` (a numbered list, `1.` or `1)`), `Expected result` (label `Expected result (exact)` accepted), `Evidence`, `Status`; a field's value may continue on the following lines (a code block, JSON, a bullet list or a paragraph after a blank line, all of which are part of the value), but never past a `---` or a heading: a trailing `---` or heading is not a value, and an empty last field followed by a `---`, a heading or another field is refused; a value made only of fence markers is empty; `Category` is `Automated`, `UI` or `Manual` (case-insensitive); the `ID` matches the heading id; a heading id is not repeated; the expected result is specific (empty, "works", "ok", "passes", "success", "as expected", "n/a" and the like are refused, while a backticked literal such as `` `true` `` is exact). Refusal `TESTPLAN_INVALID` names the scenario and field. Reads a regular file only |
| `maestro task add <NN> <task-id> --contract <file>` | registers the task (status open) and stores the contract; only in state executing with phase NN in_progress |
| `maestro task returned <task-id> --report <file>` | native route: delegated -> returned, recording the report's sha256; needs state executing, the task's phase in_progress, the task delegated by `maestro delegate` with its brief naming the report (`NOT_DELEGATED`), `<file>` exactly that report `.maestro/evidence/<NN>/<task-id>/report.md` (`REPORT_INVALID`) and non-empty (`EVIDENCE_MISSING`) |
| `maestro task accept <task-id>` | needs state executing, the task's phase in_progress, diff, verify and independent records, a passing verify log, and the task returned from a delegation (`NOT_DELEGATED`); refused `OUT_OF_SCOPE` while the task's flagged `out_of_scope` path(s) are unresolved (task rework, or an owner recontract that leaves the flagged path inside the new scope; a `--mode read-only` flag on a path already inside the scope is resolved by any owner recontract) |
| `maestro task recontract <task-id> --contract <file> --by owner --note "<owner words>"` | replaces the registered contract of a task that is open, delegated (only when no live run exists for that task, else `RUN_IN_FLIGHT`), returned, reviewed or rework (never accepted) when the contract itself is wrong, for example a verification command that cannot pass on this shell. Same `task_id` and `implementer`, scope never widened except to the paths the delegated runs touched outside it (the task record's `out_of_scope` set), the new contract valid and shell-portable (`CONTRACT_INVALID`); the previous one is kept as `contract.rev-<n>.json`; every review record is cleared, so diff, verify and the independent review run again before accept; history event with both sha256 values, the changed fields and the note |
| `maestro task rework <task-id> --reason <r>` | back to rework from `reviewed` or from `delegated` (when no live run exists for that task, else `RUN_IN_FLIGHT`); review records, `returned`, `out_of_scope`, and `baseline_tree` cleared, so the task is delegated again before accept |

### Delegation and review

| Command | Does |
|---|---|
| `maestro [-d] delegate --contract <file> --tier light or specialized or heavy [--mode write or read-only] [--cli <key>] [--model <m>] [--variant <v>] [--timeout <duration\|seconds>] [--retry-note <text> \| --retry-note-file <path>] [--resume] [--accept-limitation]` | checks `--cli <key>` against the five supported engines on both routes (exit 2 `UNSUPPORTED_ENGINE`, nothing written, even without `-d`); validates, applies the plan gate, writes `brief.md` and `contract.json`, captures `baseline_tree` on the task record, task delegated; native: prints the launch instruction and the report path for `maestro task returned`; CLI (heavy with `-d` enabled from the owner's terminal): resolves `--model` / `--variant` (from flags or `config.json` `models`, required for `opencode`), checks the relay root and the relay's sha256 against `UPSTREAM.json` before writing anything, then runs the relay; on completion the task is returned; an honored `MAESTRO_RELAY_ROOT` is printed as `RELAY ROOT OVERRIDE: <path>`; touched paths outside contract field 4 `scope`, or any path touched by a `--mode read-only` run, are recorded as `out_of_scope` in `run/dispatch.json` and printed as `OUT_OF_SCOPE: <paths>` (owner-attributed paths and `.maestro/` are never flagged); the same paths are recorded on the task record (`phases.json` `out_of_scope`); `--timeout <duration\|seconds>` accepts durations like `30m`, `1h`, `1800s` or bare positive seconds like `1800` (normalized to `1800s`; default `3600s`); `--retry-note <text>` or `--retry-note-file <path>` appends the retry note and previous run context to `brief.md`; `--resume` resumes the prior session (`sessionId`, or `threadId` for codex) from the latest previous `result.json` via `--session <id>`; under the opt-in `strict` setup policy the architecture is verified against the contract's `scope` and optional `domain` tags (never `task_id`) before anything is written |
| `maestro review diff <task-id>` | stores `git diff` plus a new-file hunk for every untracked file inside the contract scope (outside the scope and `.maestro/` left out of the hunks), lists the paths the delegated runs touched outside the scope (the task record's `out_of_scope` set) by name and the untracked paths outside the scope that a run touched and that no owner attribution or accepted task explains, in `diff.patch` with sha256; never touches the index or the working tree. Every `review` subcommand needs state executing and the task's phase in_progress |
| `maestro review verify <task-id>` | runs the contract's verification commands; stores `verify.log` |
| `maestro review request <task-id>` | Create an optional review brief after diff and verification. |
| `maestro review independent <task-id> --reviewer <id> --report <file>` | stores the report as `review.md`; the reviewer must differ from the implementer |
| `maestro review phase <NN> --reviewer <id> --report <file>` | stores the phase-level independent review as `.maestro/evidence/<NN>/phase-review.md` (`PHASE_REVIEW`); refuses `REVIEWER_NOT_INDEPENDENT` if the reviewer implemented any task in phase `<NN>` |
| `maestro review group <name> --reviewer <id> --report <file>` | stores the group-level independent review as `.maestro/evidence/groups/<name>/review.md` (`GROUP_REVIEW`); refuses `REVIEWER_NOT_INDEPENDENT` if the reviewer implemented any task in any phase of group `<name>` |
| `maestro evidence record <task-id> --file <f> --as <name>` | copies a file into the task's evidence dir as `<name><ext>` (names contract, brief, run, diff, verify, review are reserved) |
| `maestro evidence show <task-id> [--full]` | header, file paths and `summary.md`, at most 20 lines; `--full` every file, at most 200 lines |
| `maestro review gate <task-id> [--against-head]` | runs `review diff` then `review verify` in one call, recording both artifacts even if verify fails |

### Archive, audit and hooks

| Command | Does |
|---|---|
| `maestro archive [--reason compact or checkpoint or final]` | writes and verifies the 9-item archive (default checkpoint) with no learning-store payload; prints the path and sha256; an archive, compact-trail or session-notes path that is a symlink, junction, hard link or outside the project is refused (`ARCHIVE_FAILED`); `final` runs only in state reporting: it checks reporting -> archived (`.maestro/project/FINAL-REPORT.md` must exist and be non-empty, else `REPORT_MISSING`), writes and verifies the archive under `archive/missions/<id>/`, and only then performs the move (on `ARCHIVE_FAILED` the mission stays in reporting) |
| `maestro restore [--from <file>] [--json]` | restores from the newest archive that verifies and has an `ARCHIVED` record in `.maestro/audit/audit.jsonl` (or the given one); keeps the nine-item shape, drops learning-store references from item 7 evidence paths and item 8 notes and warnings, never writes either learning store or rolls back newer lesson bytes, and refuses a linked, junctioned or hard-linked restore destination (`RESTORE_FAILED`); at most 20 lines |
| `maestro audit` | the last 20 attribution lines |
| `maestro audit verify` | lists `UNATTRIBUTED <path>` for every change (committed since the `maestro init` baseline, working tree, git-ignored files modified since then; `.maestro/` and `.git/` excluded) whose current content sha256 no audit line records, `MAIN_WRITE <path>` when only an actor `main` line records it, and `HIDDEN_FROM_GIT <path>` for every tracked file flagged skip-worktree or assume-unchanged (`git ls-files -v`); a change is found first against the content snapshot `maestro init` wrote to `.maestro/audit/snapshot.json` (without asking git; `.maestro/project/audit-ignore` entries, default `node_modules/`, skipped; `SNAPSHOT_INVALID` when it is missing or altered), then through git run hardened (no replace refs, fsmonitor, hooks or system config); exit 1 if any. The same check gates `maestro phase close`, `executing -> final_audit`, `maestro audit final`, `final_audit -> reporting` and `reporting -> archived` (`AUDIT_NOT_CLEAN`) |
| `maestro audit attribute <path>... [--run <run-id>] --by owner --note "<owner words>"` | records the current content (sha256) of project files (outside `.maestro/`) as written by past CLI run `<run-id>` (found by its `dispatch.json`), or without `--run` by the owner (actor `owner`); a later change to the file is reported again; `RUN_NOT_FOUND`, `INVALID_PATH`, `MAIN_WRITE` (a path with an actor `main` line is never reassigned); history event `AUDIT_ATTRIBUTED` |
| `maestro audit final --report <file> --reviewer <id> --open-critical <n>` | Final Independent Audit, state final_audit only: copies the report to `.maestro/project/FINAL-AUDIT.md` and records `{reviewer, open_critical, sha256}` in `state.json`; refused `REVIEWER_NOT_INDEPENDENT` when the reviewer implemented an accepted task, and `AUDIT_NOT_CLEAN` when `maestro audit verify` is not clean |
| `maestro hooks install [--host <id>] [--dry-run] [--advisory]` | installs the project hooks; prints Codex's manual steps for codex; `--advisory` is refused `OWNER_TERMINAL_REQUIRED` inside an agent session |
| `maestro hooks status [--host <id>]` | read-only install state |
| `maestro hooks remove [--host <id>]` | removes only our entries (owner's terminal only: refused `OWNER_TERMINAL_REQUIRED` inside an agent session) |
| `maestro hooks restore [--host <id>]` | puts back the backed-up original config, only if the backup still has the sha256 recorded at install (owner's terminal only: refused `OWNER_TERMINAL_REQUIRED` inside an agent session) |
| `maestro doctor [--json]` | read-only report for every host plus the vendored hash status, the global command and the bundled skills: `command: ok (<shim> runs node)`, `command: not linked`, or `command: STALE (<shim> calls maestro.js directly, not node) -> fix: node <skill folder>/bin/maestro.js link` (shims npm wrote from an old copy without the node shebang; on Windows running `maestro` then opens `bin/maestro.js` in an editor), then `skills: <name> linked|copied|copied (stale) (<path>)` or `skills: <name> not linked -> run maestro link`. The shims read are `<prefix>/maestro.ps1` and `<prefix>/maestro.cmd` on Windows, `<prefix>/bin/maestro` elsewhere (prefix: `npm_config_prefix`, else `npm prefix -g`). `--json` prints `{hosts: [...], command: {state, shim, fix}, skills: [{name, state, path?}], conflicts: {subagentDenied, foreignHooks}, architecture: {...}}`; `architecture` carries the setup version state (`setup_version`, `current_setup_version`, `setup_state`, `outdated`, `newer`, `update_hint`) and `missing_docs` only when a document is missing, so a current summary never carries the word "missing"; always exit 0 |

Hosts: claude-code, codex, kimi-code, zcode, opencode, antigravity.

For Codex, `installed` only describes the file. `maestro doctor --json` also reports
`runtime` for an installed configuration. Check for `trusted` before relying on
the guard. For `untrusted` review the project commands in `/hooks`. For `disabled`,
`not-loaded` or `unknown` check the host and project settings. The probe does
not modify trust.

### Install and update

These commands act on the skill folder, the folder that holds the running
`bin/maestro.js`, never on the current directory. External programs (npm, npx, git) are
spawned without `shell: true`: on Windows npm and npx run as node plus npm's own
`npm-cli.js`/`npx-cli.js`, and only a `.cmd` program goes through an explicit
`cmd.exe /d /s /c` with fixed, quoted arguments. npm honours its own environment
(`npm_config_prefix`, `npm_config_cache`, ...).

| Command | Does |
|---|---|
| `maestro version` | prints `maestro <VERSION>` (the skill folder's `VERSION`); not gated |
| `maestro link` | owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing changes). Runs `npm link` inside the skill folder (a global symlink, so the command always points at the folder), checks that the global package resolves to it and prints the npm bin directory that received the `maestro` shim (`<prefix>` on Windows, `<prefix>/bin` elsewhere); then reads the generated shims back and fails with `link failed: the generated shim does not call node` if one calls `maestro.js` directly. Also links every bundled `skills/<name>/SKILL.md` (`maestro-review`, `maestro-test`, `maestro-setup`) into each host skills folder that already carries `maestro` for this folder (its parent only when that parent is named `skills`, plus `~/.claude/skills`, `~/.agents/skills`, ...), as a directory junction on Windows, a directory symlink elsewhere, or a copy with a `.maestro-managed` marker where links are refused; the bundled skills are linked even when npm redacts the prefix so the command cannot be verified; an existing folder MAESTRO did not create is left alone with a warning, and a marked copy that holds files MAESTRO did not create is refused rather than replaced (no user file is lost). The `.maestro-managed` marker records the sha256 of every file copied, so an untouched copy is still recognised after `maestro update` changed the source and is refreshed on the next link; `maestro doctor` shows it as `copied (stale)` until then. Exit 1 if npm fails, the link points elsewhere or a shim is stale. Updating the folder never rewrites the shims: rerunning `node <skill folder>/bin/maestro.js link` repairs a stale one (`maestro doctor` shows `command: STALE`) |
| `maestro unlink` | owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing changes). Runs `npm unlink -g maestro-skill`: removes the global `maestro` command and the bundled-skill links/copies `maestro link` made (only entries recognisable as MAESTRO's; a user's own folder is kept). A marked copy loses only the files its manifest lists that are still unchanged; a user-added or user-changed file and the folder holding it are kept and reported. Links a project's `.claude/skills` received are removed only when `maestro unlink` runs from that project. The bundled-skill links are removed before npm runs, so a failing npm still reports every link that is already gone (`maestro: <name> unlinked (<path>)`) next to the failure |
| `maestro update [--dry-run]` | owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing runs). Five steps, one line each, `step N: <name>: ok, skipped or failed (<detail>)`: 1 update the skill (`git pull --ff-only` in a git checkout; else `npx -y skills update maestro -g -y` when `~/.agents/.skill-lock.json` lists maestro; else failed with the reinstall command); 2 link (as `maestro link`); 3 verify (`bin/maestro.js --help` and `scripts/verify-delegates.js` exit 0); 4 refresh hooks (only when the current project has `.maestro/`: re-runs the updated skill's `hooks install` for each host whose config already has MAESTRO entries, else skipped); 5 report `maestro <old> -> <new>`. A failed step stops the run with exit 1. `--dry-run` prints the steps with `would` and changes nothing. Neither learning store (`$MAESTRO_HOME/learning/`, `.maestro/learning/`) is read, moved or deleted: lessons and project-local proposals stay in place |
| `maestro uninstall [--dry-run] [--yes] [--keep-config] [--project-data]` | removes the skill and everything related to it; owner's terminal only (refused `OWNER_TERMINAL_REQUIRED` inside an agent session; nothing changes). It checks every deletion first (refused `NOT_A_MAESTRO_FOLDER` before any change), then prints the plan, one line per project whose hooks it removes and per path it deletes. Without `--yes` it asks on a terminal; with no terminal it is refused `CONFIRMATION_REQUIRED` and nothing changes. Five steps, one line each, `step N: <name>: ok, skipped or failed (<detail>)`: 1 hooks (our entries only, through the installer's remove, for every project in `<MAESTRO_HOME>/projects.json` still on disk plus the current project); 2 unlink (as `maestro unlink`, including the bundled-skill links/copies: only unchanged manifest-listed files are removed, and user-added or user-changed files are kept and reported); 3 skill (`npx -y skills remove maestro -g -y` when the skills lock file lists maestro; else deletes the folder of the running `bin/maestro.js`, which must hold `SKILL.md` with `name: maestro` and `bin/maestro.js` and is never the home directory or a filesystem root); 4 config (deletes `MAESTRO_HOME`; skipped with `--keep-config`); 5 project data (deletes the current project's `.maestro/` only with `--project-data`; otherwise skipped, the data kept). The plan always names both learning stores and what happens to them: the Global Learning store `$MAESTRO_HOME/learning/` is deleted with `MAESTRO_HOME` (step 4) and kept with `--keep-config` or when an unreadable or malformed project registry keeps `MAESTRO_HOME` for recovery; the Project Learning store `.maestro/learning/` is kept with the project data unless `--project-data` deletes the current project's `.maestro/` (step 5), so other projects' stores and project-local proposals stay. Before anything changes the plan is refused (`OVERLAPPING_PATHS`) when a deletion tree (the skill folder, `MAESTRO_HOME` or the project data) would remove or lie inside a path the plan promises kept (the kept `MAESTRO_HOME`, the kept project data or either learning store), compared lexically, by case and by real path, so the disclosure can never promise retention while a deletion destroys it; `--dry-run` reports the same refusal. A failed step stops the run with exit 1 and the last line `maestro: uninstall stopped at step N`; a full run ends with `maestro: uninstalled`. `--dry-run` prints the plan and the steps with `would` and changes nothing (exit 0). Every deleted directory is resolved with its real path first |

## Code words

Gate refusals (exit 3):

| Code | Raised by | Meaning |
|---|---|---|
| `TAMPER_DETECTED` | every stateful command | state, history (also: its line count differs from `history_seq` in `state.json`), phases.json (its sha256 differs from `phases_sha256` recorded by its last CLI write) or a stored contract changed by hand |
| `PLAN_CHANGED_AFTER_FREEZE` | transition into executing, phase start, phase evidence, phase close | PLAN.md or a PHASE-NN.md differs from its freeze hash, or a phase file was added or removed |
| `ILLEGAL_TRANSITION` | state, phase, task, review, audit final, archive final | move not in the table, or a lifecycle gate refused (the reason names `PLAN_MISSING`, `QUESTION_INVALID`, `QUESTIONS_OPEN`, `NO_PHASES`, `PHASES_NOT_ACCEPTED`, `AUDIT_MISSING`, `AUDIT_OPEN_CRITICAL`, `REPORT_MISSING` or `AUDIT_NOT_CLEAN`) |
| `AUDIT_MISSING` | final_audit -> reporting | no intact final audit recorded by `maestro audit final` since entering final_audit |
| `AUDIT_OPEN_CRITICAL` | final_audit -> reporting | the recorded final audit has open critical findings |
| `REPORT_MISSING` | reporting -> archived, archive final | `.maestro/project/FINAL-REPORT.md` missing or empty |
| `PLAN_MISSING` | plan submit, plan freeze | PLAN.md missing or empty |
| `QUESTION_INVALID` | questions | a block misses a required part, or QUESTIONS.md is missing |
| `QUESTION_ALREADY_RESOLVED` | questions add, questions answer | the question was decided before (cites the decision id) |
| `QUESTIONS_OPEN` | plan approve, questions none | open questions remain |
| `QUESTION_UNDECIDED` | questions check, plan approve | a question marked resolved has no decision in `decisions.jsonl` (named); it counts as open |
| `GOAL_INVALID` | goal check, state transition goal_defined, state transition questions_open, plan submit | GOAL.md misses one of its eight sections, its criteria are not `- SC-NN: ...` items, a criterion id is duplicated, or none is runnable (`(manual)` never counts as runnable) |
| `GOAL_UNTRACED` | goal check, state transition goal_defined, state transition questions_open, plan submit | a success criterion is cited by no registered phase, or a non-accepted phase has no `## Goal criteria` or cites an unknown `SC-NN` (named); an accepted phase still counts its citations but is never refused for a missing file or section |
| `PLAN_NOT_APPROVED` | plan freeze, delegate, task add, review diff/verify/independent, task accept, guard | plan not approved or frozen, state not executing, or the task's phase not in_progress |
| `PLAN_FROZEN` | phase new | no new phase after the freeze |
| `PHASE_INVALID` | phase new | a PHASE section is missing |
| `PHASE_EXISTS` | phase new | phase id already registered |
| `TESTS_MISSING` | phase start | no acceptance tests, or a test path is not on disk |
| `TESTS_INVALID` | phase start | an acceptance-test path, or its real path (links, junctions, 8.3 names resolved), lies under `.maestro/` or outside the project |
| `TESTS_CHANGED` | phase evidence (before and after its run), phase close | an acceptance test changed since `phase start` (or the last `phase retest`), or no longer resolves to the file hashed then |
| `CONTRACT_INVALID` (shell) | task add, task recontract | on Windows a verification command quotes an argument with single quotes, which cmd.exe does not understand; use double quotes |
| `CONCURRENT_UPDATE` | any command that writes phases.json | another maestro command changed phases.json since this one read it; nothing written, run it again (an interrupted `phase start` or `phase close` continues where it stopped) |
| `RUN_NOT_FOUND`, `INVALID_PATH`, `MAIN_WRITE` | audit attribute | no such CLI run; a path outside the project, under `.maestro/` or not on disk; a path the main agent wrote |
| `NOT_DELEGATED` | task accept, task returned | the task never came back from `maestro delegate` (accept), or was not delegated / has no brief naming the report (returned) |
| `REPORT_INVALID` | task returned | `--report` is not the evidence report the delegate brief named |
| `AUDIT_NOT_CLEAN` | phase close, executing -> final_audit, audit final, final_audit -> reporting, reporting -> archived | `maestro audit verify` reports an `UNATTRIBUTED`, `MAIN_WRITE`, `HIDDEN_FROM_GIT` or `SNAPSHOT_INVALID` finding, or could not run |
| `GUARD_PAUSED` | phase close, executing -> final_audit, audit final, final_audit -> reporting, reporting -> archived, archive final | refused while `.maestro/project/guard-pause.json` is active (backed by its chained `GUARD_PAUSED` event); run `maestro guard resume` from the owner's terminal first |
| `OWNER_TERMINAL_REQUIRED` | `maestro -d` (and the `delegate` command with `-d`) when CLI delegation is not already on, `maestro delegation native`, `maestro effort <level>` (and `--global`), `maestro guard pause`, `maestro guard resume`, `maestro --cli`, hooks remove, hooks restore, hooks install --advisory, `maestro setup protection on`, `maestro setup protection off`, link, unlink, update, uninstall, mission shelve, mission resume | run inside an agent session (a non-empty `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_THREAD_ID`, `KIMI_SESSION_ID`, `KIMI_CODE_SESSION_ID`, `KIMI_CODE_WORKSPACE_ID`, `ZCODE_SESSION`, `OPENCODE` or `MAESTRO_EXECUTOR_TOKEN`); the markers are verified for claude-code (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`), kimi-code (`KIMI_CODE_SESSION_ID`, `KIMI_CODE_WORKSPACE_ID`) and opencode (`OPENCODE`), while the codex and zcode markers are best effort — on those hosts the guard refuses the owner-only switches itself (`OWNER_ESCAPE` / `OWNER_TERMINAL_REQUIRED`); the owner runs them from their own terminal (`MAESTRO_OWNER_TERMINAL=1` is the owner escape, logged). The guard denies any shell command line that runs the real `maestro` with `-d`/`--delegate`/`delegation native` other than as one plain command (`OWNER_ESCAPE`), since a lone plain invocation inherits the markers and the CLI refuses it. See [prevention-layers.md](prevention-layers.md#honest-limits) |
| `SETUP_EXISTS` | setup init | `.maestro/setup/` already exists; re-run with `--force` to reinitialize, or update an older setup in place with `/maestro-setup` (there is no `maestro setup upgrade` command) |
| `SETUP_MANIFEST_INVALID` | setup check, setup adr | `manifest.json` is missing, not a regular file, not valid JSON or fails its field checks |
| `SETUP_INVALID` | setup init, setup check | the setup directory is missing or not a regular directory, `SETUP-VERSION` is not one `MAJOR.MINOR.PATCH` line, or a numbered setup document is missing or misses a required topic, Mermaid diagram, placeholder check, Brownfield three-way section or `file:line` evidence (a document the installed version already required stays this fault, not `SETUP_OUTDATED`) |
| `SETUP_ADR_INVALID` | setup check, setup adr | an ADR file or its manifest record is missing or invalid, or an ADR id is not recorded in `manifest.json` |
| `SETUP_OUTDATED` | setup check | the setup's `SETUP-VERSION` is older than this skill's and its missing documents are all ones the version gap introduced (a `1.0.0` setup missing only `09-release-management.md`); reported before the document content is validated; run `/maestro-setup` to update it in place |
| `SETUP_VERSION_NEWER` | setup check | `SETUP-VERSION` is newer than the version this skill publishes; update MAESTRO — `/maestro-setup` only updates an older setup |
| `ARCHITECTURE_MISSING` | setup verify, plan submit, phase start, delegate (`strict` policy) | no `.maestro/setup/` while the project policy is `strict` |
| `ARCHITECTURE_INVALID` | setup verify, plan submit, phase start, delegate (`strict` policy) | `.maestro/setup/` is invalid while the project policy is `strict` |
| `ARCHITECTURE_OUTDATED` | setup verify, plan submit, phase start, delegate (`strict` policy) | `.maestro/setup/` is outdated (its `SETUP-VERSION` is older than this skill's and the missing documents came with the version gap) while the project policy is `strict`; run `/maestro-setup` to update it in place |
| `ARCHITECTURE_PENDING_ADR` | setup verify, plan submit, phase start, delegate (`strict` policy) | a proposed ADR is pending while the project policy is `strict` |
| `ARCHITECTURE_CONSTRAINT_BLOCKED` | setup verify, plan submit, phase start, delegate (`strict` policy) | a blocking constraint in `manifest.json` matches the scope or task; for `delegate` the task domain is the contract's optional `domain` metadata (string or array), never the `task_id` |
| `SETUP_PROTECTED` | guard (PreToolUse) | while protection is on, a subagent or executor write under `.maestro/setup/` is always refused whatever `manifest.status` is, and a direct main-agent edit is refused once `manifest.status` is `active`; change it through `maestro setup` |
| `SHELF_EXISTS` | mission shelve, mission resume | a shelf of that name already exists under `.maestro/shelves/`; nothing changed |
| `SHELF_NOT_FOUND` | mission resume | no shelf of that name under `.maestro/shelves/`; nothing changed |
| `VERIFY_FAILED` | phase evidence, task accept | a PHASE verification command run by the CLI failed (or none is declared); the stored task verify log does not end with `exit 0` |
| `EVIDENCE_MISSING` | phase evidence, phase close, task returned | empty report, a task not accepted, or no intact CLI-run evidence record |
| `NO_TASKS` | phase evidence, phase close | evidence: the phase has no accepted task (nothing recorded, the phase stays in_progress); close: the phase has no task; it closes only with at least one accepted task |
| `TASK_EXISTS` | task add | task id already registered |
| `TASK_ID_CONFLICT` | task add | the task id differs only in case from a registered one (they would share one evidence folder) |
| `LOCK_TIMEOUT` | every stateful command | waited more than 10 s for the project lock `.maestro/project/.lock`, held by another command; retry, or delete the file if no maestro command is running. A lock file the filesystem refuses to create fails at once with `EPERM`/`EACCES`, not after the timeout |
| `CONTRACT_INVALID` | contract check, task add, task recontract, delegate | a field is missing or wrong (named), an extra key, or the file differs from the registered contract |
| `CLI_REQUIRED` | delegate | CLI delegation is on (-d) and the contract is not heavy but its scope names a file that is not a test file: the coding goes through a CLI implementer (`maestro delegate --contract <file> --tier heavy`); the named files are listed |
| `FINDING_INVALID` | findings check | an `F-NNN.md` misses one of the ten `## <section>` headings (named), its `## Severity` is outside `critical`/`high`/`medium`/`low`, `## Where (file:line)` has no `path:line`, its name is not spelled `F-NNN.md`, its first `# ` heading does not start with its id, or it is not a regular file |
| `FINDINGS_INDEX_MISMATCH` | findings check | an `INDEX.md` table row has no `F-NNN.md`, an `F-NNN.md` has no row, a row is duplicated, or a row's severity differs from the file (`## Coverage` is not parsed); `INDEX.md` missing or not a regular file |
| `TESTPLAN_INVALID` | testplan check | a `## S-NNN` block misses one of the nine fields (named), its `Category` is outside `Automated`/`UI`/`Manual`, its `ID` differs from the heading, a heading id repeats, or its expected result is empty or non-specific; the plan file is not a regular file |
| `REVIEW_INCOMPLETE` | task accept | diff, verify or independent record missing |
| `OUT_OF_SCOPE` | task accept | the task's flagged `out_of_scope` path(s) are unresolved: a delegated run touched a path outside contract field 4 `scope` (or touched any path under `--mode read-only`) and no task rework or owner recontract has resolved them (the paths are named). A flagged path is resolved by an owner recontract that changes the contract and leaves the path inside the new scope: a path outside the scope needs the recontract to add it (a recontract adds flagged paths only), while a `--mode read-only` flag on a path already inside the scope is resolved by any owner recontract; a run that touches a resolved path again flags it again. The flagged set lives on the task record (`phases.json`), grows with every run (failed or completed) and refreshes a path a run flags again, and is read by `task accept` and `task recontract`, never from `run/dispatch.json`: a later run that does not touch the path, a missing or an edited `dispatch.json` cannot clear the gate |
| `REVIEWER_NOT_INDEPENDENT` | review independent, audit final | reviewer equals the implementer (of the task, or of any accepted task for the final audit) |
| `READ_ONLY_UNSUPPORTED` | delegate | read-only mode on an engine of class none without `--accept-limitation` |
| `RELAY_ROOT_INSIDE_PROJECT` | delegate (CLI) | `MAESTRO_RELAY_ROOT` lies inside the project; refused before any run dir or spawn |
| `RELAY_UNVERIFIED` | delegate (CLI) | the relay's sha256 does not match `UPSTREAM.json` of its root (always checked for the vendored root); refused before any run dir or spawn |
| `FOREIGN_DRIFT` | hooks restore | the config was changed by someone else since the backup |
| `BACKUP_TAMPERED` | hooks restore | the backup's sha256 differs from the one recorded at install (or none was recorded); the config is untouched |
| `CONFIRMATION_REQUIRED` | uninstall | no `--yes` and no terminal to ask on; nothing changed |
| `NOT_A_MAESTRO_FOLDER` | uninstall | the folder of the running `bin/maestro.js` lacks `SKILL.md` with `name: maestro` or `bin/maestro.js`, or is the home directory or a filesystem root; nothing changed |
| `NO_ARCHIVE`, `ARCHIVE_CORRUPT` | restore | no valid archive, or the given one does not verify |
| `ARCHIVE_UNRECORDED` | restore | the archive verifies but no `ARCHIVED` record in `.maestro/audit/audit.jsonl` names its sha256; skipped and reported, exit 3 with `--from` |

Other words:

| Word | Where | Meaning |
|---|---|---|
| `UNSUPPORTED_ENGINE` | config, delegate, hooks (exit 2) | an engine outside the supported five, or a host outside the six the hooks installer accepts |
| `INTERRUPTED` | delegate (exit 1) | the relay left no `result.json` |
| `VERIFY_FAILED` | review verify (exit 1) | a verification command failed; the log is stored |
| `ARCHIVE_FAILED` | archive, pre_compact hook (exit 1) | the archive was not written or did not verify |
| `RESTORE_FAILED` | restore (exit 1) | the archive was found and verified but restoring it failed; the reason is printed (`restore failed: <reason>`) and nothing was restored |
| `HOOK_ARCHIVE_FAILED` | history event | an archive failure, reported at the next SessionStart |
| `DELEGATION_ENABLED`, `DELEGATION_DISABLED` | history events | every persistent CLI-delegation change made through the CLI: `data.set_by` and `data.ts` name the setter and time, and `data.setting_sha256` is the hash of the written setting file; the latest of the two decides whether `project/delegation.json` is trusted (`maestro status`/`maestro session` show it) |
| `EFFORT_CHANGED` | history event | every project effort change made through the CLI (`maestro effort <level>`): `data.effort`, `data.effort_sha256`, `data.set_by`, `data.ts`, and optional `data.note` / `data.carried_by`; only a `project/effort.json` matching the latest `EFFORT_CHANGED` event's sha256 is honoured (otherwise ignored and resolved to global or `medium`) |
| `PHASE_REVIEW`, `GROUP_REVIEW` | history events | phase-level (`maestro review phase`) and group-level (`maestro review group`) independent review records, carrying `phases_sha256`, reviewer, path, and sha256 |
| `GUARD_PAUSED`, `GUARD_RESUMED` | history events | owner-terminal guard pause and resume: `GUARD_PAUSED` stores `data.pause_sha256`, `data.note`, `data.set_by`, and `data.ts`; `GUARD_RESUMED` stores `data.note` and `data.attributed` |
| `owner-bypass` | audit actor | recorded in `.maestro/audit/changes.jsonl` for `main` writes while a verified `maestro guard pause` is active |
| `ARCHIVED` | `.maestro/audit/audit.jsonl` | a verified archive was written |
| `UNATTRIBUTED` | audit verify (exit 1) | a changed path whose current content no audit line records |
| `MAIN_WRITE` | audit verify (exit 1) | a changed path whose current content only an actor `main` audit line records; never an attribution |
| `HIDDEN_FROM_GIT` | audit verify (exit 1) | a tracked file flagged skip-worktree or assume-unchanged, so `git status` hides its changes |
| `RELAY ROOT OVERRIDE` | delegate output (CLI) | the run used the printed `MAESTRO_RELAY_ROOT`, not the vendored relay |
| `PHASE_STATUS`, `TASK_STATUS`, `TASK_REVIEW`, `TASK_OUT_OF_SCOPE` | history events | every phase and task status change, every stored review record and every set of out-of-scope paths a run recorded on its task; each carries the `phases_sha256` of the `phases.json` it wrote |
| `relay_root_override` | `run/dispatch.json`, delegate audit line | the run used a `MAESTRO_RELAY_ROOT` outside the project |
| `FINAL_AUDIT_RECORDED` | history event | `maestro audit final` recorded the independent final audit |
| `MAIN_AGENT_PRODUCT_WRITE`, `CLI_ONLY_FILE`, `HOOK_SELF_REMOVE`, `GUARD_ERROR`, `SUBAGENT_CONTEXT` | guard denies | see [prevention-layers.md](prevention-layers.md) |
| `LIMITATION` | delegate output | a run accepted with a known limitation |

## Environment

| Variable | Use |
|---|---|
| `MAESTRO_HOME` | global store instead of `~/.maestro` |
| `MAESTRO_HOST` | host for `maestro -h` and `hooks` without `--host` |
| `MAESTRO_ALLOW_MAIN_WRITE=1` | owner escape hatch: lifts `MAIN_AGENT_PRODUCT_WRITE` (logged) |
| `MAESTRO_HOOK_DISABLE=1` | owner kill switch for every hook (logged) |
| `MAESTRO_RELAY_ROOT` | relay directory override (tests); never honored inside the project; verified against its `UPSTREAM.json` when it has one; recorded as `relay_root_override` and printed by `maestro delegate` |
| `MAESTRO_DISCOVERED_FIXTURE` | discovery fixture instead of probing PATH (tests) |
| `MAESTRO_FAULT=archive-write` or `archive-verify` | archive fault injection (tests) |
| `MAESTRO_NPX` | the npx program `maestro update` and `maestro uninstall` run for the skills-CLI route (default `npx`; tests) |
