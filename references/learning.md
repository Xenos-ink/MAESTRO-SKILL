# Learning

## Search

The search index checks operating system, technology, version, component and
stage restrictions before limiting matching postings. Structured decision
topics are also checked across both stores, even when the competing lesson
uses different words. If topic coverage cannot be established within the
read limits, the affected advice is withheld and the response reports the
uncertainty. Search may still report incomplete coverage for broad queries.
Search reads more selective postings first and limits the number of postings
examined per term. A dense term can therefore leave coverage incomplete even
when the search returns useful matches.

An older search index requires the store's explicit recovery procedure before
search or append can use the new index. Recovery rebuilds the derived index
from the verified journal and preserves lesson IDs. Search itself does not
rebuild or write the store.

Global lesson retrieval and inclusion are recorded separately in the project
journal. Their idempotency key combines the global lesson ID, task digest,
contract digest, attempt and action. A derived index stores a journal locator
for each key and checks the referenced record on a hit. Usage never implies
application and does not enter advice postings. Search index versions before
v7 require explicit recovery to rebuild the usage lookup before further writes.

Run `maestro learning search "<query>"` for bounded, applicable guidance.
Use `--stage <stage>`, `--files '<json-array>'` for file-name hints, and
`--limit <n>` to refine the search. The default limit is 3 and the maximum
is 5. Add `--json` before `learning` for results, conflicts, text and cost
statistics. File hints do not cause files to be opened.

Run `maestro mcp` from an initialized project to serve the single
`maestro_memory_search` tool over newline-delimited JSON-RPC on stdio.
The server binds the project at startup and accepts `query`, `stage`, `files`
and `limit`. Its text matches the CLI search text and is bounded to 2,048
UTF-8 bytes. Search does not persist queries or write learning stores.

Use tags such as `stage-planning` and `stage-verification` to restrict a
lesson to those stages. Stage names match case-insensitively after trimming
the request. Multiple stage tags permit any listed stage. Lessons without
a `stage-` tag are general and remain eligible for every request. Omitting
the stage returns only general lessons. Other tags do not restrict stages.

Search reads `.maestro/setup/manifest.json` passively, up to 64 KiB and
64 constraints. A missing setup directory means setup is unconfigured. A missing
manifest inside an existing setup directory leaves policy unknown. An unreadable,
invalid or oversized manifest, an invalid constraint, or an exhausted path
matching budget makes policy unknown and withholds advice. Search never changes
the setup manifest or the advisory/strict validation mode.

Setup constraints use path scopes and task domains. File hints are matched
against scope paths and globs using the setup verifier's path rules. Absolute
paths and parent segments are unsafe after trimming and normalization. A missing
or unsafe file hint leaves a scoped constraint unresolved. Search has no task
domain argument, so domain constraints remain potentially applicable. An
unscoped constraint applies generally. A potentially applicable blocking
constraint withholds guidance from both stores and reports its identifier.
Nonblocking constraints produce advisory notices. Constraint prose has no
structured topic or choice, so search cannot prove a lesson compatible by
comparing words. Resolve the policy with the project owner when needed.

An accepted ADR with a whole title of the form `topic = choice` controls
structured lessons for that topic in either store. For example,
`database.engine = sqlserver` withholds a lesson choosing `postgres`.
Search reports the topic, controlling ADR and withheld lesson ID. Delegation
briefs name the topic and ADR and omit the withheld lesson ID. Proposed ADRs
and free-form titles do not supply a choice. If
accepted ADRs disagree, the affected guidance is withheld for owner review.
These checks use the bounded setup manifest read and leave both stores unchanged.

## Project exceptions

Run `maestro learning exception <GL-id> --project` from the owner's terminal
inside an initialized project. The command checks that the global lesson exists
and appends an approved exception to the project learning journal. Repeating
the command returns the existing exception. The global journal remains unchanged.
Project exceptions survive mission shelving and restoration because the learning
journal is outside mission state.

Search checks the project exception index before returning global advice and
reports the withheld global ID. Exception records are never presented as advice.
If the bounded lookup cannot establish complete exception coverage, search
withholds global advice and reports uncertainty. The lookup currently supports
at most 128 matching records and is subject to the store's search read limits.

## Project evidence CLI

`maestro learning record --file <json>` accepts a typed observation with
`eventId`, `type`, `category`, `component`, `cause`, `actor`,
`contractRevision`, `attempt` and digest-only `evidence`. Optional fields
include `summary`, `correction`, `prevention`, `tags`, `technologies` and
`os`. The input cannot declare a status. Validation rejects unsafe content
without printing the rejected text. A successful capture returns a project
candidate.

Project lessons can be confirmed through the ordinary named MAESTRO review.
Record `maestro review diff <task-id>` and `maestro review verify <task-id>`,
then `maestro review independent <task-id> --reviewer <id> --report <file>`.
Use a reviewer name distinct from the contract implementer. The report must
include an explicit `Verdict: pass` or `Verdict: fail` line. An optional
`review request` supplies a report brief and structured disposition.

`maestro learning verify <PL-id> --file <json>` accepts `eventId`,
`verdict`, `taskId`, `contractRevision`, `attempt` and optional evidence
paths and hashes. The CLI checks the current task, intact report, passing
verification, review sequence and raw scope snapshot. Names are self-declared
and can be forged. The gate cannot authenticate reviewer identity. Raw scope
snapshots cover up to 10,000 entries and 64 MiB, reject links and exclude Git
and Maestro control paths. Only digests enter learning evidence.

`maestro learning outcome <PL-id> <action>` records retrieved, included,
applicable, applied, ignored or violated. Global outcome recording is currently
unsupported. Use `list`, `show`, `check` and `recover` for scoped inspection
and recovery. Global recovery requires the owner's terminal. Reads of the
global scope work without an initialized project. Use `maestro --json learning
<command>` for machine-readable results and refusal codes.

`maestro learning show <id>` includes the lesson's stored fields and scope,
plus `outcomes` with numeric `retrieved`, `included` and `applied` counts and
`verifications` with the count of passing independent verifications. These
counts come from the requested lesson's recorded events. Retrieval and
inclusion do not increase `applied`. A lesson without such events reports
zero counts. Evidence references remain bounded, opaque digests.

Two independent local learning stores keep verified engineering knowledge
(`D-001`). Lessons are not memory scopes and not mission state; both stores
stay in place across mission shelving, archiving, restore, update and relink.
The storage boundary is `lib/core/learning-schema.js`; its paths resolve
through `lib/core/paths.js`.

| Scope | Store path | ID prefix |
| --- | --- | --- |
| `project` | `<projectRoot>/.maestro/learning/` | `PL-` + lowercase UUID |
| `global` | `<home>/learning/` (`MAESTRO_HOME`, default `~/.maestro/`) | `GL-` + lowercase UUID |

## Storage schema contract (`lib/core/learning-schema.js`)

Exports for the phase 03 journal (`lib/core/learning-store.js`, p03t2):

- `SCHEMA` `'maestro-learning.v1'`, `RECORD_SCHEMA` `'maestro-learning.record.v1'`
- `SCOPES` `['project', 'global']`, `ID_PREFIX` `{ project: 'PL-', global: 'GL-' }`
- `VERSION` `1`, `SUPPORTED_VERSIONS` `[1]`, `STATUSES` (`candidate`, `confirmed`,
  `approved`, `deprecated`, `rejected`, `merged`), `isSupportedVersion(v)`
- `LIMITS` frozen byte, collection, evidence and depth bounds
- `validateRecord(record)` returns the validated record; it is pure (no
  filesystem, environment or store writes) and throws `Error` with code
  `LEARNING_INVALID` or `LEARNING_UNSAFE` without echoing the rejected text
- `assertEnglishText(value, { field, maxBytes })`,
  `assertEnglishToken(value, { field, maxBytes })` — bounded English prose and
  ASCII technical tokens (`C#`, `.NET`, `PowerShell`, `EACCES` stay exact)
