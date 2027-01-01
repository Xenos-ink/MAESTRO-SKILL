<h1 align="center">MAESTRO</h1>

[العربية](README.ar.md) · [Quick start](#quick-start) · [Monitor](#monitor) · [CLI reference](references/cli.md)

MAESTRO is a skill for coding agents and a small Node.js command-line tool.
You describe a change and approve the plan. The main agent splits the work into tasks,
delegates the edits, then checks the diff, runs the agreed checks and asks a second agent to review the result.

Suppose you want to add **Export to CSV** to an orders page. Should the file include every order that matches the filters, or just the rows on screen? MAESTRO puts decisions like this in `QUESTIONS.md` so you can settle them before anyone starts coding.

## Quick start

You need **Node.js 18 or later**, **Git** and a coding host that supports skills and subagents. Run these steps in your terminal.

**1. Install the skill and link the CLI.** This example uses a global install. Select `maestro` and your host if prompted.

```bash
npx skills add Xenos-ink/MAESTRO-SKILL -g
node ~/.agents/skills/maestro/bin/maestro.js link
maestro --version
```

In PowerShell, use `node "$HOME\.agents\skills\maestro\bin\maestro.js" link` for the second line. If you cloned the repository manually, run `node bin/maestro.js link` from the clone.

**2. Open your Git project.** Run these commands at its root. The first run asks for a default coding CLI. Choose `none` to start with your host’s own subagents.

```bash
maestro
maestro init
maestro doctor
```

`maestro init` creates a local `.maestro/` folder. Skip it if the project is already initialized. To install project hooks for Codex, run `maestro -h -c`. For Claude Code, use `maestro -h -cl`. Hooks let supported hosts enforce write restrictions and record activity.

**3. Ask for a change in your coding chat.** For example, in a project with an orders page, try this prompt.

```text
/maestro Add a CSV export to the orders page. Keep the current filters.
Show me the plan and tell me how you'll test an empty result.
```

Answer any open questions and review `PLAN.md`. Once you approve, MAESTRO freezes the plan and delegates the work. You can check the current step with `maestro status`.

## Monitor

Open a second terminal in the same project. Both views are read-only. These screenshots show the same **orders-app** demo with sample data.

### Terminal

```bash
maestro monitor
```

The filters and CSV formatting are done. The download button is in progress. The activity feed on the right shows which files changed most recently.

![Terminal showing two completed phases, active agents and recent edits to the export button and tests](docs/images/monitor-cli.png)

Press `4` for files or `6` for tasks. Use the arrows and `Enter` to inspect a row, `Esc` to go back and `q` to quit. For a single snapshot, run `maestro monitor --once` or `maestro monitor --json`.

### Browser

```bash
maestro monitor -web
```

Select an agent to see its task and phase. Here, the selected Codex run is working on the download button in phase 3. The browser checks in phase 4 are still pending.

![Web monitor showing four phases and the selected CSV download task in the agent inspector](docs/images/monitor-web.png)

The web server listens on `127.0.0.1` only. Use `maestro monitor --web --no-open` to print the local URL without launching a browser. Stop the server with `Ctrl+C` in the terminal.

The monitor can only show recorded activity. If your host has no active hooks, some agents may be missing from the list.

## Choosing how to delegate

By default, the host’s subagents do the work. CLI delegation (`-d`) is **terminal-only** (chat `/maestro -d` grants are removed); run these commands in your own terminal to change the mode for the project.

| Where you type it | Command | Scope |
| --- | --- | --- |
| Your terminal | `maestro -d` | Enable CLI delegation for all sessions in this project |
| Your terminal | `maestro delegation native` | Turn off project-wide CLI delegation |
| Your terminal | `maestro effort <low\|medium\|high\|max> [--global]` | Set MAESTRO Effort for this project (or globally); read with `maestro effort [status]` |
| Your terminal | `maestro guard pause [--note "..."]` | Temporarily pause product-write and delegation guards for quick standalone tweaks |
| Your terminal | `maestro guard resume [--note "..."]` | Restore guards and attribute edits made during the pause to `owner` |

**MAESTRO Effort** controls independent-review cadence while keeping automated `diff`/`verify`, `PreToolUse` guards, plan freeze, and `final_audit` strict at every level. The default is `medium`. Levels: `low` (pre-delivery `final_audit` only), `medium` (per-group on `## Review group`, else per-phase), `high` (per-phase), and `max` (per-task). Set it from your terminal with `maestro effort <level>` (project, preserved across `shelve`/`resume`) or `--global`.

Run `maestro -ls` to see supported hosts and engines. Use `maestro status` (or `maestro guard status`) to check the active delegation mode, effort level, and guard state.

## Other skills

| In chat | When to use it |
| --- | --- |
| `/maestro-review` | Review existing code and get a list of findings before deciding what to fix. |
| `/maestro-test` | Identify missing tests and separate automated, UI and manual checks. |
| `/maestro-setup` | Document an existing project or plan the architecture of a new one. |

Setup keeps nine architecture documents in `.maestro/setup/`, including `09-release-management.md`. You can commit this folder to share decisions with your team. The default `advisory` policy warns about issues. With `strict`, unresolved constraints can block planning or delegation.

If `maestro setup discover` reports `outdated`, run `/maestro-setup` in chat to add missing documents and update the index and version while keeping your existing documents.

## Learning

MAESTRO remembers failures it has verified and the fixes that worked, then brings the relevant lessons back before later tasks so the same mistake is less likely to repeat. It does not store conversations or raw logs: each lesson is a short, reviewed English entry with evidence digests. Project and global learning keep separate local histories. Stored prose is English only, while search accepts Arabic and English queries.

### Two stores

- **Project learning** lives inside the project at `.maestro/learning/`.
- **Global learning** lives in your home directory at `~/.maestro/learning/` (or `$MAESTRO_HOME/learning/` when that variable is set). A project lesson reaches the global store only after you explicitly approve a proposal from your terminal.

Both stores stay in place when a mission is shelved, archived, restored, updated or relinked.

### Search from the terminal

To query lessons directly, run this inside an initialized project:

```bash
maestro learning search "retry failed rename"
maestro learning search "فشل إعادة تسمية الملف بسبب القفل" --stage verification --limit 3
```

Search returns at most three lessons by default (five maximum), with the source, conditions and limits of each. Results are rendered as bounded data; no suggestion is executed automatically. Add `--json` before `learning` for machine-readable output.

### Enable MCP in your host

Add a local stdio server named `maestro` that runs `maestro mcp`, then restart the host or start a new session.

**Claude Code** — from the project root:

```bash
claude mcp add --scope project maestro -- maestro mcp
```

**Codex** — add to `~/.codex/config.toml`:

```toml
[mcp_servers.maestro]
command = "maestro"
args = ["mcp"]
```

**Kimi Code** — add to `~/.kimi-code/mcp.json`:

```json
{
  "mcpServers": {
    "maestro": { "command": "maestro", "args": ["mcp"] }
  }
}
```

**OpenCode** — add to `opencode.json` (project or global config):

```json
{
  "mcp": {
    "maestro": { "type": "local", "command": ["maestro", "mcp"], "enabled": true }
  }
}
```

On Windows, if the host cannot start the `maestro` command directly, use `cmd /c maestro mcp` instead (for example `command = "cmd"` and `args = ["/c", "maestro", "mcp"]` in Codex), or set `command` to `node` and pass the full path of the installed skill's `bin/maestro.js` followed by `mcp`.

Other MCP-capable hosts follow the same pattern: a local stdio server whose command is `maestro` and whose argument is `mcp`. See the [operating guide](references/learning.md) for permissions, owner review, backups and recovery.

## Reference

[All commands](references/cli.md) · [Task contracts](references/contract.md) · [Review process](references/review-gate.md) · [Host hooks](references/hooks.md) · [Release notes](CHANGELOG.md)

<details>
<summary>Manual installation and linking</summary>

### Install for one project

Run this from the project root, then link the CLI from the installed skill folder.

```bash
npx skills add Xenos-ink/MAESTRO-SKILL
```

### Manual install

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
tell the agent to read `SKILL.md` from the folder you cloned. See the host limitations below.

### Link the CLI

Installing the skill only copies the folder; it does not put `maestro` on your PATH. One command does,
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

</details>

<details>
<summary>Updates, removal and troubleshooting</summary>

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

- `maestro: command not found`: link the CLI, or open a new terminal so PATH is reloaded. If
  it still fails, the directory `maestro link` printed is not on your PATH: add it.
- `use strict: command not found`: an old install without the node shebang. Update the
  skill (`npx skills add Xenos-ink/MAESTRO-SKILL -g` again) and link the CLI again.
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
  keeps the task id, implementer and scope (it can only shrink it or add paths already
  flagged `out_of_scope`), keeps the old contract, and clears the review so it runs again.
  On Windows, use double quotes for default `cmd.exe` commands or set
  `"verification_shell": "pwsh"` in the contract; single-quoted commands under the default
  shell are refused at `task add`. Recontract and rework are also allowed from `delegated`
  when no live run is active (`RUN_IN_FLIGHT` otherwise).
- A command refuses `RUN_IN_FLIGHT` after a crashed or interrupted CLI executor left a
  stale entry in `.maestro/session/active-runs.json`: run `maestro run cleanup` to prune
  dead-PID or expired entries (live runs are untouched).
- A maestro command refuses `CONCURRENT_UPDATE`: another maestro command changed the
  project state while it ran. Nothing was lost; run it again.
- `maestro link` says the global package does not resolve to the folder: check
  `npm prefix -g`, run `maestro unlink` (or `npm uninstall -g maestro-skill`) and link
  again from the folder you want.

</details>

<details>
<summary>Headless setup and host selection</summary>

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

</details>

<details>
<summary>Delegation permissions, guard pause and switching missions</summary>

`-d` is yours to give, and it is **terminal-only** (chat `/maestro -d` grants are removed):

- From your own terminal, `maestro -d` turns CLI delegation on for the project: it writes
  `.maestro/project/delegation.json` backed by a hash-chained `DELEGATION_ENABLED` event
  and stays on for every session in the project until you run `maestro delegation native`
  in the same terminal.

The agent never turns `-d` on or off: while CLI delegation is off, its own `maestro -d`
is refused `OWNER_TERMINAL_REQUIRED` (and `OWNER_ESCAPE` on the hosts whose session markers
the guard cannot verify), and the agent's bare `maestro` never resets your setting. Check
the mode, and how and when it was turned on, at any time:

```bash
maestro status    # the mode, guard state, and who turned it on and when
maestro session   # prints the record, for example {"delegation": "cli", "set_by": "owner-terminal", "set_at": "..."}
```

Without `-d` no external CLI runs: with hooks the guard denies any launch of an engine
CLI or a delegate relay (`CLI_DELEGATION_DISABLED`).

### Temporarily pausing the guard

For quick standalone edits outside the full mission flow (such as a label or typo fix),
you can pause enforcement from your own terminal and restore it when done:

```bash
maestro guard pause --note "<why>"
maestro guard status
maestro guard resume --note "<why>"
```

While paused, product-write and delegation guards are lifted while `CLI_ONLY_FILE`,
`SETUP_PROTECTED`, `HARDLINK_TARGET`, hook/git tamper, and owner-only protections stay
enforced. `maestro guard resume` attributes edits made during the pause to `owner`, and
mission close/archive gates refuse `GUARD_PAUSED` until you resume. `guard pause` and
`guard resume` are owner-terminal only (`OWNER_TERMINAL_REQUIRED` inside an agent session).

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

</details>

<details>
<summary>Workflow diagrams and review steps</summary>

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

Each atomic task goes to an executor under a 9-field contract (with optional `domain` and
`verification_shell`: `"default"` or `"pwsh"`). A native task comes back with
`maestro task returned`; a CLI run is marked returned when the relay finishes (and failed
runs can retry with `--retry-note` or `--resume`). The CLI stores the per-task diff
(isolated against the task's `baseline_tree`, or `--against-head`) and runs the
verification commands itself (`maestro review gate <task>` runs both in one call, storing
full bounded `stdout`/`stderr` in `verify.log`); an independent reviewer, not the
implementer, writes a report. A phase closes only when every task is accepted, the
verification run by the CLI is recorded, the guard is not paused, and `maestro audit verify`
is clean. At the end an independent reviewer audits the whole result, the agent writes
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

</details>

<details>
<summary>Write restrictions and host limitations</summary>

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

  Without `-d` every task runs on native subagents. On hosts with active prompt hooks
  (Claude Code, Codex, Antigravity), mode and guard-pause reminders are debounced per
  conversation and stay silent when the mission is `archived`.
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

</details>

<details>
<summary>Repository layout and tests</summary>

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

</details>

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
