# Compliance protocol

The setup folder is useful only when every MAESTRO skill discovers it, reads it and
obeys it. This protocol is the shared mechanism: how a skill discovers the
architecture, what it must comply with, how a change becomes an ADR, and what happens
when a task conflicts with the architecture.

## The seven compliance rules

1. No skill may ignore the architectural documentation.
2. No skill may invent layers or architectural patterns that conflict with the
   approved architecture.
3. No skill may change the Technology Stack without justification and proper approval.
4. The dependency rules must be reviewed before creating any integration between
   components.
5. When a task requirement conflicts with the current architecture, the decision
   **stops** and MAESTRO is told instead of bypassing the rules automatically.
6. When an architectural change is needed, it is recorded as a new Architecture
   Decision Record and the documentation is updated after it is accepted.
7. The architecture is a shared reference for every skill, not an optional guidance
   file.

## Discovery before work

Before a task does any work in a configured project, it asks the CLI:

```
maestro setup discover --task <domain|text>
```

The report is the answer to six questions:

| Question | Field in the report |
|---|---|
| Is there architecture documentation? | `configured` |
| Where is the setup folder? | `path` |
| What version is the current architecture? | `version` |
| Which documents does this task need? | `required_docs` |
| Are there pending architecture decisions? | `pending_adrs` |
| Is there a constraint that prevents this change? | `blocking_constraints` |

`--task` accepts a domain (`backend`, `frontend`, `database`, `testing`, `security`,
`review`, `architecture`, `release`) or free text; `manifest.json` domain tags map it to the
minimal set of documents, so the task reads what it needs and no more. Read the
returned documents, the constraints, and any ADR whose domain touches the task, before
writing anything.

The report also carries the setup version: `setup_version`, `current_setup_version`,
`setup_state` (`current|outdated|newer|invalid`), `outdated`, `newer`, `missing_docs`
and `update_hint`. When the setup is `outdated` — or `maestro setup check` refuses
`SETUP_OUTDATED` — propose `/maestro-setup`: it adds only the missing documents from
the current templates, then updates `INDEX.md` and `SETUP-VERSION`, and never
reinitializes the folder or uses `--force`. `SETUP_VERSION_NEWER` means the setup is
newer than the skill: update MAESTRO. `SETUP_INVALID` is a real fault in the setup, not
a version gap.

## Compliance verification

`maestro setup verify [--scope <path>] [--task <domain>]` checks the architecture
against the work: `configured`, validity, pending ADRs, and blocking constraints that
match the scope or task. Its behaviour follows the project policy:

- **`advisory`** (the default) — report only. Every problem is a warning
  (`architecture setup is missing ...`, `pending ADR: ...`, `blocking constraint: ...`)
  and the CLI exits 0. No workflow is blocked.
- **`strict`** (opt-in) — a problem stops the workflow with exit code 3 and one of:
  `ARCHITECTURE_MISSING`, `ARCHITECTURE_INVALID`, `ARCHITECTURE_PENDING_ADR`,
  `ARCHITECTURE_CONSTRAINT_BLOCKED`.

The policy is set once per project with `maestro setup policy strict` and returned
with `maestro setup policy show`. `maestro setup policy advisory` restores the
default. The policy is a project decision made by the owner; it is never flipped to
get past a gate. Turning `strict` on is how a project enforces the architecture rather
than only recording it.

## Unconfigured projects

When the project has no `.maestro/setup/`, no skill assumes an architecture on its
own. It follows the project policy:

- `advisory` — report that the setup is missing and continue; the user may run
  `/maestro-setup` to create the architecture.
- `strict` — `ARCHITECTURE_MISSING`, exit 3, and the workflow waits for
  `maestro setup init --mode greenfield|brownfield`.

## ADR workflow

A significant architectural decision is recorded in `adrs/ADR-NNN-<slug>.md` with a
status of `proposed` or `accepted`; the manifest keeps the ADR index in `adrs` and the
version in `version`.

**Decision file first.** Before step 1, the decision is written to
`.maestro/setup/decisions/DECISION-NNN-<slug>.md` from `templates/DECISION.md` and
shown to the owner: a detailed explanation, three options A/B/C with `Pros:` and
`Cons:`, and a `**Custom:**` slot. No `adrs/ADR-*.md` file is created and no numbered
document is filled until the owner records a choice and an explanation and the file is
`decided`.

1. **Propose.** `maestro setup adr new "<title>" --domain <domain>` creates the next
   `ADR-NNN-<slug>.md` with `**Status:** proposed` and records it in `manifest.json`. The
   file carries `# ADR-NNN: <title>`, `**Status:**`, `**Domain:**`, `**Date:**` and the
   Context, Decision and Consequences sections.
2. **Review.** The proposed decision is a pending ADR. A task that depends on it
   stops and waits; under `strict` policy a pending ADR exits 3 with
   `ARCHITECTURE_PENDING_ADR`.
3. **Accept.** Only the owner accepts it:
   `maestro setup adr approve ADR-NNN --by owner --note "<words>"`. Accepting sets
   the status to `accepted`, adds the approval record, and bumps the manifest patch
   version.
4. **Record and update.** An accepted ADR supersedes conflicting earlier decisions.
   Update the affected architecture documents to match it — through the CLI and the
   owner's protection switch, never by a bypassing direct edit.
5. **List.** `maestro setup adr list` shows every recorded ADR and its status.

A change that contradicts an accepted ADR is not an edit to that ADR: it is a new
proposed ADR that supersedes it. A proposed ADR never overrides an accepted one until
it is accepted.

## Conflict-stop escalation

When a task requirement conflicts with the architecture — a Dependency Rule, a
Technology Stack choice, a constraint in `manifest.json` with `blocking: true`, a
pending ADR, or a gap against an accepted ADR — do this:

1. **Stop** the conflicting decision. Do not implement it and do not work around it.
2. **Report to MAESTRO** the conflict: the rule, the constraint id or ADR id, the
   `file:line` evidence, and the options (follow the architecture, propose an ADR, or
   revise the task).
3. **Wait** for a decision. Following the architecture and proposing an ADR are the
   normal outcomes; changing the architecture to fit the task is a decision for the
   owner.

Never silently bypass a rule, never edit the architecture document to hide the
conflict, and never turn protection off.

## Protection and control files

`manifest.json`, `policy.json` and `protection.json` are `cli_only`: only
`maestro setup` writes them. Never edit them by hand, through a script or through an
agent's direct write.

Protection is `on` by default (`protection.json` `enabled: true`). While it is on and
`manifest.status` is `active`, direct agent edits under `.maestro/setup/` are refused
with `SETUP_PROTECTED`; the `maestro setup` commands (including
`maestro setup adr new`) remain the way to change the architecture. Only the owner
turns it on or off from their terminal:

```
maestro setup protection status
maestro setup protection off
maestro setup protection on
```

`on` and `off` require the owner's terminal (`OWNER_TERMINAL_REQUIRED`); an agent
cannot run them.

## Hand-off

When the architecture is active, every skill's hand-off names the architecture it
followed: the ADR id or constraint id for a decision, and the setup version it read.
`/maestro-setup` closes by telling the user to run `/maestro`; after that, development
proceeds under the compliance rules above.
