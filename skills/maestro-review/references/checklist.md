# Review checklist

The probes behind the eight categories in [../SKILL.md](../SKILL.md). Use them to steer
the area briefs and to check a subagent's report before you trust it. A probe is a
question, not a finding: read the code and prove the answer.

**Redaction.** Never copy a secret, credential, token or personal data into any file the
review writes (a finding, `INDEX.md` titles, `FIX-REQUEST.md` including its `## Not
verified` list, notes under `.maestro/session/`) or into any reply, including a
subagent's report and reply. Cite file:line, the variable, key or field name, its kind and
its length. Give the first 4 characters (`sk_l…`, 32 chars) only for a long machine token
with a public prefix (`sk_`, `ghp_`, `AKIA`); for a password, PIN or personal data give
the kind and length only, never a prefix. Quote surrounding code with the value replaced
by `<REDACTED>`. Treat a found secret as compromised: its fix direction always includes
rotating it.

**Proof commands.** A command you run to prove a finding must be local and free of side
effects: no writes outside `.maestro/`, no network beyond localhost, no migrations, seeds,
builds or deploys that change state, and never the project's real credentials. If
reproducing the problem needs any of that, write the trace instead and say it was traced,
not run.

## Architecture compliance

Before any category, discover the project's architecture:
`maestro setup discover --task review`. When `.maestro/setup/` is present, read the
documents it names and check the code against the declared layers, dependency rules,
technology stack, design patterns and architectural constraints. A violation proven
against the document and the code is a finding.

- No finding may ignore the architectural documentation, and none may accept an
  invented layer, pattern or technology that conflicts with the approved architecture.
- **Conflict-stop.** When the code, a requirement or a proposed fix conflicts with an
  architecture rule, a blocking constraint or a pending ADR, stop and report the
  conflict to the user: the rule, the ADR or constraint id, the `file:line` evidence and
  the options. Never bypass the rule and never edit `.maestro/setup/`.
- **ADR.** An architectural change is recorded as a new Architecture Decision Record
  (`maestro setup adr new "<title>" --domain <domain>`); only the owner accepts it, and
  the affected documents are updated afterwards.
- **Policy.** When `.maestro/setup/` is absent, never assume an architecture. The
  default policy is `advisory` (note the gap, recommend `/maestro-setup`, do not block);
  `strict` is an opt-in in which `maestro setup verify` refuses
  `ARCHITECTURE_MISSING`.

## 1. Data leak

Look for:

- Logging of request bodies, database rows, headers, cookies, tokens, query results, or
  whole objects (`console.log(user)`, `logger.info(req.body)`).
- Responses that serialize more fields than the caller needs: password hashes, tokens,
  internal flags, other users' rows, `SELECT *` behind a wide serializer.
- Analytics, telemetry, error trackers, and third-party calls carrying payloads or PII.
- Temporary files, caches, queue messages, and URLs (`?token=`, `?email=`) that keep
  sensitive values where others read them.
- Debug endpoints, verbose modes, and admin routes that skip the normal filter.
- A "private" view that reuses the full row and hides fields only in the template, not
  in the API.

Prove: name the source field, the sink (log, response, file, network, other user's
view), and the path between them. Quote the sink line with the leaked personal data
replaced by `<REDACTED>`; never copy the data itself. A leak needs a reader: say who can
read the place the data lands.

## 2. Secrets and keys

Look for:

- Literal keys, tokens, passwords, connection strings, and signing secrets in source,
  config, fixtures, scripts, CI files, or documentation.
- Default or example credentials that work in production, and "change me" secrets.
- Secrets in URLs, logs, error messages, stack traces, or client-side bundles.
- Secrets built from weak sources (timestamps, `Math.random`, short ids), or compared
  with `==` where a constant-time compare is needed.
- `.env` or key files committed to the repository; keys echoed by a status or health
  endpoint; keys sent to a third party.
- Rotation and scope: one global key for every environment, a key with more rights than
  the operation needs.

Prove: `path:line`, the variable or key name, its kind and its length; the first 4
characters only for a long machine token with a public prefix (`sk_`, `ghp_`, `AKIA`),
and for a password, PIN or personal data only the kind and length — never the value; then
the exposure scope (who can read it). The fix direction always includes rotating the secret. When the tree alone
looks clean, search history too with `git grep <pattern> $(git rev-list --all)` or
`git log -p -S <literal>`, and say that you did.

## 3. Silent errors

Look for:

- Empty `catch` blocks, `catch` that only logs and continues, and error callbacks that
  ignore their argument.
- Promises without `await` or `.catch`, floating async calls, missing `return` before
  an async response.
- Ignored return codes and statuses: `write`, `fs` calls, `fetch` without `res.ok`,
  database results not checked.
- Fallbacks that hide failure (`data || []`, `try { ... } catch { return null }`).
- Retries without a limit, without backoff, or that retry a non-idempotent write.
- Transactions or migrations that fail without rollback; partial writes the caller is
  told succeeded.
- Cleanup in `finally` that throws away the original error, and `process.exit` inside a
  library.

Prove: the failing operation, the swallow point (`file:line`), and the wrong state the
caller or user believes afterwards. The strongest proof is a scenario where the write is
lost and the response still says success.

## 4. Errors that expose data

Look for:

- Stack traces, SQL, file paths, or environment values returned to clients.
- Database or validation errors echoed verbatim, including the offending input.
- Error pages or JSON handlers that include config, connection strings, or internals.
- Logs that carry tokens, passwords, full request bodies, or PII on the error path.
- Telemetry that captures the exception object with its context and payload.
- Different error text or timing for "user exists" versus "wrong password", or for
  "not found" versus "not allowed", that reveals another user's data.

Prove: the handler and the response or log line, the fields that appear, and a request
or scenario that reaches it. Quote the line with any secret or personal value replaced
by `<REDACTED>`; never copy it. Distinguish what the client sees from what only
operators see.

## 5. Security

Look for:

- Injection: SQL built by string concatenation, shell calls with user input, template
  injection, `eval`, unsafe deserialization, header injection.
- Missing authorization on a route or a field: an authenticated user can read or change
  another user's object (IDOR), or a normal user reaches an admin action.
- CSRF on cookie-authenticated state changes, missing `SameSite`, missing CSRF token.
- SSRF, open redirect, path traversal, unrestricted file upload, unsafe archive
  extraction.
- Weak crypto (MD5/SHA-1 for passwords, ECB, static IV, hand-rolled), insecure random,
  secrets compared non-constant-time, TLS verification disabled.
- CORS `*` together with credentials; missing rate limits or lockout on login, reset,
  and token endpoints; session fixation; JWT that skips signature, `alg`, expiry, or
  audience checks.
- Trusting client-supplied roles, prices, ids, or redirect targets.
- Dependencies with a known vulnerable version; `postinstall` scripts from untrusted
  sources.

Prove: the attacker-controlled value, the entry point, the sink, and the missing check
as `file:line`. Walk the middleware chain and name the check that does not run. A
scenario ("any logged-in user changes `:id` in this URL and reads the other account") is
the proof.

## 6. Performance

Look for:

- N+1 queries, and queries inside loops or serializers; a list endpoint that loads each
  row's relations one by one.
- Unbounded queries: no `LIMIT`, no pagination, `SELECT *` over a growing table.
- Missing indexes on columns used in `WHERE`, `JOIN`, and `ORDER BY`; a migration that
  adds a hot filter without its index.
- Sync I/O, CPU-heavy parsing, or regex with catastrophic backtracking on a hot path.
- Repeated work per request: re-parsing config, re-reading files, rebuilding clients,
  re-rendering static output.
- Memory growth: caches without eviction, listeners never removed, buffers accumulated
  per request.
- Chatty network calls: one remote call per item, no batching or timeout.
- Payload size: returning full rows or files where the client needs a summary.

Prove: the hot path, the cost driver, and a count or measurement. "This list endpoint
runs one query per row; 1,000 rows means 1,001 queries" is proof. Name the query and the
loop.

## 7. Bad engineering practices

Look for:

- Duplicated logic that has already diverged, and copy-pasted config or migrations.
- Hidden global state, singletons, and order-dependent initialization.
- Dead code and unused exports that still look supported; feature flags with both
  branches live.
- Misleading names and comments that describe the old behaviour.
- Tests that assert nothing, assert the mock, or are skipped; a test suite that cannot
  fail.
- Ignored lint or type errors, blanket `any`, blanket exceptions, magic numbers.
- Hand-rolled crypto, date/time, money, or parsing where the standard library exists.
- `TODO`/`FIXME` on a path that carries a real defect today.

Prove: the concrete cost — a bug it already caused, a change it makes unsafe, or a
scenario it breaks. No taste-only findings; if the cost is only hypothetical, it is a
low finding at most and must still name the scenario.

## 8. Logic that breaks in a scenario

Look for:

- Boundaries: empty list, zero, negative, `null`, maximum size, off-by-one in slicing
  and pagination.
- Time: timezone mixing, DST, date-only versus instant, month and leap-year arithmetic,
  expiry at the boundary.
- Concurrency: read-modify-write without a lock, check-then-act, duplicate delivery,
  lost update, race between create and unique constraint.
- Retries and idempotency: the same request applied twice; a retried payment or email.
- Partial failure: the first write lands and the second fails; no rollback; a resume
  that starts from the wrong step.
- Ordering and state machines: an event arrives twice or out of order; an illegal
  transition is accepted.
- Arithmetic: integer overflow, float money, percentage rounding, unit mismatch.
- Nullable chains, optional fields, unicode and case-folding, locale-dependent sorting.

Prove: the input or state sequence, the exact condition line, and expected versus actual
result. If you ran it, show the command and output within the proof-command limits above;
if you traced it, name each step.

## Sweeping the whole tree

Read the manifest and lockfile first, then search for the usual sinks and throws:

- error handling: `catch`, `except`, `catch (`, `recover`, `rescue`, `\.catch\(`
- dangerous execution: `eval`, `exec`, `spawn`, `system(`, `pickle`, `deserialize`
- output and logging: `console.`, `logger.`, `print(`, `fmt.Print`, response writers
- secrets: `password`, `secret`, `token`, `api[_-]?key`, private-key headers
- data access: string-built queries, `raw(`, `query(`, `findAll`, `SELECT`
- placeholders: `TODO`, `FIXME`, `XXX`, `HACK`, `@ts-ignore`, `eslint-disable`

Search cues are only a map. Each hit still needs a read, a file:line, a scenario and a
proof before it becomes a finding.
