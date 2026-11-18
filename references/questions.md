# QUESTIONS.md

QUESTIONS.md is mandatory for every decision that needs the user. It lives at
`.maestro/project/QUESTIONS.md`; the template is `templates/QUESTIONS.md`; the parser is
`lib/core/questions.js`.

## Format

One block per question:

```markdown
## Q-01 <specific question title>
**Why:** <why this is asked: the architectural or execution decision it changes>
### A
Pros: <what speaks for A>
Cons: <what speaks against A>
### B
Pros: ...
Cons: ...
### C
Pros: ...
Cons: ...
**Custom:** <slot for the user's own (fourth) option>
**Status:** open
**Answer:**
```

The CLI rejects a block (`QUESTION_INVALID`, naming the missing part) without a title, a
`**Why:**` line, any of `### A`, `### B`, `### C`, a `Pros:` or `Cons:` line under each
option, the `**Custom:**` slot, a `**Status:**` of `open` or `resolved`, or the
`**Answer:**` line. Ids are renumbered by the CLI after the highest existing one.

## Rules

1. **No question for its own sake.** Ask only if the answer changes an architectural or
   execution decision. Everything else you decide yourself and record as an assumption in
   PLAN.md.
2. **Explain.** The Why line says what depends on the answer; every option carries its pros
   and cons, so the user can decide without asking you back.
3. **Never re-ask a decided question without a new reason.** `maestro questions add`
   refuses a question whose normalized title and body match a resolved one
   (`QUESTION_ALREADY_RESOLVED`, citing the decision id). If there is a genuinely new
   reason, write a new question that states the new fact.
4. **Every decision becomes part of the plan and the decision log.**
   `maestro questions answer` appends `{id, question_id, decision, rationale, ts}` to
   `.maestro/project/decisions.jsonl` and marks the block resolved. You then edit PLAN.md
   (and the PHASE files) to carry the decision. A block whose `**Status:**` says resolved
   but whose id has no decision in `decisions.jsonl` (an edit of QUESTIONS.md, not an
   answer) still counts as open: `maestro questions check` and `maestro plan approve`
   refuse it with `QUESTION_UNDECIDED`, naming the id. Repair it by recording the owner's
   answer with `maestro questions answer`.
5. **No artificial discussion.** When the user is not needed, do not invent questions. A
   QUESTIONS.md with no question block passes `maestro questions check`. Record that case
   with `maestro questions none --reason "<why no decision needs the owner>"`: it writes
   QUESTIONS.md saying no decision needs the owner, with your reason, and logs one
   decision. (`maestro questions add` with a file holding no question block writes
   nothing.) It is refused with `QUESTIONS_OPEN` while a question is open.

Keep editing the plan from the discussion until the owner agrees to the final plan.

## Commands

| Step | Command |
|---|---|
| Add questions from a draft file (open blocks only; already-open duplicates are skipped) | `maestro questions add --file <md>` |
| Validate `.maestro/project/QUESTIONS.md` | `maestro questions check` |
| Record that no decision needs the owner | `maestro questions none --reason "<why>"` |
| Record the user's choice | `maestro questions answer Q-NN --choice A` (or B, C) |
| Record the user's own option | `maestro questions answer Q-NN --choice custom --text "<their words>"` |

The plan can be approved only with zero open questions (`QUESTIONS_OPEN`) and no question
resolved without a decision (`QUESTION_UNDECIDED`).

## Presenting a question

Show the user the title, the Why, and the three options with pros and cons, and say they
may give their own answer. Quote their reply in `--text` when it adds a reason. Do not
record an answer the user did not give.