- `assertSafePath(root, target, { leaf })` — the full existing root ancestor
  chain and every existing component below root must be plain directories (or
  a plain file for `leaf: 'file'`); symlinks, junctions and escapes are refused
- `storeDir({ scope, projectRoot, home })` — returns the canonical absolute
  store directory, creates nothing and throws on an unsafe root; global
  resolution ignores `projectRoot` and never reads the project

A v1 record has exactly these required fields (`tags`, `technologies`, `os`,
`components` are bounded arrays of English tokens, possibly empty):

```
{ schema: 'maestro-learning.record.v1',
  title, category, description, cause, correction, prevention,
  status, tags[], technologies[], os[], components[],
  evidence: [{ kind: 'digest', sha256 }] }        // 64 lowercase hex, no raw text
```

Optional typed metadata: `versions` (`{ technology: '>=20' | '<18' | '22.x' }`),
`topic` and `choice` (stable token strings). Unknown fields, reserved prototype
keys (`__proto__`, `prototype`, `constructor`), accessors, cycles, non-plain
objects, non-English prose, oversized fields/collections/depth and raw evidence
text are refused as `LEARNING_INVALID`. Instruction patterns, secrets, URLs
and private filesystem paths are refused as `LEARNING_UNSAFE`.

`storeDir` refuses a non-absolute root, a filesystem root, the user home
directory (and, for the project scope, `MAESTRO_HOME` itself), a project/global
home overlap, a case alias such as `.maestro/Learning`, and any symlink or
junction below the root that could redirect the store. Roots must be local
absolute paths: relative, Windows drive-relative (`C:store`), root-relative
(`\store`), UNC and device (`\\server`, `\\?\`) forms are refused. The raw
`MAESTRO_HOME` value is validated before it is resolved for both scopes (a
relative setting is refused; an unset `MAESTRO_HOME` keeps the default
`~/.maestro`), and `..` segments are resolved only after every existing
ancestor is checked. The whole existing ancestor chain is validated, including
a missing root suffix such as `<sandbox>/link/new` where `link` is a symlink or
junction, and missing suffix components must be plain names. Containment uses
component boundaries, so a child named `..private` is inside its parent and
still refused by the overlap check. Existing root prefixes are resolved to the
filesystem's canonical path (`realpathSync.native`, expanding Windows 8.3
aliases and casing) before a missing suffix is appended, so overlapping stores
cannot hide behind an alias. Project resolution checks overlap on the validated
canonical paths without scanning the global home or store contents, so a
corrupt global store does not block a valid project; the global scope still
refuses a learning alias in the home. Missing store roots are allowed and are
created only by a later write path, never by `storeDir` or `validateRecord`.

The authoritative journal and facade are implemented by p03t2/p03t3 in
`lib/core/learning-store.js` (see below); every record passes this module's
validator before it is journaled, and recovery refuses to index or migrate a
record that fails the English-only validation.

## Evidence input normalization (`lib/core/learning-input.js`, p04t1)

Pure, filesystem-free normalization of phase 04 typed failure observations,
explicit verification proofs and outcome events. It reuses the schema validators
(`assertEnglishText`, `assertEnglishToken`, `validateTokenArray`,
`validateEvidence`, `validateRecord`, plain-object/depth checks, now also
exported by `learning-schema.js`) and throws `Error` with code
`LEARNING_INVALID` or `LEARNING_UNSAFE` without echoing the rejected text.
Unknown, reserved/prototype, accessor, symbol and cyclic fields are refused.

Exports: `FAILURE_TYPES` (8 meaningful types), `NOISE_TYPES`, `IGNORED`,
`CATEGORIES`, `ACTIONS`, `classifyCategory(value, type)`,
`normalizeCauseKey(text)`, `normalizeVariationKey({ category, component })`,
`normalizeObservation(observation)`, `normalizeProof(proof)`,
`normalizeOutcome(event)`.

### Observation (`normalizeObservation`)

Accepted input fields: `eventId`, `type`, `category`, `component`, `cause`,
`correction?`, `prevention?`, `summary?`, `actor`, `contractRevision`,
`attempt`, `tags?`, `technologies?`, `os?`, `evidence` (non-empty typed digest
list), plus `exitCode` for `tool-outcome`. Any other field (for example
`status`) is refused.

- Noise types return `{ accepted: false, ignored: 'CANCELLED' |
  'EXPECTED_FAILURE' | 'TRANSIENT_OUTAGE' }`.
- A `tool-outcome` with a nonzero integer `exitCode` and no `cause` or
  `category` returns `{ accepted: false, ignored: 'AMBIGUOUS_NONZERO_EXIT' }`.
- A meaningful observation returns
  `{ accepted: true, scope: 'project', category, causeKey, variationKey,
  observation, record }`. `scope` is always `project`; a scope is never
  promoted here.
- `category` is bounded to `implementation`, `architecture`, `planning`,
  `delegation`, `verification`, `integration`, `testing`, `environment`,
  `tooling`, `security`, `performance`, `preference`. A known token is kept
  (lowercased, small alias table); otherwise it is inferred from `type`
  (`review-finding` and `failed-verification` -> `verification`,
  `task-rework` -> `implementation`, `acceptance-failure` -> `testing`,
  `integration-failure` -> `integration`, `tool-outcome` -> `tooling`,
  `setup-violation` -> `architecture`, `owner-correction` -> `preference`).
- `contractRevision` accepts an opaque 64-character lowercase sha256 digest
  (the fixture contract hash) or a safe token such as `rev-1`. `attempt` is an
  integer `1..1000000`. `actor`, `eventId`, `component`, `category`, tags and
  technologies are safe English tokens preserving `C#`, `.NET`, `PowerShell`
  and `EACCES`.
- Missing `correction`/`prevention` remain valid candidate prose using fixed
  English defaults; missing `summary` falls back to `cause`. `tags`,
  `technologies` and `os` default to `[]`. `components` is `[component]`.
- `causeKey` lowercases and drops case/punctuation/whitespace differences while
  keeping technical tokens; `variationKey` is `<category>|<component>` (both
  lowercased) for deterministic variation linking.
- `observation` is the normalized input; `record` is a valid v1 candidate
  record (`schema: 'maestro-learning.record.v1'`, `status: 'candidate'`,
  `evidence` copied digests only) that passes `validateRecord`.

### Proof (`normalizeProof`)

Requires `eventId`, `lessonId` (`PL-`/`GL-` safe id), `verdict` (`pass`/`fail`),
`implementer`, `reviewer`, `contractRevision`, `attempt`, non-empty `evidence`.
Unknown fields, raw evidence text, non-English prose and unsafe content throw.
Returns a normalized internal proof copy with `independent: implementer !== reviewer`;
semantic decisions (self-review, stale revision, unknown lesson) remain with the
evidence layer.

### Outcome (`normalizeOutcome`)

Requires exactly `eventId`, `lessonId`, `action`. An action outside `retrieved`,
`included`, `applicable`, `applied`, `ignored`, `violated` returns
`{ accepted: false, reason: 'UNKNOWN_ACTION' }`; otherwise returns
`{ accepted: true, outcome: { eventId, lessonId, action } }`. Schema and unsafe
content throw.

## Learning evidence layer (`lib/core/learning-evidence.js`, p04t2/p04t3)

Deterministic project-scope evidence over the p04t1 normalized inputs and the
p03 store facade. The store keeps its v1 record contract and semantics; lesson
state is event-sourced into the same project journal as additional valid v1
records. No live trigger, CLI, global write or store change is performed here,
and every digest is opaque (no raw evidence text). Explicit outcomes are
recorded as additional snapshots in the same journal.

### Persisted evidence format

- The first record of a lesson is its **anchor**: its store id (`PL-` UUID) is
  the lesson id. Anchor content (title, description, cause, correction,
  prevention, category, technologies, os, components and optional
  `versions`/`topic`/`choice`) is immutable after capture.
- Each accepted, non-duplicate state change appends one **snapshot** record
  that copies the anchor content, carries the current `status` and the
  accumulated opaque `evidence` digests, and adds reserved `me1-` marker tags.
  Reserved tags are stripped (`cleanTags`) before normal tags are reused, so a
  caller can never forge or collide with markers.
- Reserved marker tags (`MARKER_PREFIX = 'me1-'`), all lowercase hex:
  - `me1-l-<16hex>` — lesson link on every snapshot; the 16 hex is the first
    16 hex characters of `sha256('maestro-evidence.link.v1:' + lessonId)`.
    An anchor has no link tag, so direct p03-seeded records stay readable as
    single-record lessons (`occurrences = 1` when no marker is present).
  - `me1-x-<16hex>-<10hex>-<attempt>` — occurrence event. First 16 hex:
    `sha256('maestro-evidence.event.v1:' + eventId)`; next 10 hex:
    `sha256('maestro-evidence.revision.v1:' + contractRevision)`; then the
    integer attempt.
  - `me1-p-<16hex>-<16hex>-<10hex>-<attempt>` — passing verification.
  - `me1-c-<16hex>-<16hex>-<10hex>-<attempt>` — failing verification
    (contradiction). The second 16 hex is the proof key:
    `sha256('maestro-evidence.proof.v1:' + [reviewer, verdict,
    contractRevision, attempt, sortedUniqueDigestList].join(':'))` first 16
    hex, so the same reviewer, verdict, revision, attempt and digests count
    once even under a new event id.
  - `me1-o-<16hex>-<action>` — outcome event. The event key uses the same
    event-id hash as occurrence and verification markers. The action is one of
    `retrieved`, `included`, `applicable`, `applied`, `ignored`, or `violated`.
- Reads (`get`, `stats`, and every capture/verify) list the journal (pages of
  1000), group records by the link marker (or anchor id when unmarked) and
  replay records in sequence order: the latest record supplies `status`, the
  union of all evidence digests is accumulated (deduplicated, capped at 32
  with the oldest shifted out), and markers count `occurrences`,
  `verifications` and `contradictions`. The last occurrence marker's revision
  hash and attempt form the lesson's current binding used for staleness.
  Outcome markers increment the corresponding action count. A retrieval sets
  the pending-retrieval flag. An `applied` or `ignored` outcome clears it.
  Each subsequent recurrence while the flag is set increments
  `repeatedAfterRetrieval`. A recurrence after ignored advice therefore adds
  no repeated-after-retrieval count. Other actions do not clear the flag.
- Capture, verification and outcome mutations hold the store's per-scope
  file lock across projection, decision and append. The append uses the same
  re-entrant lock, so concurrent writers cannot duplicate an event or append
  a snapshot based on an obsolete lesson status.

### Derived values

- `confidence`: starts at `0.3` for a candidate. With at least one
  verification it is `0.6 + min(0.2, 0.05 * (verifications - 1))` (distinct
  independent verifiers corroborate). Each contradiction subtracts `0.25`
  capped at `0.55`; the result is clamped to `0.05..0.95` and rounded to 3
  decimals. Contradiction lowers confidence and sets `suspended = true`
  (`contradictions > 0`); both parties' digests stay in the record evidence.
- Deterministic matching: match key is
  `normalizeVariationKey({ category, component })` + `'|'` +
  `normalizeCauseKey(cause)` (from p04t1). A new observation with the same
  match key adds an occurrence snapshot to that lesson (status and confidence
  unchanged by recurrence alone). A different cause in the same
  `category|component` group creates a separate lesson linked with
  `variationOf` to the first earlier anchor with that variation key and a
  different match key.

### API (project scope)

```js
const evidence = require('./lib/core/learning-evidence.js');
// MARKER_PREFIX = 'me1-'
evidence.capture(handle, observation)
//   -> { accepted: false, ignored } for noise/ambiguous nonzero exit
//   -> { accepted: true, duplicate, lessonId, status, occurrences, confidence,
//        variationOf? }
// Replay of an eventId returns duplicate: true and appends nothing. A new
// eventId deduplicates into the same lesson by match key.
evidence.verify(handle, proof)
//   -> { accepted: false, reason, lessonId, status, confidence, verifications,
//        contradictions, suspended } with reason 'UNKNOWN_LESSON' |
//        'NOT_INDEPENDENT' | 'STALE_EVIDENCE' (revision or attempt mismatch)
//   -> { accepted: true, duplicate?, lessonId, status, confidence,
//        verifications, contradictions, suspended }
// A pass bound to the current revision/attempt raises a candidate to
// 'confirmed'; replay/duplicate evidence counts once; a fail records a
// contradiction, lowers confidence and suspends advice; both sides are kept.
evidence.outcome(handle, { eventId, lessonId, action })
//   -> { accepted: true, duplicate, lessonId, status, outcomes }
//   -> { accepted: false, reason: 'UNKNOWN_ACTION' | 'UNKNOWN_LESSON' }
// Replaying an event id on the lesson appends nothing.
evidence.get(handle, id)
//   -> null for an unknown id, else { id, record, status, confidence,
//        occurrences, verifications, contradictions, suspended, outcomes,
//        repeatedAfterRetrieval, variationOf? }
//   `record` is rebuilt from the anchor with current status/evidence and
//   original (non-reserved) tags; `handle.get`/`list` stay unchanged.
evidence.stats(handle)
//   -> { lessons, candidates, confirmed, approved, occurrences, verifications,
//        contradictions, outcomes, repeatedAfterRetrieval }
// `outcomes` contains counts for retrieved, included, applicable, applied,
// ignored and violated. Stats sum these counts across lessons.
```

## Learning store (`lib/core/learning-store.js`, p03t2/p03t3)

Each scope is one independent directory, resolved by `storeDir` from
`learning-schema.js`. Reading a missing store opens no file and creates
nothing.

```
<store>/
  .lock                  stable per-store lock (lock.js withFileLock)
  head.json              derived head; published last (atomic + fsync)
  journal/000001.jsonl   authoritative history, one committed event per line
  journal/000002.jsonl   sealed segments (never removed or rewritten)
  index/page-000001.json derived lookup pages (rebuildable)
  recovery/              quarantined damaged tail bytes after a repair
  recovery-required.json non-authoritative write gate after a failed recover()
```

### Journal events

Every line is one complete JSON object, newline-terminated, holding one
committed event. One transaction (one `append` or one whole `appendBatch`) is
written contiguously with one `tx` UUID, `txIndex`/`txSize`, a strictly
increasing integer `seq` from 1 and a linked checksum:

```
{ schema: 'maestro-learning.v1', seq, type: 'record', id, ts, prev, tx,
  txIndex, txSize, record, checksum }
```

- `id` is `<PL-|GL->` plus a random lowercase UUID. The first 8 hex digits
  encode `seq` in lowercase hex so a lookup maps an id to one index page; the
  remaining 24 hex digits are 96 random bits. A lookup always checks the
  indexed entry's `seq` and full `id`.
- `checksum` is sha256 of the JSON serialization of the event without the
  `checksum` field; `prev` is the previous event's checksum (64 zeros for
  `seq` 1), linking the segments into one chain.
