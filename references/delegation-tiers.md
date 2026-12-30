# Delegation tiers

Source: `lib/delegation/tiers.js` (routing and the plan gate), `lib/delegation/dispatch.js`
(the CLI path), `lib/delegation/capabilities.js` (the engine matrix), `lib/commands/delegate.js`.

## Three tiers

| Tier | Typical work | Executor | Rule the CLI enforces |
|---|---|---|---|
| light | web research, search, evidence gathering, summarize a document, read a long file | economical native subagent (the cheapest model able to do the task) | contract field 4 `scope` must be `[]`: read and analysis only |
| specialized | planning, architecture analysis, review of returned work, security review, test design, light tests | specialized native subagent | product files in scope only while `executing` with the phase `in_progress`; with `-d` test files only (`CLI_REQUIRED`) |
| heavy | coding: features, refactoring, bug fixing, heavy tests | native subagent without `-d`; CLI implementer with `-d` | needs plan `approved` or `frozen`, state `executing`, the task's phase `in_progress` |

## With `-d`: coding goes to a CLI, everything around it to subagents

The principle comes from delegate-skills: the main agent
orchestrates, CLI implementers write the code, and native subagents do the work around
it. Under `-d`:

| Work | Who |
|---|---|
| features, refactors, bug fixes, heavy tests (any code) | CLI implementer, `maestro delegate --contract <file> --tier heavy` (never add `-d` yourself) |
| planning, architecture, review of what an implementer returned | specialized subagent |
| web research, evidence gathering, reading and summarizing | light subagent |
| light tests written under your direction | specialized subagent, scope test files only |

Test files: a directory segment `tests`, `test`, `__tests__`, `spec`, `specs`, or a name
`*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*`, `test_*.py` (`lib/core/testpaths.js`).
Whether a test suite is light or heavy is your call; a suite that needs real design work or
touches many files is heavy.

Enforcement:
- `maestro delegate` under `-d` refuses a light or specialized contract whose scope lists
  a non-test file: `CLI_REQUIRED`, exit 3, naming the heavy command.
- With hooks, the guard denies a subagent launch (Task, Agent) whose input names no
  existing maestro brief (`SUBAGENT_WITHOUT_BRIEF`, both modes), a subagent launch of a
  heavy brief under `-d` (`CLI_DELEGATION_REQUIRED`), a subagent write to a non-test product
  file under `-d` (`CLI_DELEGATION_REQUIRED`), and a direct engine or relay launch
  (`CLI_DIRECT_LAUNCH` under `-d`; `CLI_DELEGATION_DISABLED` without).
- On hosts with a prompt hook, `UserPromptSubmit` / `PreInvocation` emits a debounced
  reminder naming the mode once per conversation, on mode or pause-state change, or after
  compaction/archive restore.

Hooks cannot make an agent call a tool; they deny the other paths and remind it of the
mode. Kimi does not load project hooks, so there only the CLI checks apply.

Default: the cheapest subagent able to do the job at the required level. Size the tier by
what the task writes:
- writes nothing and the answer is facts: light;
- writes nothing, or test files only, and the answer is a judgment (design, review, test
  design): specialized;
- writes product code: heavy.

Raise the model only when a first attempt failed for lack of capability, and record why in
the rework reason. A standing user preference (for example a specialized agent for one
topic) overrides the default: see [memory.md](memory.md).

## Two separate layers

Choosing the tier and choosing the executor kind are separate, independent layers. The tier
says how much capability and what write rights a task needs. The executor layer says
whether a native subagent or a CLI implementer runs it, and it is decided only by the `-d`
flag: without `-d` every tier runs on a native subagent; with `-d` only the heavy tier goes
to a CLI implementer. Light and specialized never go to a CLI. Never mix the two choices:
do not pick a CLI because a task is hard, and do not pick a tier because a CLI is available.

Without `-d` no CLI runs at all: not through `maestro delegate`, not by launching an engine
(claude, codex, kimi, opencode, zcode) or a relay yourself, and not through another
delegation skill. Only the owner enables `-d` (from their own terminal); a saved preference
such as `coding_cli` chooses the engine for when `-d` is on and never turns it on. With
hooks installed the guard denies such a launch with `CLI_DELEGATION_DISABLED`
([prevention-layers.md](prevention-layers.md)).

Choosing a CLI engine is also separate from its permissions. The wizard records which
engines are installed and the default one; the read-only class of each engine comes from
the matrix below and never from the user's choice.

## Engines

Only engines present in the vendored delegate-skills copy are supported (owner
constraint). Any other name is refused with `UNSUPPORTED_ENGINE` and never listed.

