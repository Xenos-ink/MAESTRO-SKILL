# State machine

Runtime state lives only in `.maestro/project/state.json`, the hash-chained
`.maestro/project/history.jsonl` and `.maestro/project/phases.json`. Markdown files are for
people; no gate decides from them alone, except the structure checks on QUESTIONS.md and
PHASE-NN.md. Source: `lib/core/state.js`, `lib/core/gates-*.js`, `lib/core/phases.js`.

## Mission states

| From | Allowed to | Gate |
|---|---|---|
| initialized | goal_defined | `.maestro/project/GOAL.md` exists and is non-empty |
| goal_defined | analyzing | none |
| analyzing | planning | none |
| planning | questions_open | PLAN.md exists and is non-empty; QUESTIONS.md exists and passes `maestro questions check` |
| questions_open | discussing, planning | none |
| discussing | questions_open, plan_approved | plan_approved only through `maestro plan approve --by owner --note "..."`, with zero open questions (`QUESTIONS_OPEN`) |
| plan_approved | plan_frozen, planning | plan_frozen only through `maestro plan freeze` |
| plan_frozen | executing | a registered PHASE-NN.md lists at least one acceptance test (`NO_PHASES`) |
| executing | final_audit | every registered phase is `accepted` (`PHASES_NOT_ACCEPTED`) |
| final_audit | reporting, executing | no CLI gate; you require a recorded audit with no open critical finding |
| reporting | archived | no CLI gate; you require `.maestro/project/FINAL-REPORT.md` |
| archived | (none, terminal) | |
| any non-terminal | suspended | a reason |
| suspended | the recorded previous state only | |

A refused gate is `ILLEGAL_TRANSITION` (exit 3) with the gate reason in the message. Each
accepted transition appends exactly one line `{seq, ts, from, to, actor, reason, prev_sha,
sha}` to `history.jsonl`; `state.json.history_head` must equal the last `sha`. Every
command checks this first and exits 3 with `TAMPER_DETECTED` on a mismatch.

The `plan` field of `state.json` moves `draft -> approved -> frozen` with
`maestro plan approve` and `maestro plan freeze`.

## Phase states (inside executing)

```
pending -> tests_defined -> in_progress -> evidence_collected -> under_review -> accepted
                                ^                                      |
                                +------------- rework <----------------+
```

| Command | Moves | Refused with |
|---|---|---|
| `maestro phase new NN --file <f>` | (none) -> pending | `PHASE_INVALID` (a section missing), `PHASE_EXISTS`, `PLAN_FROZEN` |
| `maestro phase start NN` | pending -> tests_defined -> in_progress (or rework -> in_progress) | `ILLEGAL_TRANSITION` (state not executing), `TESTS_MISSING` |
| `maestro phase evidence NN --verify-log <f> --report <f>` | in_progress -> evidence_collected | `VERIFY_FAILED` (log does not end with `exit 0`), `EVIDENCE_MISSING` (empty report) |
| `maestro phase close NN` | evidence_collected -> under_review -> accepted | `EVIDENCE_MISSING` (a task not accepted, or no intact evidence record) |

Each phase status change appends a `PHASE_STATUS` event to the history chain.

## Task states

```
open -> delegated -> returned -> reviewed -> accepted
  \          \______________/       |
   \______________________________ rework -> delegated | reviewed
```

| Command | Moves | Refused with |
|---|---|---|
| `maestro task add NN <id> --contract <f>` | (none) -> open | `CONTRACT_INVALID`, `TASK_EXISTS`, `ILLEGAL_TRANSITION` (phase accepted) |
| `maestro delegate --contract <f> --tier <t>` | open or rework -> delegated | `CONTRACT_INVALID`, `PLAN_NOT_APPROVED`, `READ_ONLY_UNSUPPORTED`, `UNSUPPORTED_ENGINE` |
| CLI dispatch success | delegated -> returned | exit 1 on failure; the task stays delegated |
| the third of review diff / verify / independent | -> reviewed | |
| `maestro task accept <id>` | reviewed -> accepted | `REVIEW_INCOMPLETE`, `VERIFY_FAILED` |
| `maestro task rework <id> --reason "..."` | reviewed -> rework (review records cleared) | `ILLEGAL_TRANSITION` |

A native delegation stays `delegated` until the review records move it to `reviewed`. Each
task status change appends a `TASK_STATUS` event to the history chain.
