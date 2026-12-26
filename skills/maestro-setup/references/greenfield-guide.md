# Greenfield Setup guide

Greenfield Setup runs when the project is empty or being created. You have the user's
idea and requirements, and no code yet. You design the complete engineering blueprint
and write it into the nine numbered documents of `.maestro/setup/` so that any agent
or developer can build the project without guessing a decision or inventing an
architecture.

This guide is the checklist for that design. For the folder layout, the CLI and the
rules shared with Brownfield, read `../SKILL.md` first.

## Inputs to collect

- The project idea and the full project description.
- Functional requirements (what the product does).
- Non-functional requirements (scale, latency, availability, security, cost).
- Any documents, visions or constraints the user provides.
- The user's domain vocabulary — names, terms and wording to keep verbatim in the
  documents.

When a required input is missing, ask one short question in the user's language
before designing; an invented requirement is a defect of its own.

## Scaffold first

Run `maestro setup init --mode greenfield`. It writes `manifest.json` with
`status: "draft"`, `policy.json` with `advisory`, `protection.json` with
`enabled: true`, `INDEX.md`, the nine numbered documents and `adrs/`. Fill those
documents; do not create a different layout.

## The nine domains

Design every domain below, in this order, and write its result in its own document.
Each document ends with no placeholder: a `TODO`, `TBD` or `{{...}}` fails
`maestro setup check`.

### 1. System Architecture → `01-system-architecture.md`

- Choose the architecture that fits the requirements (for example a layered modular
  monolith, a service-oriented system, an event-driven system) and state why.
- Name the main components and the responsibility of each one.
- Draw the boundaries between systems and modules: what each owns and what it does
  not.
- Record the **Architectural Diagrams** as Mermaid (`flowchart`, `sequenceDiagram` or
  `C4`-style flow) for the component view, the request flow and the data flow.

Questions to answer: What is the single logical unit the project deploys? Which
components are separate because they change for different reasons? What crosses which
boundary?

### 2. Technology Stack → `02-technology-stack.md`

- Choose the programming language for each part of the project.
- Choose the frameworks, libraries and technologies required.
- Justify every choice against the requirements (not "popular").
- Name the technologies to avoid and the engineering reason for avoiding each.

Record runtime, language, persistence, messaging (if any), testing tools and the
external dependencies allowed. A version pin belongs here when the build depends on it.

### 3. Design Patterns → `03-design-patterns.md`

- Name the patterns the design needs (for example repository, service layer,
  strategy, adapter, observer) and where each one is applied.
- Explain why each pattern is used and how it is applied in this project.
- Never add a pattern without an engineering need. "We always use X" is not a need.

### 4. Project Structure → `04-project-structure.md`

- Define the folder and file layout.
- Define the responsibility of each folder and layer.
- Say where services, models, interfaces, repositories, configuration and tests live.
- Define the **Naming Conventions** for files, classes, components, tables and
  identifiers.

A developer must be able to place a new file correctly from this document alone.

### 5. Layer Architecture → `05-layer-architecture.md`

- Define the layers of the system.
- Define the responsibility of each layer — the **Layer Responsibilities**.
- Define the dependency direction between layers and the **Dependency Rules**: which
  layer may call which, and which layer is forbidden direct access to another.
- State the forbidden imports or calls explicitly, so a review can check them.

### 6. Communication & Integration → `06-communication-and-contracts.md`

- Define how layers communicate with each other.
- Define how internal and external components communicate.
- Define the data exchange mechanisms and payload shapes.
- Define the contracts and interfaces (**Integration Contracts**): the public API,
  the external calls, their versioning and where the contract is written.
- Define the **Error Handling Strategy**: the error types, what is thrown, what is
  returned, how errors are mapped at the boundary, and what is never exposed.

### 7. Engineering Standards → `07-engineering-standards.md`

- Define **Coding Standards** and the code-writing rules.
- Define the engineering principles in use — SOLID and any others — concretely, not
  as slogans.
- Define **Testing Strategy**: what must be tested at which level, the test tools, and
  the rule for a scenario that has no test.
- Define **Security Guidelines**: input validation, secrets, authentication,
  authorization, and the data that must never be logged.
- Define the performance, scalability and maintainability criteria.

### 8. Architectural Constraints → `08-architectural-constraints.md`

- Define the decisions and constraints that must be followed.
- Define the forbidden practices.
- Define the cases that require approval before the architecture changes.
- Record **Architecture Decision Records (ADRs)** links and the rule for adding one.
- Name the constraints a task can block on. `manifest.json` is `cli_only` and currently
  has no dedicated `maestro setup` subcommand to add entries to its `constraints` array
  (`{ "id", "rule", "blocking", "scope"?, "domains"? }`); document each constraint in
  `08-architectural-constraints.md` and never edit the manifest by hand.

### 9. Release Management → `09-release-management.md`

- Define **Release Management**: versioning, release cadence, the changelog and how a
  release is cut and tagged.
- Define **Documentation Strategy**: which documents exist, what each one covers and
  when they are updated.
- Define **Deployment Strategy**: the environments, the deployment steps, configuration
  per environment and the rollback path.
- Define the release test gates: the checks a release must pass before it is cut. They
  cross-reference the **Testing Strategy** in `07-engineering-standards.md`.

## Write and validate

1. Fill `INDEX.md` with the map of the nine documents and the topics each covers.
2. Fill every document so it is detailed enough to build from, with the required
   topic headings kept and the diagrams included.
3. Run `maestro setup check`. Fix the documents it refuses. Exit 3 names
   `SETUP_INVALID` (a document, topic, Mermaid or placeholder problem),
   `SETUP_MANIFEST_INVALID` (the manifest) or `SETUP_ADR_INVALID` (an ADR).
4. When the documents are complete and the check exits 0, run
   `maestro setup check --finalize`; the manifest status becomes `active`.
5. Report the folder, mode, version, status and policy, and tell the user to run
   `/maestro`.

## Do not

- Do not write or scaffold product code, not even an empty file of it.
- Do not invent an architecture detail the user's requirements do not support; record
  the assumption in the document where the reader sees it.
- Do not use a pattern or technology without the engineering reason in the document.
- Do not disable the check or edit the manifest by hand to make a document pass.
