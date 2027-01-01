# Lifecycle

The owner's lifecycle, step by step, with the gate that guards each step and the exact
command. You never skip a gate and never run "understand, plan, execute".

## Learning during the lifecycle

Preparation commands retrieve bounded, advisory guidance for the current stage.
Use the brief's included lessons first, or `maestro_memory_search` when enabled
and `maestro learning search` as the CLI fallback. Stored learning prose is
English only. Retrieval and brief inclusion are separate events. Record application
only after observing it. Verification failures and independent review can supply
evidence through the shared workflow. An independent reviewer checks the fix.
Owner decisions govern global publication and ADR approval. Learning never
changes a lifecycle gate or the nine contract fields.

```
User Request -> Initialize/Restore Session -> Define Goal & Constraints -> Analyze Repository
-> Create Implementation Plan -> Create QUESTIONS.md -> Discuss with User -> Plan Approved?
   (No -> back to the plan) -> Freeze Final Plan -> Split into Independent Phases
-> Select Phase Objective -> Create Atomic Tasks -> Delegate to Subagents / CLIs
-> Collect Results & Artifacts -> Main Agent Review -> Evidence Passed?
   (No -> return for fix / re-delegate) -> Record Phase Completion -> All Phases Done?
   (No -> next phase) -> Final Independent Audit -> Final Report -> Archive Session
```

## Mission states

The CLI keeps one mission state in `.maestro/project/state.json`. In order:

| # | State | Lifecycle step | How you get there |
|---|---|---|---|
| 1 | initialized | Initialize session | `maestro init` |
| 2 | goal_defined | Goal and constraints written | `maestro state transition goal_defined --reason "..."` (gate: `.maestro/project/GOAL.md` passes `maestro goal check`, else `GOAL_INVALID`/`GOAL_UNTRACED`) |
| 3 | analyzing | Analyze repository | `maestro state transition analyzing --reason "..."` |
| 4 | planning | Create the plan and the phases | `maestro state transition planning --reason "..."` |
| 5 | questions_open | QUESTIONS.md ready for the owner | `maestro state transition questions_open --reason "..."` (gate: PLAN.md exists, GOAL.md passes `maestro goal check` including the trace, else `GOAL_INVALID`/`GOAL_UNTRACED`, and QUESTIONS.md passes `maestro questions check`) |
| 6 | discussing | Discuss with the user | `maestro state transition discussing --reason "..."` |
| 7 | plan_approved | Owner approved | `maestro plan approve --by owner --note "<owner words>"` (gate: zero open questions; only this command performs the move) |
| 8 | plan_frozen | Final plan frozen | `maestro plan freeze` (records sha256 of PLAN.md and every PHASE-NN.md; only this command performs the move) |
| 9 | executing | Phases run | `maestro state transition executing --reason "..."` (gate: a registered PHASE-NN.md declares acceptance tests, else `NO_PHASES`) |
| 10 | final_audit | All phases done | `maestro state transition final_audit --reason "..."` (gate: every registered phase is `accepted`, else `PHASES_NOT_ACCEPTED`; then a clean `maestro audit verify`, else `AUDIT_NOT_CLEAN`) |
| 11 | reporting | Final report | `maestro state transition reporting --reason "..."` (gate: a final audit recorded by `maestro audit final` since entering final_audit, else `AUDIT_MISSING`; 0 open critical findings, else `AUDIT_OPEN_CRITICAL`; a clean `maestro audit verify`, else `AUDIT_NOT_CLEAN`) |
| 12 | archived | Session archived (terminal) | `maestro archive --reason final` (gate: `.maestro/project/FINAL-REPORT.md` exists and is non-empty, else `REPORT_MISSING`; a clean `maestro audit verify`, else `AUDIT_NOT_CLEAN`; writes and verifies the final archive, then performs the move) |

`suspended` can be entered from any non-terminal state with
`maestro state transition suspended --reason "..."`. The only way out is back to the
recorded previous state (`maestro status` prints it as "suspended (from X)").

Backward moves the table allows: questions_open -> planning, discussing -> questions_open,
plan_approved -> planning, final_audit -> executing. Everything else is refused with
`ILLEGAL_TRANSITION` and nothing is appended to the history. Full table:
[state-machine.md](state-machine.md).

## The steps

