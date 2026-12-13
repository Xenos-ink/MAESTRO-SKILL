# Manual test run — <project> — <YYYYMMDD-HHMM>

**Run:** `.maestro/test/<YYYYMMDD-HHMM>/`
**Why this file exists:** each scenario below could not be driven by any tool this run
detected (or needs the real world or a human judgement). Run it yourself, in the order
given, and paste the recorded result into `REPORT.md` (or tell the agent and it will
record your exact words).

**Before you start:** complete every item under "What to prepare". Use the test data
given, or the sandbox or test account you control; never write its credential into this
file or `REPORT.md`, and never use a real customer record.

## S-NNN <short title>

**Path / entry point:** `path/to/file.ext:123`, `<command>`, or `<screen / URL>`
**Why this is manual:** <the tool that is missing, or the real-world/human reason>
**What to prepare:** <the account, mailbox, device, build or environment the steps need>
**Steps:**
1. <one action, with the exact value to type or file to open>
2. <the next action>
3. <the last action, including what to look at>
**Expected result (exact):** <the one observable outcome: exact text, count, file, time window or screen state; what must not happen>
**Record:** paste <the subject line / screenshot path / exit code / exact message> here and into `REPORT.md` under this scenario id.

## S-NNN <short title>

**Path / entry point:** <...>
**Why this is manual:** <...>
**What to prepare:** <...>
**Steps:**
1. <...>
**Expected result (exact):** <...>
**Record:** <...>
