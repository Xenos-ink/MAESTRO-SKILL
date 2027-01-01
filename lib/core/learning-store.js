'use strict';

// Phase 03, p03t2 — trusted learning store facade (D-001, D-004). Two
// independent scopes (project <root>/.maestro/learning, global
// <home>/learning), one segmented checksummed JSONL journal per scope as the
// sole authority, a small derived head and derived lookup pages. Every write
// validates with learning-schema.js first, serializes on a stable per-store
// .lock (lock.js withFileLock), appends whole transactions with fsync, then
// publishes touched pages and the head atomically. Reads of a missing store
// create nothing and never replay the journal.
//
// p03t2 implements append, appendBatch, get, count, list, verify and close.
// p03t3 adds explicit verified recovery (learning-recovery.js), idempotent
// schema migration, locked scoped backups and offline backup verification
// (learning-backup.js). See references/learning.md for the format and crash
// recovery expectations.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const schema = require('./learning-schema.js');
const journal = require('./learning-journal.js');
const indexPages = require('./learning-index.js');
const searchIndex = require('./learning-index-search.js');
const recovery = require('./learning-recovery.js');
const backup = require('./learning-backup.js');
const lock = require('./lock.js');
const fsx = require('./fsx.js');
const paths = require('./paths.js');

const { SCHEMA, RECORD_SCHEMA, VERSION, SUPPORTED_VERSIONS, SCOPES, ID_PREFIX } = schema;
const {
  MAX_TX_RECORDS,
  MAX_TX_BYTES,
  MAX_SEGMENT_BYTES,
  MAX_SEGMENT_TAIL_BYTES,
  MAX_HEAD_BYTES,
  MAX_HEAD_WRITE_BYTES,
  MAX_MANIFEST_BYTES,
} = journal;

const DEFAULT_ROTATE_BYTES = 1024 * 1024;
const LIST_DEFAULT_LIMIT = 100;
const LIST_MAX_LIMIT = 1000;
const JOURNAL_DIR = 'journal';
const INDEX_DIR = 'index';
const HEAD_FILE = 'head.json';
const LOCK_FILE = '.lock';
const DIGEST_RE = /^[0-9a-f]{64}$/;
// Bounds enforced before a file is read into memory or a transaction buffer
// is built: a malformed or hostile head/page/transaction is refused early.
// The shared journal limits align rotation, transactions, head publication,
// recovery and backup verification with one another.
// An unsuccessful explicit recovery persists a bounded non-authoritative
// marker so writers in any process refuse to append until a later recovery
// verifies the store again. It never holds records or history.
const RECOVERY_MARKER_FILE = 'recovery-required.json';
const RECOVERY_MARKER_SCHEMA = 'maestro-learning.recovery-required.v1';
const MAX_RECOVERY_MARKER_BYTES = 64 * 1024;
const MAX_RECOVERY_MARKER_PROBLEMS = 10;
const MAX_RECOVERY_MARKER_PROBLEM_CHARS = 240;
// A crash mid-append can leave at most one interrupted transaction (its
// serialized records plus per-event envelopes) beyond the published active
// size; verify refuses to read a segment past that bound.
const NEWLINE = Buffer.from('\n', 'utf8');

function storeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const invalid = (message) => storeError('LEARNING_INVALID', message);
const corrupt = (message) => storeError('LEARNING_CORRUPT', message);
const unsafe = (message) => storeError('LEARNING_UNSAFE', message);
const recoveryRequired = (message) => storeError('LEARNING_RECOVERY_REQUIRED', message);
const unsupported = (message) => storeError('LEARNING_UNSUPPORTED_VERSION', message);

// Detected corruption is remembered per store directory for the life of this
// process so every open handle refuses to write until a clean recovery (or
// verification) succeeds.
const corruptStores = new Set();
const degradedStores = new Map();
function storeKey(dir) {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function markCorrupt(dir) {
  corruptStores.add(storeKey(dir));
}
function clearCorrupt(dir) {
  corruptStores.delete(storeKey(dir));
}
function isCorrupt(dir) {
  return corruptStores.has(storeKey(dir));
}

function headPathOf(dir) {
  return path.join(dir, HEAD_FILE);
}

// Every nested store path (journal, index, head and lock) is checked through
// paths.unsafePath before each read or write: an existing symlink, junction,
// non-directory or hard-linked file is refused instead of followed.
function assertSafeStoreDir(dir) {
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw unsafe('learning store directory could not be read; unsafe path refused');
  }
  if (!st.isDirectory()) {
    throw unsafe('learning store directory is a symlink, junction or not a directory; refused');
  }
  return true;
}

function assertSafeNested(dir, target, leaf) {
  const problem = paths.unsafePath(dir, target, leaf);
  if (problem) throw unsafe(`unsafe learning store path (${problem}); refused`);
}

// All store mutations and snapshots use the same fail-closed lock. A crashed
// holder requires offline owner recovery before any writer can proceed.
function withStoreLock(dir, fn) {
  const file = path.join(dir, LOCK_FILE);
  assertSafeNested(dir, file, 'file');
  return lock.withFileLock(file, fn);
}

function recoveryMarkerPath(dir) {
  return path.join(dir, RECOVERY_MARKER_FILE);
}

// True when a safe, bounded recovery marker exists. The marker is checked
// without reading its content, so an oversized or hostile file is refused
// before any bytes are allocated. An unsafe marker path is refused.
function recoveryMarkerBlocks(dir) {
  if (!assertSafeStoreDir(dir)) return false;
  const file = recoveryMarkerPath(dir);
  assertSafeNested(dir, file, 'file');
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw unsafe('learning recovery marker could not be read; unsafe path refused');
  }
  if (!st.isFile()) throw unsafe('learning recovery marker is not a plain file; refused');
  if (st.size > MAX_RECOVERY_MARKER_BYTES) {
    throw unsafe('learning recovery marker exceeds the maximum size; refused');
  }
  return true;
}

// Persists the marker under the store lock after an unsuccessful explicit
// recovery. Only a bounded prefix of the problems is stored; committed
// journal, index and head files are never touched by it.
function writeRecoveryMarker(dir, scope, problems) {
  assertSafeStoreDir(dir);
  const file = recoveryMarkerPath(dir);
  assertSafeNested(dir, file, 'file');
  const bounded = [];
  for (const problem of problems || []) {
    if (bounded.length >= MAX_RECOVERY_MARKER_PROBLEMS) break;
    const text = String(problem);
    bounded.push(
      text.length > MAX_RECOVERY_MARKER_PROBLEM_CHARS
        ? `${text.slice(0, MAX_RECOVERY_MARKER_PROBLEM_CHARS)}...`
        : text,
    );
  }
  const marker = {
    schema: RECOVERY_MARKER_SCHEMA,
    scope,
    problems: bounded,
    recordedAt: new Date().toISOString(),
  };
  fsx.writeAtomic(file, `${JSON.stringify(marker)}\n`, { fsync: true });
}

