# MAESTRO Setup — INDEX

Architectural Source of Truth for {{PROJECT}}.

- Mode: {{MODE}}
- Version: {{VERSION}}
- Setup version: {{SETUP_VERSION}}
- Written: {{DATE}}

The nine numbered documents are modular: update the one document that owns a topic
instead of rewriting the rest. All documents are in English; the required topic
headings stay verbatim so `maestro setup check` can verify coverage.

| Document | Topics |
|---|---|
| 01-system-architecture.md | System Architecture, Architectural Diagrams |
| 02-technology-stack.md | Technology Stack |
| 03-design-patterns.md | Design Patterns |
| 04-project-structure.md | Project Structure, Naming Conventions |
| 05-layer-architecture.md | Layer Responsibilities, Dependency Rules |
| 06-communication-and-contracts.md | Component Communication, Integration Contracts, Error Handling Strategy |
| 07-engineering-standards.md | Coding Standards, Security Guidelines, Testing Strategy |
| 08-architectural-constraints.md | Architectural Constraints, Architecture Decision Records (ADRs) |
| 09-release-management.md | Release Management, Documentation Strategy, Deployment Strategy |

## Related files

- `brownfield-analysis.md` — Brownfield mode only: As-Is Architecture, Discovered Deviations, To-Be Architecture, each with `file:line` evidence.
- `adrs/ADR-NNN-<slug>.md` — one Architecture Decision Record per significant decision.
- `decisions/DECISION-NNN-<slug>.md` — one decision file per architectural decision, shown to the owner before any ADR or numbered document is written.
- `manifest.json`, `policy.json`, `protection.json` — `cli_only` control files written by `maestro setup`, never edited by hand.
- `SETUP-VERSION` — the document-set version (semver) read and updated by `/maestro-setup`.

## Reading order

1. `01-system-architecture.md` then `05-layer-architecture.md` for the shape of the system.
2. `04-project-structure.md`, `03-design-patterns.md` and `06-communication-and-contracts.md` for how the code is laid out and talks.
3. `02-technology-stack.md`, `07-engineering-standards.md` and `08-architectural-constraints.md` for the rules every change must keep.
4. `09-release-management.md` for how releases are versioned, documented and deployed.
