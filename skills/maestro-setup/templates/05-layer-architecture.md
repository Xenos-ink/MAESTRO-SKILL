# Layer Architecture

TODO: replace this scaffold with the layers of {{PROJECT}}, each layer's responsibility, the dependency direction and the forbidden imports or calls. Remove this instruction before running `maestro setup check`.

## Layer Responsibilities

TODO: define every layer and what it owns. Keep one responsibility per layer.

| Layer | Responsibility | Owns | Must not do |
|---|---|---|---|
| Transport | Accepts input, validates it and maps status codes | Request and response mapping | Business rules or SQL |
| Domain | Owns business rules and transactions | Domain decisions | Import transport or concrete adapters |
| Repositories | Translate domain objects to storage | Persistence queries | Import transport |
| Persistence | Stores rows and enforces storage constraints | Storage schema | Business rules |

## Dependency Rules

TODO: state which layer may call which, and which layer is forbidden direct access to another. Name the forbidden imports explicitly so a review can check them.

```mermaid
flowchart TD
  Transport[Transport Layer] --> Domain[Domain Layer]
  Domain --> RepoIface[Repository Interfaces]
  RepoIface --> RepoImpl[Repository Adapters]
  RepoImpl --> DB[(Persistence)]
```

- Dependencies point inward toward the domain layer.
- A layer may depend only on the interfaces of the layer below it.
- Forbidden: domain importing transport; transport or domain executing direct SQL; repositories importing transport.

TODO: replace the example rules above with the real ones for {{PROJECT}}.
