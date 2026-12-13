# Discovery checklist

A testable point is any place where an input, a state or a sequence has an observable
effect. Read the code until you can name them; do not stop at the entry points. For
every row below, derive the scenarios the surface really has and give each one an
`S-NNN` id.

## Surfaces to read

| Surface | Where to look | Scenarios it hides |
|---|---|---|
| Public API | exported functions, classes, modules, types | happy path, invalid input, empty and maximum input, ordering, idempotency, thrown vs returned errors |
| CLI | the command table, argument parser, help text, exit codes | every command and flag, bad flag, missing argument, `--help`, `--version`, stdin, exit code, stdout vs stderr, a command run twice |
| HTTP / routes | router, controllers, middleware, serializers | each method and route, auth and permission, 404 and 405, malformed body, oversized body, content type, pagination, error shape |
| UI | screens, components, forms, modals, navigation | every field and button, empty and invalid submit, keyboard and focus, loading and error states, back and refresh, responsive width, RTL and long text, accessibility name and role |
| State | reducers, stores, state machines, guards | every legal transition, every illegal transition, resume, cancel, restart, duplicate event |
| Persistence | schema, migrations, repositories, files | create, read, update, delete, uniqueness, orphan row, migration up and down, restart survives |
| Configuration | env vars, config files, defaults | default value, missing required value, invalid value, precedence, reload |
| Auth and permissions | login, sessions, tokens, roles, ownership | valid, wrong password, expired token, missing role, another user's object, logout |
| Errors and logs | error handlers, retries, fallbacks | the exact message and code, no stack trace or secret in the output, the state after the failure, a retry that must not duplicate |
| Background work and integrations | queues, schedulers, webhooks, third parties | delivered, duplicate, out of order, timeout, partial failure, restart mid-job |
| Boundaries | validators and comparisons | 0, 1, max, max+1, empty string, whitespace, unicode, very long string, negative, float, date boundaries, timezone and DST, money rounding |
| Concurrency | locks, transactions, shared state | two writers, interleaved read/write, double submit, lost update |
| Install and upgrade | manifest, bin, install/uninstall scripts | fresh install, upgrade over a previous version, uninstall leaves no link, missing runtime |

Also read the existing test tree before writing anything: a scenario already covered is
recorded with its existing command, not rewritten.

## Turning a point into scenarios

For each point, ask in this order and stop when the point has no more real cases:

1. Happy path — the documented, normal input and the exact result.
2. Alternate path — a second valid route to the same result (case, alias, default).
3. Error path — invalid input, missing dependency, refused permission, and the exact
   error code and message.
4. Boundary — the smallest, largest, empty, unicode and timezone cases that are real.
5. State — before, during and after; a repeated action; an action out of order.
6. Persistence and restart — what survives and what must not.
7. Concurrency or retry — when the design allows it, the duplicate and interleaving.
8. Regression — a past bug or a scenario named in a comment or a test title.

Do not invent a scenario with no observable effect; "the code looks fine" is not a
scenario. Every scenario needs a status the run can decide.

## Classification

Ask: what is the cheapest faithful way to decide this scenario?

- A code test can decide it and no human is needed → **Automated**. A local server
  started inside the test is still Automated.
- It needs the running program driven like a user (a browser, a desktop window, an
  interactive terminal) → **UI**, when a tool on this machine can drive it.
- No detected tool can drive it, or it needs the real world (a real mailbox or SMS, a
  real payment, a physical device, a person's judgement) → **Manual**, with the
  reason written in the scenario.
- Uncertain between Automated and UI: prefer Automated only if the test decides the
  same observable result without the full program; otherwise UI.

Never move a scenario to Manual because writing the test is work. Writing is a
delegated task of the lifecycle.

## Writing the exact expected result

Take the expected result from the intended behaviour, never from current output: the
user's words and `GOAL.md`, the README and docs, the API contract or types, an existing
passing test, a recorded decision or a comment that states the rule. Reading the code to
learn what it is meant to do is fine; running it and copying what it does is not, and
that includes reading a buggy return value out of a test run. When the intent is
unclear, ask in QUESTIONS.md or make the scenario Manual.

The expected result is one observable, checkable outcome, not a direction.

- Name the exact value: the message text, the status code, the exit code, the count,
  the file bytes, the element state, the time window.
- Say what must not happen when that matters: "no line containing `ERROR` is written",
  "the URL stays `/login`", "no duplicate row is created".
- Do not write "works", "ok", "correct", "as expected", "no error": the plan validator
  refuses an empty or vague expected result with `TESTPLAN_INVALID`.
- A UI expected result names the screen state a person could see; a CLI expected
  result names the exact output and exit code; an automated expected result names the
  return value or assertion and the file it is checked in.
- Keep test data synthetic and repeatable. If the result depends on real data, the
  scenario is Manual.

When the observed result differs from this expected result, the scenario is a product
defect if the expectation came from intent and a test defect if it did not. A product
defect is kept as a `failed` scenario with the observed value quoted in REPORT.md and
handed to `/maestro-review` or `/maestro`; the expected result is never rewritten to
match the observed one.

## Ids and status

`S-001`, `S-002`, ... three digits, ascending, unique in the run, no gaps and no reuse
after a scenario is removed (leave a gap only if a scenario is withdrawn before the
plan is validated; renumber before validating). Status: `pending`, `passed`, `failed`,
`blocked`, `manual` — one of these exactly.