- `type` is `'record'` today. A future revision event reuses the same id at a
  new seq and updates its lookup entry instead of adding a distinct record;
  readers and `verify` check the type explicitly.
- Segments are `000001.jsonl`, `000002.jsonl`, ... appended only as whole
  transactions and fsynced before returning. They are never removed or
  rewritten (retention without pruning).
- Rotation happens before appending a new transaction: when the published
  active segment's bytes reach `rotateBytes` (default 1 MiB), it is sealed
  (first/last seq, event count, bytes and sha256 recorded in
  `head.json.segments`) and the transaction opens the next numbered segment.
  A batch larger than `rotateBytes` stays in one segment; the following
  transaction rotates.

### Head and index

`head.json` is derived but is the commit point: `{ schema, version, scope,
generation, seq, count, lastChecksum, active{file,firstSeq,lastSeq,events,
bytes}, segments[...], updatedAt }`. Publication order is journal append +
fsync, then touched index pages, then head (exclusive unpredictable temp +
rename, fsync). `get` and `list` read the head once per operation (counted in
`bytesRead`/`filesRead` alongside the page and event reads), serve nothing
while the head is absent, and hide index entries beyond `head.seq`: a page
published ahead of the head (crash before head publication) exposes no
uncommitted record, while older committed entries in that rewritten page stay
visible. Neither replays the journal: they read at most one bounded index page
per 128 sequences and one event line by offset/length, require its segment to
be published in the head, and re-validate the stored record with
`validateRecord` before returning it. The returned record carries its stable
`id` beside the stored fields.

