# QUESTIONS

Open decisions the owner must settle before the plan can be approved.

How to use this file:

- One block per question, starting with a level-2 heading `Q-NN <title>`.
- Every block needs a Why line, three options A, B and C (each with a
  `Pros:` and a `Cons:` line), a Custom slot, a Status line (`open` or
  `resolved`) and an Answer line (left empty until answered).
- Add questions with `maestro questions add --file <md>`, validate with
  `maestro questions check`, and answer with
  `maestro questions answer <Q-NN> --choice A|B|C|custom [--text <t>]`.
  Answering records the decision in `.maestro/project/decisions.jsonl` and
  marks the block resolved.
- The plan can be approved only when no question is open. Replace the
  placeholder below with a real question, or delete it if there is none.

## Q-01 <question title>
**Why:** <why this decision matters for the plan>
### A
Pros: <what speaks for option A>
Cons: <what speaks against option A>
### B
Pros: <what speaks for option B>
Cons: <what speaks against option B>
### C
Pros: <what speaks for option C>
Cons: <what speaks against option C>
**Custom:** <describe another answer if none of the three fits>
**Status:** open
**Answer:**
