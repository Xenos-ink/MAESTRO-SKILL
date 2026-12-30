# State machine

Runtime state lives only in `.maestro/project/state.json`, the hash-chained
`.maestro/project/history.jsonl` and `.maestro/project/phases.json`. Markdown files are for
people; no gate decides from them alone, except the structure checks on QUESTIONS.md and
PHASE-NN.md. Source: `lib/core/state.js`, `lib/core/gates-*.js`, `lib/core/phases.js`.

## Mission states

| From | Allowed to | Gate |
|---|---|---|
| initialized | goal_defined | `.maestro/project/GOAL.md` exists and is non-empty and passes `maestro goal check` (goal.check) |
| goal_defined | analyzing | none |
| analyzing | planning | none |
| planning | questions_open | PLAN.md exists and is non-empty; QUESTIONS.md exists and passes `maestro questions check` |
| questions_open | discussing, planning | none |
| discussing | questions_open, plan_approved | plan_approved only through `maestro plan approve --by owner --note "..."`, with zero open questions (`QUESTIONS_OPEN`) |
| plan_approved | plan_frozen, planning | plan_frozen only through `maestro plan freeze` |
| plan_frozen | executing, planning | executing: PLAN.md and every PHASE-NN.md still match the freeze hashes (`PLAN_CHANGED_AFTER_FREEZE`); a registered PHASE-NN.md lists at least one acceptance test (`NO_PHASES`). planning: only through `maestro plan revise` |
| executing | final_audit, planning | final_audit: every registered phase is `accepted` (or `under_review` in `low` effort with intact evidence and all tasks accepted; else `PHASES_NOT_ACCEPTED`), `maestro audit verify` is clean (`AUDIT_NOT_CLEAN`; clean audit), and the guard is not paused (`GUARD_PAUSED`). planning: only through `maestro plan revise` |
| final_audit | reporting, executing | reporting: an independent final audit recorded by `maestro audit final` since entering final_audit, with 0 open critical findings (`AUDIT_MISSING`, `AUDIT_OPEN_CRITICAL`), `maestro audit verify` is clean (`AUDIT_NOT_CLEAN`; clean audit), and the guard is not paused (`GUARD_PAUSED`); executing: the freeze hashes still match (`PLAN_CHANGED_AFTER_FREEZE`) |
| reporting | archived | `.maestro/project/FINAL-REPORT.md` exists and is non-empty (`REPORT_MISSING`), `maestro audit verify` is clean (`AUDIT_NOT_CLEAN`; clean audit), and the guard is not paused (`GUARD_PAUSED`); performed by `maestro archive --reason final` |
| archived | (none, terminal) | |
| any non-terminal | suspended | a reason |
| suspended | the recorded previous state only | `state.json` `previous_state` must equal the `from` of the history transition into suspended, else `TAMPER_DETECTED` |

A refused gate is `ILLEGAL_TRANSITION` (exit 3) with the gate reason in the message;
`PLAN_CHANGED_AFTER_FREEZE` and `GUARD_PAUSED` are raised under their own codes. Each
accepted transition appends exactly one line `{seq, ts, from, to, actor, reason, prev_sha,
sha}` to `history.jsonl`; `state.json.history_head` must equal the last `sha`.

Integrity: every CLI write of `phases.json` records the sha256 of the bytes it wrote in
`state.json` (`phases_sha256`) and in the `data.phases_sha256` of its own history event.
Every command first verifies the chain, `history_head`, the state, and that `phases.json`
hashes to `phases_sha256` as recorded in the chain; any mismatch exits 3 with
`TAMPER_DETECTED` (a hand edit of `phases.json` included). The check is content-based:
restoring the exact bytes makes it pass again. It detects hand edits, not a process that
recomputes the hashes ([integrity-limits.md](integrity-limits.md)).