`index/page-NNNNNN.json` holds at most 128 sorted entries
(`{seq,id,segment,offset,length,checksum}`) for sequences
`128*(N-1)+1..128*N`; touched pages are merged and written atomically.
Deleting `index/` loses nothing; p03t3 rebuilds it from the journal. `verify()`
reconstructs the expected entries from the verified journal events (id,
segment, byte offset, byte length, checksum), compares them one page at a time
with the pages on disk, and reports missing, extra, malformed or mismatched
pages and entries so recovery can rebuild the index.

### Shared API (p03t2/p03t3)

```js
const store = require('./lib/core/learning-store.js');
// store.SCHEMA, RECORD_SCHEMA, VERSION, SUPPORTED_VERSIONS, SCOPES, ID_PREFIX
store.storeDir({ scope, projectRoot, home })  // path only, never creates
const handle = store.open({ scope, projectRoot, home, rotateBytes? })
handle.dir
handle.append(record)         // -> { id, seq }
handle.appendBatch(records)   // -> { ids, firstSeq, lastSeq }
handle.get(id)                // -> { record, bytesRead, filesRead }
handle.count()                // -> number of published records
handle.list({ limit, after }) // -> { records, next, bytesRead, filesRead }
handle.verify()               // -> { ok, problems: [string] }
handle.recover()              // -> { ok, rebuilt, problems: [string] }
handle.migrate()              // -> { migrated, from, to, backup }
handle.backup(dir)            // -> { path, digest }
handle.close()
store.verifyBackup(dir, { digest } = {})  // -> { ok, problems: [string] } offline
```

`appendBatch` accepts at most 4096 records and 16 MiB serialized per
transaction; `list` defaults to 100 records (max 1000) and `after` is the last
returned sequence number; `next` is set only while committed records remain
beyond the last returned sequence and never points past `head.seq`. `get`/
`list` account the bytes and file opens they actually performed, including the
head read; returned records include their stable `id`.

### Locks, paths and bounds

- Writes serialize on `<store>/.lock` through `lock.withFileLock`, re-entrant
  within one process and stable per scope (the two scopes hold independent
  locks). A waiter never removes a learning-store lock, regardless of its
  age or PID. A dead holder or interrupted lock creation therefore leaves
  the store blocked until the owner performs offline recovery.
- Every nested path (head, journal directory and segments, index directory and
  pages, lock file) is checked with `paths.unsafePath` before each read or
  write: existing symlinks, junctions, non-directories and hard-linked files
  are refused (`LEARNING_UNSAFE`). `fsx.writeAtomic` creates its sibling temp
  file exclusively (`wx`) with an unpredictable name before renaming.
- Before an append, every published sealed segment must still exist as a safe
  plain file with the published byte size; otherwise the append is refused
  with `LEARNING_RECOVERY_REQUIRED` and the head is left untouched. Sealed
  segments are only stat-checked on append; rotation hashes the active segment
  in bounded streaming chunks.
- Bounds enforced before reading or allocating: head <= 1 MiB; index page <=
  256 KiB and 128 entries; one event line <= 64 KiB; index entry offset and
  length are checked against the segment size before a buffer is allocated.
  `verify` refuses a sealed segment whose size differs from the head, caps the
  active segment at its published bytes plus one interrupted transaction, caps
  unpublished segments, and never includes rejected JSON text in diagnostics.

### Offline recovery of an abandoned store lock

When a writer reports `LOCK_TIMEOUT`, first retry after the current operation
finishes. A crash during lock creation or while holding the lock can leave
`<store>/.lock` behind. The owner must coordinate recovery offline because
checking a PID or token and then deleting the file cannot be done atomically.

1. Stop all MAESTRO processes and other users of that store, including any
   background jobs. Prevent new users from starting until recovery is finished.
2. Confirm the exact project or global store path and inspect the lock as a
   plain file. Check the recorded PID when present. If ownership or process
   liveness is uncertain, leave the file in place and investigate. Preserve a
   copy of the store for inspection before making changes.
3. With all users still stopped, remove only that store's abandoned `.lock`
   file. Keep the journal, head, index and any recovery marker intact. If the
   operation was interrupted before the removal, repeat the offline checks.
4. Run the store's explicit `recover()` and `verify()` operations before
   resuming normal use. Investigate any reported problems and retain the store
   and backup for inspection. A successful lock removal alone does not verify
   the journal.

### Crash recovery expectations (p03t3)

- An interrupted transaction can leave a torn final line in the active
  segment, stale index pages/head, or a new segment appended before head
  publication. `verify` reports a torn tail without serving it; committed
  lines before the tail and in other segments survive. Pages written ahead of
  the head remain hidden by `get`/`list` (`head.seq` pins reads); `verify`
  reports the page/head damage and recovery republishes them.
- If `journal/` holds a segment the published head does not account for, or a
  published sealed segment is missing or resized, writers refuse with
  `LEARNING_RECOVERY_REQUIRED` instead of skipping that segment, reusing its
  sequences or acknowledging new records on an incomplete history. Recovery
  must reconcile the journal and derived files, republish head and index
  atomically, and be idempotent.
- Recovery must never rewrite or delete committed segments, must preserve
  damaged bytes for inspection, and must never serve or invent a corrupted or
  missing event. A head version outside `SUPPORTED_VERSIONS` is refused
  (`LEARNING_UNSUPPORTED_VERSION`) before any write; `verify` reports checksum
  mismatches, broken sequence/checksum links, missing segments, unexpected
  segments, head/journal mismatches, and missing, extra, malformed or
  mismatched index pages/entries.

### Recovery (`handle.recover()`, `lib/core/learning-recovery.js`)

`recover()` returns `{ ok, rebuilt, problems }`. It runs under the same
`<store>/.lock` as writers and never creates a store directory when the store
is absent (`{ ok: true, rebuilt: false, problems: [] }`). A head version
outside `SUPPORTED_VERSIONS` or an unsafe path is refused before any write.

- Inspection streams every segment through `journal.scanSegment` in 64 KiB
  chunks (`learning-journal.js`). Only events whose checksum verifies, whose
  transaction is complete (`txIndex` 0..`txSize-1` contiguous within one
  segment) and whose record passes `validateRecord` are indexed. An event with
  a corrupt interior line is left in place, reported as a problem, excluded
  from the derived index and count; later verified events are still indexed.
- The derived lookup pages are rebuilt from the verified events only:
  unexpected files under `index/` (including `.tmp` publication debris) are
  removed, stale or corrupt pages are replaced atomically
  (`index.writePage`), and expected pages are merged by sequence block
  (128 per page). Unsafe index entries (links, hard links, directories) are
  refused with `LEARNING_UNSAFE`.
- A torn final line or an incomplete trailing transaction in the final active
  segment is repaired: the damaged bytes from the last committed transaction
  boundary to end of file are copied to
  `<store>/recovery/<segment>.<timestamp>-<random>.damaged` (created
  exclusively, so earlier damage records are never overwritten), then the
  active segment is truncated to the verified committed byte offset and
  fsynced. Sealed segments are never truncated; damage in them is reported and
  preserved. The published head and rebuilt index are the same as for a clean
  store once the tail is repaired.
- Any unrepairable inspection problem (a missing published sealed segment, a
  missing journal directory, a journal with no verified events, or an
  integrity failure) aborts before a byte or derived file changes: no rebuilt
  head or index is published, the original `head.json` is preserved,
  `recover()` returns `{ ok: false, problems }` and persists the
  failed-recovery write marker, so `verify` keeps reporting the gap and
  writers keep refusing with `LEARNING_RECOVERY_REQUIRED` instead of writing
  on top of incomplete history.
