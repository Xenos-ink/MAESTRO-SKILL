# ADR-008: Versioned setup templates and in-place updates through the maestro-setup skill

- **Status:** accepted
- **Domain:** architecture
- **Date:** 2026-12-26

## Context

The setup document set evolves with the skill: version 0.10.0 adds the ninth numbered
document `09-release-management.md` and its three topics (`lib/core/setup.js` `DOCS`,
`skills/maestro-setup/templates/09-release-management.md`). Today an existing
`.maestro/setup/` has no record of which template version it was created with, so
`maestro setup check` cannot tell a missing document that is a real problem from a
document added by a newer skill version; it refuses both with `SETUP_INVALID`
(`lib/core/setup.js:validateManifest`, `validateSetupDir`). The only scaffolding path is
`maestro setup init --force`, which overwrites docs 01–08, `INDEX.md` and
`brownfield-analysis.md` with TODO templates and resets `manifest.json` (status draft,
version 1.0.0, empty `adrs`/`constraints`).

`manifest.json`, `policy.json` and `protection.json` are `CLI_ONLY_FILES`
(`hooks/core/guard-paths.js:16`): neither the main agent nor an executor can write them,
and no CLI command adds a document entry to an existing manifest. The owner requires the
update to be carried out by the `maestro-setup` skill as file work that adds only the
missing documents and aligns the folder, without a `maestro setup upgrade` command and
without terminal commands for the update.

## Decision

Give the setup folder its own document-set version, separate from `manifest.version`
(which stays the content/ADR revision bumped by `adrApprove`):

1. **Version marker.** `.maestro/setup/SETUP-VERSION` holds one semver line
   (`MAJOR.MINOR.PATCH`) managed by the setup skill and written by `setup init`. A legacy
   setup without the file is version `1.0.0` (docs 01–08); the current skill publishes
   `1.1.0` (adds `09-release-management.md`, domain `release`). Each `DOCS` entry carries
   `since: '1.0.0' | '1.1.0'` so a missing file is attributed to the version gap that
   introduced it. The file is not a control file: it classifies as `maestro` in
   `guard-paths.js` and is editable by the skill when protection is off (or the manifest
   is draft).
2. **Classification.** A read-only helper in `lib/core/setup.js` returns
   `setup_version`, `current_setup_version`, `setup_state`
   (`current|outdated|newer|invalid`), `outdated`, `newer`, `missing_docs` (current docs
   absent from disk) and `update_hint`. A marker that is present but malformed is
   `SETUP_INVALID`. A setup older than the skill is `outdated`; a setup newer than the
   skill is `newer` and asks to update MAESTRO.
3. **Refusal code words.** `maestro setup check` refuses an outdated setup whose only
   missing docs are version-gap docs with the new gate `SETUP_OUTDATED` (message names
   both versions, the missing files and `/maestro-setup`), refuses a setup newer than the
   skill with `SETUP_VERSION_NEWER`, and keeps `SETUP_INVALID` when the setup version
   matches the skill but a required doc is missing (a real problem). `setup verify` under
   `strict` maps `SETUP_OUTDATED` to the new gate `ARCHITECTURE_OUTDATED`; under
   `advisory` it reports the same warning. `setup discover --json`, `maestro status`,
   `maestro doctor` and `SessionStart` append the outdated/newer facts and the
   `/maestro-setup` hint to the architecture summary.
4. **Manifest compatibility.** `validateManifest` no longer requires
   `manifest.docs.length === DOCS.length`; the current required doc catalog comes from
   `DOCS`, and `manifest.docs` keeps the creation-time entries (a legacy 8-entry manifest
   stays valid after the skill adds doc 09 and updates `SETUP-VERSION`). `domainDocs`
   already falls back to `DOCS` when the manifest list is shorter.
5. **Decision files before ADRs and documents.** Before the skill creates any
   `adrs/ADR-NNN-<slug>.md` file or fills the numbered architecture documents (beyond
   the `setup init` placeholder templates), it writes one file per architectural
   decision in `.maestro/setup/decisions/DECISION-NNN-<slug>.md` from the new template
   `skills/maestro-setup/templates/DECISION.md`. Each file explains the decision and
   the rejected alternative in detail, carries three options `### A`, `### B` and
   `### C` each with `Pros:` and `Cons:`, a `**Custom:**` slot, and the fields
   `**Owner choice:**`, `**Owner explanation:**` and `**Status:** proposed|decided`.
   The owner can switch to another option or write their own explanation in the file;
   the skill waits until every decision file is `decided` before producing ADRs and
   the authoritative numbered documents. `setup init` creates the `decisions/`
   directory for new projects.
6. **Skill update flow.** `skills/maestro-setup/SKILL.md` documents the version check and
   the in-place update: when `discover`/`check`/`status` reports `outdated`, propose
   running `/maestro-setup`; the skill adds only the `missing_docs` from the current
   templates filled with real project content, updates `INDEX.md` and writes the current
   `SETUP-VERSION`. It never reinitializes, never uses `--force`, never rewrites existing
   docs/ADRs, never writes the CLI-only control files, and there is no `maestro setup
   upgrade` command.

Rejected alternatives: storing the setup version in `manifest.json` (the skill cannot
write a CLI-only file without a new CLI mutation command, which the owner rejected), and
only documenting a manual update (does not let the agent distinguish a version gap from
corruption).

## Consequences

- New projects get `SETUP-VERSION` `1.1.0` from `setup init`; existing 0.9.8 setups are
  read as `1.0.0` and are updated non-destructively by the skill (adds doc 09, updates
  `INDEX.md` and `SETUP-VERSION`), preserving `manifest.json`, ADRs and
  `brownfield-analysis.md`.
- New refusal code words `SETUP_OUTDATED`, `SETUP_VERSION_NEWER` and
  `ARCHITECTURE_OUTDATED` are added to `references/cli.md` and tested; existing
  `SETUP_INVALID` behavior for a missing doc at the current version is unchanged.
- Affected architecture documents: `07-engineering-standards.md` (testing gates for the
  new behavior stay owned by Testing Strategy), `08-architectural-constraints.md`
  (versioned schema rule), `09-release-management.md` (release management/documentation
  strategy for the setup templates), `skills/maestro-setup/SKILL.md`, its guides and the
  new `templates/DECISION.md`.
- `maestro-monitor.v1` shape is unchanged; monitor behavior remains through its own
  containment adapter.

## Approval

- **Approved by:** owner
- **Approval note:** طيب موافق انطلق