### 1. Initialize or restore

- New project: `maestro init`, then `maestro` with the user's flags.
- Existing mission: hooks inject the status or the restore; without them run
  `maestro restore` and `maestro status`. Continue from the recorded step.
- Every command first verifies the history hash chain and `phases.json` against the sha256
  its last CLI write recorded, and the history's line count against `state.json`
  `history_seq` (so dropped trailing lines are caught); `TAMPER_DETECTED` (exit 3) means
  `state.json`, `history.jsonl` or `phases.json` was edited by hand. Stop and tell the owner. The check
  catches hand edits, not code that recomputes the hashes
  ([integrity-limits.md](integrity-limits.md)).

### 2. Define goal and constraints, before anything

Start by capturing the intent, before writing any file.

1. **Request.** The user's words, verbatim, in their language.
2. **Literal ask.** What they asked for to be produced.
3. **Underlying need.** The outcome that makes the request worth doing. If it differs from
   the literal ask, say how.
4. **Assumptions and ambiguities.** Give each one a disposition:
   - **ask now**: it changes the end result, the scope or a success criterion. Ask in the
     conversation before `goal_defined`.
   - **ask in QUESTIONS.md**: it changes how, not what (architecture or execution). Defer
     it to step 5.
   - **decide**: neither of the above. Decide it yourself and record it as an assumption.

Then write `.maestro/project/GOAL.md` from `templates/GOAL.md` with these sections:

- Request: the words from item 1;
- Intent: the literal ask, the underlying need and the assumptions from items 2 to 4;
- the end result the user wants;
- the problem being solved;
- what exists in the project now;
- non-negotiable constraints;
- what must not be touched;
- testable success criteria (each one an `- SC-NN:` check a command can run).

Run `maestro goal check .maestro/project/GOAL.md` and fix every refusal before the
transition. Restate the request to the user in two to four lines only when at least one
item is **ask now**, or when the underlying need differs from the literal ask; otherwise
state the assumptions in one line and continue. The owner approves the plan later anyway.

Language: talk to the user in their language, and show restatements and QUESTIONS.md
options in that language. Keep the request verbatim in its original language in
`## Request`, and write executor briefs in English; quote the original-language words
verbatim there when the wording itself is the requirement (UI strings, messages, names).
Section headings, the `**Why:**`/`Pros:`/`Cons:`/`**Status:**` markers, command names, code
words, contract keys and file paths stay in English, because the CLI parses them; bodies
may be in any language. In a restatement, give the English working term next to the user's
term when it is ambiguous.

No execution before every ambiguity that affects the design is resolved. Ask the user in
the conversation, or plan a QUESTIONS.md entry if it needs options. Then
`maestro state transition goal_defined --reason "goal written"`.

### 3. Analyze the repository

`maestro state transition analyzing --reason "..."`. Send reading and summarizing to light
native subagents with a read-only brief from `templates/BRIEF.md`; their reports go to
`.maestro/session/analysis/`.
You read the summaries, not the code. No task is registered yet, so these subagents are
launched directly, not through `maestro delegate`.

### 4. Create the implementation plan and split into phases

`maestro state transition planning --reason "..."`.

1. Write `.maestro/project/PLAN.md` from `templates/PLAN.md` (Objective, Assumptions,
   Non-goals, Architecture, Phases index, Risks, Verification strategy).
2. Write one PHASE draft per phase from `templates/PHASE.md`, e.g. in
   `.maestro/session/drafts/PHASE-01.md`, fill its `## Goal criteria` with the SC ids the
   phase serves, and register it:
   `maestro phase new 01 --file .maestro/session/drafts/PHASE-01.md`. The CLI copies it to
   `.maestro/project/phases/PHASE-01.md`.
3. Register every phase now. After `maestro plan freeze`, `maestro phase new` is refused
   with `PLAN_FROZEN`. To revise a registered phase before the freeze, edit
   `.maestro/project/phases/PHASE-NN.md` directly.
4. After the last `maestro phase new` and before submit, run
   `maestro goal check .maestro/project/GOAL.md`: every SC id must be cited by some phase.
   Then `maestro plan submit` (PLAN.md present, GOAL.md passes `maestro goal check`
   including the trace, else `GOAL_INVALID`/`GOAL_UNTRACED`, QUESTIONS.md valid if it
   exists).

