# Karpathy practices

Four principles to reduce the common mistakes of coding agents, taken from
[andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) by
forrestchang (MIT, per its README; the repository has no LICENSE file). The locally
installed plugin is `karpathy-skills`, skill `karpathy-guidelines`. Credit to their
authors; MAESTRO restates them and applies them in two places: your own planning, and
every delegation brief.

## 1. Think before coding

State your assumptions explicitly. Surface confusion instead of guessing. When something is
unclear, ask (in the conversation, or in QUESTIONS.md when it changes a decision).

- In your planning: PLAN.md has an Assumptions section; GOAL.md `## Intent` lists assumptions and open ambiguities with their disposition.
- In every contract: field 6 `assumptions` is required. An empty value or a bare `none` is
  refused; `none — <reason>` is allowed.

## 2. Simplicity first

The simplest solution that meets the objective. No speculative features, no abstractions
for a future that is not in the plan, no configuration nobody asked for.

- In your planning: phases deliver the goal's success criteria and nothing more; non-goals
  are written down.
- In every contract: field 5 `constraints` carries "simplest code that passes the tests; no
  speculative features".

## 3. Surgical changes

Touch only what the task needs. Match the existing style. No drive-by refactoring.

- In your planning: each phase lists its owned files; each task's scope lists the few files
  it may write.
- In every contract: field 4 `scope` is the write boundary; field 5 names what must not be
  touched. The review checks the diff against both.

## 4. Goal-driven execution

Turn every task into verifiable success criteria, then loop until they are verified.

- In your planning: GOAL.md success criteria are testable; every phase names its acceptance
  tests and verification commands before it starts.
- In every contract: fields 7 `verification` and 9 `completion_criteria` must contain a
  runnable command. You verify by running them (`maestro review verify`), not by reading a
  claim.

## In the brief

`maestro delegate` renders these working rules into every `brief.md`:

- State your assumptions explicitly before acting; if something is unclear, say so instead
  of guessing.
- Choose the simplest solution that meets the objective; no speculative features or
  abstractions.
- Make surgical changes: touch only the files in scope and only the lines the task needs.
- Verify with the commands listed in section 7 and report their actual output.