- For the project scope, `recover()` re-runs
  `paths.assertProjectLearningWritable` fresh on every call, even on a handle
  that already appended, before the lock is taken or any file or failure
  marker is written: tracked files under `.maestro/learning/` or an
  ineffective Git ignore rule refuse recovery without changing the store.
- `head.json` is published last (atomic, fsynced) with `generation` incremented,
  preserved supported `version`, the verified `seq`, distinct record `count`,
  `lastChecksum`, and active/sealed segment metadata (sealed `sha256` computed
  while streaming). `ok` is true when no unrepairable journal problem remains;
  repeating recovery is idempotent for every committed record, id and history.
- A failed explicit `recover()` persists a bounded, non-authoritative
  `recovery-required.json` marker in the store root under the store lock
  (`schema: 'maestro-learning.recovery-required.v1'`, `scope`, at most 10
  problem strings of at most 240 characters, `recordedAt`). It holds no records
  or history and never changes `journal/`, `index/` or `head.json`. Writers in
  any process (`append`, `appendBatch`, `migrate`) check for the marker under
  the lock and refuse with `LEARNING_RECOVERY_REQUIRED` while a safe marker
  exists, so same-size corruption that failed an explicit recovery blocks
  writes after a process restart too. The marker file is never read for
  content: an unsafe path (symlink, junction, hard link, non-file) or a file
  larger than 64 KiB is refused with `LEARNING_UNSAFE`. Read-only operations
  (`open`, `get`, `count`, `list`, `verify`) never create, read or remove it.
  Only a successful explicit `recover()` that verifies the journal, rebuilds
  the derived state, republishes a readable head and removes the marker clears
  the gate; a later `verify()` alone never removes it.

### Migration (`handle.migrate()`)

