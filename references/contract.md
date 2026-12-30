# The delegation contract

Every delegation has a contract. It is a JSON file with exactly nine keys plus the optional
metadata keys `implementer`, `domain` and `verification_shell`. Template:
`templates/CONTRACT.md`. Validator: `lib/core/contract.js`. Any violation is refused with
`CONTRACT_INVALID` naming the field.

## The nine fields

| # | Key | Type | Rule |
|---|---|---|---|
| 1 | `task_id` | string | equals the id given to `maestro task add` |
| 2 | `objective` | string | one outcome, stated plainly |
| 3 | `context` | string | paths (file:line where it matters) of what to read first, the PHASE file, and the decision ids (D-NNN) that constrain the task; never paste content, never the whole repository |
| 4 | `scope` | array of strings | the only files the executor may write; `[]` for the light tier |
| 5 | `constraints` | string | non-goals, files and areas that must not be touched, and the Karpathy rules (simplest code that passes the tests; surgical changes only; no speculative features; match the existing style) |
| 6 | `assumptions` | string | stated explicitly; `none — <reason>` is allowed, an empty value or a bare `none` is not |
| 7 | `verification` | array of strings | runnable commands; at least one must be runnable (or non-empty when `verification_shell` is `"pwsh"`); `maestro review verify` runs all of them itself |
| 8 | `expected_output` | string | the required artifacts and their format: full report in `report.md`, at most 20-line `summary.md`, both in `.maestro/evidence/<NN>/<task>/` |
| 9 | `completion_criteria` | array of strings | must contain a runnable command (for example `npm test exits 0`) |
| meta | `implementer` | string | the executor's id (CLI key or subagent name); required in practice, because `maestro review independent` refuses a reviewer equal to it |
| meta | `domain` | string or array of strings | optional; the contract's domain tag(s), e.g. `"database"` or `["database", "backend"]`; under strict setup policy a blocking constraint bound to one of these domains refuses the delegation |
| meta | `verification_shell` | `"default"` or `"pwsh"` | optional; selects the shell used to execute field 7 `verification` commands. `"default"` (the default when omitted) uses the system shell (`cmd.exe` on Windows, requiring double quotes). `"pwsh"` runs each command with `pwsh -NoProfile -NonInteractive -Command` (falling back to `powershell.exe` on Windows if `pwsh` is not found) and skips the Windows `cmd.exe` single-quote portability refusal |

Tier, mode, implementer, domain and verification_shell are dispatch metadata, not contract
fields: the tier and mode are passed to `maestro delegate`; any other extra key is refused.

"Runnable" is a heuristic: the item contains a backticked command, or its first word is a
known runner (`node`, `npm`, `npx`, `git`, `python`, `pytest`, `go`, `cargo`, `make`,
`dotnet`, `maestro`, ...) or a path.

## Mapping to the owner's field names

The owner named nine contract fields. They map onto the keys like this:

| Owner's field | Contract key |
|---|---|
| Task ID | `task_id` |
| Objective | `objective` |
| Relevant Context | `context` |
| Allowed Scope | `scope` |
| Forbidden Scope | `constraints` (what must not be touched, non-goals) |
| Required Artifacts | `expected_output` (the files the executor must leave) |
| Verification Commands | `verification` |
| Expected Output Format | `expected_output` (report and summary format) |
| Completion Criteria | `completion_criteria` |

`assumptions` is the Karpathy field (think before coding) that MAESTRO adds; Forbidden Scope
and the Karpathy constraints share `constraints`, and Required Artifacts and Expected Output
Format share `expected_output`.

## Example

```json
{
  "task_id": "t1",
  "objective": "Add retry with backoff to the HTTP client.",
  "context": "Phase 01. Read src/http/client.js and tests/http/retry.test.js; decision D-003.",
  "scope": ["src/http/client.js"],
  "constraints": "Do not touch src/http/auth.js or the public API. Karpathy: simplest code that passes the tests; surgical changes only; no new dependencies.",
  "assumptions": "The server returns 503 for transient failures (D-003).",
  "verification": ["node --test tests/http/retry.test.js", "npm test"],
  "expected_output": "Full report in .maestro/evidence/01/t1/report.md; summary of at most 20 lines in .maestro/evidence/01/t1/summary.md.",
  "completion_criteria": ["node --test tests/http/retry.test.js exits 0", "npm test exits 0"],
  "implementer": "codex",
  "domain": "backend",
  "verification_shell": "default"
}
```

## Commands

1. `maestro contract check <file> --tier light|specialized|heavy`: validate only, no state.
2. `maestro task add <NN> <task-id> --contract <file>`: register; the contract is stored
   with its sha256 as `.maestro/evidence/<NN>/<task-id>/contract.json`.
3. `maestro delegate --contract <file> --tier <tier>`: the file must be byte-identical to
   the registered one (`CONTRACT_INVALID` otherwise). Never edit the registered copy:
   review refuses a changed one with `TAMPER_DETECTED`.

Get the contract right before `maestro task add`: `maestro phase close` needs every task
of the phase accepted, and the CLI has no command to drop a task. If a registered contract
turns out to be wrong, the owner runs `maestro task recontract <task-id> --contract <file>
--by owner --note "<owner words>"` (task open, delegated with no live run, returned,
reviewed or rework; same `task_id` and `implementer`; the scope may only shrink, except
that it may add paths already flagged `out_of_scope` for that task; valid and
shell-portable). The old contract is kept as `contract.rev-<n>.json` in the task's evidence
dir and every review record is cleared, so diff, verify and the independent review run
again before `task accept`.

Keep each contract small: one objective, a few files. The brief the CLI renders from it
adds why the task exists (the phase objective, its goal criteria and the GOAL.md path), the
fixed report format (Changes / Verification / Assumptions made / Deviations and open issues),
the Karpathy working rules and the reply rule (a summary of at most 20 lines in `summary.md`).
