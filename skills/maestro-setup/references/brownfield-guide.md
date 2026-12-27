# Brownfield Setup guide

Brownfield Setup runs when the project already exists with code and an architecture.
The goal is to extract the architecture the project was actually built on — not an
ideal architecture that does not match reality — record what is wrong with it, and
propose the target architecture. The skill performs no code changes and no
restructuring during analysis.

For the folder layout, the CLI and the rules shared with Greenfield, read `../SKILL.md`
first.

## Inputs to collect

- The project path.
- The source code.
- Configuration and dependency files (manifest, lockfile, environment files, build
  and CI configuration).
- Any existing documentation (README, architecture notes, diagrams, ADRs).

## Evidence rules

Every fact in the analysis and every deviation carries a `file:line` anchor taken from
the project on disk now. A claim without a `file:line` anchor is an opinion, not a
finding.

- Cite the decisive line, `path/to/file.ext:123`, relative to the project root.
- Re-open a cited line before it enters a setup document: a subagent's report is a
  lead, not proof. If the line moved or the claim does not hold, drop it.
- Quote the line with any secret or personal value replaced by `<REDACTED>`; never
  copy a credential, token, connection string or personal value into any file or
  reply. Name the field, its kind and its length.
- `maestro setup check` requires at least one `file:line` evidence line in
  `brownfield-analysis.md`.

## The ten discovery dimensions

Analyse all ten before writing anything. Write the notes to
`.maestro/session/analysis/setup-<stamp>/`; the deliverable is the setup folder.

1. **Languages and technologies** — what languages, runtimes, frameworks and libraries
   the code actually uses, read from the manifest and the imports, not the README.
2. **Folder and file structure** — the real layout, the entry points, the generated or
   vendored directories, the test tree.
3. **Layers and responsibilities** — the layers that exist and what each one really
   does, including responsibilities that leaked into the wrong layer.
4. **Design patterns actually used** — the patterns present in the code and where;
   distinguish a real pattern from an accidental shape.
5. **Relationships and dependencies** — who imports whom, the dependency direction,
   and every violation of it.
6. **Communication and data exchange** — how components talk (calls, events, HTTP,
   queues, files), the payloads, the contracts that exist.
7. **Naming rules and code standards** — the naming actually used for files, classes,
   functions, tables and identifiers, and the code conventions followed.
8. **Testing and error handling** — what tests exist and what they cover, how errors
   are thrown, caught, logged and returned.
9. **Inconsistencies and incompatible practices** — the contradictions between
   components, duplicated rules, and practices that conflict with each other.
10. **Documented vs implemented architecture** — where documentation exists, the gap
    between what it says and what the code does.

## The three-way distinction

`brownfield-analysis.md` has three sections, each an exact `##` heading. `maestro setup
check` requires all three and refuses the document when one is missing.

### As-Is Architecture

Describe the architecture that exists in the code today: the components, the layers,
the dependency direction, the communication, the patterns, the standards actually
followed. Every claim cites `file:line`. Do not describe the architecture you would
have chosen.

### Discovered Deviations

List the problems, inconsistencies and architectural drift you found, each with its
`file:line` evidence and the impact (what breaks, or what a change makes unsafe). A
deviation is a fact about the code with evidence, not a preference. Separate a
deliberate decision (recorded or defensible) from an accidental one.

### To-Be Architecture

Describe the target architecture the project should follow: what changes from As-Is,
the reason for each change, and the proposed order if it matters. Reference the
deviations it resolves. A change that alters an accepted decision needs a new ADR, not
an edit to the old one.

**Never assume current practices are right just because they exist in the project.** A
practice is kept only when it is defensible; otherwise it is recorded under Discovered
Deviations with evidence and a To-Be proposal.

**Never make code changes or restructure the project during analysis.** No fix, no
refactor, no rename, no file move. A needed change is a To-Be item or an ADR.

## Fill the nine numbered documents

Write the nine numbered documents from the As-Is facts, with the To-Be decisions in
the documents they govern — `01-system-architecture.md` gets the As-Is and To-Be
component view and the Mermaid diagrams, `05-layer-architecture.md` the Layer
Responsibilities and Dependency Rules, `08-architectural-constraints.md` the
constraints and the ADR links, and `09-release-management.md` the Release Management,
Documentation Strategy and Deployment Strategy with the release test gates
cross-referenced to the Testing Strategy in `07-engineering-standards.md`. Keep the
required topic headings of each document and leave no placeholder.

Add a Mermaid diagram to the architecture document (the observed component dependency
direction and the request flow) and to `brownfield-analysis.md` where it helps. A
deviation in one document that contradicts another is a finding to resolve before the
check passes.

## Write and validate

1. Run `maestro setup init --mode brownfield`. It creates `.maestro/setup/` including
   `SETUP-VERSION`, `brownfield-analysis.md`, `adrs/` and `decisions/`. When the
   project already has a setup at an older setup version (`maestro setup discover
   --json` reports `outdated` with `missing_docs`, and `maestro setup check` refuses
   `SETUP_OUTDATED`), do not initialize again: propose `/maestro-setup`, add only the
   missing documents from the current templates, then update `INDEX.md` and
   `SETUP-VERSION` — never use `--force`, and never touch the existing documents, the
   ADRs or the `cli_only` control files.
2. Write one decision file per architectural decision at
   `.maestro/setup/decisions/DECISION-NNN-<slug>.md` from `templates/DECISION.md` and
   wait for the owner's choice and explanation before any `adrs/ADR-*.md` file is
   created or any numbered document is filled.
3. Fill `brownfield-analysis.md` with the three sections and their evidence; fill
   `INDEX.md` and the nine documents (including `09-release-management.md` for the
   release management, documentation strategy and deployment strategy the project
   currently follows).
4. Document the constraints that a task can block on in
   `08-architectural-constraints.md`. `manifest.json` is `cli_only` and currently has no
   dedicated `maestro setup` subcommand to add entries to its `constraints` array
   (`{ "id", "rule", "blocking", "scope"?, "domains"? }`), so do not edit the manifest by
   hand and do not claim a CLI command that does not exist; the constraint text in the
   document is the source the agents read.
5. For every target change that alters an existing architectural decision, create an
   ADR: `maestro setup adr new "<title>" --domain <domain>`; it starts `proposed`.
   The owner accepts it with `maestro setup adr approve ADR-NNN --by owner --note
   "<words>"`.
6. Run `maestro setup check`; fix the documents it refuses. Exit 3 names
   `SETUP_INVALID`, `SETUP_MANIFEST_INVALID` or `SETUP_ADR_INVALID`; `SETUP_OUTDATED`
   means an older setup version to update in place, not a fault.
7. When it exits 0 and the documents are complete, run
   `maestro setup check --finalize`; the manifest status becomes `active`.
8. Report the folder, mode, version, status, deviations count, and any pending ADRs or
   blocking constraints, then tell the user to run `/maestro`.

## Do not

- Do not write, edit or refactor product code; do not move, rename or delete a file in
  the project tree.
- Do not assume the current practices are correct because they exist, and do not
  report a deviation without a `file:line` anchor.
- Do not put a secret or a personal value into a document, a diagram or a reply.
- Do not turn `protection` off or edit `manifest.json`, `policy.json` or
  `protection.json` by hand.