Concurrency: a transition and a history event append run under the project lock
`.maestro/project/.lock` (`lib/core/lock.js`), so parallel maestro commands append in turn.
A command that waits more than 10 s exits 3 with `LOCK_TIMEOUT`; a lock left by a process
that is gone, or older than 60 s, is removed by the next command. A write a killed command
left half done is rolled back or forward on the next load and recorded as a `RECOVERED`
event. A `phases.json` write from a command that read it before another command saved is
refused `CONCURRENT_UPDATE` (exit 3; run the command again) ([integrity-limits.md](integrity-limits.md)).

The `plan` field of `state.json` moves `draft -> approved -> frozen` with
`maestro plan approve` and `maestro plan freeze`.

## Revising a frozen plan

`maestro plan revise --by owner --note "<owner words>"` is the way back from a frozen plan
(state `plan_frozen` or `executing`) when the owner decides the plan must change: a new
phase, a different verification command, a different order. It never needs a new `.maestro/`.

- Refused while a CLI run is in flight (`RUN_IN_FLIGHT`) and from any other state
  (`ILLEGAL_TRANSITION`). `maestro state transition planning` cannot do it.
- Archives the frozen PLAN.md, every PHASE-NN.md and the freeze hashes under
  `.maestro/archive/plans/rev-<n>/`, and records the owner's words in the history.
- State goes to `planning`, the plan field to `draft` (no freeze hashes), `plan_revision`
  to n. Every phase that is not `accepted` goes back to `pending`; accepted phases, tasks,
  evidence, the audit baseline and the history stay.
- Then: edit PLAN.md, `maestro phase revise NN --file <PHASE.md>` for a pending phase or
  `maestro phase new NN` for a new one, submit, questions, discuss, approve, freeze,
  executing, `maestro phase start NN`.

## Phase states (inside executing)

```
pending -> tests_defined -> in_progress -> evidence_collected -> under_review -> accepted
                                ^                                      |
                                +------------- rework <----------------+
```

