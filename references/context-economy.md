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

- Brief a subagent with a path to read, not with pasted content.
- Ask subagents for findings with file and line references, so you can open one place
  instead of a whole file.
- After a phase closes, drop its details: the phase report path is enough.
- Before reading anything, name the decision it serves. If none, do not read it.