| Engine | Read-only class | Read-only flag passed to the relay |
|---|---|---|
| claude | cli-enforced | `--read-only` |
| codex | cli-enforced | `--read-only` |
| kimi | none | (none) |
| opencode | cli-enforced | `--read-only` |
| zcode | cli-enforced | `--read-only` |

`--mode read-only` on kimi is refused with `READ_ONLY_UNSUPPORTED` unless you pass
`--accept-limitation`, which is recorded in the run's `dispatch.json` and printed as a
LIMITATION. Use that only with the owner's agreement.

## Flow

```
contract -> maestro contract check -> maestro task add -> maestro delegate
  native: brief.md written, launch the subagent yourself,
          then maestro task returned <task-id> --report <the report the brief names>
  CLI:    relay runs the engine, run/ evidence written, task returned on completion
-> executor's working tree changes + report
-> maestro review gate (or review diff + review verify) -> independent review
-> failed: maestro task rework + delegate the correction
-> passed: maestro task accept
```

Every task goes through `maestro delegate`; there is no route to an accepted task around
it. `maestro task accept` refuses `NOT_DELEGATED` unless the task reached `returned`, and
only the two routes above set it. The audit backs this up: `maestro phase close` and
`executing -> final_audit` refuse `AUDIT_NOT_CLEAN` while any product change is not
attributed to a delegated executor (a subagent or a CLI run), so a change you made yourself
through a shell blocks the phase.

`maestro delegate --contract <file> --tier light|specialized|heavy [--mode write|read-only]
[--cli <key>] [--model <m>] [--variant <v>] [--timeout <duration|seconds>]
[--retry-note <text> | --retry-note-file <path>] [--resume] [--accept-limitation]`
checks, in order: the history chain, the contract for the tier (`CONTRACT_INVALID`), that
the task is registered and its contract unchanged, the plan gate (`PLAN_NOT_APPROVED`),
the route, the CLI pre-checks. Only then it writes
`.maestro/evidence/<NN>/<task>/brief.md` and `contract.json`, captures `baseline_tree` on
the task record (when in a git repo) and moves the task to `delegated`.

### Native subagent (default)

The command prints the subagent class, the brief path, the contract path and the report
path `.maestro/evidence/<NN>/<task>/report.md`. Launch your host's native subagent tool
(for example the Task or Agent tool) with a short instruction:

> Read `.maestro/evidence/<NN>/<task>/brief.md` and follow it exactly. Write your full
> report to `.maestro/evidence/<NN>/<task>/report.md` and a summary of at most 20 lines to
> `.maestro/evidence/<NN>/<task>/summary.md`. Reply with that summary only.

Choose the model by the class and the user's preferences. Do not read the brief back into
your own context: you wrote the contract, and the brief is its rendering plus why the task
exists (the phase objective and goal criteria), the fixed report format and the Karpathy
rules.

When the subagent has replied, record the return:
`maestro task returned <task-id> --report .maestro/evidence/<NN>/<task>/report.md`. The CLI
moves the task delegated -> returned and records the report's sha256. It refuses
`NOT_DELEGATED` when the task was not delegated by `maestro delegate` or its brief is
missing, `REPORT_INVALID` for any path other than the one the brief named, and
`EVIDENCE_MISSING` for a missing or empty report. Without this step the task can be
reviewed but never accepted.

### CLI implementer (`-d`, terminal-only)