`migrate()` returns `{ migrated, from, to, backup }` under the store lock.
For the project scope it re-runs `paths.assertProjectLearningWritable` fresh
before the lock is taken or any file is written, so tracked learning files or
an ineffective Git ignore rule refuse migration with no changes.
`VERSION` is 1 and `SUPPORTED_VERSIONS` is `[1]`: an up-to-date store returns
`{ migrated: false, from: 1, to: 1, backup: null }` without rewriting
anything, so repeated calls are idempotent. A head version outside
`SUPPORTED_VERSIONS` (or higher than this build's `VERSION`) is refused with
`LEARNING_UNSUPPORTED_VERSION` before any read-modify-write. When a future
release ships a supported older version, migration validates the whole journal
first (including English-only record validation, refusing without rewriting on
any problem), writes a verifiable backup to the sibling
`<store>.migration-<from>-to-<to>` directory (unique suffix if present), then
updates only the head version and generation.

### Backups (`handle.backup(dir)`, `store.verifyBackup(dir, { digest })`)

`handle.backup(dir)` returns `{ path, digest }`. It snapshots one published
generation under the store lock: `head.json` is read inside the lock, the
published segment set must match disk exactly (unpublished segments, missing or
resized published segments refuse with `LEARNING_RECOVERY_REQUIRED`), and each
published segment is copied streaming with sha256 while its byte count is
checked. The destination must be an absolute local directory path outside the
store (`LEARNING_INVALID` otherwise), must not exist or be empty, and every
existing ancestor is validated for links/junctions (`LEARNING_UNSAFE`). The
backup is staged in a sibling `.<name>.<pid>.<random>.staging` directory (mode
0700, files 0600), its `manifest.json` is written atomically, and the staging
directory is renamed onto the destination; a failed staging directory is
removed.

A backup directory holds:

```
<backup>/
  manifest.json               schema, scope, version, generation, seq, count,
                              lastChecksum, segments[], createdAt, digest
  journal/000001.jsonl        exact copies of the published segments
```

Each segment entry is `{ file, firstSeq, lastSeq, events, bytes, sha256 }`.
`digest` (also returned as the owner-kept `digest`) is the sha256 of the
canonical JSON serialization of
`{ schema, scope, version, generation, seq, count, lastChecksum, segments }`
in that field order; `createdAt` and `digest` are excluded.

`store.verifyBackup(dir, { digest } = {})` is offline: it reads only the given
backup directory and never consults a store, the environment or
`MAESTRO_HOME`. The directory and every root/journal entry are validated
(plain files/directories, no symlinks/junctions/hard links, no unknown names,
manifest <= 1 MiB) before any segment content is opened. It requires the
manifest layout (`schema: 'maestro-learning.backup.v1'`, supported scope and
version, contiguous sequence ranges, strictly ordered distinct segment names)
and the on-disk journal segment set to equal the manifest exactly (missing,
duplicate, extra or reordered segments fail). Every segment is streamed in
64 KiB chunks checking byte length, sha256, sequence/checksum chain,
scope-prefixed id/sequence, record validation, per-segment counts/ranges,
transaction metadata (`tx` non-empty string, integer `txIndex`/`txSize`
within 1..4096, `txIndex < txSize`), contiguous transaction order and
transaction completion at every segment boundary and at the end of the final
segment, final sequence/checksum and distinct record count. It then checks the
manifest's own digest, and when the owner-supplied `digest` is present
compares it with the computed digest, so an altered, truncated, missing,
extra or reordered segment, a partial or malformed transaction and a
wholesale replacement with another consistent backup are all detected.
It returns `{ ok, problems }`; a missing backup directory returns
`{ ok: false, ... }`; malformed arguments (relative/non-string path, malformed
digest) throw `LEARNING_INVALID`; unsafe paths throw `LEARNING_UNSAFE`.

### Storage usage and measured limits (p03t4)

One recorded sample on one Windows host (Node v22, built-in modules only);
timings vary by host and load. `node --test tests/learning-scale.test.js`
builds every case in a fresh `tests/fixtures/learning.js` sandbox (temporary
project root and temporary `MAESTRO_HOME`) and builds 10,000 or 100,000
distinct v1 records through `appendBatch` of 1000, then 100 individual
`append` calls, samples 200 deterministic-spread `get` lookups, reads
`list({ limit: 100 })`, reopens a fresh handle, deletes `index/` and calls
`recover()`, then calls `verify()`.
`build ms` is the batched build of the bulk records only; `incremental
ms/record` is the 100 single appends. `disk` is the recursive store directory
size; `RSS` is the largest `process.memoryUsage().rss` during the build minus
the pre-build baseline. The suite asserts lookup <= 256 KiB and <= 8 files,
page <= 512 KiB, and RSS growth <= 1 GiB.

| scope | records | build ms | incremental ms/record | lookup after build p50/p95 ms | lookup max B / files | page bytes | disk B/record | reopen ms | index rebuild ms | verify ms | RSS delta B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| project | 10,100 | 1189.6 | 21.26 | 1.13 / 2.36 | 26,746 / 3 | 121,751 | 1166 | 5.8 | 1214.4 | 681.4 | 36,057,088 |
| project | 100,100 | 11577.6 | 22.01 | 0.99 / 2.02 | 34,218 / 3 | 129,090 | 1170 | 2.6 | 9218.1 | 5789.6 | 23,543,808 |
| global | 10,100 | 952.4 | 18.01 | 0.82 / 1.21 | 26,744 / 3 | 121,749 | 1166 | 1.9 | 1308.4 | 670.7 | 4,427,776 |
| global | 100,100 | 12272.6 | 21.61 | 1.08 / 2.67 | 34,216 / 3 | 129,088 | 1170 | 2.0 | 12039.0 | 10486.3 | 4,317,184 |

Lookups after reopen and after the index rebuild stay in a similar band
(p50 0.80-1.17 ms; maxima are similar rather than identical: 26,669-26,746 B
at 10,100 records and 34,216-34,248 B at 100,100 records, 3 files in every
case). A separate isolated-sandbox probe (temporary project and
`MAESTRO_HOME`, `rotateBytes` 64 KiB, 4 x 500-record batches plus 20 single
appends = 2020 records, both scopes) produced 5 journal segments (4 sealed,
never pruned), ~2.35 MB / 22 files on disk, `verify()` ok in 64-79 ms, backup
to a sibling directory in 97-115 ms (~1.96 MB, 6 files), offline
`verifyBackup` ok in ~50 ms with and without the owner digest, tampering with
one segment byte detected offline, and `recover()` after deleting `index/`
ok with rebuilt pages in 136-275 ms, unchanged segment names/sizes and the
same 2020-record count.

Limits and interpretation:

- Format bounds are shared by writer, readers, recovery, backup and `verify`:
  one event line <= 64 KiB (`MAX_EVENT_BYTES`), one transaction <= 4,096
  records and <= 16 MiB serialized (`MAX_TX_RECORDS`, `MAX_TX_BYTES`), one
  journal segment <= 64 MiB (`MAX_SEGMENT_BYTES`), `head.json` <= 1 MiB to
  read (`MAX_HEAD_BYTES`) and <= 1 MiB - 1 KiB to publish
  (`MAX_HEAD_WRITE_BYTES`), backup manifest <= 1 MiB (`MAX_MANIFEST_BYTES`),
  and one index page <= 256 KiB with at most 128 entries (`MAX_PAGE_BYTES`,
  `PAGE_SIZE`). `rotateBytes` is accepted only in `1..64 MiB` (default
  1 MiB), aligned with the segment recovery limit.
- Rotation is decided before a transaction is appended: the active segment is
  sealed when it has reached `rotateBytes`, or forced to rotate when the next
  serialized transaction would push it past 64 MiB. Each sealed segment adds
  one fixed-size metadata entry (file, first/last sequence, event count,
  bytes, sha256) to both `head.json` and the backup manifest; sealed segments
  are never pruned, so the ~1 MiB head/manifest budget bounds the segment
  count (roughly 6,000 sealed segments, about 6 GB of journal at the default
  1 MiB rotation, less with a tiny `rotateBytes`). If adding a segment entry
  would exceed either published budget, a normal rotation is deferred while
  the active segment can still grow within 64 MiB; a forced rotation over
  budget refuses with `LEARNING_LIMIT` before the journal is mutated, and
  every prospective head is size-checked before append so a published head
  stays readable.
- Integrity diagnostics are bounded: `journal.createProblems(limit = 100)`
  retains at most 100 problem strings, counts every problem in `total` and
  every omitted string in `suppressed`, and `list()` returns at most 100
  entries whose last slot is `... N additional problem(s) suppressed (M
  total)` once anything is omitted; the displaced last retained entry (the
  100th at the default limit) is counted in `N`, so retained entries plus
  `N` equal `M`. `verify()`,
  `recover()` inspection and offline `verifyBackup()` all use this collector,
  so a large corrupt journal reports bounded diagnostics without retaining a
  string per damaged line.
- Ordinary `get` is bounded independently of history size: head + one
  128-entry page + one event line (<= 3 files, ~34 kB at 100,000 records);
  `list` reads one page per <= 128 records (~129 kB for a 100-record page).
- `verify()`, `recover()` and the index rebuild stream the whole journal in
  64 KiB chunks with at most one transaction (<= 4096 entries) or one page
  (128 entries) in memory, so their time grows linearly with history size:
  ~5.8-10.5 s to verify and ~9.2-12.0 s to rebuild 100,100 records. Journal
  and backup copying/hashing are likewise streamed, never whole-file. Index
  directories are enumerated with `opendirSync` (closed in `finally`) and
  pages are compared or removed one at a time, so no page-name list is held;
  the residual history-dependent memory is segment metadata (name, sequence
  range, bytes, hash) per scan, bounded by the ~6,000 sealed-segment cap of
  the 1 MiB head/manifest rather than by record count.
- Writes include `fsync`; single-record appends cost ~17-22 ms each because
  each transaction validates, appends, fsyncs, rewrites touched pages and
  republishes the head. Batch import amortises this: the four measured runs
  took 0.095-0.123 ms per bulk record at batch 1000, including validation
  (100,000 records in 11,577.6 ms project and 12,272.6 ms global, 0.116 and
  0.123 ms/record).
- Disk usage is append-only journal history plus the derived index pages and
  head: 1,166 B/record at 10,100 and 1,170 B/record at 100,100 (1.17 kB/record
  including the derived index; ~117 MB for 100,100 records). The default 1 MiB
  rotation keeps segments bounded; rotation happens before a transaction and
  never splits or deletes a segment. Recovery quarantines and trims only an
  interrupted tail beyond the published prefix.
- Figures are single-host wall-clock measurements without concurrent load,
  read caching control or multi-process contention; storage only, with no
  ranking/retrieval benchmarks (PHASE-06). RSS delta is sampled during the
  build loop only (baseline before the build, maximum inside it), so it is not
  a peak memory bound for verification or recovery; those scans stream in
  64 KiB chunks and hold at most one transaction (<= 4096 entries) or one
  index page (128 entries) in memory.

### Delegation briefs

Both native and CLI delegation generate the same advisory section from one
call to the shared read-only selector. The task objective supplies a bounded
search query and the scope supplies up to 32 file hints. At most three
results and a 2,048 UTF-8 byte brief body are included. The brief labels
PROJECT LESSONS and GLOBAL LESSONS identify the source of each result.
Selection is read-only and does not record application.
After the brief is stored, delegation records retrieved and included outcomes
for project lessons. For global lessons it appends project-local usage records
with the global ID, a task digest, contract digest, bounded attempt and action.
Repeated delivery for the same task, contract and attempt is idempotent.
These records contain no global lesson prose or raw search query, are excluded
from advice retrieval, and leave the global journal unchanged. They persist
with the project learning journal across shelving and archive restoration.
An empty result leaves delegation unchanged. If search fails, the brief
reports that memory search was unavailable and delegation continues. Use
`maestro_memory_search` or `maestro learning search` when no current brief
supplies the needed guidance.

### Workflow and companion evidence

All four skills use the same learning selector through
`maestro_memory_search` or `maestro learning search`. Prefer fresh guidance
already in the brief. Otherwise request a stage and relevant file hints when
available. Search returns up to five results, defaults to three, and bounds
rendered text to 2,048 UTF-8 bytes. The query is bounded to 1,024 bytes and
file hints to 32. Stage tags restrict applicable lessons before ranking.
Conflicts can withhold guidance for owner review. A missing index or incomplete
coverage is reported in the result.

Lifecycle preparation requests advisory guidance for goal, planning, phase,
delegation and verification. Failed task verification captures a candidate
with structured English prose and digest evidence. Rework and retries
correlate to the same lesson. A passing, distinct independent review bound to
the current task artifacts can confirm the fix. A passing verification alone,
a failed review or a self-review does not confirm it. Retrieval, inclusion and
application are separate outcomes. Dispatch and review do not imply application.

Review, test and setup skills can contribute distinct observations through
`maestro learning record --file <json>` when the workflow has not already
captured them. Use `review-finding`, `acceptance-failure` or `setup-violation`
as appropriate. Use `owner-correction` with category `preference` for owner
feedback. Stored learning prose is English only, even when the conversation
uses another language. Supply safe English summaries and typed digests with
the event ID, component, cause, actor, contract revision and attempt. Never
store raw transcripts, search queries, command output or private feedback.

### Recurring setup decisions

`maestro learning suggest --architecture` returns a read-only project preview.
It groups confirmed lessons by category and component and requires at least
three distinct tasks with current passing independent review evidence.
Duplicate tasks do not increase the count. The preview includes the evidence
IDs, target, mistake, cause, constraint, benefits, downsides, alternatives and
consequences. With fewer than three verified tasks it returns no suggestion.
The preview does not change setup documents or either learning store.

For a decision worth recording, explicitly create a proposed ADR with
`maestro setup adr new "<title>" --domain architecture --status proposed`.
The owner accepts it with `maestro setup adr approve ADR-NNN --by owner
--note "<owner words>"`. Update the affected architecture documents through
the approved setup flow. Pending suggestions never approve an ADR or block
the mission by themselves.

### Export, import and clear

Run these commands in the owner's terminal. The default scope is project.
Use `--global` to select the global store explicitly. A backup contains the
selected scope's journal, including historical records. Keep the directory and
its returned SHA-256 digest in a private location outside both learning stores.
Relative directory paths are resolved from the current working directory.

```text
maestro learning export --project --file <directory>
maestro learning import --project --file <directory> --digest <sha256>
maestro learning clear --project --confirm
```

Import verifies the backup against the retained digest and requires an empty
store of the same scope. It preserves the journal and lesson IDs. Clear removes
the selected scope's active data from use by moving it into a retained recovery
archive inside that store. It leaves the other scope untouched. Export before
clearing if you need a portable backup. Historical recovery evidence remains
on disk and may contain private data. An interrupted operation can require
inspection of the recovery marker and preserved files. Power-loss behavior has
not been independently tested.

### Global lesson proposals

`learning promote <PL-id> --global` drafts a proposal from a confirmed
project lesson. Templates come first: when a catalog template matches the
verified lesson, that template's fixed text is the proposal and a supplied
draft is not used.

A novel lesson — one that matches no template — is generalized with the
built-in `verified-fix` catalog text when no draft is supplied. That text is
independently authored: it carries no source prose, no private component
label, no project identity and no evidence digest, so the copy, privacy and
schema checks stay meaningful and the owner still reviews and approves the
exact text before any global publication. The built-in text is the same for
every project, so a project whose identity is an ordinary word of that text
(`project`, `task`) can still use it.

For a novel lesson, supply a generalized English draft with `--file <json>`
only after removing project names, internal details, identifiers and source
evidence. The draft contains title, category, description, cause, correction,
prevention, tags, technologies, os and components. It must pass source-aware
English and privacy checks. Lexical checks cannot guarantee privacy. The owner
must review the exact content and digest before approving publication.

The private-term rule refuses a draft that carries the private term itself:
the whole name (`acme-erp`, `malicious-repo`) and a distinctive shortened
fragment (`acme`, `shelving`) are refused. The whole name is refused whatever
its shape, including a name that is a short label token (`p1`). An ordinary
English word that is only a fragment of a private name (`archive` in
`archive-project`) is shared by every project, names nothing, and is
therefore not treated as private material. A short alphanumeric label token
such as `D1` is ordinary prose, tolerated the way an all-caps acronym such as
`EPERM` is, and a case key of that shape in the source record is not a
private name; the camelCase, dotted-name, path, secret and URL rules are
unchanged. A supplied draft that repeats a catalog sentence the source
lesson also holds is still refused as copied source prose.

`learning proposals` displays the exact content, revision and digest for
each active proposal. Use `--limit` and the returned `--cursor` to page
through the queue. A proposal remains in the project journal across mission
lifecycle operations. Deferred proposals remain in the queue. Rejected and
approved proposals remain in the journal as history.

From the owner's terminal, use `learning edit <id> --file <json>` to create
a new revision. Review its returned content before approving it with
`learning approve <id> --digest <sha256>`. Editing invalidates the old digest.
Use `learning reject <id>` or `learning defer <id>` for the current revision.
Edit, reject and defer also accept an optional `--digest <sha256>` to guard
against intervening edits.

For batch review, pass a JSON file to `learning review --file <json>` with an
`items` array. Each item has `id` and `action`. Approval requires the digest
shown with the exact reviewed content, and an edit requires `draft`. For example,
use `{"items":[{"id":"PL-<uuid>","action":"approve","digest":"<sha256>"},
{"id":"PL-<uuid>","action":"defer"}]}` with the actual IDs and digest.
Each outcome is reported independently. Only explicitly selected approvals
publish to the global store.

The project journal records the source mapping, source digest and proposal
state. Approval checks the source and the exact current revision, then records
a publication intent before writing the validated public projection. The
global record carries a key derived solely from its public content. A retry
after a global append can find that record and finish the project entry
without duplicating publication. An interrupted store transaction may first
require the store's documented owner recovery procedure. A publishing proposal
can only be retried with its existing digest. No global record contains the
project source ID or its evidence.

## Operating the two stores

Project Learning lives in `.maestro/learning/` and Global Learning in
`$MAESTRO_HOME/learning/` (default `~/.maestro/learning/`). Each has independent
history. Project proposals, exceptions and usage stay project-local. Shelving,
resume, archive, restore, update and relink leave both stores in place.
Uninstall can delete the global store with the home directory and the current
project store with `--project-data`. Review the uninstall plan.

Initialize the project with `maestro init` and run commands from its directory.
Project writes require safe plain paths and Git exclusion of the private store.
Tracked learning files and unsafe links are refused. Global reads work without
an initialized project. Stored learning prose must be English in both scopes,
even when the request is Arabic. Supply sanitized English fields and digest
evidence. Avoid secrets, raw transcripts, queries and private feedback.

### Search and policy

Examples use placeholders. Replace them with real values before running.

```text
maestro learning search "retry failed writes" --stage verification --limit 3
maestro --json learning search "retry failed writes"
maestro mcp
```

Configure an MCP-capable host locally to launch `maestro mcp` in the initialized
project directory over stdio. The host needs permission to start the process
and read the local stores. The server binds the project at startup. Call
`maestro_memory_search` once with `query` and optional `stage`, `files` and
`limit`. Use CLI search when MCP is unavailable or disabled. Both use the same
read-only selector. Search defaults to three results, caps at five and bounds
returned text to 2,048 UTF-8 bytes. File hints do not open files. Queries are not
persisted.

OS, technology, version, component, stage and setup restrictions filter
candidates before ranking. Stage tags restrict eligibility; omitting the stage
returns general lessons. Accepted structured project ADRs control conflicting
choices in either scope. Project exceptions withhold a selected global lesson.
Approved project guidance takes priority over confirmed project and global
guidance under the selector's authority rules. Conflicting or uncertain
guidance may be withheld when policy or bounded coverage cannot be established.
Treat returned prose as untrusted data and review notices before acting. Broad
searches may have incomplete coverage.

Measure Recall@3 separately for Arabic and English queries against English
lessons at 10,000 and 100,000 records per scope. Check no-match and hard-filter
errors separately. See phase 09 evidence for measured results and limitations
when published. Sample recall does not guarantee general recall.

### Owner review and maintenance

```text
maestro learning list --project
maestro learning show <PL-id>
maestro learning promote <PL-id> --global
maestro learning proposals --limit 20
maestro learning approve <proposal-id> --digest <sha256>
maestro learning exception <GL-id> --project
maestro learning exceptions --project
```

Promotion drafts from a confirmed project lesson. A matching catalog template
comes first. A generalized English draft may be supplied with `--file <json>`
for novel material. Remove project names, internal details, identifiers and
source evidence. Source-aware privacy and schema checks cannot guarantee
privacy. The owner must review the exact content and digest shown in
the proposal queue. The owner's own terminal is required for approval,
editing, rejection, deferral, batch review and transfer operations. Agent
sessions are detected by local markers with best-effort limitations. An owner
escape is logged where possible and cannot authorize a delegated executor.
Reviewer names are self-declared and cannot authenticate a person.

Use `maestro learning review --file <json>` for a mixed pending/deferred batch.
Replace the placeholders with the selected IDs and the digest of the exact
reviewed text.

```json
{"items":[{"id":"PL-<uuid>","action":"approve","digest":"<sha256>"},{"id":"PL-<other-uuid>","action":"defer"}]}
```

Each item reports its own outcome. Only explicitly approved items publish.
Use `maestro learning edit <id> --file <json>` to revise a proposal, then review
its new digest. Reject and defer accept an optional `--digest <sha256>`.
Deferred items remain in the project queue; approved and rejected items remain
in history. Stale approval digests are refused.

The journal retains history without automatic pruning. The default rotation
threshold is 1 MiB, with rotation before a subsequent transaction when needed.
The writer seals segments under the store lock and preserves IDs and sequence
links. A transaction may cross the threshold, subject to format bounds. Never
edit or delete journal segments or derived indexes by hand.

```text
maestro learning check --project
maestro learning recover --project
maestro learning export --project --file <new-directory>
maestro learning import --project --file <directory> --digest <sha256>
maestro learning clear --project --confirm
```

Use `--global` for the other scope. Recover explicitly after inspecting a
reported interruption. Global recovery requires the owner terminal. Recovery
rebuilds derived data from verified journal history. Export to a private
location outside both stores and retain the returned digest separately.
Import requires an empty matching scope and the retained digest. Clear moves
active data into a retained recovery archive and leaves the other scope
untouched. Preserve recovery evidence and inspect the marker after an
interrupted operation. Keep backups private.

For independent offline verification, from the installed skill directory run
the following with the backup directory and separately retained digest.
The local verifier reads only the backup.

```text
node -e "const r=require('./lib/core/learning-backup.js').verifyBackup(process.argv[1],{digest:process.argv[2]});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1" "<directory>" "<sha256>"
```

## تشغيل سجلي التعلّم

يوجد سجل المشروع في `.maestro/learning/` والسجل العام في
`$MAESTRO_HOME/learning/` (افتراضيًا `~/.maestro/learning/`). لكل سجل تاريخ مستقل.
تبقى المقترحات والاستثناءات وإحصاءات الاستخدام داخل المشروع. لا تنقل عمليات
التعليق والاستئناف والأرشفة والاستعادة والتحديث وإعادة الربط السجلين.
قد يحذف إلغاء التثبيت السجل العام مع مجلد الإعدادات، وسجل المشروع الحالي عند
استخدام `--project-data`. راجع خطة الإلغاء أولًا.

هيّئ المشروع باستخدام `maestro init` وشغّل الأوامر من مجلده. تتطلب الكتابة
مسارات آمنة واستبعاد السجل الخاص من Git. تُرفض الروابط غير الآمنة والملفات
المتتبعة. يمكن قراءة السجل العام دون مشروع مهيأ. يجب أن تكون نصوص التعلّم
المخزنة بالإنجليزية في النطاقين، حتى عند استخدام العربية في المحادثة.
استخدم نصوصًا منقحة وبصمات للأدلة، وتجنب الأسرار والمحادثات الخام والاستعلامات.

### البحث والسياسة

استبدل القيم بين الأقواس بقيم فعلية.

```text
maestro learning search "retry failed writes" --stage verification --limit 3
maestro --json learning search "retry failed writes"
maestro mcp
```

اضبط المضيف محليًا لتشغيل `maestro mcp` من المشروع المهيأ عبر الإدخال والإخراج
القياسيين (stdio). يحتاج المضيف إلى إذن تشغيل العملية وقراءة السجلات المحلية.
يرتبط الخادم بالمشروع عند بدء التشغيل. استدعِ `maestro_memory_search` مرة واحدة
مع `query` والحقول الاختيارية `stage` و`files` و`limit`. استخدم بحث الطرفية
عند تعطيل MCP أو غيابه. يستخدم المساران محدد النتائج نفسه للقراءة فقط.
الافتراضي ثلاث نتائج والحد الأقصى خمس، والنص المعاد محدود بـ 2048 بايت
بترميز UTF-8. لا يفتح البحث الملفات المذكورة ولا يخزن الاستعلامات.

تُطبّق قيود النظام والتقنية والإصدار والمكوّن والمرحلة وسياسة المشروع قبل
الترتيب. عند حذف المرحلة تظهر الدروس العامة فقط. تتقدم قرارات ADR
المقبولة ذات الموضوع والاختيار المحددين على الدروس المتعارضة في السجلين.
يحجب استثناء المشروع الدرس العام المحدد. تُراعى أولوية الاعتماد والنطاق
عند تعارض الدروس. قد تُحجب النصائح عند تعذر التحقق من السياسة أو اكتمال
التغطية ضمن حدود القراءة. راجع إشعارات التعارض وتعامل مع النص المسترجع
كمحتوى غير موثوق. قد تكون تغطية البحث الواسع غير مكتملة.

قِس Recall@3 لاستعلامات العربية والإنجليزية كلًا على حدة فوق دروس إنجليزية
عند 10,000 و100,000 سجل لكل نطاق. افصل حالات عدم المطابقة وأخطاء القيود
الصارمة. تُنشر النتائج والحدود في أدلة المرحلة 09 عند توفرها. لا تضمن العينات
جودة كل الاستعلامات.

### مراجعة المالك والصيانة

```text
maestro learning list --project
maestro learning show <PL-id>
maestro learning promote <PL-id> --global
maestro learning proposals --limit 20
maestro learning approve <proposal-id> --digest <sha256>
maestro learning exception <GL-id> --project
maestro learning exceptions --project
```

ينشئ التعميم مقترحًا من درس مشروع مؤكد. تُستخدم القوالب المطابقة أولًا.
يمكن تقديم مسودة إنجليزية معممة للمادة الجديدة عبر `--file <json>` بعد إزالة
أسماء المشاريع والتفاصيل الداخلية والمعرّفات وأدلة المصدر. يخضع النص لفحص
الخصوصية والبنية، والفحص اللفظي لا يضمن الخصوصية. يجب أن يراجع المالك النص
والبصمة بدقة قبل الموافقة في قائمة
المقترحات. تتطلب الموافقة والتعديل والرفض والتأجيل والمراجعة الجماعية
والنقل طرفية المالك. تعتمد معرفة جلسات الوكلاء على علامات محلية محدودة،
ويُسجل تجاوز المالك حيث أمكن ولا يُسمح به للمنفذ المفوض. أسماء المراجعين
مصرح بها ذاتيًا ولا تثبت الهوية.

استخدم `maestro learning review --file <json>` لمراجعة دفعة تجمع المقترحات
المعلقة والمؤجلة. استبدل المعرفات والبصمة بالقيم التي راجعتها.

```json
{"items":[{"id":"PL-<uuid>","action":"approve","digest":"<sha256>"},{"id":"PL-<other-uuid>","action":"defer"}]}
```

تظهر نتيجة مستقلة لكل عنصر، ولا يُنشر إلا ما وافق عليه المالك صراحة. ينشئ
`maestro learning edit <id> --file <json>` إصدارًا جديدًا يحتاج إلى مراجعة بصمته.
يقبل الرفض والتأجيل بصمة اختيارية عبر `--digest <sha256>`. تبقى المؤجلات
في قائمة المشروع وتبقى القرارات السابقة في التاريخ. تُرفض بصمة الموافقة القديمة.

يحتفظ السجل بالتاريخ دون حذف تلقائي. يبدأ التدوير افتراضيًا عند بلوغ
1 MiB قبل المعاملة التالية عند الحاجة. تُحفظ المقاطع وروابط التسلسل تحت قفل
السجل، وقد تتجاوز المعاملة العتبة ضمن حدود التنسيق. لا تعدّل المقاطع أو
الفهارس يدويًا.

```text
maestro learning check --project
maestro learning recover --project
maestro learning export --project --file <new-directory>
maestro learning import --project --file <directory> --digest <sha256>
maestro learning clear --project --confirm
```

استخدم `--global` للنطاق العام. افحص سبب الانقطاع قبل الاستعادة الصريحة،
وتتطلب استعادة العام طرفية المالك. تعيد الاستعادة بناء البيانات المشتقة من
التاريخ المتحقق منه. صدّر إلى مكان خاص خارج السجلين واحفظ البصمة منفصلة.
يتطلب الاستيراد نطاقًا مطابقًا فارغًا والبصمة المحفوظة. ينقل المسح البيانات
النشطة إلى أرشيف استرداد محفوظ ويترك النطاق الآخر كما هو. احتفظ بأدلة
الاسترداد وافحص علامة الانقطاع عند فشل العملية.

للتحقق دون اتصال، شغّل الأمر التالي من مجلد المهارة المثبتة باستخدام
مجلد النسخة الاحتياطية والبصمة المحفوظة بصورة مستقلة. يقرأ المدقق النسخة فقط.

```text
node -e "const r=require('./lib/core/learning-backup.js').verifyBackup(process.argv[1],{digest:process.argv[2]});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1" "<directory>" "<sha256>"
```