### 5. Create QUESTIONS.md

Rules: [questions.md](questions.md). Write the question blocks to a draft and run
`maestro questions add --file <draft>`; never paste questions into
`.maestro/project/QUESTIONS.md` by hand (that skips the already-resolved check). Then
`maestro questions check` and `maestro state transition questions_open --reason "..."`.
If no decision needs the owner, write a QUESTIONS.md with no question block (for example
the line `# QUESTIONS` and "No open decisions.") so the gate can pass.

### 6. Discuss with the user

`maestro state transition discussing --reason "..."`. Present each open question with its
reason and the pros and cons of each option. Record each answer the user gives:
`maestro questions answer Q-01 --choice A|B|C` or
`maestro questions answer Q-01 --choice custom --text "<their words>"`. Edit PLAN.md (and
the PHASE files) from each decision. A new question: back to `questions_open`, add it,
return to `discussing`.

### 7. Plan approved?

Ask the owner to approve the final plan. Only when they say yes:
`maestro plan approve --by owner --note "<their words, quoted>"`. The CLI cannot prove a
human approved; you must never run this without the owner's explicit yes in this session.
Not approved: `maestro state transition questions_open`, then
`maestro state transition planning`, revise, and come back through steps 5 to 7.

### 8. Freeze the final plan

`maestro plan freeze`. It records the sha256 of PLAN.md and of every PHASE-NN.md; the move
to executing, `maestro phase start`, `maestro phase evidence` and `maestro phase close`
refuse a changed, added or removed plan file with `PLAN_CHANGED_AFTER_FREEZE`. A changed
plan after this needs a new approval and is out of reach of the CLI once executing (see
Known gaps).

### 9. Enter execution

`maestro state transition executing --reason "..."`.

### 10 to 16. Per phase

Detailed in [phases.md](phases.md), [delegation-tiers.md](delegation-tiers.md),
[contract.md](contract.md) and [review-gate.md](review-gate.md):

1. `maestro phase start NN` (acceptance tests on disk, real path inside the project and
   outside `.maestro/`, hashed).
2. For each atomic task: contract file, `maestro contract check <file> --tier <tier>`,
   `maestro task add NN <task-id> --contract <file>`.
3. Every task goes through `maestro delegate --contract <file> --tier <tier>`; there is no
   other way to an accepted task.
   - CLI route (`-d`, heavy): the relay runs the engine and the task moves to `returned`
     when it completes.
   - Native route: launch the subagent with the brief; when it has written its report,
     `maestro task returned <task-id> --report <the report path the brief names>`
     (`.maestro/evidence/NN/<task-id>/report.md`). It is refused `NOT_DELEGATED` when the
     task was not delegated or has no brief, `REPORT_INVALID` for any other path and
     `EVIDENCE_MISSING` for an empty report.
4. `maestro evidence show <task-id>` (summary and paths only).
5. `maestro review gate <task-id>` (or `maestro review diff <task-id>` and
   `maestro review verify <task-id>`). When active effort (`maestro effort status`) is
   `max`, also delegate an independent reviewer and record
   `maestro review independent <task-id> --reviewer <id> --report <file>`; under `high`,
   `medium`, and `low`, per-task independent review is optional and handled at the phase,
   group, or `final_audit` boundary instead.
