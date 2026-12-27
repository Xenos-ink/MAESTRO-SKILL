<div align="center">
<h1>MAESTRO</h1>
<sub>Multi-Agent Execution, Strategy &amp; Task Routing Orchestrator</sub>
</div>

[العربية](README.ar.md)

## What it is

MAESTRO is an agent skill with a small Node CLI. It makes the main agent of a coding host
an orchestrator, architect and reviewer. The main agent never edits product code itself.
It plans the work, negotiates open decisions with you in `QUESTIONS.md`, and splits the
work into verifiable phases. It delegates every task: to native subagents by default, or
to an external coding CLI with `-d`. Without `-d` no external CLI runs at all; with
the project hooks (`-h`) the guard enforces it. It accepts a task only on evidence: the real diff,
checks the CLI runs itself, and an independent review.

## How it works

Every step is a gate. The CLI refuses to skip one. The four diagrams below show what a
command does, the lifecycle, one task, and the hooks.

### What a command does

```mermaid
flowchart TD
  a1["maestro [-d] [-h]"] --> a2{"wizard done?"}
  a2 -->|"no, in a terminal"| a3["ask once for the default CLI"]
  a2 -->|"no, no terminal"| a4["exit 1, print the two headless commands"]
  a2 -->|"yes"| a5{"project initialized?"}
  a3 --> a5
  a5 -->|"yes"| a6["record the session: native, or cli with -d"]
  a5 -->|"no"| a7{"-h given?"}
  a6 --> a7
  a7 -->|"yes"| a8["install the project hooks for the host"]
  a7 -->|"no"| a9["print status and the next allowed step"]
  a8 --> a9
```

Bare `maestro` runs three steps in a fixed order: the wizard check, the session record,
then the hooks. The session record goes to `.maestro/session/current.json` and is written
only in an initialized project. Without a terminal the wizard stops the run, so `-h`
installs nothing until the wizard is done. The status shows the root, the state, the plan
status, the next allowed states and the default CLI.

### Lifecycle and gates

```mermaid
flowchart TD
  s0["initialized"] -->|"GOAL.md not empty + maestro goal check"| s1["goal_defined"]
  s1 --> s2["analyzing"]
  s2 --> s3["planning"]
  s3 -->|"PLAN.md + valid QUESTIONS.md"| s4["questions_open"]
  s4 --> s5["discussing"]
  s4 -.->|"revise the plan"| s3
  s5 -.->|"reopen questions"| s4
  s5 -->|"0 open questions, plan approve"| s6["plan_approved"]
  s6 -.->|"re-plan"| s3
  s6 -->|"plan freeze"| s7["plan_frozen"]
  s7 -->|"a phase with acceptance tests"| s8["executing"]
  s8 -->|"all phases accepted + clean audit"| s9["final_audit"]
  s9 -.->|"fix findings, plan unchanged"| s8
  s9 -->|"audit final, 0 critical + clean audit"| s10["reporting"]
  s10 -->|"FINAL-REPORT.md + clean audit"| s11["archived"]
```

The agent writes the goal, the constraints and testable success criteria; light subagents
analyze the repository; the agent writes `PLAN.md` and one file per phase. Decisions that
need you go into `QUESTIONS.md`, each with a reason, three options with pros and cons, and
a slot for your own answer. You answer, the plan is revised, and you approve it in your
own words; the freeze then hashes the plan and the phase files, and no phase can be added
after it. Every non-terminal state can also go to `suspended` and back. Every state change
is one hash-chained line in `.maestro/project/history.jsonl`. Details:
[references/lifecycle.md](references/lifecycle.md).

### One task, from contract to acceptance

```mermaid
flowchart TD
  c1["phase start: acceptance tests already on disk"] --> c2["task add: 9-field contract"]
  c2 --> c3["maestro delegate --tier light, specialized or heavy"]
  c3 -->|"light or specialized"| c4["native subagent"]
  c3 -->|"heavy"| c5["native subagent, or with -d a CLI implementer through the vendored relay: claude, codex, kimi, opencode, zcode"]
  c4 --> c6["executor writes, evidence stored under .maestro/evidence"]
  c5 --> c6
  c6 --> c7["task returned"]
  c7 --> c8["review diff"]
  c8 --> c9["review verify, run by maestro"]
  c9 --> c10["review independent, reviewer is not the implementer"]
  c10 --> c11{"accept?"}
  c11 -->|"yes"| c12["task accept"]
  c11 -->|"no"| c13["task rework"]
  c13 --> c3
  c12 --> c14["phase evidence"]
  c14 --> c15["phase close"]
```