// Removes the marker only after a successful verified repair. A read-only
// operation never calls this.
function clearRecoveryMarker(dir) {
  if (!assertSafeStoreDir(dir)) return;
  const file = recoveryMarkerPath(dir);
  assertSafeNested(dir, file, 'file');
  try {
    fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  fsx.retryBusy(() => fs.rmSync(file, { force: true }));
}

// Parsed head of an existing store, or null when it has never been written.
// Never creates or modifies anything; validates schema, version, scope and
// the derived shape so an unknown future version or a malformed head is
// refused before any write. When `counters` is supplied, the actual head file
// open and bytes are added to the caller's read accounting.
function readHead(dir, scope, counters) {
  const file = headPathOf(dir);
  if (!assertSafeStoreDir(dir)) return null;
  assertSafeNested(dir, file, 'file');
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!st.isFile()) throw corrupt('learning head.json is not a plain file');
  if (st.size > MAX_HEAD_BYTES) throw corrupt('learning head.json exceeds the maximum size');
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (counters) {
    counters.bytesRead += buf.length;
    counters.filesRead += 1;
    if (counters.monitorDigest) counters.digest = crypto.createHash('sha256').update(buf).digest('hex');
  }
  let head;
  try {
    head = JSON.parse(buf.toString('utf8'));
  } catch {
    throw corrupt('learning head.json is not valid JSON');
  }
  if (!head || typeof head !== 'object' || Array.isArray(head)) throw corrupt('learning head.json is malformed');
  if (!schema.isSupportedVersion(head.version)) {
    throw unsupported('learning head.json version is not supported by this build');
  }
  if (head.schema !== SCHEMA) {
    throw unsupported('learning head.json schema is not supported by this build');
  }
  if (head.scope !== scope) throw corrupt(`learning head.json scope does not match the ${scope} store`);
  if (!Number.isInteger(head.generation) || head.generation < 0) throw corrupt('learning head.json generation is invalid');
  if (!Number.isInteger(head.seq) || head.seq < 0) throw corrupt('learning head.json sequence is invalid');
  if (!Number.isInteger(head.count) || head.count < 0) throw corrupt('learning head.json count is invalid');
  if (head.seq > 0 && (typeof head.lastChecksum !== 'string' || !DIGEST_RE.test(head.lastChecksum))) {
    throw corrupt('learning head.json checksum link is invalid');
  }
  if (!Array.isArray(head.segments)) throw corrupt('learning head.json segments are invalid');
  for (const segment of head.segments) {
    if (
      !segment ||
      typeof segment !== 'object' ||
      Array.isArray(segment) ||
      typeof segment.file !== 'string' ||
      journal.segmentNumber(segment.file) === null ||
      !Number.isInteger(segment.firstSeq) ||
      segment.firstSeq < 1 ||
      !Number.isInteger(segment.lastSeq) ||
      segment.lastSeq < segment.firstSeq ||
      !Number.isInteger(segment.events) ||
      segment.events < 1 ||
      !Number.isInteger(segment.bytes) ||
      segment.bytes < 1 ||
      typeof segment.sha256 !== 'string' ||
      !DIGEST_RE.test(segment.sha256)
    ) {
      throw corrupt('learning head.json segment entry is invalid');
    }
  }
  const active = head.active;
  if (
    !active ||
    typeof active !== 'object' ||
    Array.isArray(active) ||
    typeof active.file !== 'string' ||
    journal.segmentNumber(active.file) === null ||
    !Number.isInteger(active.firstSeq) ||
    active.firstSeq < 1 ||
    !Number.isInteger(active.lastSeq) ||
    active.lastSeq < active.firstSeq ||
    !Number.isInteger(active.events) ||
    active.events < 1 ||
    !Number.isInteger(active.bytes) ||
    active.bytes < 1
  ) {
    throw corrupt('learning head.json active segment is invalid');
  }
  return head;
}

function serializedHeadBytes(head) {
  return Buffer.byteLength(`${JSON.stringify(head)}\n`, 'utf8');
}

// Serialized size of the backup manifest derived from the same segment
// metadata (the active segment gains its sealed hash, createdAt and digest).
// Used before a journal mutation to keep both published artifacts within
// their format budgets.
function serializedManifestBytes(scope, head) {
  const segments = (head.segments || []).map((segment) => ({
    file: segment.file,
    firstSeq: segment.firstSeq,
    lastSeq: segment.lastSeq,
    events: segment.events,
    bytes: segment.bytes,
    sha256: segment.sha256,
  }));
  segments.push({
    file: head.active.file,
    firstSeq: head.active.firstSeq,
    lastSeq: head.active.lastSeq,
    events: head.active.events,
    bytes: head.active.bytes,
    sha256: '0'.repeat(64),
  });
  const manifest = {
    schema: backup.BACKUP_SCHEMA,
    scope,
    version: head.version,
    generation: head.generation,
    seq: head.seq,
    count: head.count,
    lastChecksum: head.lastChecksum,
    segments,
    createdAt: new Date().toISOString(),
    digest: '0'.repeat(64),
  };
  return Buffer.byteLength(`${JSON.stringify(manifest)}\n`, 'utf8');
}

function headFits(scope, head) {
  return (
    serializedHeadBytes(head) <= MAX_HEAD_WRITE_BYTES &&
    serializedManifestBytes(scope, head) <= MAX_MANIFEST_BYTES
  );
}

// Publishing a head past the reader bound would make the store unreadable, so
// the same budget is checked before the journal is mutated and again here.
function writeHead(dir, head) {
  assertSafeStoreDir(dir);
  assertSafeNested(dir, headPathOf(dir), 'file');
  const text = `${JSON.stringify(head)}\n`;
  if (Buffer.byteLength(text, 'utf8') > MAX_HEAD_WRITE_BYTES) {
    throw storeError('LEARNING_LIMIT', 'learning head.json would exceed the maximum published size; refused');
  }
  fsx.writeAtomic(headPathOf(dir), text, { fsync: true });
}

// Sealed segment hashes are cached per on-disk identity (size and timestamps)
// so a writer verifies published history once per process without re-reading
// every sealed segment on each append; any change in the file invalidates the
// cache entry and forces a fresh hash check.
const sealedDigestCache = new Map();
function sealedDigestMatches(dir, file, segment, stat) {
  const key = `${storeKey(dir)}|${segment.file}|${segment.bytes}|${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}`;
  let actual = sealedDigestCache.get(key);
  if (actual === undefined) {
    actual = journal.hashFile(file);
    if (sealedDigestCache.size >= 4096) sealedDigestCache.clear();
    sealedDigestCache.set(key, actual);
  }
  return actual === segment.sha256;
}

// A successful active-segment prefix verification is cached per exact on-disk
// and published identity (file size/timestamps, head seq/checksum and active
// metadata) so a sequence of appends by this process does not re-scan the
// active segment on every transaction. Any external change, rotation,
// recovery or new process misses the cache and verifies the prefix again.
const activePrefixCache = new Set();
function activePrefixKey(dir, head, active, stat) {
  return [
    storeKey(dir),
    active.file,
    stat.size,
    stat.mtimeMs,
    stat.ctimeMs,
    head.seq,
    head.lastChecksum || '',
    active.firstSeq,
    active.lastSeq,
    active.events,
    active.bytes,
  ].join('|');
}
function rememberActivePrefix(key) {
  if (activePrefixCache.size >= 4096) activePrefixCache.clear();
  activePrefixCache.add(key);
}

// Streams the published active segment and checks every line against the
// published sequence range, event count and final checksum link. Returns a
// short problem string or null; damaged bytes are never passed through.
function activePrefixProblem(file, head) {
  const active = head.active;
  let count = 0;
  let expected = active.firstSeq;
  let prev = null;
  let lastChecksum = null;
  let failure = null;
  let scan;
  try {
    scan = journal.scanSegment(file, (text, meta) => {
      if (failure) return;
      if (meta.oversized || text.trim() === '') {
        failure = 'damaged event line';
        return;
      }
      let event;
      try {
        event = journal.parseEventLine(text);
      } catch (err) {
        failure = err.message;
        return;
      }
      if (event.schema !== SCHEMA || event.type !== 'record') {
        failure = 'invalid event schema or type';
        return;
      }
      if (!Number.isInteger(event.seq) || event.seq !== expected) {
        failure = 'sequence gap or duplicate';
        return;
      }
      if (prev !== null && event.prev !== prev) {
        failure = 'broken checksum link';
        return;
      }
      expected += 1;
      prev = event.checksum;
      count += 1;
      lastChecksum = event.checksum;
    });
  } catch (err) {
    return `active segment could not be read (${err.message})`;
  }
  if (scan.tornTail) return 'torn tail';
  if (scan.size !== active.bytes) return 'length does not match head.json';
  if (count !== active.events || expected - 1 !== active.lastSeq) return 'event range does not match head.json';
  if (head.seq > 0 && lastChecksum !== head.lastChecksum) return 'checksum link does not match head.json';
  return null;
}

