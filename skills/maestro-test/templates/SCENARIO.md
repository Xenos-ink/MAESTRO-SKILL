## S-NNN <short title>

**ID:** S-NNN
**Category:** Automated
**Path / entry point:** `path/to/file.ext:123` — the function, command, route or screen
**Preconditions:** the state, data and services that must exist before step 1 (synthetic values only)
**Test data:** the exact synthetic inputs for this run; never a real secret or personal value
**Steps:**
1. <one action, with the exact input value>
2. <the next action>
3. <the last action, and what to inspect>
**Expected result (exact):** <the one observable outcome: exact text, status, count, file content or screen state; say what must not happen>
**Evidence:** <path under `.maestro/test/<stamp>/evidence/<CATEGORY>-S-NNN>/` or the exact command to run>
**Status:** pending
