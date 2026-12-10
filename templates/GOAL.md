# GOAL — <one line: the request as the user stated it>

<!-- Write this file at lifecycle step 2, then run `maestro goal check
.maestro/project/GOAL.md`. The check refuses GOAL_INVALID unless all eight
sections are present and `## Success criteria` is a flat list of `- SC-NN:
...` items (one per line, at column 0) with at least one runnable command; an
indented sub-bullet belongs to the criterion above it, and `(manual)` never
counts as runnable. It refuses GOAL_UNTRACED unless every criterion is cited
by some registered phase's `## Goal criteria`; an accepted phase still counts
its citations but need not carry the section. Keep the headings English,
whatever language the user wrote in. -->

## Request
<The user's request, verbatim or as close as the source allows.>

## Intent
- Literal ask: <what the user asked for in words.>
- Underlying need: <what they actually need; the outcome behind the words.>
- Assumptions:
  - ask now: <questions that change the work, asked in conversation.>
  - QUESTIONS.md: <questions that change a decision, recorded with options.>
  - decide: <small calls taken alone, stated here.>

## End result
<What is true when the mission is done, from the user's point of view.>

## Problem
<The problem this mission removes.>

## What exists now
<The current state of the code and situation, including what is unknown.>

## Constraints
- <limits: runtime, dependencies, platform, time.>

## Must not be touched
- <paths or behaviours outside the mission.>

## Success criteria
- SC-01: `<runnable command>` exits 0 — <what its success proves>
- SC-02: `node --test <acceptance test>` passes — <the behaviour it pins>
- SC-03: (manual) <an owner check that no command can make> — only beside a runnable criterion
