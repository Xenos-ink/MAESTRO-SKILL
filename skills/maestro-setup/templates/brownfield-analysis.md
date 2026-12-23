# Brownfield Analysis

TODO: replace every section below with the analysis of {{PROJECT}}. Keep the three headings separate and never blend them. Cite `file:line` evidence for every claim and every deviation, and replace any secret or personal value with `<REDACTED>`.

## As-Is Architecture

TODO: describe the architecture as it exists in the code today — components, layers, dependency direction, communication, patterns and standards actually followed — with `file:line` evidence for each claim. Do not describe the architecture you would have chosen.

```mermaid
flowchart TD
  Client[Client] --> Routes[Routes / Handlers]
  Routes --> DB[(Database)]
```

Replace the example diagram with the observed component dependency direction and request flow of {{PROJECT}}.

## Discovered Deviations

TODO: list the problems, inconsistencies and architectural drift found, each with `file:line` evidence and its impact. Never assume current practices are right because they exist in the project — a practice is kept only when it is defensible.

- Deviation description — evidence: `path/to/file.ext:123` — impact: what breaks or what a change makes unsafe.

## To-Be Architecture

TODO: describe the target architecture the project should follow, what changes from As-Is, the reason for each change and the proposed order. Reference the discovered deviations each change resolves. A change that alters an accepted decision needs a new ADR, not an edit to the old one. Make no code change or restructuring during analysis — a needed change is a To-Be item or an ADR.
