# Communication and Contracts

TODO: replace this scaffold with how the components of {{PROJECT}} communicate, the integration contracts and the error handling strategy. Remove this instruction before running `maestro setup check`.

## Component Communication

TODO: define how layers communicate internally and how internal components talk to external systems, including the data exchange mechanism and payload shape.

```mermaid
sequenceDiagram
  participant Client
  participant Transport
  participant Domain
  participant Repository
  Client->>Transport: Request
  Transport->>Domain: Command or query
  Domain->>Repository: Load or save
  Repository-->>Domain: Result
  Domain-->>Transport: Result or domain error
  Transport-->>Client: Response
```

## Integration Contracts

TODO: define the public API and every external call, where its contract is written, how it is versioned and which test covers it.

| Contract | Direction | Where documented | Versioning | Contract test |
|---|---|---|---|---|
| Public API | Inbound | OpenAPI document | Versioned path or header | Route end-to-end test |
| External call | Outbound | Client interface | Pinned upstream version | Contract test |

A contract change requires a new ADR; update this document after the ADR is accepted.

## Error Handling Strategy

TODO: define the error types, what is thrown versus returned, how errors are mapped at the boundary, and what is never exposed to clients.

- Domain errors carry a stable code and are mapped once in the transport layer.
- Unexpected errors are logged with correlation identifiers.
- Internal details, stack traces and secret values are never returned to clients or written into setup documents.
