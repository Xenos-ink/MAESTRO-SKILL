# Review findings

One row per finding. Every row has its `F-NNN.md` in this folder, and every `F-NNN.md`
has its row here; the validator refuses a mismatch.

| id | severity | category | file:line | title |
|---|---|---|---|---|
| F-NNN | critical \| high \| medium \| low | Category | path/to/file.ext:123 | short title |

Ids ascend from `F-001` without gaps. The severity is exactly `critical`, `high`,
`medium` or `low`, word for word as in the finding. The category uses the exact spelling
from `SKILL.md` ("The eight categories"). Titles and file:line follow the Redaction rule:
no secret or personal value in a cell.

## Coverage

How wide the review was. One bullet per area read, naming its files or directories and
the categories checked; then the sweeps run; then every area not reviewed and why.

- `<area>` — files: `<paths>`; categories: `<names>`; result: `<n findings / none>`.
- Sweeps: `<patterns searched>`, tree and history (`git log -S`, `git rev-list --all`).
- Not reviewed: `<area>` — `<reason>`.
