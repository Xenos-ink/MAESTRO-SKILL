# Context economy

Keep the main session nearly empty. Your context is for decisions, not for raw material.

## The one question

At every moment ask: **"What information do I need to make the next decision?"** Load that
and nothing else.

## Rules

1. Every heavy job goes to a light subagent: web research, summarizing code or
   documentation, reading a long file, searching a codebase. You work only on what matters.
2. Never put a subagent's full output into your context. Executors write full reports to
   `.maestro/evidence/<NN>/<task>/report.md` and reply with at most 20 lines.
3. Never load a big file without need. Read the summary, then the one section you need.
4. Never keep the history of all operations in your messages. The history is in
   `history.jsonl`, the decisions in `decisions.jsonl`, the evidence in files.
5. Work from a small summary plus file and evidence references (paths, ids, hashes).
6. With many tasks keep a status pointer instead of every task's details:
   `maestro status` for the mission, `maestro evidence show <task-id>` for one task.

## What the CLI bounds for you

| Output | Bound |
|---|---|
| `maestro status`, bare `maestro` | at most 20 lines |
| `maestro delegate` (native launch or CLI success) | at most 20 lines; the full relay stdout stays in `run/stdout.txt` |
| CLI failure report | status, exit code, last 10 stderr lines, run path |
| `maestro evidence show <task-id>` | at most 20 lines; `--full` at most 200 |
| `maestro restore` | at most 20 lines (one per archive item) |
| SessionStart restore injection | under 2000 characters plus file references |
| `maestro audit` | the last 20 attribution lines |

## In practice

- A path or status request usually takes one `maestro status` call. Pending tasks list
  their evidence paths. Use the active run record as a pointer if the process handle
  was lost. It does not prove a worker is still alive.
- Use a fresh worker with the brief path. Select the economical model permitted by
  the host if there is a choice. For Codex launchers with `fork_turns`, specify
  `"none"`. Keep the independent reviewer separate from the implementer's history.
- Answer reports from summaries and evidence. Do not ask all previous workers to
  reread the same files. Keep the full report on disk and return only the findings.
- `maestro delegate` already waits for the relay. A running shell handle is not a
  failed delegation. Wait for completion on that handle without sampling logs.
  If the host exposes `exec_command` and `write_stdin` through the same tool,
  keep the loop below inside one tool invocation. Use the host's maximum wait
  and preserve the final exit code. Stop on real errors or cancellation.

  ```js
  let result = await tools.exec_command({ cmd: approvedCommand });
  while (result.session_id != null) {
    result = await tools.write_stdin({ session_id: result.session_id, chars: '', yield_time_ms: 300000 });
  }
  text({ exit: result.exit_code, output: result.output });
  ```

- Let the host decide when to compact. PreCompact saves the nine items and
  SessionStart restores their short summary. Do not reread the whole conversation.
- Ask subagents for findings with file and line references, so you can open one place
  instead of a whole file.
- After a phase closes, drop its details: the phase report path is enough.
- Before reading anything, name the decision it serves. If none, do not read it.

## Engineering lessons

Use `maestro_memory_search` when the MCP tool is enabled. Otherwise use one
`maestro learning search "<task summary>" --stage <stage>` call, with
`--files '<json-array>'` when file hints are available. Choose goal, planning, phase or verification for
the corresponding preparation step. The CLI lifecycle commands also show
matching guidance without hooks. Delegation briefs already include fresh
lessons, so use their guidance without repeating the search. Retrieval and
brief inclusion are recorded separately. Application requires an explicit
outcome.