| Command | Moves | Refused with |
|---|---|---|
| `maestro phase new NN --file <f> [--group <name>]` | (none) -> pending | `PHASE_INVALID` (a section missing), `PHASE_EXISTS` (registered, or an unregistered PHASE-NN.md with other bytes; the same bytes, left by an interrupted `phase new`, are copied again), `PLAN_FROZEN` |
| `maestro phase start NN` | pending -> tests_defined -> in_progress (or rework -> in_progress); a start interrupted at tests_defined (crash or `CONCURRENT_UPDATE`) is run again and continues from there through every gate | `ILLEGAL_TRANSITION` (state not executing), `PLAN_CHANGED_AFTER_FREEZE`, `TESTS_MISSING`, `TESTS_INVALID` (a test under `.maestro/`) |
| `maestro phase evidence NN --verify-log <f> --report <f>` | in_progress -> evidence_collected | `PLAN_CHANGED_AFTER_FREEZE`, `EVIDENCE_MISSING` (empty report), `VERIFY_FAILED` (a verification command of the PHASE file, run by the CLI, failed; the caller's log is only an attachment) |
| `maestro phase rework NN --reason "<why>"` | under_review -> rework (clears phase evidence, phase review, and enclosing group review atomically) | `ILLEGAL_TRANSITION` (state not executing or phase not `under_review`) |
| `maestro phase close NN` | evidence_collected -> under_review (-> accepted in `max`; in `high`, after `review phase` or per-task `independent` review on every task; in `medium`, after `review group` for grouped phases or `review phase` for ungrouped phases — or per-task `independent` review on every task in the group/phase — holding earlier siblings in `under_review`; in `low`, held in `under_review` until `audit final`); a close interrupted at under_review is run again and continues from there through every gate | `GUARD_PAUSED`, `PLAN_CHANGED_AFTER_FREEZE`, `TESTS_CHANGED` (an acceptance test changed since start), `EVIDENCE_MISSING` (a task not accepted, or no intact CLI-run evidence), `NO_TASKS` (no task at all), `REVIEW_INCOMPLETE` (missing phase/group review in `high`/`medium`), `AUDIT_NOT_CLEAN` (a change with no clean `maestro audit verify`) |

Each phase status change appends a `PHASE_STATUS` event to the history chain. Phase and
group independent reviews append `PHASE_REVIEW` (`maestro review phase`) and `GROUP_REVIEW`
(`maestro review group`) events carrying `phases_sha256`.

## Effort setting (`project/effort.json`)

The effective MAESTRO Effort level (`low`, `medium` default, `high`, `max`) is read from
verified `.maestro/project/effort.json` > global `config.json` `effort` > `medium`. Only
owner-terminal `maestro effort <level>` writes `project/effort.json`, after appending a
hash-chained `EFFORT_CHANGED` event (`data.effort_sha256` matching the file bytes). A
tampered or unbacked `project/effort.json` is ignored and falls back to global or `medium`.
In `low` effort, `executing -> final_audit` accepts `under_review` phases with intact
evidence, and `maestro audit final --open-critical 0` atomically promotes them to
`accepted` inside the same lock before appending `FINAL_AUDIT_RECORDED` with
`patch: { final_audit }`.

## Task states

```
open -> delegated -> returned -> reviewed -> accepted
  \          \______________/       |
   \          +--> rework <---------+
    \_______________________> rework -> delegated | reviewed
```

| Command | Moves | Refused with |
|---|---|---|
| `maestro task add NN <id> --contract <f>` | (none) -> open | `PLAN_NOT_APPROVED` (state not executing, or phase NN not in_progress), `CONTRACT_INVALID`, `TASK_EXISTS`, `TASK_ID_CONFLICT` (the id differs only in case from a registered one), `ILLEGAL_TRANSITION` (phase accepted) |
| `maestro delegate --contract <f> --tier <t>` | open or rework (or reviewed) -> delegated | `CONTRACT_INVALID`, `PLAN_NOT_APPROVED`, `READ_ONLY_UNSUPPORTED`, `UNSUPPORTED_ENGINE`, `RELAY_ROOT_INSIDE_PROJECT`, `RELAY_UNVERIFIED` |
| CLI dispatch success | delegated -> returned | exit 1 on failure; the task stays delegated |
| the third of review diff / verify / independent | -> reviewed | `PLAN_NOT_APPROVED` (checked before the task lookup) |
| `maestro task accept <id>` | reviewed -> accepted | `PLAN_NOT_APPROVED`, `REVIEW_INCOMPLETE`, `VERIFY_FAILED`, `NOT_DELEGATED`, `OUT_OF_SCOPE` |
| `maestro task rework <id> --reason "..."` | reviewed -> rework, or delegated -> rework when no live run exists for the task (review records, `returned`, `out_of_scope`, and `baseline_tree` cleared) | `ILLEGAL_TRANSITION`, `RUN_IN_FLIGHT` (live run for this task) |
| `maestro task recontract <id> --contract <f> --by owner --note "..."` | open, delegated (when no live run exists for the task), returned, reviewed or rework -> same status (contract replaced; old one kept as `contract.rev-<n>.json`; review records cleared) | `PLAN_NOT_APPROVED` (state not executing, or the task's phase not in_progress), `ILLEGAL_TRANSITION` (task accepted), `RUN_IN_FLIGHT` (live run for a delegated task), `TAMPER_DETECTED` (registered contract changed), `CONTRACT_INVALID` |

A native delegation stays `delegated` until `maestro task returned` (or the review
records) moves it forward. Each task status change appends a `TASK_STATUS` event, and each
stored review record a `TASK_REVIEW` event, to the history chain.

## Guard-pause gate

While `.maestro/project/guard-pause.json` is active (backed by its chained
`GUARD_PAUSED` event), the CLI refuses `GUARD_PAUSED` (exit 3) on `maestro phase close`,
`executing -> final_audit`, `maestro audit final`, `final_audit -> reporting`, and
`reporting -> archived` / `maestro archive --reason final`. Run `maestro guard resume`
from the owner's terminal before closing a phase or advancing through final audit and
archive.