// The journal segment names the published head accounts for: every sealed
// segment plus the active segment. Index entries must point into one of these.
function publishedSegments(head) {
  const names = new Set();
  for (const segment of head.segments || []) {
    if (segment && typeof segment.file === 'string') names.add(segment.file);
  }
  if (head.active && typeof head.active.file === 'string') names.add(head.active.file);
  return names;
}

// Reads one index entry's journal line and verifies the event against it.
// `getBytes` adds the segment read to the caller's counters; the caller has
// already counted the file open (one per reader).
function verifyEntry(entry, readText) {
  if (typeof entry.segment !== 'string' || journal.segmentNumber(entry.segment) === null) {
    throw corrupt('learning index entry names an invalid journal segment');
  }
  if (!Number.isInteger(entry.offset) || entry.offset < 0) throw corrupt('learning index entry offset is invalid');
  if (!Number.isInteger(entry.length) || entry.length <= 0 || entry.length > journal.MAX_EVENT_BYTES) {
    throw corrupt('learning index entry length is invalid');
  }
  const event = journal.parseEventLine(readText);
  if (
    event.schema !== SCHEMA ||
    event.type !== 'record' ||
    event.seq !== entry.seq ||
    event.id !== entry.id ||
    event.checksum !== entry.checksum
  ) {
    throw corrupt(`learning journal event ${entry.seq} does not match its index entry`);
  }
  if (!event.record || event.record.schema !== RECORD_SCHEMA) {
    throw corrupt(`learning journal event ${entry.seq} is not a valid record event`);
  }
  try {
    schema.validateRecord(event.record);
  } catch (err) {
    throw corrupt(`learning journal event ${entry.seq} holds an invalid record: ${err.message}`);
  }
  return event.record;
}

