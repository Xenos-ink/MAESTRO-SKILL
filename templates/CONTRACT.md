# CONTRACT — the 9 fields

<!-- A delegation contract is a JSON file with exactly the nine keys below,
plus the optional metadata keys "implementer" and "domain". Tier, mode,
implementer and domain are dispatch metadata, not contract fields. Check it
with `maestro contract check <file> --tier light|specialized|heavy`; register
it with `maestro task add <NN> <task-id> --contract <file>`. Any violation is
refused with CONTRACT_INVALID naming the field. -->

| # | Key | Type | Rule |
|---|---|---|---|
| 1 | `task_id` | string | equals the task id given to `maestro task add` |
| 2 | `objective` | string | one outcome, stated plainly |
| 3 | `context` | string | references the subagent needs (files, phase, decisions) |
| 4 | `scope` | array | the files the subagent may write; must be `[]` for the light tier |
| 5 | `constraints` | string | non-goals plus Karpathy: simplest code that passes the tests; surgical changes only; match the existing style; no speculative features |
| 6 | `assumptions` | string | stated explicitly; `none — <reason>` is allowed, empty or bare `none` is not |
| 7 | `verification` | array | runnable commands; `maestro review verify` runs them itself |
| 8 | `expected_output` | string | what the subagent returns and the evidence path it writes |
| 9 | `completion_criteria` | array | must contain a runnable command |
| meta | `domain` | string or array | optional; the contract's domain tag(s), e.g. `"database"` or `["database", "backend"]` |

```json
{
  "task_id": "t1",
  "objective": "<one outcome>",
  "context": "<phase, files and decisions to read first>",
  "scope": ["<path/the/subagent/may/write>"],
  "constraints": "Karpathy: simplest code that passes the tests; surgical changes only; match the existing style; no new dependencies.",
  "assumptions": "none — <reason>",
  "verification": ["node --test <tests/path.test.js>"],
  "expected_output": "Full report in .maestro/evidence/<NN>/<task>/report.md; summary of at most 20 lines in .maestro/evidence/<NN>/<task>/summary.md.",
  "completion_criteria": ["node --test <tests/path.test.js> exits 0"],
  "implementer": "<cli key or subagent name>",
  "domain": "<optional domain tag, e.g. database>"
}
```