CLI delegation (`-d`) is **terminal-only** (chat `/maestro -d` grants are retired/removed).
It is enabled only when the owner runs `maestro -d` in their own terminal, which writes
`.maestro/project/delegation.json` (`set_by: "owner-terminal"`) and appends a hash-chained
`DELEGATION_ENABLED` event recording the setting file's sha256; it applies to every
session until the owner runs `maestro delegation native` there. A setting file without a
matching `DELEGATION_ENABLED` event is ignored and named by `maestro status` and
`maestro session`. An agent that tries to turn CLI delegation on itself (`maestro -d`, or
`delegate` with `-d`) is refused `OWNER_TERMINAL_REQUIRED` when not already on, and has no
route to the setting file (`CLI_ONLY_FILE`, `OWNER_ESCAPE`). See the threat model and
honest limits in [prevention-layers.md](prevention-layers.md#honest-limits).

Only heavy tasks are dispatched to a CLI implementer. The engine is `--cli <key>` or the
wizard's default CLI. The vendored relay is run directly by Node, with no shell:

```
node <relay.mjs> --brief <brief.md> --cd <project root> --out-dir <task>/run --timeout <t> [--session <id>] [--read-only]
```

Options for retries and timeouts:

- `--timeout <duration|seconds>`: duration like `30m`, `1h`, `1800s`, or bare positive
  seconds like `1800` (normalized to `1800s`). Without `--timeout` the bound is 60 minutes
  (`3600s`). Invalid values exit 2. The CLI kills the relay a few seconds after that
  bound, writes `dispatch.json` and the delegate audit line, clears its active-run record,
  and exits 1 with status `timeout`.
- `--retry-note <text>` or `--retry-note-file <path>`: appends the retry note and prior
  run context (status, touched files, stderr tail from the latest `run/` or
  `run-*-previous/`) to `brief.md`. Empty notes or missing/empty files exit 2.
- `--resume`: resumes the prior engine session by reading `sessionId` (or `threadId` for
  codex) from the latest previous `result.json` and passing `--session <id>` to the relay.
  Exits 1 when no previous `result.json` or session/thread id is available.

The relay is the vendored `delegates/skills/<key>-delegate/scripts/relay.mjs`; before any
file is written its sha256 is checked against `delegates/UPSTREAM.json` (`RELAY_UNVERIFIED`,
exit 3, nothing spawned). The `MAESTRO_RELAY_ROOT` override exists for tests: a root inside
the project is never honored (`RELAY_ROOT_INSIDE_PROJECT`), one outside it is verified
against its own `UPSTREAM.json` when it has one, recorded as `relay_root_override` in
`dispatch.json` and the delegate audit line, and printed in the delegate output as
`RELAY ROOT OVERRIDE: <path>`. In a real mission that line is a finding: the run's
attribution came from a relay outside the vendored copy (see
[integrity-limits.md](integrity-limits.md)).

Evidence in `.maestro/evidence/<NN>/<task>/run/`: `result.json` (the relay's), `stdout.txt`,
`stderr.txt`, `dispatch.json` (run id, engine, argv, git HEAD before and after, exit code,
limitation). A previous run is kept as `run-<id>-previous`.

- Success: the task moves to `returned` (no `maestro task returned` needed); an audit line
  is written with actor `cli:<key>:<run-id>`; the printed summary is at most 20 lines and
  names the evidence path.
- Any status other than `completed`, or no `result.json` (`INTERRUPTED`, or `timeout` when
  the run hit its bound): exit 1, with the status, the exit code, the last 10 stderr
  lines and the run path. The task stays `delegated` (and may be sent to `rework` or
  recontracted by the owner once no live run remains). Report the failure to the user;
  never swallow it. Fix the brief or the engine, then delegate again. Switch engine only
  if the user's preference allows it.

Executor identity. A CLI implementer runs its own host session in the project, so if
MAESTRO hooks for that host are installed there, its tool calls reach the guard with no
subagent id. To tell it apart from you, each dispatch creates a random run token (128 bits).
Before the relay starts, the CLI adds a record `{token_sha256, run_id, engine, task_id, phase,
started_at, pid, expires_at}` to `.maestro/session/active-runs.json` under the project
lock: only the token's sha256 is stored, so reading the file does not reveal the token.
The relay, the implementer and every hook process it spawns inherit the token as
`MAESTRO_EXECUTOR_TOKEN`. The relay child environment drops `MAESTRO_OWNER_TERMINAL`,
`MAESTRO_HOOK_DISABLE` and `MAESTRO_ALLOW_MAIN_WRITE`, and an executor token is refused
`OWNER_TERMINAL_REQUIRED` whatever those escapes say. When the relay returns (completed,
failed or interrupted) the record is removed under the project lock. Stale records left by
a killed parent process (dead `pid` or past `expires_at`) can be pruned with
`maestro run cleanup`. The guard treats a call whose token hashes to a record's
`token_sha256` as the executor `cli:<engine>:<run_id>`: CLI-only files stay denied
(`CLI_ONLY_FILE`), and product writes are allowed only while the mission is `executing` and
that run's phase is `in_progress` (otherwise `PLAN_NOT_APPROVED`). The audit line carries
the same actor. A token that matches no record is ignored, the call is judged as the main
agent, and `EXECUTOR_TOKEN_UNKNOWN` is logged to `.maestro/audit/guard.log`. The token is
never printed, and never written to the brief or the run evidence; you never see it.
`active-runs.json` is a CLI-only file.

The limit: the token lives in the implementer's process environment for the run, so any
tool or process inside that implementer can act as the executor. It separates you from the
implementer; it does not separate the implementer from its own tools. Any other process
that writes in the project while a run is in flight is attributed to that run
([integrity-limits.md](integrity-limits.md)). See the parent-PID liveness limits in
[prevention-layers.md](prevention-layers.md#honest-limits). Do not set
`MAESTRO_ALLOW_MAIN_WRITE` yourself; it is the owner's escape hatch.

## Small units

Delegate small, independent units of work: one objective, one contract, a scope of a few
files. Never hand the whole project to every agent. Run tasks that touch the working tree
one at a time, so each `maestro review diff` shows one task's change.
