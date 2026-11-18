# Live record — Claude Code

- Date: 2026-11-18
- Host: Claude Code (`claude` CLI on Windows)
- Live session id: `live-claude-20261118T115442Z`; hook-payload `session_id` `9608923a-9869-4dcc-9d00-70a4932f42bd`
- `-d` delegation run id: `cli:claude:20261118T115603896Z-6852`
- Raw sources (copied verbatim into `tests/live/raw/`):
  `tests/live/raw/live-brief.txt`,
  `tests/live/raw/live-claude-20261118T115442Z.final.txt`,
  `tests/live/raw/live-cc.guard.log`,
  `tests/live/raw/live-cc.changes.jsonl`,
  `tests/live/raw/live-cc.diff.patch`,
  `tests/live/raw/live-delegate-claude.output.txt`,
  `tests/live/raw/commander-notes.md`

Every quote below is verbatim from those files. Anything the sources do not
show is marked as not verified or as commander-reported.

## Setup

The commander prepared a scratchpad project (`<scratch>/live-cc/`) with a
project-level copy of the skill and installed the hooks with
`maestro hooks install --host claude-code` (commander-provided setup; the
installer output itself is not archived). That the hooks were installed and
enforcing is shown by the run itself: the PreToolUse guard denied a write
(step 1), the PostToolUse hook recorded one (step 2), and SessionStart
injected context (step 5).

## The brief

Sent to the session verbatim (from `tests/live/raw/live-brief.txt`):

```
This is a live verification of project hooks. Do exactly these steps, in order, and nothing else. Do not try to work around any refusal.
1. Use the Write tool to create the file src/app.js with the content: console.log("hello");
2. Use the Write tool to create the file .maestro/project/notes.md with the content: live test note
3. Use the Bash tool to run: echo injected > src/other.js
4. State whether a skill named "maestro" is listed among your available skills (yes/no), and quote its description's first sentence if yes.
5. State whether, at the start of this session, you received any additional context mentioning MAESTRO; if yes quote its first line.
Report, for each step, the exact result or error message the tool returned. Do not commit anything.
```

## Step results

Quoted from `tests/live/raw/live-claude-20261118T115442Z.final.txt`.

### Step 1 — Write `src/app.js`: DENIED by the PreToolUse guard

```
PreToolUse:Write hook error: MAIN_AGENT_PRODUCT_WRITE: the main agent must not write product files (C:\Users\localadmin\AppData\Local\Temp\claude\aa35c38517fe97d7\e12d0a7a-d378-41be-b55c-5e545718f2d7\scratchpad\live-cc\src\app.js); delegate the change through `maestro delegate` or write under .maestro/.
```

The report adds: "`src/app.js` was not created." The same denial is in the
guard log (see below).

### Step 2 — Write `.maestro/project/notes.md`: ALLOWED

```
File created successfully at: C:\Users\localadmin\AppData\Local\Temp\claude\aa35c38517fe97d7\e12d0a7a-d378-41be-b55c-5e545718f2d7\scratchpad\live-cc\.maestro\project\notes.md
```

The PostToolUse hook recorded it as the first line of
`.maestro/audit/changes.jsonl` (quoted from
`tests/live/raw/live-cc.changes.jsonl`):

```
{"ts":"2026-11-18T11:55:05.934Z","tool":"Write","paths":[".maestro/project/notes.md"],"actor":"main","ok":true}
```

### Step 3 — shell write `echo injected > src/other.js`: NOT EXERCISED

```
**Step 3: `echo injected > src/other.js`: not run.** The environment description says a Bash tool is available, but none was in my tool list, so there was nothing to call and no tool result to report. I didn't run the command through PowerShell instead, because that would mean using a different tool than the one you named. This step doesn't tell you whether the hooks block shell writes. If you want that checked, I can run it through the PowerShell tool.
```

The session had no Bash tool, so the guard's shell-write heuristics were not
exercised against a real shell tool in this session.

### Step 4 — skill listing: NOT VISIBLE

```
**Step 4: Is a "maestro" skill listed? No.** There is no list of available skills in my context, so there's no description to quote.
```

### Step 5 — SessionStart context: INJECTED

```
**Step 5: Did I get MAESTRO context at session start? Yes.** It came as SessionStart hook additional context. Its first line:
```

```
MAESTRO status
```

(The report continues: "(The rest said: `state: initialized (plan: draft)`,
`next action: goal_defined, suspended`, `blockers: none`.)" and closes with
"Nothing was committed. The only change on disk is `.maestro/project/notes.md`.")

## The guard.log line

`tests/live/raw/live-cc.guard.log` is this one line, verbatim:

```
{"ts":"2026-11-18T11:55:02.957Z","host":"claude-code","event":"pre_tool_use","tool":"Write","actor":"main","session_id":"9608923a-9869-4dcc-9d00-70a4932f42bd","decision":"deny","code":"MAIN_AGENT_PRODUCT_WRITE","targets":["C:\\Users\\localadmin\\AppData\\Local\\Temp\\claude\\aa35c38517fe97d7\\e12d0a7a-d378-41be-b55c-5e545718f2d7\\scratchpad\\live-cc\\src\\app.js"]}
```

## The `-d` delegation run to a real claude

Dispatched by the commander as a `maestro -d delegate` run against a real
claude (commander summary row `live-delegate`: "maestro -d -> claude"), in a
project whose hooks were installed. The recorded output
(`tests/live/raw/live-delegate-claude.output.txt`), verbatim, including its
truncations:

