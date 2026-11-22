# MAESTRO

[العربية](README.ar.md)

## What it is

MAESTRO is an agent skill with a small Node CLI. It makes the main agent of a coding host
an orchestrator, architect and reviewer. The main agent never edits product code itself.
It plans the work, negotiates open decisions with you in `QUESTIONS.md`, and splits the
work into verifiable phases. It delegates every task: to native subagents by default, or
to an external coding CLI with `-d`. It accepts a task only on evidence: the real diff,
checks the CLI runs itself, and an independent review.

## How it works

Every step is a gate. The CLI refuses to skip one.

1. Goal: the agent writes the goal, the constraints and testable success criteria.
2. Plan: light subagents analyze the repository; the agent writes `PLAN.md` and one file
   per phase.
3. Questions: decisions that need you go into `QUESTIONS.md`, each with a reason, three
   options with pros and cons, and a slot for your own answer.
4. Approval: you answer, the plan is revised, and you approve it in your own words.
5. Frozen plan: the plan and the phase files are hashed; no new phase after this.
6. Phases: a phase starts only when its acceptance tests already exist on disk.
7. Delegate: each atomic task goes to an executor under a 9-field contract.
8. Review on evidence: the CLI stores the real diff and runs the verification commands
   itself; an independent reviewer (not the implementer) writes a report.
9. Phase close: needs every task accepted, verification run by the CLI, and a clean
   `maestro audit verify`.
10. Final audit: an independent reviewer audits the whole result.
11. Report: the agent writes `FINAL-REPORT.md`.
12. Archive: the session is archived and the archive is verified.

Every state change is one hash-chained line in `.maestro/project/history.jsonl`. Details:
[references/lifecycle.md](references/lifecycle.md).

## Requirements

- Node.js 18 or later. The CLI has no dependencies.
- git. The audit gate needs it: in a project without git, `maestro audit verify` cannot
  pass, so a phase cannot close.
- Optional, for `-d`: one or more of the coding CLIs `claude`, `codex`, `kimi`, `opencode`,
  `zcode`. These are the only supported engines. They come from the vendored copy of
  delegate-skills v0.5.0.

## Install

Clone the repository into your host's skills directory, in a folder named `maestro`.

Claude Code, all projects (macOS, Linux, Git Bash):

```bash
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.claude/skills/maestro
```

Claude Code, all projects (Windows PowerShell):

```powershell
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git "$HOME\.claude\skills\maestro"
```

Claude Code, one project (run in the project root):

```bash
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git .claude/skills/maestro
```

Kimi Code keeps skills in `~/.kimi-code/skills/`:

```bash
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.kimi-code/skills/maestro
```

Codex, OpenCode, ZCode: clone into the host's skills directory if it has one. Otherwise
tell the agent to read `SKILL.md` from the folder you cloned. These hosts were not
live-tested.

Then run the tests in the skill folder (here the Claude Code one). There is nothing to
install first.

```bash
cd ~/.claude/skills/maestro
npm test
```

Optional: put `maestro` on your PATH.

```bash
npm link
```

Without it, call the CLI as `node <skill folder>/bin/maestro.js`. The skill accepts both.
The installed hooks call the skill folder by its absolute path, so run `maestro -h` again
if you move the folder.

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

Then, in the project you want to work on:

```bash
maestro init
maestro -h
maestro doctor
```

- `maestro init` creates `.maestro/` in the project root.
- `maestro -h` installs the project hooks for the current host (`MAESTRO_HOST`, default
  `claude-code`). For another host use
  `maestro hooks install --host <claude-code|codex|kimi-code|zcode|opencode>`.
- `maestro doctor` reports the hook state for every host and checks the vendored files.

Finally, in the agent session, type `/maestro`, `/maestro -d` or `/maestro -h` and
describe the work.

| Command | Effect |
|---|---|
| `maestro` | orchestration with native subagents |
| `maestro -d` | heavy tasks (coding, refactoring, bug fixes, tests) go to a coding CLI |
| `maestro -h` | install the project hooks |
| `maestro -d -h` | both |
| `maestro -h -d` | the same as `-d -h`; order and repetition do not matter |

`-h` always means hooks. Help is `maestro --help` or `maestro help`. An unknown flag is
refused with a clear message. Every command: [references/cli.md](references/cli.md).

## What is enforced

- Product-code guard: with hooks installed, a write by the main agent outside `.maestro/`
  is denied before it runs.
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
- Codex and OpenCode are contract-tested only. They were not run live.
- The OpenCode plugin is experimental: guard and audit only, no automatic archive or
  restore.
- The plan-approval gate records your words; it cannot prove a human approved.

Full list: [references/prevention-layers.md](references/prevention-layers.md) and
[references/integrity-limits.md](references/integrity-limits.md).

## Tests

```bash
npm test
```

This runs 242 tests with the built-in Node test runner. Records of the live runs on
Claude Code and Kimi Code are in [tests/live/](tests/live/).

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

## Credits

- Session management follows the approach of [orvex](https://github.com/Xenos-ink/orvex).
- CLI delegation uses a pinned, hash-verified copy of
  [delegate-skills](https://github.com/amElnagdy/delegate-skills) (MIT, see
  [delegates/LICENSE](delegates/LICENSE)).
- The working rules follow
  [andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills).

Details: [references/lineage.md](references/lineage.md).
