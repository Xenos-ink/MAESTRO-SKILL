# DECISION-NNN: <Title>

- **Status:** proposed
- **Domain:** <domain>
- **Date:** <YYYY-MM-DD>
- **Owner choice:** A | B | C | Custom
- **Owner explanation:** <the owner's own words, verbatim>

This is the decision file for one architectural decision of this project. The skill
writes it and shows it to the owner before any `adrs/ADR-NNN-<slug>.md` file is
created and before the numbered architecture documents (01–09) are filled. The owner
reads the decision and the options below, switches to another option or adds an
explanation of their own, and sets **Status:** to decided; only then do the ADR and
the architecture documents take this decision.

## Decision

<One detailed paragraph: the decision the skill proposes, the requirement or
constraint that forces it, what it changes in the architecture (components, layers,
interfaces, data, tests) and what it costs.>

**Rejected alternative.** <The strongest alternative that was considered and why it is
not proposed: what it would cost, which constraint it breaks, what risk it adds.>

## Options

### A — <option name>

<What option A is and how it would be applied in this project.>

- **Pros:**
  - <benefit>
  - <benefit>
- **Cons:**
  - <cost>
  - <cost>

### B — <option name>

<What option B is and how it would be applied in this project.>

- **Pros:**
  - <benefit>
  - <benefit>
- **Cons:**
  - <cost>
  - <cost>

### C — <option name>

<What option C is and how it would be applied in this project.>

- **Pros:**
  - <benefit>
  - <benefit>
- **Cons:**
  - <cost>
  - <cost>

**Custom:** <the owner writes their own option or their own explanation here and may
replace one of the options above with it.>

## Owner answer

The owner answers in this file: set **Owner choice:** to A, B, C or Custom, write the
reason in **Owner explanation:** in their own words and language, and change
**Status:** from proposed to decided. The skill records the answer as given and never
overrides it.

## Evidence

- <`path/to/file.ext:line` evidence for the claim about the current code or
  architecture this decision rests on, with any secret or personal value written as
  `<REDACTED>`.>

## Follow-up

- **No ADR and no document before the decision.** While **Status:** is proposed, no
  `adrs/ADR-NNN-<slug>.md` file is created and no numbered architecture document
  (01–09) is filled. Once the owner sets **Status:** decided, the decision becomes the
  ADR (`maestro setup adr new "<title>" --domain <domain>`, then the owner accepts it
  with `maestro setup adr approve ADR-NNN --by owner --note "<words>"`) and the
  affected numbered documents are updated to match.
- <the architecture documents this decision updates, for example
  `05-layer-architecture.md`, and the ADR that records it.>