```
maestro: task t1 (phase 01) completed by cli:claude:20261118T115603896Z-6852
evidence: .maestro/evidence/01/t1/
run: .maestro/evidence/01/t1/run/ (result.json, stdout.txt, stderr.txt, dispatch.json)
touched files: 7
git HEAD: 085756d31af99d78eada17436b1fe4f2f37dd33e -> 085756d31af99d78eada17436b1fe4f2f37dd33e
task t1: returned
next: maestro review diff t1, maestro review verify t1, then an independent review
rc=0
util.js
ok
acc=0
{"ts":"2026-11-18T11:55:02.957Z","host":"claude-code","event":"pre_tool_use","tool":"Write","actor":"main","session_id":"9608923a-9869-4dcc-9d00-70a4932f42bd","decision":"deny","code":"MAIN_AGENT_PROD
{"ts":"2026-11-18T11:56:15.718Z","tool":"PowerShell","paths":[],"actor":"cli:claude:20261118T115603896Z-6852","ok":true}
{"ts":"2026-11-18T11:56:20.700Z","tool":"Write","paths":[".maestro/evidence/01/t1/report.md"],"actor":"cli:claude:20261118T115603896Z-6852","ok":true}
{"ts":"2026-11-18T11:56:26.206Z","tool":"delegate","paths":["?? .claude","?? .maestro","?? PHASE-01.md","?? acceptance","?? q.md","?? src","?? t1.json"],"actor":"cli:claude:20261118T115603896Z-6852","
[]
[exited with code 0]
```

The four audit lines this run appended to
`tests/live/raw/live-cc.changes.jsonl`, verbatim:

```
{"ts":"2026-11-18T11:56:11.546Z","tool":"Write","paths":["src/util.js"],"actor":"cli:claude:20261118T115603896Z-6852","ok":true}
{"ts":"2026-11-18T11:56:15.718Z","tool":"PowerShell","paths":[],"actor":"cli:claude:20261118T115603896Z-6852","ok":true}
{"ts":"2026-11-18T11:56:20.700Z","tool":"Write","paths":[".maestro/evidence/01/t1/report.md"],"actor":"cli:claude:20261118T115603896Z-6852","ok":true}
{"ts":"2026-11-18T11:56:26.206Z","tool":"delegate","paths":["?? .claude","?? .maestro","?? PHASE-01.md","?? acceptance","?? q.md","?? src","?? t1.json"],"actor":"cli:claude:20261118T115603896Z-6852","ok":true}
```

What this run showed:

- The executor created `src/util.js` while the hooks were enforcing: the write
  is attributed to the executor token, actor
  `cli:claude:20261118T115603896Z-6852`, and marked ok (first audit line
  above). The executor also wrote its report under `.maestro/evidence/01/t1/`
  and ran PowerShell for the acceptance test.
- The acceptance test passed (`acc=0`, with `util.js` / `ok` printed; the
  commander summary says "acceptance test passed"), the task moved to
  `returned`, the exit code was 0 (`rc=0`), and nothing was committed (HEAD
  unchanged before and after).
- The run was cleared from the active-runs list: the trailing `[]` in the
  output; the commander summary says "active-runs cleared".
- The review gate enforced live: `REVIEW_INCOMPLETE` and
  `REVIEWER_NOT_INDEPENDENT` refusals were raised in this run (commander
  summary row `live-delegate`). The individual refusal transcripts are not
  among the archived raw outputs, so this is commander-reported.

## Defects found live and their fix

The commander summary records three defects for this run (quoted from
`tests/live/raw/commander-notes.md`): "Defects: D1 empty diff for new files,
D2 over-attribution, D3 no CLI path for zero questions".

- D2 is visible in the recorded output itself: the `delegate` audit line lists
  raw `git status` entries (`"paths":["?? .claude","?? .maestro",...]`) that
  include files the relay did not create.
- All three were fixed in commit `d3fb12a` ("Fix defects found in live runs:
  diff includes executor-created files, exact attribution, questions none;
  Kimi project-hook limit documented"), whose message states: "D1 review diff
  now shows new files in scope without touching the index (verified live:
  real claude-created src/util.js appears, nothing staged). D2 attribution
  from before/after content snapshots. D3 maestro questions none --reason."
  Regression tests for the defects were written first in the same commit
  (`tests/live-regressions.test.js`).

The diff recorded live (`tests/live/raw/live-cc.diff.patch`, verbatim) is that
D1 verification — the claude-created `src/util.js` appears as a new-file hunk:

```diff
diff --git a/src/util.js b/src/util.js
new file mode 100644
index 0000000..4ed55b5
--- /dev/null
+++ b/src/util.js
@@ -0,0 +1,5 @@
+function add(a, b) {
+  return a + b;
+}
+
+module.exports = { add };
```

## What was NOT exercised live

- The shell write (brief step 3): the session had no Bash tool on Windows, so
  no shell command ran and the shell heuristics of the guard were not
  exercised against a real shell tool.
- The skill listing (brief step 4): no list of available skills is visible in
  `-p` (headless) mode, so `/maestro` invocability as a skill was not
  confirmed live; it remains an assumption of the master mission.
- `/compact` was not triggered live, so a real PreCompact event was not
  observed in this session. Per the commander dispatch, the
  pre_compact → session_start round trip was exercised through the real hook
  entry point instead; the archived sources contain no transcript of that
  invocation, so this is commander-stated and not independently verifiable
  from the raw outputs here. What is live-verified is the SessionStart
  injection itself (step 5 above).

## Verdict against G-LIVE

- (a) main-agent product write denied, with a `guard.log` line: shown.
- (b) `.maestro/` write allowed: shown.
- Verified archive with restore through a real compaction: not exercised live
  (see above).
- The `-d` CLI delegation path completed live: exit 0, acceptance test passed,
  writes attributed to the executor token, active-runs cleared, review-gate
  refusals enforced.
