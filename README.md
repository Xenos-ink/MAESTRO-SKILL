# MAESTRO

[العربية](README.ar.md)

MAESTRO is an installable agent skill plus a small Node CLI. It turns the main agent of a
coding host (Claude Code, Codex, Kimi Code, ZCode, OpenCode) into an orchestrator,
architect and reviewer that never writes or edits product code itself. The agent sets the
goal, negotiates the plan with you through `QUESTIONS.md`, splits the work into verifiable
phases, delegates each atomic task under a 9-field contract to a subagent or a CLI
implementer, reviews the real diff and test results itself, and archives the session in a
form it can restore after a context compaction.

What it contains:

- the doctrine: [SKILL.md](SKILL.md) and [references/](references/);
- the `maestro` CLI (`bin/maestro.js`, `lib/`): Node 18 or later, no dependencies;
- project-level hooks for five hosts (`hooks/`), with a read-only doctor;
- a vendored, hash-pinned subset of
  [delegate-skills](https://github.com/amElnagdy/delegate-skills) for CLI delegation
  (`delegates/`);
- templates for the plan, questions, phases, contracts and reports (`templates/`);
- tests (`tests/`, `node --test`).

## Install

1. Copy or clone this directory into your host's skills directory, as `maestro`. For Claude
   Code that is `~/.claude/skills/maestro/` (all projects) or `.claude/skills/maestro/`
   (one project). Other hosts: put it where the host loads skills; a host without skill
   support can be pointed at `SKILL.md` directly.
2. In that directory run the tests: `npm test`.
3. Optional: put the CLI on PATH with `npm link` (or `npm install -g .`). Otherwise call it
   as `node <skill directory>/bin/maestro.js`; the doctrine accepts both.
4. In each project you work on: `maestro init`, then `maestro -h` to install the hooks for
   the host (`MAESTRO_HOST`, default `claude-code`), or
   `maestro hooks install --host <id>`. Check with `maestro doctor`.

The first bare `maestro` runs a one-time wizard. It lists only the supported CLIs really
installed on the machine, asks for the default one, and records each engine's read-only
class separately from your choice. It never asks again (`maestro config --reset-wizard`
resets it). The global store is `~/.maestro/` (or `MAESTRO_HOME`).

## Usage

In a session: `/maestro`, optionally with flags, then describe the work. From a terminal:
`maestro` with the same flags.

| Command | Behaviour |
|---|---|
| `maestro` | orchestration with native subagents |
| `maestro -d` | also enable CLI delegation for heavy tasks |
| `maestro -h` | install and run the project hooks |
| `maestro -d -h` | both |
| `maestro -h -d` | the same; order and repetition do not matter |

`--help` (or `maestro help`) prints the usage; `-h` always means hooks. An unknown flag is
refused with a clear message.

The lifecycle the agent follows, with a gate at each step:
initialize or restore, goal and constraints, analyze the repository, plan, QUESTIONS.md,
discussion, your approval, freeze, phases with acceptance tests written first, atomic tasks,
delegation, collection of evidence, review by the main agent, accept or rework, final
independent audit, final report, archive. Every state transition is a hash-chained line in
`.maestro/project/history.jsonl`. Details: [references/lifecycle.md](references/lifecycle.md);
every command: [references/cli.md](references/cli.md).

Delegation has three tiers that never mix: light (economical subagent: search, summaries),
specialized (specialized subagent: architecture, security review, test design) and heavy
(coding, refactoring, bug fixing, writing tests: a native subagent, or with `-d` a CLI
implementer among claude, codex, kimi, opencode and zcode).

## Success criteria

Each row of the approved goal's success table and the tests that prove it. Run them all
with `npm test`.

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

The doctrine itself is checked by `tests/doctrine.test.js` (every command it names exists,
the hooks table matches the installer, every limit is documented). The vendored
delegate-skills hashes are checked by `tests/delegates-vendor.test.js` and
`node scripts/verify-delegates.js`.

## Known limits

- Codex and OpenCode are contract-tested only; they have not been run live.
- The OpenCode plugin is experimental: guard and audit only, no automatic archive or
  restore (`maestro restore` by hand).
- ZCode has no PreCompact hook, so the archive is the rolling checkpoint written at Stop;
  work after the last Stop before a compaction is not in it. ZCode has no SessionEnd either.
- Kimi Code ignores the PreCompact return value and has no compact source at SessionStart;
  restore runs at the next SessionStart when a newer archive exists. Codex uses the same
  check, and needs two manual steps the installer prints.
- Kimi Code 2.5.3 does not load project hooks (live-verified 2026-11-18): it reads hooks
  only from the user config `~/.kimi-code/config.toml`, so the `.kimi-code/local.toml` that
  `maestro hooks install --host kimi-code` writes is never run and a Kimi session has no
  guard and no hook audit lines. The installer prints a WARNING. Installing user-scope hooks
  is your decision; MAESTRO does not write the user config.
- An active-run record in `.maestro/session/active-runs.json` is left behind if `maestro
  delegate` is killed hard, and its executor token stays valid until the record is removed;
  concurrent dispatches update that file without a lock.
- No native PostCompact event is wired; restore runs at SessionStart.
- Hook prevention is not a sandbox. The guard's shell scan is a heuristic, MCP tools without
  a known write verb pass, and a deleted hook config disables it. The audit
  (`maestro audit verify`) finds such changes afterwards. See
  [references/prevention-layers.md](references/prevention-layers.md).
- The plan-approval gate records the owner's words but cannot prove a human approved.
- On hosts that do not mark subagents in the hook payload the guard treats every agent as
  the main agent.
- `maestro hooks install --advisory` is recorded but the guard does not read it yet.
- The CLI gates `final_audit -> reporting` (a recorded final audit with 0 open critical
  findings) and `reporting -> archived` (a non-empty FINAL-REPORT.md), but it cannot judge
  their content: the open-critical count is declared when the audit is recorded, so the
  doctrine makes the agent check the audit and the report. After the plan freeze no phase
  can be added, so a final-audit finding that needs code goes back to you.
- Live runs on Claude Code, Kimi and ZCode are a separate integration step; until they are
  recorded, every host is contract-tested only, except the Kimi finding above.

## Repository layout

| Path | Content |
|---|---|
| `SKILL.md`, `references/` | the doctrine the agent follows |
| `bin/maestro.js`, `lib/cli/`, `lib/commands/` | the CLI and its commands |
| `lib/core/` | state machine, history, memory, questions, plan, phases, contract, evidence, review, archive, audit |
| `lib/delegation/` | tiers, engine matrix, discovery, relay dispatch |
| `hooks/` | hook core, guard, installer, doctor, per-host adapter notes |
| `delegates/` | vendored delegate-skills subset (do not edit) |
| `templates/` | PLAN, QUESTIONS, PHASE, CONTRACT, PHASE-REPORT, FINAL-REPORT |
| `tests/` | `node --test` suites |

Lineage (orvex, delegate-skills, Karpathy guidelines) and license notes:
[references/lineage.md](references/lineage.md).
