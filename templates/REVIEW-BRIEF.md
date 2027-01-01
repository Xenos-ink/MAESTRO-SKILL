# Review brief — task <task-id> (round <n>)

<!-- Fill this in and write it to .maestro/session/briefs/review-<task-id>.md.
Delegate it read-only to a reviewer that is not the contract's implementer, then
record its report with `maestro review independent <task-id> --reviewer <id>
--report <file>`. Copy every path below; never paste file contents into the brief. -->

## Inputs
- Contract: `.maestro/evidence/<NN>/<task>/contract.json`
- Diff: `.maestro/evidence/<NN>/<task>/diff.patch`
- Verification log: `.maestro/evidence/<NN>/<task>/verify.log`
- PHASE file: `.maestro/project/phases/PHASE-<NN>.md` (objective and goal criteria)
- Executor's report: `.maestro/evidence/<NN>/<task>/report.md`

## Checks
1. Every touched path is inside contract field 4 `scope`; nothing from field 5
   `constraints` is touched.
2. The change meets the objective and the contract's completion criteria.
3. Every claim in the report matches `verify.log`; a claim with no log line is unverified.
4. No speculative code, unrelated refactoring or new dependency.

## Learning
Check relevant brief guidance or use `maestro_memory_search` /
`maestro learning search` when needed. Stored learning prose is English only.
Contribute distinct review findings as structured evidence with digests.
Independent review confirms only a verified fix. Global approval belongs to the owner.

## Report format (task review)
The first line is the verdict:

    Verdict: pass | fail

Then the findings table. `critical` findings are defects that must block acceptance;
`major` and `minor` do not. `blocking` says whether the finding must be fixed before
`maestro task accept`.

| ID | Severity (critical/major/minor) | Blocking (yes/no) | File:line | Evidence | Required fix |
|---|---|---|---|---|---|
| F1 | major | yes | path/to/file.js:42 | diff.patch hunk, verify.log line | ... |

## Not checked
List what you did not verify, and why.

## Final audit (mission final audit only)
Audit the whole mission against `GOAL.md`; each success criterion of `## Success
criteria` is one row. `--open-critical` is the number of open `critical` rows.

| SC-NN | Met / not met / manual | Evidence path |
|---|---|---|
| SC-NN | ... | .maestro/evidence/<NN>/<task>/report.md |

Record the report with `maestro audit final --report <file> --reviewer <id>
--open-critical <n>`.