6. `maestro task accept <task-id>` (refused `NOT_DELEGATED` when the task never came back
   from a delegation), or `maestro task rework <task-id> --reason "..."` and delegate again (rework clears the task's `returned` record, so accept refuses `NOT_DELEGATED` until it came back from a new delegation).
7. All tasks accepted: write the PHASE-REPORT, then
   `maestro phase evidence NN --verify-log <f> --report <f>`. The CLI re-checks the
   acceptance-test hashes (`TESTS_CHANGED`), runs the PHASE file's "Verification commands"
   itself, re-checks the hashes again, and stores that log as
   `.maestro/evidence/NN/verify.log`, the only log the gate reads; any non-zero exit refuses
   `VERIFY_FAILED` and records no evidence. The `--verify-log` you pass is still required but
   kept only as the attachment `verify.caller.log`. Then run `maestro audit verify`, record
   the required effort-level independent review if applicable (`maestro review phase NN`
   for `high` or ungrouped `medium`, or `maestro review group <name>` on the final phase
   of a `medium` group), and run `maestro phase close NN`: it needs at least one task
   registered for the phase (`NO_TASKS`), every one of them accepted (`EVIDENCE_MISSING`),
   and a clean `maestro audit verify` (`AUDIT_NOT_CLEAN`: an `UNATTRIBUTED`, `MAIN_WRITE`,
   `HIDDEN_FROM_GIT` or `SNAPSHOT_INVALID` finding). Earlier phases in a `medium` group
   and all phases in `low` hold in `under_review` until the group review or `final_audit`
   promotes them to `accepted`; if a review fails, run
   `maestro phase rework NN --reason "..."` before fixing and re-reviewing.

State in every contract's `constraints` that product files change only with the executor's
Edit/Write tools, never with a shell redirect, `tee`, `cp` or a script: a shell write
carries no audit line, so `maestro audit verify` lists the path `UNATTRIBUTED` and the
phase cannot close.

### 17. All phases done?

No: start the next phase. Yes: `maestro state transition final_audit --reason "..."`. The
gate runs `maestro audit verify` again: any product change since the last phase close that
no delegated executor made refuses it with `AUDIT_NOT_CLEAN`.

### 18. Final independent audit

Choose a reviewer that implemented no accepted task of this mission (a specialized native
subagent, read-only). Give it the GOAL.md success criteria, the PLAN.md, the phase reports
and the evidence paths, and have it run the project's full test command itself. Write its
brief from `templates/REVIEW-BRIEF.md`; it writes its findings by severity to a file, for
example `.maestro/session/reviews/final-audit.md`.
Record it with
`maestro audit final --report <that file> --reviewer <its id> --open-critical <n>`, where
`<n>` is the number of open critical findings in the report. The CLI copies the report to
`.maestro/project/FINAL-AUDIT.md` and stores `{reviewer, open_critical, sha256}` in
`state.json`; a reviewer equal to the implementer of any accepted task is refused with
`REVIEWER_NOT_INDEPENDENT`, and the command itself is refused `AUDIT_NOT_CLEAN` while `maestro audit verify` is not clean (the same check gates `final_audit -> reporting` and `reporting -> archived`, so a product change made after entering final_audit stops the mission there). The record is kept even with critical findings, but
`final_audit -> reporting` is refused with `AUDIT_OPEN_CRITICAL` until a new audit records
0, and with `AUDIT_MISSING` when no intact audit was recorded since the mission last
entered final_audit (after `final_audit -> executing`, audit again).

### 19. Final report

`maestro state transition reporting --reason "..."`. Write
`.maestro/project/FINAL-REPORT.md` from `templates/FINAL-REPORT.md`: results, evidence
references, deviations, known limits. The report must exist and be non-empty before
archiving: `reporting -> archived` is refused with `REPORT_MISSING` otherwise.

### 20. Archive the session

`maestro archive --reason final`, in state reporting only (anywhere else it is refused with
`ILLEGAL_TRANSITION` and writes nothing). It checks the `REPORT_MISSING` gate of
`reporting -> archived` without moving, writes and verifies the final archive in
`.maestro/archive/missions/<id>/` (taking the compaction trail with it; item 2 records
state reporting), and only then performs `reporting -> archived`, whose history line names
the archive path and sha256. If it prints `ARCHIVE_FAILED`, the mission is still in
reporting: fix the cause and run it again. Do not run `maestro state transition archived`
first: once the mission is archived, `maestro archive --reason final` is refused.

## Known gaps (code, not doctrine)

- After the freeze no phase can be added (`PLAN_FROZEN`) and an accepted phase takes no
  new task. A final-audit finding that needs product changes therefore cannot be routed
  through `maestro task add`. Stop, report it to the owner with the finding, and record the
  owner's decision.
- Pre-plan research subagents (steps 3 and 4) are not recorded by `maestro delegate`,
  because no task exists yet.
- A change the owner made with `MAESTRO_ALLOW_MAIN_WRITE` is recorded with actor `main`,
  which `maestro audit verify` reports as `MAIN_WRITE`; it blocks `maestro phase close` and
  the move to final_audit until a delegated executor rewrites the file (or the owner
  reverts it). Tell the owner before they use the escape hatch.
