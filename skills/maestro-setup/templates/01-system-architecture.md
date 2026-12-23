# System Architecture

TODO: replace this scaffold with the System Architecture of {{PROJECT}} — the chosen architectural style and why it fits the requirements, the main components and each one's responsibility, and the boundaries between systems and modules. Remove this instruction before running `maestro setup check`.

## System Architecture

### Architectural style

TODO: name the architecture that fits the requirements (for example a layered modular monolith, a service-oriented system, or an event-driven system) and state why.

### Components and responsibilities

TODO: list every main component, what it owns, and what it does not own.

| Component | Responsibility | Owns | Does not own |
|---|---|---|---|
| Component | What it is responsible for | Data or decisions it owns | What stays outside it |

### Boundaries

TODO: state what crosses each boundary (calls, events, shared data) and what must never cross it.

## Architectural Diagrams

TODO: replace the example diagram below with the real component dependency direction of {{PROJECT}}; add a request-flow or data-flow diagram where it helps. Use Mermaid so the diagram is reviewable in Git.

```mermaid
flowchart TD
  Client[Client] --> API[API / Transport]
  API --> Domain[Domain Services]
  Domain --> Repo[Repository Interfaces]
  Repo --> DB[(Persistence)]
```