Each atomic task goes to an executor under a 9-field contract. A native task comes back
with `maestro task returned`; a CLI run is marked returned when the relay finishes. The
CLI stores the real diff and runs the verification commands itself; an independent
reviewer, not the implementer, writes a report. A phase closes only when every task is
accepted, the verification run by the CLI is recorded, and `maestro audit verify` is
clean. At the end an independent reviewer audits the whole result, the agent writes
`FINAL-REPORT.md`, and the session is archived and the archive is verified.

### Hooks in a session

```mermaid
flowchart TD
  h1["SessionStart"] --> h1a["restore from the newest verified archive, or inject status and next action"]
  h2["PreToolUse"] --> h2a{"who writes, and where?"}
  h2a -->|"main agent, product code"| h2b["deny"]
  h2a -->|"main agent, .maestro notes"| h2c["allow"]
  h2a -->|"executor or subagent"| h2d{"executing, with a phase in progress?"}
  h2d -->|"yes"| h2e["allow"]
  h2d -->|"no"| h2f["deny"]
  h3["PostToolUse"] --> h3a["one attribution line in .maestro/audit/changes.jsonl"]
  h4["PreCompact, on ZCode at Stop"] --> h4a["write the archive and verify its hash"]
  h5["SessionEnd"] --> h5a["final checkpoint"]
```

The guard runs before every write or shell tool call and logs each deny to
`.maestro/audit/guard.log`. A few CLI-owned files under `.maestro/`, such as the state
file, are denied to every actor. The audit lines let `maestro audit verify` name every
changed file that no executor accounts for. Stop also writes a rolling checkpoint; ZCode
has no PreCompact and no SessionEnd, and OpenCode gets guard and audit only. Hook events
per host: [references/hooks.md](references/hooks.md).

## Requirements

- Node.js 18 or later. The CLI has no dependencies. `npx`, used by the first install
  method, comes with npm.
- git. The audit gate needs it: in a project without git, `maestro audit verify` cannot
  pass, so a phase cannot close.
- Optional, for `-d`: one or more of the coding CLIs `claude`, `codex`, `kimi`, `opencode`,
  `zcode`. These are the only supported engines. They come from the vendored copy of
  delegate-skills v0.5.0.

## Install

Two steps, both required: step 1 installs the skill, step 2 makes the `maestro` command
work.

### Step 1: install the skill

#### With npx (recommended)

