# Release Management

TODO: replace this scaffold with the release, documentation and deployment strategy of {{PROJECT}}. Remove this instruction before running `maestro setup check`.

## Release Management

TODO: define how a release of {{PROJECT}} is cut, versioned and recorded.

- Use semantic versioning (`MAJOR.MINOR.PATCH`); a breaking change bumps `MAJOR`.
- Every release is tagged in Git (`vX.Y.Z`) and recorded in `CHANGELOG.md` under a dated heading.
- The changelog entry lists user-visible changes, breaking changes and migration steps.
- A release is cut from a green main branch only.

### Versioning and changelog

TODO: name the file that owns the changelog and the rule for writing an entry.

- `CHANGELOG.md` keeps an "Unreleased" section; each merged change adds a line there.
- Cutting a release moves the "Unreleased" lines under the new version heading.

## Documentation Strategy

TODO: list the documentation that ships with each release and where it lives.

- `README.md` covers setup, run and test commands for the current version.
- User-facing changes update the documentation in the same task that changes the behaviour.
- Internal architecture lives in `.maestro/setup/`; update the owning document when a decision changes.
- Release notes link to the changelog entry and to any migration guide.

## Deployment Strategy

TODO: describe the environments, the rollout path and the rollback for {{PROJECT}}.

| Environment | Purpose | Trigger | Rollback |
|---|---|---|---|
| Development | Local and integration work | Every merge | Re-deploy previous build |
| Staging | Pre-release verification | Release candidate tag | Re-deploy previous build |
| Production | Live users | Approved release tag | Re-deploy the previous release tag |

- Configuration and secrets come from environment variables; never commit them.
- Each deployment step is scripted and repeatable from a clean checkout.
- A failed health check after deploy rolls back to the previous release tag.

Release test gates are owned by the Testing Strategy section in `07-engineering-standards.md`: a release ships only after every gate defined there passes.

```mermaid
flowchart LR
  Dev[Development] --> CI[CI build and tests]
  CI --> Stage[Staging]
  Stage --> Gate{Release test gates pass}
  Gate -->|yes| Prod[Production]
  Gate -->|no| Fix[Fix and retest]
  Fix --> CI
  Prod --> Changelog[Tag release and update CHANGELOG.md]
```