function createHandle({ scope, dir, rotateBytes }) {
  let closed = false;
  let projectChecked = false;
  const projectRoot = scope === 'project' ? path.dirname(path.dirname(dir)) : null;

  function assertOpen() {
    if (closed) throw storeError('LEARNING_CLOSED', 'learning store handle is closed');
  }

  // Project writes must pass the Git isolation precondition once per handle
  // before the store directory is created.
  function ensureWritableRoot() {
    if (scope !== 'project' || projectChecked) return;
    paths.assertProjectLearningWritable(projectRoot);
    projectChecked = true;
  }

  // Explicit recovery and migration can mutate a store (lock file, rebuilt
  // derived files, head, failure marker) from a handle created earlier, even
  // after an append, so the project Git isolation precondition is re-checked
  // fresh every time before the lock or any write.
  function assertFreshWritableRoot() {
    if (scope === 'project') paths.assertProjectLearningWritable(projectRoot);
  }

  // Serialize a caller's read/decide/append operation with ordinary appends.
  // withFileLock is re-entrant in this process, so append can safely use the
  // same path while the caller holds it.
  function withWriteLock(fn) {
    assertOpen();
    ensureWritableRoot();
    if (isCorrupt(dir)) {
      throw recoveryRequired('learning store corruption was detected; recovery is required before writing');
    }
    assertSafeStoreDir(dir);
    fs.mkdirSync(dir, { recursive: true });
    assertSafeStoreDir(dir);
    const journalDir = path.join(dir, JOURNAL_DIR);
    assertSafeNested(dir, journalDir, 'dir');
    return withStoreLock(dir, fn);
  }

  function commitEvents(records) {
    const journalDir = path.join(dir, JOURNAL_DIR);
    return withWriteLock(() => {
      if (isCorrupt(dir)) {
        throw recoveryRequired('learning store corruption was detected; recovery is required before writing');
      }
      if (recoveryMarkerBlocks(dir)) {
        throw recoveryRequired('learning store has an unresolved recovery marker; recovery is required before writing');
      }
      let head = readHead(dir, scope);
      let active;
      let segments;
      let nextSeq;
      let prevChecksum;
      let generation;
      let count;
      let journalNumbers = [];
      if (head === null) {
        if (fs.existsSync(journalDir)) {
          assertSafeNested(dir, journalDir, 'dir');
          const stray = fs
            .readdirSync(journalDir)
            .filter((name) => journal.segmentNumber(name) !== null);
          if (stray.length > 0) {
            throw recoveryRequired('a learning journal exists without head.json; recovery is required before writing');
          }
        }
        active = { file: journal.segmentName(1), firstSeq: null, lastSeq: null, events: 0, bytes: 0 };
        segments = [];
        nextSeq = 1;
        prevChecksum = journal.GENESIS;
        generation = 0;
        count = 0;
      } else {
        active = {
          file: head.active.file,
          firstSeq: head.active.firstSeq,
          lastSeq: head.active.lastSeq,
          events: head.active.events,
          bytes: head.active.bytes,
        };
        segments = head.segments.map((segment) => ({ ...segment }));
        // The head is the commit point: a segment on disk that the published
        // head does not account for (a crash after appending a new segment but
        // before head publication) must be refused, never skipped over or
        // reused, until recovery reconciles it.
        const published = new Set(segments.map((segment) => segment.file));
        published.add(active.file);
        if (fs.existsSync(journalDir)) {
          assertSafeNested(dir, journalDir, 'dir');
          const names = fs.readdirSync(journalDir);
          for (const name of names) {
            const number = journal.segmentNumber(name);
            if (number === null) continue;
            journalNumbers.push(number);
            if (!published.has(name)) {
              throw recoveryRequired(
                `journal segment ${name} is not published in head.json; recovery is required before writing`,
              );
            }
          }
        }
        // Every published sealed segment must still exist as a safe plain file
        // of its published size before a new transaction is appended: a missing
        // or altered segment means the history is already incomplete and new
        // records must not be acknowledged on top of it. Only metadata is
        // checked here (one lstat per sealed segment; the store and journal
        // directories were already validated in this locked transaction);
        // sealed segments are never read on append.
        for (const segment of segments) {
          const sealedPath = path.join(journalDir, segment.file);
          let sealedStat;
          try {
            sealedStat = fs.lstatSync(sealedPath);
          } catch {
            throw recoveryRequired(
              `published journal segment ${segment.file} is missing; recovery is required before writing`,
            );
          }
          if (sealedStat.isSymbolicLink() || !sealedStat.isFile() || sealedStat.nlink > 1) {
            throw recoveryRequired(
              `published journal segment ${segment.file} is not a safe plain file; recovery is required before writing`,
            );
          }
          if (sealedStat.size !== segment.bytes) {
            throw recoveryRequired(
              `published journal segment ${segment.file} does not match the published head; recovery is required before writing`,
            );
          }
          if (!sealedDigestMatches(dir, sealedPath, segment, sealedStat)) {
            markCorrupt(dir);
            throw recoveryRequired(
              `published journal segment ${segment.file} failed its sealed hash check; recovery is required before writing`,
            );
          }
        }
        const activePath = path.join(journalDir, active.file);
        assertSafeNested(dir, activePath, 'file');
        let stat;
        try {
          stat = fs.statSync(activePath);
        } catch (err) {
          throw recoveryRequired(`active journal segment ${active.file} is missing; recovery is required`);
        }
        if (stat.size !== active.bytes) {
          throw recoveryRequired(`active journal segment ${active.file} does not match the published head; recovery is required`);
        }
        const activeKey = activePrefixKey(dir, head, active, stat);
        if (!activePrefixCache.has(activeKey)) {
          const activeProblem = activePrefixProblem(activePath, head);
          if (activeProblem) {
            markCorrupt(dir);
            throw recoveryRequired(
              `active journal segment ${active.file} failed its integrity check (${activeProblem}); recovery is required before writing`,
            );
          }
          rememberActivePrefix(activeKey);
        }
        nextSeq = head.seq + 1;
        prevChecksum = head.lastChecksum;
        generation = head.generation;
        count = head.count;
      }

      if (head && (!head.searchRoot || head.searchRoot.version !== searchIndex.VERSION ||
          head.searchRoot.seq !== head.seq || !Object.hasOwn(head.searchRoot, 'usageRoot'))) {
        throw recoveryRequired('Search index requires explicit recovery before append');
      }
      const tx = crypto.randomUUID();
      const ts = new Date().toISOString();
      const eventLines = [];
      const lines = [];
      const ids = [];
      const seqs = [];
      let prev = prevChecksum;
      let seq = nextSeq;
      let txBytes = 0;
      for (let i = 0; i < records.length; i += 1) {
        const id = journal.makeId(scope, seq);
        const built = journal.makeEvent({
          seq,
          id,
          prev,
          tx,
          txIndex: i,
          txSize: records.length,
          record: records[i],
          ts,
        });
        prev = built.checksum;
        const lineBuffer = Buffer.from(built.line, 'utf8');
        eventLines.push(lineBuffer, NEWLINE);
        lines.push({ seq, id, length: lineBuffer.length, checksum: built.checksum });
        ids.push(id);
        seqs.push(seq);
        txBytes += lineBuffer.length + 1;
        seq += 1;
      }
      const lastSeq = seqs[seqs.length - 1];
      const nextGeneration = generation + 1;
      const buildNextHead = (nextActive, nextSegments) => ({
        schema: SCHEMA,
        version: VERSION,
        scope,
        generation: nextGeneration,
        seq: lastSeq,
        count: count + lines.length,
        lastChecksum: prev,
        active: {
          file: nextActive.file,
          firstSeq: nextActive.firstSeq,
          lastSeq: nextActive.lastSeq,
          events: nextActive.events,
          bytes: nextActive.bytes,
        },
        segments: nextSegments,
        updatedAt: new Date().toISOString(),
      });

      // Rotate before appending when the active segment reached rotateBytes,
      // or when the actual serialized transaction would exceed the readable
      // segment bound. A rotation that would make the derived head or backup
      // manifest exceed its published budget is deferred while the active
      // segment can still grow within the segment bound, so segment metadata
      // is retained without publishing an unreadable head; a forced rotation
      // over budget refuses before any journal mutation.
      const rotateForced = active.bytes > 0 && active.bytes + txBytes > MAX_SEGMENT_BYTES;
      if (active.bytes > 0 && (active.bytes >= rotateBytes || rotateForced)) {
        const nextNumber = journalNumbers.reduce((max, value) => Math.max(max, value), 0) + 1;
        const nextFile = journal.segmentName(nextNumber);
        const sealedCandidate = {
          file: active.file,
          firstSeq: active.firstSeq,
          lastSeq: active.lastSeq,
          events: active.events,
          bytes: active.bytes,
          sha256: '0'.repeat(64),
        };
        const rotatedHead = buildNextHead(
          { file: nextFile, firstSeq: seqs[0], lastSeq, events: lines.length, bytes: txBytes },
          [...segments, sealedCandidate],
        );
        if (headFits(scope, rotatedHead)) {
          const activePath = path.join(journalDir, active.file);
          assertSafeNested(dir, activePath, 'file');
          segments.push({ ...sealedCandidate, sha256: journal.hashFile(activePath) });
          active = { file: nextFile, firstSeq: null, lastSeq: null, events: 0, bytes: 0 };
        } else if (rotateForced) {
          throw storeError(
            'LEARNING_LIMIT',
            'learning segment metadata would exceed the published head or manifest budget; append refused',
          );
        }
      }

      let offset = active.bytes;
      const entries = [];
      for (const line of lines) {
        entries.push({
          seq: line.seq,
          id: line.id,
          segment: active.file,
          offset,
          length: line.length,
          checksum: line.checksum,
        });
        offset += line.length + 1;
      }
      const nextActive = {
        file: active.file,
        firstSeq: active.firstSeq === null ? seqs[0] : active.firstSeq,
        lastSeq,
        events: active.events + entries.length,
        bytes: offset,
      };
      const nextHead = buildNextHead(nextActive, segments);
      if (!headFits(scope, nextHead)) {
        throw storeError('LEARNING_LIMIT', 'learning head.json would exceed the maximum published size; refused');
      }

      const targetPath = path.join(journalDir, nextActive.file);
      assertSafeNested(dir, journalDir, 'dir');
      fs.mkdirSync(journalDir, { recursive: true });
      assertSafeNested(dir, journalDir, 'dir');
      assertSafeNested(dir, targetPath, 'file');
      journal.appendSegment(targetPath, Buffer.concat(eventLines), active.bytes);

      active.firstSeq = nextActive.firstSeq;
      active.lastSeq = nextActive.lastSeq;
      active.events = nextActive.events;
      active.bytes = nextActive.bytes;

      const byPage = new Map();
      for (const entry of entries) {
        const page = indexPages.pageForSeq(entry.seq);
        if (!byPage.has(page)) byPage.set(page, []);
        byPage.get(page).push(entry);
      }
      for (const [page, incoming] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
        const existing = indexPages.readPage(dir, page, null);
        if (existing && existing.scope !== scope) throw corrupt('learning index page scope does not match the store');
        const merged = indexPages.mergePageEntries(existing ? existing.entries : [], incoming);
        indexPages.writePage(dir, page, { scope, generation: nextGeneration, entries: merged });
      }

      nextHead.searchRoot = searchIndex.append(dir, head && head.searchRoot, entries.map((entry, i) => ({ entry, record: records[i] })), lastSeq);
      writeHead(dir, nextHead);
      try {
        const postStat = fs.statSync(targetPath);
        if (postStat.size === nextHead.active.bytes) {
          rememberActivePrefix(activePrefixKey(dir, nextHead, nextHead.active, postStat));
        }
      } catch {
        // Cache population is an optimization only; the next append re-verifies.
      }
      return { ids, seqs };
    });
  }

  function readEntryRecord(entry, counters, readers) {
    if (typeof entry.segment !== 'string' || journal.segmentNumber(entry.segment) === null) {
      throw corrupt('learning index entry names an invalid journal segment');
    }
    const file = path.join(dir, JOURNAL_DIR, entry.segment);
    assertSafeNested(dir, file, 'file');
    let reader = readers.get(entry.segment);
    if (!reader) {
      reader = journal.openSegmentReader(file);
      readers.set(entry.segment, reader);
      counters.filesRead += 1;
    }
    const read = reader.read(entry.offset, entry.length);
    counters.bytesRead += read.bytesRead;
    const record = verifyEntry(entry, read.text);
    // The stable id is returned beside the record fields so later callers
    // (evidence, outcomes, revisions) can address the stored record.
    return { id: entry.id, ...record };
  }

  let searchPendingCache = null;
  const handle = {
    dir,

    withWriteLock,

    findGlobalUsage(record) {
      assertOpen();
      if (scope !== 'project') throw invalid('Global usage belongs to the project store');
      const key = searchIndex.usageKey(record);
      if (!key) throw invalid('Invalid global usage identity');
      const counters = { bytesRead: 0, filesRead: 0 };
      const head = readHead(dir, scope, counters);
      if (!head) return { record: null, ...counters };
      if (!head.searchRoot || head.searchRoot.seq !== head.seq) throw recoveryRequired('Usage index requires explicit recovery');
      const entry = searchIndex.findUsage(dir, head.searchRoot, key, counters);
      if (!entry) return { record: null, ...counters };
      const segment = [...head.segments, head.active].find(s => s.file === entry.segment);
      if (!segment || !Number.isSafeInteger(entry.seq) || entry.seq < segment.firstSeq || entry.seq > segment.lastSeq ||
          !Number.isSafeInteger(entry.offset) || !Number.isSafeInteger(entry.length) || entry.offset < 0 ||
          entry.length < 1 || entry.offset + entry.length + 1 > segment.bytes) throw corrupt('Invalid usage locator');
      const readers = new Map();
      try {
        const found = readEntryRecord(entry, counters, readers);
        if (searchIndex.usageKey(found) !== key) throw corrupt('Usage locator does not match journal');
        return { record: found, ...counters };
      } finally { for (const reader of readers.values()) reader.close(); }
    },

    append(record) {
      assertOpen();
      const validated = schema.validateRecord(record);
      const result = commitEvents([validated]);
      return { id: result.ids[0], seq: result.seqs[0] };
    },

    appendBatch(records) {
      assertOpen();
      if (!Array.isArray(records)) throw invalid('appendBatch expects an array of records');
      if (records.length > MAX_TX_RECORDS) {
        throw invalid(`appendBatch accepts at most ${MAX_TX_RECORDS} records per transaction`);
      }
      let txBytes = 0;
      const validated = records.map((record) => {
        const ok = schema.validateRecord(record);
        txBytes += Buffer.byteLength(JSON.stringify(ok), 'utf8');
        if (txBytes > MAX_TX_BYTES) throw invalid('appendBatch transaction exceeds the maximum size');
        return ok;
      });
      if (validated.length === 0) return { ids: [], firstSeq: null, lastSeq: null };
      const result = commitEvents(validated);
      return {
        ids: result.ids,
        firstSeq: result.seqs[0],
        lastSeq: result.seqs[result.seqs.length - 1],
      };
    },

    searchCandidates(query, options = {}) {
      assertOpen();
      if (typeof query !== 'string' || Buffer.byteLength(query) > 1024) throw invalid('Invalid search query');
      const limit = options.limit === undefined ? 128 : options.limit;
      if (!Number.isInteger(limit) || limit < 1 || limit > 256) throw invalid('Invalid search limit');
      if (options.topics !== undefined && (!Array.isArray(options.topics) || options.topics.length > 256 ||
          !options.topics.every(t => typeof t === 'string' && Buffer.byteLength(t) <= 128))) throw invalid('Invalid search topics');
      if (options.accept !== undefined && typeof options.accept !== 'function') throw invalid('Invalid search filter');
      const counters = { bytesRead: 0, filesRead: 0 };
      const head = readHead(dir, scope, counters);
      if (!head) return { records: [], coverage: { complete: true, truncated: false }, ...counters };
      if (!head.searchRoot || head.searchRoot.version !== searchIndex.VERSION || head.searchRoot.seq !== head.seq) return { records: [], coverage: { complete: false, truncated: true, reason: 'index-rebuild-required' }, ...counters };
      const root = head.searchRoot;
      const pendingKey = JSON.stringify([root.epoch, root.seq, root.length, root.pending]);
      const pending = searchPendingCache && searchPendingCache.key === pendingKey ? searchPendingCache.items : null;
      const found = searchIndex.lookup(dir, root, query, counters, { ...options, pending });
      if (found.pending) searchPendingCache = { key: pendingKey, items: found.pending };
      else searchPendingCache = null;
      const segments = publishedSegments(head);
      const metadata = new Map([...head.segments, head.active].map(s => [s.file, s]));
      const readers = new Map();
      const cache = new Map();
      const groups = new Set();
      let related = null;
      const incomplete = () => { found.coverage = { complete: false, truncated: true, reason: 'read-budget-or-unresolved-link' }; };
      const fetch = (entry) => {
        if (cache.has(entry.seq)) return cache.get(entry.seq);
        const meta = metadata.get(entry.segment);
        if (!segments.has(entry.segment) || !meta || entry.seq < meta.firstSeq || entry.seq > meta.lastSeq ||
            !Number.isSafeInteger(entry.offset) || !Number.isSafeInteger(entry.length) ||
            entry.offset < 0 || entry.length < 1 || entry.offset + entry.length + 1 > meta.bytes) {
          throw corrupt('Search entry exceeds published journal bounds');
        }
        if ((!readers.has(entry.segment) && counters.filesRead >= 28) ||
            counters.bytesRead + entry.length > 3.5 * 1024 * 1024) return null;
        const record = readEntryRecord(entry, counters, readers);
        cache.set(entry.seq, record);
        return record;
      };
      try {
        const records = [];
        for (const entry of found.entries.slice(0, limit)) {
          const candidate = fetch(entry);
          if (!candidate) { incomplete(); break; }
          const key = searchIndex.linkKey(candidate, { id: candidate.id });
          if (groups.has(key)) continue;
          groups.add(key);
          if (!related) {
            if (counters.filesRead >= 28) { incomplete(); break; }
            try { related = searchIndex.openRelated(dir, root, counters, found.pending); }
            catch (err) {
              if (err.code !== 'SEARCH_BUDGET') throw err;
              incomplete(); break;
            }
          }
          let locators;
          try { locators = related.lookup(candidate); }
          catch (err) {
            if (err.code !== 'SEARCH_BUDGET') throw err;
            incomplete(); break;
          }
          if (!locators) { incomplete(); continue; }
          if (records.length + locators.length > limit) { incomplete(); continue; }
          const group = [];
          for (const locator of locators) {
            const record = fetch(locator);
            if (!record) break;
            if (searchIndex.linkKey(record, { id: record.id }) !== key) throw corrupt('Search link mismatch');
            group.push(record);
          }
          if (group.length !== locators.length) { incomplete(); continue; }
          records.push(...group);
        }
        if (found.entries.length > limit) found.coverage = { complete: false, truncated: true };
        return { records, coverage: found.coverage, ...counters };
      } finally {
        if (related) related.close();
        for (const reader of readers.values()) reader.close();
      }
    },

    get(id) {
      assertOpen();
      const counters = { bytesRead: 0, filesRead: 0 };
      const parsed = journal.parseId(scope, id);
      if (!parsed) return { record: null, bytesRead: 0, filesRead: 0 };
      const degraded = degradedStores.get(storeKey(dir));
      if (degraded) {
        let entry = null;
        try {
          entry = recovery.findVerifiedEntry({ dir, scope, seq: parsed.seq, id });
        } catch {
          entry = null;
        }
        if (!entry) return { record: null, bytesRead: 0, filesRead: 0 };
        const readers = new Map();
        try {
          const record = readEntryRecord(entry, counters, readers);
          return { record, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
        } catch {
          return { record: null, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
        } finally {
          for (const reader of readers.values()) reader.close();
        }
      }
      // The published head is the commit point: read it once for this
      // operation (its bytes and file open count toward the read accounting)
      // and serve nothing beyond its committed sequence.
      const head = readHead(dir, scope, counters);
      if (!head || parsed.seq > head.seq) {
        return { record: null, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
      }
      const page = indexPages.pageForSeq(parsed.seq);
      const doc = indexPages.readPage(dir, page, counters);
      if (!doc) return { record: null, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
      if (doc.scope !== scope) throw corrupt('learning index page scope does not match the store');
      const entry = doc.entries.find((candidate) => candidate && candidate.seq === parsed.seq && candidate.id === id);
      if (!entry) return { record: null, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
      if (!publishedSegments(head).has(entry.segment)) {
        throw corrupt(`learning index entry ${entry.seq} names a journal segment that is not published in head.json`);
      }
      const readers = new Map();
      try {
        const record = readEntryRecord(entry, counters, readers);
        return { record, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
      } finally {
        for (const reader of readers.values()) reader.close();
      }
    },

    count() {
      assertOpen();
      const degraded = degradedStores.get(storeKey(dir));
      if (degraded) return degraded.count;
      const head = readHead(dir, scope);
      return head ? head.count : 0;
    },

    list(options = {}) {
      assertOpen();
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw invalid('list expects an options object');
      }
      const limit = options.limit === undefined ? LIST_DEFAULT_LIMIT : options.limit;
      const after = options.after === undefined ? 0 : options.after;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > LIST_MAX_LIMIT) {
        throw invalid(`list limit must be an integer between 1 and ${LIST_MAX_LIMIT}`);
      }
      if (!Number.isSafeInteger(after) || after < 0) {
        throw invalid('list after must be a non-negative sequence number');
      }
      const degraded = degradedStores.get(storeKey(dir));
      if (degraded) {
        const counters = { bytesRead: 0, filesRead: 0 };
        const readers = new Map();
        const records = [];
        let lastSeq = after;
        let hasMore = false;
        try {
          recovery.scanVerifiedEntries({
            dir,
            scope,
            onEntry(entry) {
              if (!entry || !Number.isInteger(entry.seq) || entry.seq <= after) return false;
              if (records.length >= limit) {
                hasMore = true;
                return true;
              }
              try {
                records.push(readEntryRecord(entry, counters, readers));
                lastSeq = entry.seq;
              } catch {
                // Only independently verified entries stay visible in the degraded view.
              }
              return false;
            },
          });
        } finally {
          for (const reader of readers.values()) reader.close();
        }
        return {
          records,
          next: records.length > 0 && hasMore ? lastSeq : null,
          bytesRead: counters.bytesRead,
          filesRead: counters.filesRead,
        };
      }
      const counters = { bytesRead: 0, filesRead: 0 };
      // Read the published head once per operation (counted) and never serve
      // an entry beyond its committed sequence: pages written ahead of the
      // head by an interrupted publication stay hidden, while older committed
      // entries in the same rewritten page remain visible.
      const head = readHead(dir, scope, counters);
      if (!head || head.seq === 0 || after >= head.seq) {
        return { records: [], next: null, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
      }
      const headSeq = head.seq;
      const published = publishedSegments(head);
      const readers = new Map();
      const records = [];
      let lastSeq = after;
      let next = null;
      try {
        const lastPage = indexPages.pageForSeq(headSeq);
        let page = indexPages.pageForSeq(after + 1);
        while (records.length < limit && page <= lastPage) {
          const doc = indexPages.readPage(dir, page, counters);
          if (!doc) break;
          if (doc.scope !== scope) throw corrupt('learning index page scope does not match the store');
          const entries = doc.entries
            .filter((entry) => entry && Number.isInteger(entry.seq))
            .sort((a, b) => a.seq - b.seq);
          let beyondHead = false;
          for (const entry of entries) {
            if (entry.seq > headSeq) {
              beyondHead = true;
              break;
            }
            if (records.length >= limit) break;
            if (entry.seq <= lastSeq) continue;
            if (!published.has(entry.segment)) {
              throw corrupt(`learning index entry ${entry.seq} names a journal segment that is not published in head.json`);
            }
            records.push(readEntryRecord(entry, counters, readers));
            lastSeq = entry.seq;
          }
          if (records.length >= limit) {
            if (lastSeq < headSeq) next = lastSeq;
            break;
          }
          if (beyondHead || page >= lastPage) break;
          if (!indexPages.hasNextPage(dir, page + 1)) break;
          page += 1;
        }
      } finally {
        for (const reader of readers.values()) reader.close();
      }
      return { records, next, bytesRead: counters.bytesRead, filesRead: counters.filesRead };
    },

    verify() {
      assertOpen();
      const problems = journal.createProblems();
      const journalDir = path.join(dir, JOURNAL_DIR);
      const indexDir = path.join(dir, INDEX_DIR);
      let head = null;
      try {
        head = readHead(dir, scope);
      } catch (err) {
        problems.push(`head: ${err.message}`);
      }
      let names = [];
      let journalReachable = true;
      try {
        assertSafeStoreDir(dir);
        assertSafeNested(dir, journalDir, 'dir');
      } catch (err) {
        problems.push(`journal directory: ${err.message}`);
        journalReachable = false;
      }
      if (journalReachable) {
        if (fs.existsSync(journalDir)) {
          try {
            names = fs.readdirSync(journalDir).sort();
          } catch (err) {
            problems.push(`journal directory could not be read: ${err.message}`);
          }
        } else if (head && (head.seq > 0 || (head.active && head.active.events > 0))) {
          problems.push('journal directory is missing');
        }
      }
      const segmentNames = [];
      for (const name of names) {
        if (journal.segmentNumber(name) === null) problems.push(`unexpected file in journal: ${name}`);
        else segmentNames.push(name);
      }
      segmentNames.sort((a, b) => journal.segmentNumber(a) - journal.segmentNumber(b) || a.localeCompare(b));
      const expected = new Map();
      if (head) {
        for (const segment of head.segments || []) {
          if (
            !segment ||
            typeof segment !== 'object' ||
            typeof segment.file !== 'string' ||
            journal.segmentNumber(segment.file) === null
          ) {
            problems.push('head.json lists a malformed sealed segment');
            continue;
          }
          if (expected.has(segment.file)) problems.push(`head.json lists duplicate segment ${segment.file}`);
          expected.set(segment.file, { meta: segment, sealed: true });
        }
        if (head.active && typeof head.active.file === 'string' && journal.segmentNumber(head.active.file) !== null) {
          if (expected.has(head.active.file)) problems.push(`head.json lists active segment ${head.active.file} twice`);
          expected.set(head.active.file, { meta: head.active, sealed: false });
        }
      }
      for (const name of segmentNames) {
        if (head && !expected.has(name)) problems.push(`unexpected journal segment ${name}`);
      }
      for (const name of expected.keys()) {
        if (!segmentNames.includes(name)) problems.push(`missing journal segment ${name}`);
      }

      // Derived lookup pages are compared lazily against the verified journal
      // events one page at a time; the directory is streamed afterwards to
      // flag anything outside the canonical page range without holding the
      // complete page listing in memory.
      let indexReachable = true;
      try {
        assertSafeStoreDir(dir);
        assertSafeNested(dir, indexDir, 'dir');
      } catch (err) {
        problems.push(`index directory: ${err.message}`);
        indexReachable = false;
      }

      let pendingPage = 0;
      let pending = new Map();
      const comparePage = (page, entriesMap) => {
        if (!indexReachable) return;
        const name = indexPages.pageName(page);
        let doc;
        try {
          doc = indexPages.readPage(dir, page, null);
        } catch (err) {
          problems.push(`index page ${name} is malformed: ${err.message}`);
          return;
        }
        if (!doc) {
          problems.push(`index page ${name} is missing`);
          return;
        }
        if (doc.scope !== scope) {
          problems.push(`index page ${name} scope does not match the store`);
        }
        if (head && doc.generation > head.generation) {
          problems.push(`index page ${name} generation is ahead of head.json`);
        }
        const actual = new Map();
        for (const entry of doc.entries) actual.set(entry.seq, entry);
        for (const [seq, want] of entriesMap) {
          const got = actual.get(seq);
          if (!got) {
            problems.push(`index page ${name} is missing the entry for sequence ${seq}`);
            continue;
          }
          for (const field of ['id', 'segment', 'offset', 'length', 'checksum']) {
            if (got[field] !== want[field]) {
              problems.push(`index page ${name} entry ${seq} has a mismatched ${field}`);
            }
          }
        }
        for (const seq of actual.keys()) {
          if (!entriesMap.has(seq)) {
            problems.push(`index page ${name} has an unexpected entry for sequence ${seq}`);
          }
        }
      };

      let expectedSeq = 1;
      let prev = journal.GENESIS;
      let lastSeq = 0;
      let lastChecksum = journal.GENESIS;
      // Valid ids encode their sequence and sequence gaps/duplicates are
      // reported, so distinct records are counted without retaining every id
      // in memory (bounded working set for large histories).
      let distinctCount = 0;
      let lastDistinctSeq = 0;

      for (const name of segmentNames) {
        const file = path.join(journalDir, name);
        try {
          assertSafeNested(dir, file, 'file');
          const st = fs.lstatSync(file);
          if (!st.isFile()) {
            problems.push(`segment ${name} is not a plain file`);
            continue;
          }
          const published = head && expected.has(name) ? expected.get(name) : null;
          if (published && published.sealed && st.size !== published.meta.bytes) {
            problems.push(`${name}: segment length does not match head.json`);
            continue;
          }
          // Refuse oversized segments before streaming them: a published
          // sealed segment must have its exact published size; the active
          // segment may carry one interrupted transaction beyond its published
          // bytes; an unpublished segment is capped too.
          const maxBytes = published
            ? published.sealed
              ? published.meta.bytes
              : published.meta.bytes + MAX_SEGMENT_TAIL_BYTES
            : MAX_SEGMENT_TAIL_BYTES;
          if (st.size > maxBytes) {
            problems.push(`${name}: segment exceeds the maximum readable size`);
            continue;
          }
        } catch (err) {
          problems.push(`cannot read segment ${name}: ${err.message}`);
          continue;
        }
        let fileEvents = 0;
        let fileFirst = null;
        let fileLast = null;
        let scan;
        try {
          scan = journal.scanSegment(
            file,
            (text, meta) => {
              const lineOffset = meta.offset;
              const lineBytes = meta.length;
              if (meta.oversized) {
                problems.push(`${name}: event line exceeds the maximum size`);
                return;
              }
              if (text.trim() === '') {
                problems.push(`${name} has an empty event line`);
                return;
              }
              let event;
              try {
                event = journal.parseEventLine(text);
              } catch (err) {
                problems.push(`${name}: ${err.message}`);
                return;
              }
              const seqLabel = Number.isInteger(event.seq) ? event.seq : 'unknown';
              if (event.schema !== SCHEMA) problems.push(`${name}: unsupported event schema at seq ${seqLabel}`);
              if (event.type !== 'record') problems.push(`${name}: unknown event type at seq ${seqLabel}`);
              if (!Number.isInteger(event.seq) || event.seq < 1) {
                problems.push(`${name}: invalid sequence number`);
              } else {
                if (event.seq !== expectedSeq) {
                  problems.push(`${name}: sequence gap or duplicate (expected ${expectedSeq}, found ${event.seq})`);
                }
                expectedSeq = event.seq + 1;
                if (typeof event.id === 'string' && typeof event.checksum === 'string') {
                  const page = indexPages.pageForSeq(event.seq);
                  if (page >= pendingPage) {
                    if (pendingPage !== 0 && page !== pendingPage) {
                      comparePage(pendingPage, pending);
                      pending = new Map();
                    }
                    pendingPage = page;
                    pending.set(event.seq, {
                      seq: event.seq,
                      id: event.id,
                      segment: name,
                      offset: lineOffset,
                      length: lineBytes,
                      checksum: event.checksum,
                    });
                  }
                }
              }
              if (event.prev !== prev) problems.push(`${name}: broken checksum link at seq ${seqLabel}`);
              prev = event.checksum;
              const parsed = journal.parseId(scope, event.id);
              if (!parsed) problems.push(`${name}: invalid ${scope} record id at seq ${seqLabel}`);
              else if (parsed.seq !== event.seq) problems.push(`${name}: record id does not match its sequence at seq ${seqLabel}`);
              if (event.type === 'record') {
                if (!event.record || event.record.schema !== RECORD_SCHEMA) {
                  problems.push(`${name}: record schema is invalid at seq ${seqLabel}`);
                } else {
                  try {
                    schema.validateRecord(event.record);
                  } catch (err) {
                    problems.push(`${name}: invalid record at seq ${seqLabel}: ${err.message}`);
                  }
                }
                if (
                  parsed &&
                  parsed.seq === event.seq &&
                  event.seq > lastDistinctSeq
                ) {
                  distinctCount += 1;
                  lastDistinctSeq = event.seq;
                }
              }
              if (Number.isInteger(event.seq)) lastSeq = event.seq;
              lastChecksum = event.checksum;
              fileEvents += 1;
              if (fileFirst === null) fileFirst = event.seq;
              fileLast = event.seq;
            },
            { hash: true },
          );
        } catch (err) {
          problems.push(`cannot read segment ${name}: ${err.message}`);
          continue;
        }
        const fileHash = scan.sha256;
        if (scan.tornTail) problems.push(`${name} has a torn tail (incomplete final line)`);
        const committedBytes = scan.committedBytes;
        if (head && expected.has(name)) {
          const { meta, sealed } = expected.get(name);
          if (meta.bytes !== undefined && meta.bytes !== committedBytes) {
            problems.push(`${name}: segment length does not match head.json`);
          }
          if (meta.events !== undefined && meta.events !== fileEvents) {
            problems.push(`${name}: segment event count does not match head.json`);
          }
          if (meta.firstSeq !== undefined && meta.firstSeq !== fileFirst) {
            problems.push(`${name}: segment first sequence does not match head.json`);
          }
          if (meta.lastSeq !== undefined && meta.lastSeq !== fileLast) {
            problems.push(`${name}: segment last sequence does not match head.json`);
          }
          if (sealed && typeof meta.sha256 === 'string' && meta.sha256 !== fileHash) {
            problems.push(`${name}: segment checksum does not match head.json`);
          }
        }
      }

      if (indexReachable) {
        if (pendingPage !== 0) comparePage(pendingPage, pending);
        let indexDirHandle = null;
        try {
          try {
            indexDirHandle = fs.opendirSync(indexDir);
          } catch (err) {
            if (err.code !== 'ENOENT') {
              problems.push(`index directory could not be read: ${err.message}`);
            }
          }
          if (indexDirHandle) {
            const lastPage = lastSeq > 0 ? indexPages.pageForSeq(lastSeq) : 0;
            for (let entry = indexDirHandle.readSync(); entry !== null; entry = indexDirHandle.readSync()) {
              const name = entry.name;
              const match = /^page-(\d{6,})\.json$/.exec(name);
              const page = match ? Number(match[1]) : 0;
              if (match === null || indexPages.pageName(page) !== name) {
                problems.push(`unexpected file in index: ${name}`);
              } else if (page < 1 || page > lastPage) {
                problems.push(`unexpected index page ${name}`);
              }
            }
          }
        } finally {
          if (indexDirHandle) indexDirHandle.closeSync();
        }
      }

      if (head) {
        if (head.seq !== lastSeq) {
          problems.push(`head.json sequence ${head.seq} does not match the journal sequence ${lastSeq}`);
        }
        if (head.seq > 0 && head.lastChecksum !== lastChecksum) {
          problems.push('head.json checksum link does not match the journal');
        }
        if (head.count !== distinctCount) {
          problems.push(`head.json count ${head.count} does not match ${distinctCount} distinct records`);
        }
      } else if (segmentNames.length > 0) {
        problems.push('head.json is missing for a non-empty journal');
      }
      if (head && head.searchRoot) {
        try {
          if (head.searchRoot.seq !== head.seq) throw corrupt('Search root sequence does not match head');
          searchIndex.verify(dir, head.searchRoot, onEntry => recovery.scanVerifiedEntries({ dir, scope, onEntry }));
        } catch (err) {
          problems.push('search index: ' + err.message);
        }
      }
      const ok = problems.total === 0;
      if (ok) {
        clearCorrupt(dir);
        degradedStores.delete(storeKey(dir));
      } else {
        markCorrupt(dir);
      }
      return { ok, problems: problems.list() };
    },

    recover() {
      assertOpen();
      if (!fs.existsSync(dir)) return { ok: true, rebuilt: false, problems: [] };
      assertFreshWritableRoot();
      assertSafeStoreDir(dir);
      return withStoreLock(dir, () => {
        let head = null;
        try {
          head = readHead(dir, scope);
        } catch (err) {
          if (err && (err.code === 'LEARNING_UNSUPPORTED_VERSION' || err.code === 'LEARNING_UNSAFE')) throw err;
          if (!err || err.code !== 'LEARNING_CORRUPT') throw err;
          head = null;
        }
        const result = recovery.recoverStore({ dir, scope, head });
        if (!result.ok) {
          markCorrupt(dir);
          degradedStores.set(storeKey(dir), { count: result.readableCount || 0 });
          writeRecoveryMarker(dir, scope, result.problems);
          return { ok: false, rebuilt: false, problems: result.problems };
        }
        if (result.head) {
          let root = null;
          let batch = [];
          const flush = () => {
            if (!batch.length) return;
            root = searchIndex.append(dir, root, batch, batch[batch.length - 1].entry.seq);
            batch = [];
          };
          const scanned = recovery.scanVerifiedEntries({ dir, scope, onEntry(entry, record) {
            batch.push({ entry, record });
            if (batch.length >= 128) flush();
          } });
          if (scanned.problems.length) throw corrupt('Search index rebuild failed');
          flush();
          result.head.searchRoot = root;
          writeHead(dir, result.head);
        }
        if (result.head) readHead(dir, scope);
        clearRecoveryMarker(dir);
        clearCorrupt(dir);
        degradedStores.delete(storeKey(dir));
        return {
          ok: true,
          rebuilt: Boolean(result.rebuilt) || Boolean(result.head),
          problems: result.problems,
        };
      });
    },

    migrate() {
      assertOpen();
      if (!fs.existsSync(dir)) {
        return { migrated: false, from: null, to: VERSION, backup: null };
      }
      assertFreshWritableRoot();
      assertSafeStoreDir(dir);
      return withStoreLock(dir, () => {
        if (isCorrupt(dir)) {
          throw recoveryRequired('learning store corruption was detected; recovery is required before migration');
        }
        if (recoveryMarkerBlocks(dir)) {
          throw recoveryRequired('learning store has an unresolved recovery marker; recovery is required before migration');
        }
        const head = readHead(dir, scope);
        if (!head) {
          const journalDir = path.join(dir, JOURNAL_DIR);
          if (fs.existsSync(journalDir)) {
            assertSafeNested(dir, journalDir, 'dir');
            const stray = fs
              .readdirSync(journalDir)
              .filter((name) => journal.segmentNumber(name) !== null);
            if (stray.length > 0) {
              throw recoveryRequired('a learning journal exists without head.json; recovery is required before migration');
            }
          }
          return { migrated: false, from: null, to: VERSION, backup: null };
        }
        if (!schema.isSupportedVersion(head.version) || head.version > VERSION) {
          throw unsupported('learning head.json version is not supported by this build');
        }
        if (head.version === VERSION) {
          return { migrated: false, from: head.version, to: VERSION, backup: null };
        }
        const inspected = recovery.inspectJournal({ dir, scope, head });
        if (!inspected.head || inspected.problems.length > 0) {
          markCorrupt(dir);
          throw corrupt('learning journal failed validation; migration refused without rewriting history');
        }
        let target = `${dir}.migration-${head.version}-to-${VERSION}`;
        if (fs.existsSync(target)) {
          target = `${target}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        }
        const made = backup.writeBackup({ dir, scope, head, target });
        writeHead(dir, {
          ...head,
          version: VERSION,
          generation: head.generation + 1,
          updatedAt: new Date().toISOString(),
        });
        return { migrated: true, from: head.version, to: VERSION, backup: made.path };
      });
    },

    backup(targetDir) {
      assertOpen();
      if (!fs.existsSync(dir)) {
        return backup.writeBackup({ dir, scope, head: null, target: targetDir });
      }
      assertSafeStoreDir(dir);
      return withStoreLock(dir, () => {
        const head = readHead(dir, scope);
        try {
          return backup.writeBackup({ dir, scope, head, target: targetDir });
        } catch (err) {
          if (err && err.code === 'LEARNING_RECOVERY_REQUIRED') markCorrupt(dir);
          throw err;
        }
      });
    },

    close() {
      closed = true;
    },
  };

  return handle;
}

function open(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw invalid('open expects an options object');
  }
  const scope = options.scope;
  const dir = schema.storeDir(options);
  try {
    readHead(dir, scope);
  } catch (err) {
    if (!err || err.code !== 'LEARNING_CORRUPT') throw err;
  }
  let rotateBytes = DEFAULT_ROTATE_BYTES;
  if (options.rotateBytes !== undefined) {
    if (
      !Number.isInteger(options.rotateBytes) ||
      options.rotateBytes <= 0 ||
      options.rotateBytes > MAX_SEGMENT_BYTES
    ) {
      throw invalid(`rotateBytes must be a positive integer no larger than ${MAX_SEGMENT_BYTES}`);
    }
    rotateBytes = options.rotateBytes;
  }
  return createHandle({ scope, dir, rotateBytes });
}

// Inspect only published metadata. No lock, recovery marker or directory is created.
function inspectMonitorStore(options) {
  const scope = options.scope;
  const dir = schema.storeDir(options);
  const counters = { bytesRead: 0, filesRead: 0, monitorDigest: true };
  const head = readHead(dir, scope, counters);
  if (!head) {
    if (fs.existsSync(path.join(dir, JOURNAL_DIR))) throw corrupt('learning journal has no published head');
    return { dir, head: null, segments: [], fingerprint: 'missing', bytesRead: 0 };
  }
  const segments = [...head.segments, head.active].map((segment) => {
    const file = path.join(dir, JOURNAL_DIR, segment.file);
    assertSafeNested(dir, file, 'file');
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size !== segment.bytes) throw corrupt('learning journal size differs from its head');
    return { ...segment, stamp: [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(':') };
  });
  return { dir, head, segments, fingerprint: counters.digest, bytesRead: counters.bytesRead };
}

// Replay only the committed suffix. A cursor is accepted only after the caller
// has checked the previous segment identities against inspectMonitorStore.
function readMonitorSuffix(info, cursor, visit) {
  if (!info.head) return { cursor: null, bytesRead: 0 };
  let seq = cursor ? cursor.seq : 0;
  let checksum = cursor ? cursor.checksum : journal.GENESIS;
  let bytesRead = 0;
  let result = cursor;
  for (const segment of info.segments) {
    if (segment.lastSeq <= seq) continue;
    const offset = cursor && cursor.file === segment.file ? cursor.offset : 0;
    const file = path.join(info.dir, JOURNAL_DIR, segment.file);
    assertSafeNested(info.dir, file, 'file');
    const fd = fs.openSync(file, 'r');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let position = offset;
    let lineStart = offset;
    let pieces = [];
    let length = 0;
    const hash = offset === 0 && segment.sha256 ? crypto.createHash('sha256') : null;
    try {
      while (position < segment.bytes) {
        const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, segment.bytes - position), position);
        if (!n) throw corrupt('learning journal is truncated');
        const data = chunk.subarray(0, n);
        if (hash) hash.update(data);
        bytesRead += n;
        let start = 0;
        while (start < n) {
          const newline = data.indexOf(10, start);
          const end = newline < 0 ? n : newline;
          length += end - start;
          if (length > journal.MAX_EVENT_BYTES) throw corrupt('learning journal event exceeds its bound');
          pieces.push(Buffer.from(data.subarray(start, end)));
          if (newline < 0) break;
          const event = journal.parseEventLine(Buffer.concat(pieces, length).toString('utf8'));
          const parsed = journal.parseId(info.head.scope, event.id);
          if (event.schema !== SCHEMA || event.type !== 'record' || event.seq !== seq + 1 ||
              !parsed || parsed.seq !== event.seq || event.prev !== checksum) {
            throw corrupt('learning journal sequence or checksum link is invalid');
          }
          schema.validateRecord(event.record);
          seq = event.seq;
          checksum = event.checksum;
          lineStart = position + newline + 1;
          visit({ id: event.id, ...event.record });
          pieces = [];
          length = 0;
          start = newline + 1;
        }
        position += n;
      }
      if (length || lineStart !== segment.bytes || seq !== segment.lastSeq ||
          (hash && hash.digest('hex') !== segment.sha256)) throw corrupt('learning journal segment is damaged');
      result = { file: segment.file, offset: segment.bytes, seq, checksum };
    } finally {
      fs.closeSync(fd);
    }
  }
  if (seq !== info.head.seq || checksum !== info.head.lastChecksum) throw corrupt('learning journal does not match its head');
  return { cursor: result, bytesRead };
}
module.exports = {
  SCHEMA,
  RECORD_SCHEMA,
  VERSION,
  SUPPORTED_VERSIONS,
  SCOPES,
  ID_PREFIX,
  storeDir(options) {
    return schema.storeDir(options);
  },
  open,
  inspectMonitorStore,
  readMonitorSuffix,
  verifyBackup(dir, options) {
    return backup.verifyBackup(dir, options);
  },
};
