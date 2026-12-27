# Release Management

## Release Management

MAESTRO-SKILL ships as a source tree with no build step (`package.json:29`,
`bin/maestro.js:18`), so a release is a version, a changelog entry, a Git tag and a green
test run. The version moves in one lockstep across `VERSION`, `package.json` and
`CHANGELOG.md`; every release is prepared on a `release/X.Y.Z` branch and merged into
`master`.

### Semantic versioning and the lockstep

- **Semantic Versioning (`MAJOR.MINOR.PATCH`)** (`CHANGELOG.md:6`). A breaking change to
  the CLI surface, a versioned JSON shape (`maestro-dispatch.v1`, `maestro-monitor.v1`,
  `maestro-shelf.v1`) or a refusal code word bumps `MAJOR`; a new command, flag, document
  or gate bumps `MINOR`; a fix bumps `PATCH`.
- **One version, three places.** `VERSION` holds one line (`0.9.8`), `package.json`
  `version` (`package.json:3`) carries the same value, and `CHANGELOG.md` opens with the
  heading of the same release (`CHANGELOG.md:8`). The release assertion
  `tests/acceptance/p06-refs-license.test.js:62` pins `VERSION` and `package.json` to
  the same value and fails the suite when they differ.
- **A shipped version is never rewritten.** A correction to a released version is the
  next `PATCH` release with its own changelog heading and tag; the old heading and tag
  stay as they were.

### CHANGELOG and Git tags

- **Keep a Changelog** (`CHANGELOG.md:5`): work in progress is noted under an Unreleased
  heading, and every release gets one `## [X.Y.Z] - YYYY-MM-DD` heading.
- Each entry groups the user-visible changes under `Added`, `Changed` and `Fixed`, names
  the commands, documents or JSON fields that changed, and states the migration step
  when a behaviour moved.
- **Every release is tagged `vX.Y.Z`** in Git on the release commit (the repository
  carries `v0.1.0` through `v0.9.1`), so a shipped build is always recoverable from its
  tag.
- `VERSION`, `package.json` and `CHANGELOG.md` change in the same commit as the release
  assertion the tests pin (`tests/acceptance/p06-refs-license.test.js:62`).

### The release branch and the merge to main

- **Branch from the previous release.** The work for a release is prepared on a
  `release/X.Y.Z` branch cut from the previous release branch (the task used
  `release/0.9.8` and `release/0.10.0`); feature and fix branches merge into that
  branch.
- **Green before merge.** The release branch is merged into `master` (the main branch)
  only after `npm test` passes on it, and every merge conflict is resolved in code
  rather than by dropping one side.
- **The owner decides the release.** The version bump, the changelog heading and the
  `vX.Y.Z` tag are made only when the owner asks for the release; an agent does not push
  or tag on its own.
- **One release, one merge.** A release branch is not reused: the next release starts
  from the merged `master`.

### Release test gates

- **`npm test` is the release gate** (`package.json:34`): it runs
  `node scripts/verify-delegates.js && node scripts/run-tests.js` in that order.
- **Vendored tree first.** `scripts/verify-delegates.js:53` checks every file of
  `delegates/` against `delegates/UPSTREAM.json` before any test runs.
- **Whole suite next.** `scripts/run-tests.js:63` runs every test with `node --test`,
  and `scripts/run-tests.js:80` fails the run when a test changed the real global
  `maestro` link.
- **The release ships on the Testing Strategy.** A release ships only after every gate
  defined by the Testing Strategy in `07-engineering-standards.md` passes: the full
  suite is green, the acceptance test that pins the release version is updated, and the
  changelog entry names the release.

## Documentation Strategy

- **The documents that ship with every release** are the ones a user or an agent reads
  from the installed folder: `README.md` (install, update, commands, layout),
  `README.ar.md` (the Arabic mirror), `SKILL.md` (the doctrine the agent reads),
  `references/*.md` (one topic per file, `cli.md`, `hooks.md`, `lifecycle.md`,
  `state-machine.md`, `delegation-tiers.md`, `contract.md` and the rest), `skills/` (the
  three companion skills `maestro-review`, `maestro-test` and `maestro-setup`, each
  with its own `SKILL.md`, `references/` and `templates/`), the root mission templates
  in `templates/`, `CHANGELOG.md`, `VERSION` and `LICENSE`.
- **A behaviour change updates its documentation in the same task.** The
  `references/*.md` that describes a command, refusal code word or hook is edited
  together with the code and the test that pins it (constraint 13 in
  `08-architectural-constraints.md`).
- **The changelog is the release note.** `CHANGELOG.md` names each user-visible change
  and its migration step, and the release heading is the entry users read.
- **The internal architecture lives in `.maestro/setup/`.** A change to a layer, a
  pattern, a constraint or a versioned schema updates the owning numbered document
  (`01`–`09`) and the ADR that records the decision, through the `maestro setup` CLI
  and the `maestro-setup` skill.
- **The companion skills are documented with their templates.** A change to a companion
  skill's `SKILL.md`, `references/` or `templates/` travels in the same release and is
  named in the changelog.

## Deployment Strategy

- **Distribution is the Git tree.** `bin/maestro.js` is the npm `bin` entry
  (`package.json:27`), so the installed skill folder is the program; there is no build,
  no bundle and no runtime dependency (`package.json:29`).
- **Install and update.** A user installs with `npx skills add ... -g` or a manual
  clone, then runs `maestro link` from the skill folder (`npm link` inside the folder).
  `maestro update`, owner terminal only, pulls the folder, relinks it, verifies it with
  `maestro --help` and `scripts/verify-delegates.js`, refreshes the project hooks and
  reports the version change.
- **Environments.** There are no servers: the production environment is each user's
  installed skill folder, and the gate before it is the released `vX.Y.Z` tag on
  `master`.

| Environment | Purpose | Trigger | Rollback |
|---|---|---|---|
| Working tree | Development and the full test suite | Every change | `git checkout` the previous commit |
| Release branch `release/X.Y.Z` | Release candidate verification | Branch cut from the previous release | Merge nothing; the branch is abandoned |
| Installed skill folder | Users | Owner runs `maestro update` after the release tag | `git checkout` the previous `vX.Y.Z` tag in the skill folder, then `maestro link` |

- **Rollback is the previous tag.** A bad release is rolled back by checking out the
  previous `vX.Y.Z` tag in the skill folder (or reinstalling that tag), then relinking
  with `maestro link`; `CHANGELOG.md` records the follow-up fix in the next `PATCH`
  release.

```mermaid
flowchart LR
  Feature[Feature or fix branch] --> Release[release/X.Y.Z branch]
  Release --> Gate{npm test gates pass}
  Gate -->|yes| Master[Merge into master]
  Gate -->|no| Fix[Fix and retest]
  Fix --> Release
  Master --> Version[VERSION, package.json and CHANGELOG.md lockstep]
  Version --> Tag[Tag vX.Y.Z]
  Tag --> Update[Owner runs maestro update and maestro link]
  Update --> Healthy{Healthy?}
  Healthy -->|yes| Shipped[Release shipped]
  Healthy -->|no| Prev[Check out the previous vX.Y.Z tag]
```

Release test gates are owned by the Testing Strategy section of
`07-engineering-standards.md`: a release ships only after those gates pass. The gates
above mirror that section's runner (`scripts/run-tests.js:63`), the vendored-tree
verification (`scripts/verify-delegates.js:53`) and its coverage rule.
