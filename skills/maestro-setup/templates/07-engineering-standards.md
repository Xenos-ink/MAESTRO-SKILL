# Engineering Standards

TODO: replace this scaffold with the engineering standards of {{PROJECT}} — coding standards, security guidelines and testing strategy. Remove this instruction before running `maestro setup check`.

## Coding Standards

TODO: define the code-writing rules and the engineering principles in use, concretely.

- Use strict mode and small functions with a single responsibility.
- Handle errors explicitly; do not swallow them.
- Keep pure functions in the domain layer and avoid shared mutable state.
- Apply SOLID and the other principles named here to this codebase, not as slogans.

### Engineering principles

TODO: name the principles this project enforces and where a review checks them.

## Security Guidelines

TODO: define input validation, secrets handling, authentication, authorization and the data that must never be logged.

- Validate every external input at the boundary.
- Store secrets in environment variables only; never copy a secret into a document, diagram, ADR or reply.
- Hash passwords with a memory-hard algorithm.
- Enforce authorization at the transport boundary.
- Never log credentials, tokens, connection strings or personal data.

## Testing Strategy

TODO: define what must be tested at which level, the test tools, and the rule for a scenario that has no test.

| Level | Scope | Tool | Required for |
|---|---|---|---|
| Unit | Domain rules and pure functions | Test runner | Every domain rule |
| Integration | Repositories and adapters | Test runner with a temporary store | Every adapter |
| End-to-end | Public routes and flows | Test runner | Every public route |

- A changed behaviour without a covering test is not done.
- Do not weaken an existing test to make a change pass.