The `skills` CLI copies the whole skill folder,
named `maestro`, into your host's skills directory. It is the same way
[delegate-skills](https://github.com/amElnagdy/delegate-skills) installs.

```bash
# all projects (user level)
npx skills add Xenos-ink/MAESTRO-SKILL -g

# one project (run in the project root)
npx skills add Xenos-ink/MAESTRO-SKILL

# a specific host, for example Claude Code
npx skills add Xenos-ink/MAESTRO-SKILL -a claude-code

# preview: list the skills in the repository without installing
npx skills add Xenos-ink/MAESTRO-SKILL --list
```

Run `npx skills add --help` for the agent names the skills CLI supports. The preview finds
one skill, `maestro`. For Claude Code, a one-project install lands in
`.claude/skills/maestro`.

#### Manual install

Clone the repository into your host's skills directory, in a folder named `maestro`:

```bash
# Claude Code, all projects (macOS, Linux, Git Bash)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.claude/skills/maestro
# Claude Code, one project (run in the project root)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git .claude/skills/maestro
# Kimi Code
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.kimi-code/skills/maestro
```

```powershell
# Claude Code, all projects (Windows PowerShell)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git "$HOME\.claude\skills\maestro"
```

Codex, OpenCode, ZCode: clone into the host's skills directory if it has one. Otherwise
tell the agent to read `SKILL.md` from the folder you cloned. These hosts were not
live-tested.

### Step 2: make the `maestro` command available

Step 1 only copies the folder; it does not put `maestro` on your PATH. One command does,
run from your own terminal against the installed skill folder.

After `npx skills add ... -g`, link from `~/.agents/skills/maestro`. That is where the
skills CLI keeps the real copy (the host folders such as `~/.claude/skills/maestro` point
to it), it exists whichever hosts you picked, and it is the folder `npx skills update`
updates:

```bash
node ~/.agents/skills/maestro/bin/maestro.js link
```

```powershell
node $HOME\.agents\skills\maestro\bin\maestro.js link
```

After a manual clone, link from the folder you cloned into, for example:

```bash
node ~/.claude/skills/maestro/bin/maestro.js link
```

`maestro link` runs `npm link` inside the skill folder: the global `maestro` becomes a
symlink to that folder, so it always runs the folder's current code. It checks the link
and prints the npm directory that received the command; that directory must be on your
PATH (npm's global bin usually is). Running `npm link` inside the folder yourself, or
`npm install -g <skill folder>`, does the same. For a one-project install the folder is
`.claude/skills/maestro` in the project; for another host, use the folder you installed
into. This step needs no network and adds no dependencies.

`maestro link` also puts every separately invoked skill in the skill folder next to
`maestro` in the same host skills folders — `/maestro-review`, `/maestro-test` and
`/maestro-setup` — as a
directory junction on Windows, a directory symlink elsewhere, or a copy where links are
refused. `maestro unlink` removes only entries MAESTRO made, and `maestro doctor` reports
their state. A copy records what was copied, so an update refreshes an untouched copy, and
`maestro unlink` keeps any file you added or changed inside it and reports what it kept.

Check it:

```bash
maestro --version
maestro --help
```

Without PATH, this always works: `node ~/.agents/skills/maestro/bin/maestro.js <command>`
(or the folder you cloned into).
The skill accepts both forms. The installed hooks call the skill folder by its absolute
path, so after you move or reinstall the folder, run `maestro -h` again in each project.
`maestro unlink` removes the global command again.

To run the tests in the skill folder (nothing to install first):

```bash
cd ~/.claude/skills/maestro
npm test
```

### Update

One command, run from your own terminal (never inside an agent session: there it refuses
with `OWNER_TERMINAL_REQUIRED` and changes nothing). Run it inside a project to refresh
that project's hooks too:

```bash
maestro update            # update, relink, verify, refresh hooks, report
maestro update --dry-run  # print what each step would do; changes nothing
```

It runs five steps and prints one line per step (`step N: <name>: ok|skipped|failed`):

1. Update the skill folder: `git pull --ff-only` if it is a git clone (manual install),
   otherwise `npx -y skills update maestro -g -y` if the skills CLI installed it. If
   neither applies, it fails and names the reinstall command.
2. Link: the same as `maestro link`.
3. Verify: `maestro --help` and `scripts/verify-delegates.js` must both succeed.
4. Refresh hooks: only when the current project has `.maestro/`; it reinstalls the hooks
   for each host that already has MAESTRO hooks there. Otherwise skipped.
5. Report the version change: `maestro <old> -> <new>`.

A failed step stops the run with exit 1 and names the step. `maestro unlink` undoes the
link of step 2.

### Uninstall

One command removes the skill and everything related to it. Run it from your own terminal
(inside an agent session it refuses with `OWNER_TERMINAL_REQUIRED` and changes nothing),
preferably inside a project:

```bash
maestro uninstall --dry-run   # print the plan and the steps with "would"; changes nothing
maestro uninstall             # print the plan, ask for confirmation, then remove
maestro uninstall --yes       # no question (needed when there is no terminal)
```

It first prints the plan: every project whose hooks it removes and every folder it
deletes. Without `--yes` it asks for confirmation; with no terminal it refuses with
`CONFIRMATION_REQUIRED` and changes nothing. Then it runs five steps, one line each
(`step N: <name>: ok|skipped|failed`):

1. Hooks: removes the MAESTRO hooks of every project `maestro hooks install` recorded
   (in `~/.maestro/projects.json`) that still exists, plus the current project. Other
   hook entries in those configs stay.
2. Unlink: the same as `maestro unlink` (removes the global `maestro` command).
3. Skill: `npx -y skills remove maestro -g -y` if the skills CLI installed it; otherwise
   it deletes the skill folder itself, but only if that folder holds `SKILL.md` with
   `name: maestro` and `bin/maestro.js` (else it refuses with `NOT_A_MAESTRO_FOLDER`
   before changing anything). It never deletes the home directory or a filesystem root.
4. Config: deletes `~/.maestro` (`MAESTRO_HOME`). `--keep-config` keeps it.
5. Project data: each project's `.maestro/` (plans, history, evidence, archives) is kept.
   `--project-data` deletes the current project's `.maestro/` only.

A failed step stops the run with exit 1 and the last line names the step
(`maestro: uninstall stopped at step N`); a full run ends with `maestro: uninstalled`.

### Troubleshooting

- `maestro: command not found`: run step 2, or open a new terminal so PATH is reloaded. If
  it still fails, the directory `maestro link` printed is not on your PATH: add it.
- `use strict: command not found`: an old install without the node shebang. Update the
  skill (`npx skills add Xenos-ink/MAESTRO-SKILL -g` again) and redo step 2.
- Running `maestro` opens `bin/maestro.js` in an editor (for example VS Code) instead of
  running it: the command was linked from an older copy without the node shebang, so npm's
  shims call `maestro.js` directly and Windows opens it with its file association.
  Updating the folder does not rewrite the shims; linking again does. Run once
  `node ~/.agents/skills/maestro/bin/maestro.js link` (PowerShell:
  `node $HOME\.agents\skills\maestro\bin\maestro.js link`; after a manual clone use the
  folder you cloned into), open a new terminal and check
  `maestro --version`. `maestro doctor` shows `command: STALE` in this case, with the fix.
- `maestro update` stops at step 1: a git clone with local changes or another branch
  cannot fast-forward (fix it with git, then rerun); a folder that is neither a git clone
  nor in the skills lock file must be reinstalled (`npx skills add Xenos-ink/MAESTRO-SKILL -g`).
- `maestro update` refuses `OWNER_TERMINAL_REQUIRED`: you ran it inside an agent session.
  Run it from your own terminal.
- `maestro` fails with `Cannot find module ...\node_modules\maestro-skill\bin\maestro.js`: the
  global command still points to a skill folder that was removed or moved (for example
  after `npx skills remove` without `maestro uninstall`). Link again from the installed
  folder: `node $HOME\.agents\skills\maestro\bin\maestro.js link` (PowerShell) or
  `node ~/.agents/skills/maestro/bin/maestro.js link` (bash). In PowerShell write
  `$HOME`, not `~`: node does not expand `~` there.
- The agent says `-d` is off although you ran `maestro -d` in your terminal: `maestro -d`
  from your own terminal turns CLI delegation on for the whole project and keeps it on
  until you run `maestro delegation native` in the same terminal. Diagnose it in the same
  project root: `maestro status` shows the mode, who turned it on and when, and names a
  setting it ignores; `maestro session` prints the record. If `maestro status` names an
  ignored `delegation.json` ("no matching DELEGATION_ENABLED event"), run `maestro -d`
  again from your own terminal.
- The agent says it has no Agent (subagent) tool, or cannot delegate at all: another
  orchestrator is set up in the same project. It can add `"Agent"` to `permissions.deny` in
  `.claude/settings.json` and install its own guard. `maestro doctor` prints a `conflict:`
  line for each. Use one orchestrator per project: remove that orchestrator's hooks and
  deny rule there, or work with `-d`.
- `maestro phase evidence` or `maestro phase close` refuses `TESTS_CHANGED` after a reviewed
  task (of this or a later phase) added cases to an acceptance test on purpose: re-record the hashes with
  `maestro phase retest <NN> --by owner --note "<why>"`.
- `maestro audit verify` lists files that an old CLI run wrote but never recorded (a run
  that timed out before 0.5.0): `maestro audit attribute <path>... --run <run-id> --by owner
  --note "<why>"`. The run id is in `.maestro/evidence/<NN>/<task>/run*/dispatch.json`.
  Without `--run` the files are recorded as yours. Only their current content is covered:
  a later change shows up again.
- A task cannot be accepted because its own contract is wrong (for example a verification
  command written with bash single quotes, which cmd.exe on Windows does not understand):
  `maestro task recontract <task-id> --contract <fixed.json> --by owner --note "<why>"`. It
  keeps the task id, implementer and scope (it can only narrow it), keeps the old contract,
  and clears the review so it runs again. New contracts with single-quoted verification
  commands are refused on Windows at `task add`.
- A maestro command refuses `CONCURRENT_UPDATE`: another maestro command changed the
  project state while it ran. Nothing was lost; run it again.
- `maestro link` says the global package does not resolve to the folder: check
  `npm prefix -g`, run `maestro unlink` (or `npm uninstall -g maestro-skill`) and link
  again from the folder you want.

## Quick start

Start with the one-time wizard: the first bare `maestro` (with or without flags) runs it,
and `maestro -h` installs the hooks only after it is done. In a terminal, `maestro` asks
once for the default CLI. Without a terminal — inside an agent session — it stops with
exit 1 and prints the two headless commands:

```bash
maestro config wizard --json
maestro config wizard --answer default-cli=<key>
```

`<key>` is a listed engine, or `none`. The wizard lists only the supported CLIs installed
on your machine and never asks again; `maestro config --reset-wizard` resets it.

OpenCode has no default model, so choosing `opencode` also asks for one
(`provider/model`, or `provider/model#variant`). Headless, add it to the answer, and change
it later without resetting the wizard:

```bash
maestro config wizard --answer default-cli=opencode --model <provider/model>
maestro config model opencode <provider/model> [--variant <v>]
```

One run can override it: `maestro delegate --contract <file> --tier heavy --model <m> [--variant <v>]`.
With CLI delegation on (your `-d` setting) that run goes to the CLI implementer; without it the
command prints a native brief. The agent never adds `-d` itself.

Then, in the project you want to work on:

```bash
maestro init
maestro -h
maestro doctor
```

From your own terminal, after `maestro init`, use `maestro -ls` to list supported hosts
and implementers. `maestro -h -d -c` installs Codex hooks and enables project delegation.
Use one host shortcut with `-h`: `-c` Codex, `-k` Kimi, `-a` Antigravity, `-z` ZCode,
`-o` OpenCode or `-cl` Claude Code. Omit it to keep the existing host selection.
`maestro --cli kimi` selects Kimi globally without starting a task or enabling delegation.
You can combine them as `maestro -h -d -c --cli kimi`. A task's `delegate --cli` still
overrides the saved default for that task only.

- `maestro init` creates `.maestro/` in the project root.
- `maestro -h` installs the project hooks for the current host (`MAESTRO_HOST`, default
  `claude-code`). For another host use
  `maestro hooks install --host <claude-code|codex|kimi-code|zcode|opencode|antigravity>`.
- `maestro doctor` reports the hook state for every host and checks the vendored files.

Finally, in the agent session, type `/maestro`, `/maestro -d` or `/maestro -h` and
describe the work.

| Command | Effect |
|---|---|
| `maestro` | orchestration with native subagents |
| `maestro -d` | heavy tasks (coding, refactoring, bug fixes, tests) go to a coding CLI; from your own terminal it turns CLI delegation on for the project, until `maestro delegation native` |
| `maestro delegation native` | turn CLI delegation off for the project (your own terminal) |
| `maestro -h` | install the project hooks |
| `maestro -d -h` | both |
| `maestro -h -d` | the same as `-d -h`; order and repetition do not matter |

For a deep, read-only review, type `/maestro-review`: it proves every finding against
the code and writes `.maestro/review/<YYYYMMDD-HHMM>/` (`INDEX.md`, one `F-NNN.md` per
finding, `FIX-REQUEST.md`), then asks you to run `/maestro` to fix the findings through
the normal gates. `maestro findings check <dir>` validates such a folder. The folder is
project-level: it stays in place across mission shelve and resume and is git-excluded by
`maestro init`.

For exhaustive testing, type `/maestro-test`: it maps the code, gives every testable
point an `S-NNN` id and one category (`Automated`, `UI`, `Manual`), writes the missing
automated tests through the same gated, delegated and independently reviewed lifecycle,
runs the Automated and UI scenarios, and writes `.maestro/test/<YYYYMMDD-HHMM>/`
(`TEST-PLAN.md`, `AUTOMATED.md`, `UI.md`, `MANUAL.md`, `REPORT.md`). Every scenario
carries one exact expected result taken from the intended behaviour. `maestro testplan
check .maestro/test/<stamp>/TEST-PLAN.md` validates the plan and refuses
`TESTPLAN_INVALID` for a missing field, a category outside the three, or a vague
expected result ("works", "ok", "passes"). The folder is project-level: it stays in place
across mission shelve and resume and is git-excluded by `maestro init`.

For architectural setup, type `/maestro-setup`: it builds the project's Architectural
Source of Truth in `.maestro/setup/` — a Greenfield blueprint or a Brownfield analysis,
the nine numbered architecture documents (system architecture, technology stack,
design patterns, project structure, layer architecture, communication and contracts,
engineering standards, architectural constraints and `09-release-management.md` with
release management, documentation strategy and deployment strategy) and ADRs — and
checks compliance. The folder is project-level — it stays in place across mission shelve
and resume — and the one shareable part of `.maestro/`: `maestro setup init` rewrites the
Git exclude rules so `.maestro/setup/` is committed while every other `.maestro/` folder
is private and listed in `.git/info/exclude` by `maestro init`. `maestro setup` is the CLI
over it: `maestro setup init --mode greenfield` (or `brownfield`), `maestro setup check`,
`maestro setup discover --task <domain>`,
`maestro setup verify`, `maestro setup adr new|approve|list`, `maestro setup policy
advisory|strict` and `maestro setup protection status|on|off`. Every MAESTRO skill
discovers `.maestro/setup/` with `maestro setup discover` before it plans, reviews or
tests, and stops on a conflict with the architecture instead of bypassing it; an
architectural change is recorded as a new ADR. The policy is `advisory` by default
(warnings, nothing blocked; `/maestro-setup` is recommended when the folder is
missing), and `strict` is an opt-in that refuses `plan submit`, `phase start` and
`delegate` with `ARCHITECTURE_MISSING`, `ARCHITECTURE_PENDING_ADR` and the other
architecture gates. Protection of `.maestro/setup/` is on by default
(`SETUP_PROTECTED`); only you can run `maestro setup protection on` or `maestro setup
protection off` from your own terminal. The folder keeps its own document-set version in
`SETUP-VERSION`: `maestro setup discover`, `maestro setup check`, `maestro status` and
`maestro doctor` report `setup_version` and `setup_state`, and when the setup is outdated
the agent proposes `/maestro-setup` to update it in place — it adds only the missing
documents and refreshes `INDEX.md` and `SETUP-VERSION`, never with `--force` (the CLI
refuses an outdated setup `SETUP_OUTDATED`, and a `strict` project `ARCHITECTURE_OUTDATED`;
a setup newer than the skill is refused `SETUP_VERSION_NEWER` and means you update
MAESTRO).

`-d` is yours to give, and it comes in two forms:

- From your own terminal, `maestro -d` turns CLI delegation on for the project: it writes
  `.maestro/project/delegation.json` and stays on for every later conversation and every
  session (other and unproven ones included), until you run `maestro delegation native`
  in the same terminal.
- In the agent session, `/maestro -d` grants CLI delegation for that conversation only
  (`delegation: "cli"`, `set_by: "owner-chat"`, bound to its `session_id`). A new
  conversation starts as `native`; a compaction keeps the grant.

Conversation grants are stored per session (`.maestro/session/grants.json`), so parallel
sessions keep their own: a grant applies only to the session that received it, and
another proven session sees `native` with `GRANT_OTHER_SESSION`; a session the host cannot
identify sees `native` with `GRANT_SESSION_UNVERIFIED`. The CLI proves the calling session
with a short-lived, single-use PreToolUse attestation under
`.maestro/session/attestations/` (CLI-only). Your terminal setting applies to every
session.

The agent never turns `-d` on or off: while CLI delegation is off, its own `maestro -d`
is refused `OWNER_TERMINAL_REQUIRED` (and `OWNER_ESCAPE` on the hosts whose session markers
the guard cannot verify), and the agent's bare `maestro` never
resets your setting or your grant. Check the mode, and how and when it was turned on, at
any time:

```bash
maestro status    # the mode, and who turned it on and when
maestro session   # prints the record, for example {"delegation": "cli", "set_by": "owner-terminal", "set_at": "..."}
```

Without `-d` no external CLI runs: with hooks the guard denies any launch of an engine
CLI or a delegate relay (`CLI_DELEGATION_DISABLED`).

### Switching missions

When you stop a mission in the middle to work on something else in the same project
folder, put the whole mission aside instead of renaming or deleting `.maestro/`:

```bash
maestro mission shelve <name> --by owner --note "<your own words>"
maestro mission resume <name> --by owner --note "<your own words>"
maestro mission list
```

`shelve` moves the whole mission to `.maestro/shelves/<name>/` (with a manifest that
records the state, the plan and a hash of every file) and starts a fresh one; `resume`
brings the shelved mission back exactly as it was and shelves the mission that is
running at that moment. `.maestro/setup/`, `.maestro/review/` and `.maestro/test/` are
project-level and stay in place across shelve and resume. These two commands are yours
alone: they refuse `OWNER_TERMINAL_REQUIRED` inside an agent session.

`-h` always means hooks. Help is `maestro --help` or `maestro help`. An unknown flag is
refused with a clear message. Every command: [references/cli.md](references/cli.md).

### Monitor

`maestro monitor` opens a read-only live view of the mission in your terminal:

```bash
maestro monitor               # interactive view in a terminal; one snapshot when piped
maestro monitor --once        # one plain summary and exit
maestro monitor --json        # one JSON object, no ANSI, and exit
maestro monitor --interval 500
maestro monitor --no-mouse
maestro monitor -web          # loopback web monitor (alias: --web); --port <n>, --no-open
maestro monitor --help        # usage, keys, sources and limitations
```

`maestro monitor -web` (or `--web`) serves the interactive web monitor on
`127.0.0.1` only: `/` (HTML shell), `/app.css`, `/app.js` and `/api/snapshot`
(live `readSnapshot` JSON, `Cache-Control: no-store`). `--port <n>` picks a
loopback port (`0..65535`, default `0` for a free port), `--no-open` skips the
browser, and `--interval <ms>` sets the client polling interval. Every response
carries a strict Content-Security-Policy (no `unsafe-inline`), foreign `Host`
headers get `403`, only `GET`/`HEAD` are accepted (`405` otherwise), and the
server writes nothing. `-web` cannot be combined with `--once` or `--json`.

The views are Overview (`1`), Agents (`2`), Activity (`3`), Files (`4`), Plan (`5`),
Tasks (`6`) and Help (`?`). `Tab` and `Shift-Tab` cycle them; arrows select a row or
scroll a document; `Enter` opens the details; `Esc` goes back; `r` refreshes; `space`
pauses and resumes; `f` toggles follow of the newest activity; `q` or `Ctrl-C` quits and
restores the terminal. With the mouse on, click a tab, a row or a footer button
(`Refresh`, `Pause`/`Resume`, `Follow`/`Unfollow`, `Help`, `Back`, `Quit`), and the wheel
scrolls the pane under the pointer; `--no-mouse` turns mouse tracking off.

It reads `.maestro/project/` (`state.json`, `phases.json`, `history.jsonl`,
`delegation.json`, `PLAN.md`, `phases/PHASE-<NN>.md`), task contracts and briefs under
`.maestro/evidence/`, `.maestro/audit/changes.jsonl`, `.maestro/session/`
(`current.json`, `active-runs.json`, `monitor-events.jsonl`) and the run records
(`dispatch.json`, `result.json`, `events.jsonl`) under
`.maestro/evidence/<phase>/<task>/run/`. It writes nothing, shows no message, reasoning,
tool argument, command line, environment value or token, masks credential-like text,
keeps every path inside the project, and reports missing, partial or corrupt files as
warnings. It reports what the records say: on a host without hooks no native event is
recorded, so a missing agent is unknown, not idle. `--interval <ms>` is 250..10000
(default 1000); `NO_COLOR` or `TERM=dumb` disables color; a usage error exits 2; outside
a project it exits 1 and creates no file.

## What is enforced

- Product-code guard: with hooks installed, a write by the main agent outside `.maestro/`
  is denied before it runs.
- Delegation routing. With `-d` on, every coding task (features, refactors, bug fixes,
  heavy tests) goes to a CLI implementer through `maestro delegate --tier heavy`; the agent
  never adds the `-d` flag itself, because its own `maestro -d` is refused while CLI
  delegation is off. Subagents only
  plan, review what an implementer returned, research the web, gather evidence and write
  light tests. `maestro delegate` refuses a non-heavy contract that would write code
  (`CLI_REQUIRED`). With hooks, the guard also denies:
  - a subagent launch without a maestro brief (`SUBAGENT_WITHOUT_BRIEF`);
  - a subagent write to non-test code under `-d` (`CLI_DELEGATION_REQUIRED`);
  - any direct engine launch (`CLI_DIRECT_LAUNCH` with `-d`, `CLI_DELEGATION_DISABLED`
    without).

  Without `-d` every task runs on native subagents. On Claude Code and Codex with active hooks each of your prompts
  also carries a one-line reminder of the mode.
- Gates: no product-code work before the plan is approved and frozen, no phase without
  acceptance tests on disk, no plan change after the freeze. A refused step exits with
  code 3.
- Acceptance on evidence: the CLI stores the real diff and runs the verification commands
  itself. The reviewer must differ from the implementer. A task is accepted only if it came
  back from a delegation.
- Attribution: `maestro audit verify` lists every changed file that no executor accounts
  for. A clean result is required to close a phase, enter the final audit, and archive.
- Compaction: before a compaction the hooks write an archive of the session and verify its
  hash. At the next session start the session is restored from the newest verified archive.
- Hook removal: `maestro hooks remove` and `maestro hooks restore` are refused inside an
  agent session. The owner runs them from their own terminal.

## Limits

- Hooks are not a sandbox. The guard reads command text. A write through an interpreter,
  such as `node -e` or `python -c`, is not blocked; `maestro audit verify` finds it
  afterwards.
- Kimi Code 2.5.3 does not load project hooks. On Kimi you get the doctrine and the CLI
  only, with no guard.
- ZCode has no PreCompact hook. Its archive is written at Stop, so work after the last
  Stop before a compaction is not in it.
- Codex CLI 0.178.0 loaded all seven hooks in a trusted test project. Execution still requires hook approval. OpenCode is contract-tested only.
- The OpenCode plugin is experimental: guard and audit only, no automatic archive or
  restore.
- The plan-approval gate records your words; it cannot prove a human approved.

Full list: [references/prevention-layers.md](references/prevention-layers.md) and
[references/integrity-limits.md](references/integrity-limits.md).

## Project structure

The repository:

```text
MAESTRO-SKILL/
├── SKILL.md            the doctrine the agent reads: roles, rules, lifecycle
├── references/         detailed doctrine, one topic per file
├── templates/          BRIEF, GOAL, PLAN, PHASE, QUESTIONS, CONTRACT, PHASE-REPORT, FINAL-REPORT, REVIEW-BRIEF
├── bin/maestro.js      the CLI entry point
├── lib/cli/            flag parser, command registry, setup wizard
├── lib/core/           state machine, gates, history chain, phases, review, audit, archive
├── lib/commands/       one file per maestro command
├── lib/delegation/     tiers, engine matrix, CLI discovery and dispatch
├── lib/monitor/        the read-only snapshot and interactive TUI behind `maestro monitor`
├── hooks/core/         the single hook entry, the guard, one handler per event
├── hooks/adapters/     one README per host
├── hooks/install.js    writes the project hook config for a host
├── hooks/doctor.js     reports the hook state for every host
├── delegates/          vendored delegate-skills v0.5.0, hash-verified: do not edit
├── scripts/            run-tests.js runs the suite; verify-delegates.js checks delegates/
├── tests/              the test suite; tests/live/ holds the live-run records
├── package.json        bin entry and npm test; no dependencies
├── CHANGELOG.md        release notes
└── VERSION             the version number
```

What `maestro init` creates in your project:

```text
.maestro/
├── project/    state.json and history.jsonl; later GOAL.md, PLAN.md, QUESTIONS.md,
│               phases/, phases.json, decisions.jsonl, memory.json, FINAL-REPORT.md
├── session/    the current session record and session memory
├── evidence/   briefs, contracts, diffs, verification logs and reports, per task
├── archive/    verified session archives used for restore
├── audit/      attribution lines, the guard log, the init snapshot
├── host/       hook install records and the backup of the original host config
├── setup/      project-level: the Architectural Source of Truth, the one shareable folder
├── review/     project-level: /maestro-review findings and FIX-REQUEST.md, private
└── test/       project-level: /maestro-test plans, evidence and reports, private
```

`maestro init` writes only `state.json`, `history.jsonl` and the audit snapshot; the
other folders and files appear as the lifecycle and the companion skills run. It also
lists every private `.maestro` folder
(`project/`, `session/`, `evidence/`, `archive/`, `audit/`, `host/`, `shelves/`,
`review/`, `test/`) in `.git/info/exclude`; only `.maestro/setup/` stays shareable, and
the three project-level folders (`setup/`, `review/`, `test/`) are never moved by shelve
or resume.

## Tests

```bash
npm test
```

This runs the suite with the built-in Node test runner. The Claude Code live record is in
[tests/live/](tests/live/).

## Verification

Each success criterion of the approved goal, and the test files that prove it.

| Criterion | What is proven | Test files |
|---|---|---|
| Flags | `-d -h` = `-h -d` = `-d -d -h`; an unknown flag is refused with a clear message; `-h -d` and `-d -h` install identical hooks | `tests/args.test.js`, `tests/router.test.js`, `tests/install.test.js` |
| Wizard | runs once; lists only what is really installed; the second run does not ask; safety class independent of the choice | `tests/wizard.test.js` |
| Planning | delegating execution before `plan: approved` is refused; a subagent write while planning is denied; approval needs zero open questions | `tests/dispatch.test.js`, `tests/guard.test.js`, `tests/plan-gate.test.js` |
| Questions | every question has a reason, three options with pros and cons, and a custom slot; a resolved question is not asked again | `tests/questions.test.js` |
| Phases | a phase does not close without recorded verification evidence even if every task is checked; acceptance tests must exist before it starts | `tests/phases.test.js` |
| Delegation | a contract with a missing field is refused; a CLI failure is reported, never swallowed | `tests/contract.test.js`, `tests/dispatch.test.js`, `tests/tiers.test.js` |
| Review | no acceptance without the actual diff, verification run by the main agent and an independent review; the reviewer cannot be the implementer | `tests/review.test.js` |
| Memory | simulated compaction then restore returns the nine items unchanged; scopes and promotion | `tests/archive.test.js`, `tests/hook-events.test.js`, `tests/memory.test.js` |
| Hooks | PreCompact writes the archive and verifies its hash; a write failure is reported | `tests/hook-events.test.js`, `tests/archive.test.js`, `tests/install.test.js` |
| History | every state transition adds one line to the log; an illegal transition is refused; a hand edit of the state or history is detected (not code that recomputes the hashes) | `tests/state.test.js` |
| Security | a main-agent write to a product file is denied; a write under `.maestro/` is allowed; unattributed changes are listed | `tests/guard.test.js`, `tests/audit.test.js` |
| Context | executor output is stored in files and only a summary plus references enters the context | `tests/dispatch.test.js`, `tests/evidence.test.js` |
| Monitor | the read-only snapshot, sanitization, path containment, the keyboard/mouse TUI and its terminal restore | `tests/acceptance/monitor.test.js`, `tests/monitor-data.test.js`, `tests/monitor-tui.test.js`, `tests/monitor-hooks.test.js` |

## Credits

- CLI delegation uses a pinned, hash-verified copy of
  [delegate-skills](https://github.com/amElnagdy/delegate-skills) (MIT, Copyright (c) 2026
  Ahmed Mohammed / amElnagdy; see [delegates/LICENSE](delegates/LICENSE)).
- The working rules follow
  [andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) by
  forrestchang (MIT, per its README).

Details: [references/lineage.md](references/lineage.md).

## License

MIT, Copyright (c) 2026 Ali Nasser. See [LICENSE](LICENSE).
