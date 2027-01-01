'use strict';

// Phase 03, p03t3 — deterministic inspection and recovery for a learning store
// (D-001, D-004). The journal is the sole authority: every segment is streamed
// in bounded chunks, only checksum-verified events with valid records are
// indexed, and the derived head and lookup pages are rebuilt from those events
// alone. An interrupted final tail is quarantined under <store>/recovery/
// before the active segment is trimmed to its last committed transaction.
// Sealed segments are never rewritten and corrupt interior evidence stays in
// place so verification keeps reporting it.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const schema = require('./learning-schema.js');
const journal = require('./learning-journal.js');
const indexPages = require('./learning-index.js');
const fsx = require('./fsx.js');
const paths = require('./paths.js');

const { SCHEMA, RECORD_SCHEMA, VERSION } = schema;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const { MAX_TX_RECORDS, MAX_SEGMENT_BYTES, MAX_HEAD_WRITE_BYTES } = journal;
const JOURNAL_DIR = 'journal';
const INDEX_DIR = 'index';
const RECOVERY_DIR = 'recovery';

function recoveryError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const unsafe = (message) => recoveryError('LEARNING_UNSAFE', message);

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

// Streams the journal and returns the derived segment/head metadata, the
// number of verified committed records and every integrity problem found.
// Working memory stays bounded: verified entries are never accumulated, only
// the current transaction (at most MAX_TX_RECORDS entries) is held until it
// completes, and an optional onEntry(entry) callback receives each committed
// entry in sequence order (return true to stop the scan early). Never writes.
function inspectJournal({ dir, scope, head, onEntry }) {
  const problems = journal.createProblems();
  const segmentInfos = [];
  const journalDir = path.join(dir, JOURNAL_DIR);
  let readableCount = 0;
  let stopped = false;

  let journalStat = null;
  try {
    journalStat = fs.lstatSync(journalDir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (!journalStat) {
    if (head && (head.seq > 0 || (head.active && head.active.events > 0))) {
      problems.push('journal directory is missing');
    }
    return { problems: problems.list(), segmentInfos, head: null, readableCount };
  }
  assertSafeStoreDir(dir);
  assertSafeNested(dir, journalDir, 'dir');
  if (!journalStat.isDirectory()) {
    problems.push('journal path is not a plain directory');
    return { problems: problems.list(), segmentInfos, head: null, readableCount };
  }

  const names = fs.readdirSync(journalDir).sort();
  const segmentNames = [];
  for (const name of names) {
    if (journal.segmentNumber(name) === null) {
      problems.push(`unexpected file in journal: ${name}`);
      continue;
    }
    segmentNames.push(name);
  }
  segmentNames.sort((a, b) => journal.segmentNumber(a) - journal.segmentNumber(b) || a.localeCompare(b));

  if (segmentNames.length === 0) {
    if (head && (head.seq > 0 || (head.active && head.active.events > 0))) {
      problems.push('journal directory holds no segments');
    }
    return { problems: problems.list(), segmentInfos, head: null, readableCount };
  }

  const published = new Map();
  if (head) {
    for (const segment of head.segments || []) {
      if (segment && typeof segment.file === 'string') {
        published.set(segment.file, { meta: segment, sealed: true });
      }
    }
    if (head.active && typeof head.active.file === 'string') {
      published.set(head.active.file, { meta: head.active, sealed: false });
    }
  }
  const activeMeta = head && head.active ? head.active : null;
  const segmentNameSet = new Set(segmentNames);
  for (const name of published.keys()) {
    if (!segmentNameSet.has(name)) problems.push(`missing journal segment ${name}`);
  }

  let expectedSeq = 1;
  let lastSeq = 0;
  let lastChecksum = journal.GENESIS;
  let prev = journal.GENESIS;
  let prevKnown = true;
  const lastSegmentName = segmentNames[segmentNames.length - 1];

  for (const name of segmentNames) {
    const file = path.join(journalDir, name);
    assertSafeNested(dir, file, 'file');
    let st;
    try {
      st = fs.lstatSync(file);
    } catch (err) {
      if (err.code === 'ENOENT') {
        problems.push(`missing journal segment ${name}`);
        continue;
      }
      throw err;
    }
    if (!st.isFile()) {
      problems.push(`segment ${name} is not a plain file`);
      continue;
    }
    if (st.size > MAX_SEGMENT_BYTES) {
      problems.push(`segment ${name} exceeds the maximum readable size`);
      continue;
    }

    let fileEvents = 0;
    let fileFirst = null;
    let fileLast = null;
    let prefixEvents = 0;
    let prefixFirst = null;
    let prefixLast = null;
    let prefixLastEnd = null;
    let prefixLastChecksum = null;
    let crossedPublishedBoundary = false;
    let pending = null;
    let trailingIncompleteOffset = null;

    const commitPending = () => {
      const items = pending.items;
      pending = null;
      for (const item of items) {
        if (item.entry) {
          readableCount += 1;
          if (onEntry && onEntry(item.entry, item.record) === true) {
            stopped = true;
            return;
          }
        }
        fileEvents += 1;
        if (fileFirst === null) fileFirst = item.seq;
        fileLast = item.seq;
        if (item.seq >= lastSeq) {
          lastSeq = item.seq;
          lastChecksum = item.checksum;
        }
        if (activeMeta && name === activeMeta.file) {
          if (item.end <= activeMeta.bytes) {
            prefixEvents += 1;
            if (prefixFirst === null) prefixFirst = item.seq;
            prefixLast = item.seq;
            prefixLastEnd = item.end;
            prefixLastChecksum = item.checksum;
          }
          if (item.offset < activeMeta.bytes && item.end > activeMeta.bytes) {
            crossedPublishedBoundary = true;
          }
        }
      }
    };

    let scan;
    try {
      scan = journal.scanSegment(
        file,
        (text, meta) => {
          if (stopped) return;
          if (meta.oversized) {
            problems.push(`${name}: event line exceeds the maximum size`);
            if (pending) problems.push(`${name}: incomplete transaction before a damaged line`);
            pending = null;
            prevKnown = false;
            return;
          }
          if (text.trim() === '') {
            problems.push(`${name} has an empty event line`);
            if (pending) problems.push(`${name}: incomplete transaction before an empty line`);
            pending = null;
            prevKnown = false;
            return;
          }
          let event;
          try {
            event = journal.parseEventLine(text);
          } catch (err) {
            problems.push(`${name}: ${err.message}`);
            if (pending) problems.push(`${name}: incomplete transaction before a damaged event`);
            pending = null;
            prevKnown = false;
            return;
          }
          const seqLabel = Number.isInteger(event.seq) ? event.seq : 'unknown';
          if (prevKnown && event.prev !== prev) {
            problems.push(`${name}: broken checksum link at seq ${seqLabel}`);
          }
          let eventOk = true;
          if (event.schema !== SCHEMA) {
            problems.push(`${name}: unsupported event schema at seq ${seqLabel}`);
            eventOk = false;
          }
          if (event.type !== 'record') {
            problems.push(`${name}: unknown event type at seq ${seqLabel}`);
            eventOk = false;
          }
          if (!Number.isInteger(event.seq) || event.seq < 1) {
            problems.push(`${name}: invalid sequence number`);
            eventOk = false;
          }
          const parsedId = journal.parseId(scope, event.id);
          if (!parsedId) {
            problems.push(`${name}: invalid ${scope} record id at seq ${seqLabel}`);
            eventOk = false;
          } else if (parsedId.seq !== event.seq) {
            problems.push(`${name}: record id does not match its sequence at seq ${seqLabel}`);
            eventOk = false;
          }
          let recordOk = true;
          if (!event.record || event.record.schema !== RECORD_SCHEMA) {
            problems.push(`${name}: record schema is invalid at seq ${seqLabel}`);
            recordOk = false;
          } else {
            try {
              schema.validateRecord(event.record);
            } catch (err) {
              problems.push(`${name}: invalid record at seq ${seqLabel}: ${err.message}`);
              recordOk = false;
            }
          }
          const txOk =
            typeof event.tx === 'string' &&
            event.tx.length > 0 &&
            Number.isInteger(event.txIndex) &&
            event.txIndex >= 0 &&
            Number.isInteger(event.txSize) &&
            event.txSize >= 1 &&
            event.txSize <= MAX_TX_RECORDS &&
            event.txIndex < event.txSize;
          if (!txOk) {
            problems.push(`${name}: transaction metadata is invalid at seq ${seqLabel}`);
            eventOk = false;
          }
          const digestOk = typeof event.checksum === 'string' && DIGEST_RE.test(event.checksum);
          if (!eventOk) {
            if (pending) problems.push(`${name}: incomplete transaction before an invalid event`);
            pending = null;
            prev = digestOk ? event.checksum : prev;
            prevKnown = digestOk;
            if (Number.isInteger(event.seq) && event.seq >= expectedSeq) expectedSeq = event.seq + 1;
            return;
          }
          if (event.seq !== expectedSeq) {
            problems.push(`${name}: sequence gap or duplicate (expected ${expectedSeq}, found ${event.seq})`);
          }
          if (event.seq <= lastSeq) {
            problems.push(`${name}: duplicate sequence ${event.seq}`);
            prev = event.checksum;
            prevKnown = true;
            return;
          }
          if (pending && pending.tx !== event.tx) {
            problems.push(`${name}: incomplete transaction before seq ${event.seq}`);
            pending = null;
          }
          if (!pending) pending = { tx: event.tx, txSize: event.txSize, items: [] };
          if (event.txSize !== pending.txSize || event.txIndex !== pending.items.length) {
            problems.push(`${name}: transaction sequence is invalid at seq ${event.seq}`);
            pending = null;
            prev = event.checksum;
            prevKnown = true;
            expectedSeq = event.seq + 1;
            return;
          }
          const entry = recordOk
            ? {
                seq: event.seq,
                id: event.id,
                segment: name,
                offset: meta.offset,
                length: meta.length,
                checksum: event.checksum,
              }
            : null;
          pending.items.push({
            seq: event.seq,
            checksum: event.checksum,
            offset: meta.offset,
            end: meta.offset + meta.length + 1,
            entry,
            record: event.record,
          });
          prev = event.checksum;
          prevKnown = true;
          expectedSeq = event.seq + 1;
          if (pending.items.length === pending.txSize) commitPending();
        },
        { hash: true, shouldStop: onEntry ? () => stopped : undefined },
      );
    } catch (err) {
      if (stopped) break;
      throw err;
    }
    if (stopped || scan.stopped) {
      stopped = true;
      break;
    }

    if (pending) {
      trailingIncompleteOffset = pending.items.length > 0 ? pending.items[0].offset : scan.committedBytes;
      pending = null;
    }

    // The published prefix must match the head exactly before any tail can be
    // repaired or any derived state can be rebuilt.
    const pub = published.get(name);
    if (pub && pub.sealed) {
      const meta = pub.meta;
      if (scan.size !== meta.bytes) problems.push(`${name}: segment length does not match head.json`);
      if (scan.sha256 !== meta.sha256) problems.push(`${name}: segment checksum does not match head.json`);
      if (fileEvents !== meta.events) problems.push(`${name}: segment event count does not match head.json`);
      if (fileFirst !== meta.firstSeq) problems.push(`${name}: segment first sequence does not match head.json`);
      if (fileLast !== meta.lastSeq) problems.push(`${name}: segment last sequence does not match head.json`);
    } else if (pub && !pub.sealed && activeMeta) {
      if (scan.size < activeMeta.bytes) {
        problems.push(`${name}: published active bytes are missing (truncated)`);
      }
      if (
        crossedPublishedBoundary ||
        prefixEvents !== activeMeta.events ||
        prefixFirst !== activeMeta.firstSeq ||
        prefixLast !== activeMeta.lastSeq ||
        prefixLastEnd !== activeMeta.bytes
      ) {
        problems.push(`${name}: published prefix does not match head.json`);
      }
      if (activeMeta.lastSeq !== head.seq) {
        problems.push(`${name}: published active sequence does not match head.json`);
      }
      if (
        head.seq > 0 &&
        activeMeta.lastSeq === head.seq &&
        prefixLast === activeMeta.lastSeq &&
        prefixLastChecksum !== head.lastChecksum
      ) {
        problems.push(`${name}: published checksum link does not match head.json`);
      }
    }

    segmentInfos.push({
      file: name,
      firstSeq: fileFirst,
      lastSeq: fileLast,
      events: fileEvents,
      committedBytes: scan.committedBytes,
      size: scan.size,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      sha256: scan.sha256,
      tornTail: scan.tornTail,
      trailingIncompleteOffset,
      repairOffset: null,
      bytes: null,
      emptyUnpublished: fileEvents === 0 && scan.size === 0 && !published.has(name),
    });
  }

  if (stopped) {
    return { problems: problems.list(), segmentInfos, head: null, readableCount, stopped: true };
  }

  // Decide which interrupted tails are repairable. Only the final segment may
  // be trimmed, and only when the published prefix already matched the head.
  // Sealed segments are immutable evidence and any damage there is reported
  // and left in place.
  for (const info of segmentInfos) {
    const isLast = info.file === lastSegmentName;
    const torn = info.tornTail;
    const incomplete = info.trailingIncompleteOffset;
    const pub = published.get(info.file);
    if (!isLast) {
      if (torn) problems.push(`${info.file} has a torn tail (incomplete final line)`);
      if (incomplete !== null) problems.push(`${info.file} has an incomplete trailing transaction`);
      info.bytes = info.committedBytes;
      continue;
    }
    if (pub && pub.sealed) {
      if (torn || incomplete !== null) {
        problems.push(`${info.file} has an unterminated tail in a sealed segment`);
      }
      info.bytes = info.committedBytes;
      continue;
    }
    if (torn || incomplete !== null) {
      const offsets = [];
      if (torn) offsets.push(torn.offset);
      if (incomplete !== null) offsets.push(incomplete);
      const repairOffset = Math.min(...offsets);
      if (pub && !pub.sealed && repairOffset < pub.meta.bytes) {
        problems.push(`${info.file}: published bytes are missing or damaged; repair refused`);
        info.bytes = info.committedBytes;
        continue;
      }
      if (repairOffset < info.size) {
        info.repairOffset = repairOffset;
        info.bytes = repairOffset;
      } else {
        problems.push(`${info.file} has an unterminated tail`);
        info.bytes = info.committedBytes;
      }
      continue;
    }
    info.bytes = info.size;
  }

  const usable = segmentInfos.filter((info) => info.events > 0 && info.firstSeq !== null);
  if (usable.length === 0) {
    problems.push('journal holds no verified events');
    return { problems: problems.list(), segmentInfos, head: null, readableCount: 0 };
  }
  const activeInfo = usable[usable.length - 1];
  const segments = usable
    .slice(0, -1)
    .map((info) => ({
      file: info.file,
      firstSeq: info.firstSeq,
      lastSeq: info.lastSeq,
      events: info.events,
      bytes: info.bytes,
      sha256: info.sha256,
    }));
  // Keep published sealed segments that are missing from disk in the derived
  // head so verification and writers continue to see the incomplete history.
  const scannedFiles = new Set(segmentInfos.map((info) => info.file));
  for (const oldSegment of head ? head.segments || [] : []) {
    if (
      oldSegment &&
      typeof oldSegment.file === 'string' &&
      !scannedFiles.has(oldSegment.file) &&
      !segments.some((segment) => segment.file === oldSegment.file)
    ) {
      segments.push({ ...oldSegment });
    }
  }
  segments.sort(
    (a, b) => (journal.segmentNumber(a.file) || 0) - (journal.segmentNumber(b.file) || 0) || a.file.localeCompare(b.file),
  );

  const generation = (head && Number.isInteger(head.generation) && head.generation >= 0 ? head.generation : 0) + 1;
  const version = head && schema.isSupportedVersion(head.version) ? head.version : VERSION;
  const nextHead = {
    schema: SCHEMA,
    version,
    scope,
    generation,
    seq: lastSeq,
    count: readableCount,
    lastChecksum: lastSeq > 0 ? lastChecksum : journal.GENESIS,
    active: {
      file: activeInfo.file,
      firstSeq: activeInfo.firstSeq,
      lastSeq: activeInfo.lastSeq,
      events: activeInfo.events,
      bytes: activeInfo.bytes,
    },
    segments,
    updatedAt: new Date().toISOString(),
  };
  return {
    problems: problems.list(),
    segmentInfos,
    head: problems.total === 0 ? nextHead : null,
    readableCount,
  };
}

// Copies the damaged trailing bytes [offset, size) into a new file under
// <store>/recovery/ (never overwriting an earlier damage record) and trims the
// active segment to `offset` with the verified committed prefix intact.
function quarantineTail(dir, file, offset, size) {
  const recoveryDir = path.join(dir, RECOVERY_DIR);
  assertSafeStoreDir(dir);
  assertSafeNested(dir, recoveryDir, 'dir');
  fs.mkdirSync(recoveryDir, { recursive: true });
  assertSafeNested(dir, recoveryDir, 'dir');

  const base = path.basename(file);
  let dest = null;
  let fd = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = path.join(
      recoveryDir,
      `${base}.${Date.now()}-${crypto.randomBytes(4).toString('hex')}.damaged`,
    );
    assertSafeNested(dir, candidate, 'file');
    try {
      fd = fs.openSync(candidate, 'wx', 0o600);
      dest = candidate;
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  if (dest === null) throw recoveryError('LEARNING_RECOVERY_REQUIRED', 'could not allocate a damage record path');
  try {
    const srcFd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.allocUnsafe(64 * 1024);
      let position = offset;
      while (position < size) {
        const n = fs.readSync(srcFd, buf, 0, Math.min(buf.length, size - position), position);
        if (n === 0) break;
        let written = 0;
        while (written < n) written += fs.writeSync(fd, buf, written, n - written);
        position += n;
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(srcFd);
    }
  } finally {
    fs.closeSync(fd);
  }
  fsx.retryBusy(() => {
    const fd2 = fs.openSync(file, 'r+');
    try {
      fs.ftruncateSync(fd2, offset);
      fs.fsyncSync(fd2);
    } finally {
      fs.closeSync(fd2);
    }
  });
}

// Re-streams the verified journal lines and writes the derived lookup pages one
// page at a time (at most PAGE_SIZE entries held), after removing publication
// debris and stale pages (safe plain files only). Called only after a clean
// inspection under the same store lock; every segment must still match the
// identity observed during inspection before any index file changes.
function rebuildIndexFromJournal({ dir, scope, generation, infos, lastSeq }) {
  assertSafeStoreDir(dir);
  const indexDir = path.join(dir, INDEX_DIR);
  assertSafeNested(dir, indexDir, 'dir');
  fs.mkdirSync(indexDir, { recursive: true });
  assertSafeNested(dir, indexDir, 'dir');

  for (const info of infos) {
    const file = path.join(dir, JOURNAL_DIR, info.file);
    assertSafeNested(dir, file, 'file');
    let st;
    try {
      st = fs.lstatSync(file);
    } catch {
      throw recoveryError('LEARNING_CORRUPT', `journal segment ${info.file} changed during recovery rebuild`);
    }
    if (!st.isFile() || st.isSymbolicLink() || st.nlink > 1) {
      throw unsafe('unsafe learning journal segment; refused');
    }
    const unchanged =
      info.repairOffset !== null
        ? st.size === info.bytes
        : st.size === info.size && st.mtimeMs === info.mtimeMs && st.ctimeMs === info.ctimeMs;
    if (!unchanged) {
      throw recoveryError('LEARNING_CORRUPT', `journal segment ${info.file} changed during recovery rebuild`);
    }
  }

  const lastPage = indexPages.pageForSeq(lastSeq);

  // Stream the index directory instead of materialising every expected page
  // name: a canonical page within 1..lastPage is about to be rewritten and
  // anything else is stale publication debris.
  let indexDirHandle = null;
  try {
    indexDirHandle = fs.opendirSync(indexDir);
    for (let entry = indexDirHandle.readSync(); entry !== null; entry = indexDirHandle.readSync()) {
      const name = entry.name;
      const abs = path.join(indexDir, name);
      let st;
      try {
        st = fs.lstatSync(abs);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        throw unsafe('unsafe learning index entry; refused');
      }
      if (paths.unsafePath(dir, abs, 'file')) throw unsafe('unsafe learning index entry; refused');
      const match = /^page-(\d{6,})\.json$/.exec(name);
      const page = match ? Number(match[1]) : 0;
      const canonical = match !== null && indexPages.pageName(page) === name;
      if (!canonical || page < 1 || page > lastPage) {
        fsx.retryBusy(() => fs.rmSync(abs, { force: true }));
      }
    }
  } finally {
    if (indexDirHandle) indexDirHandle.closeSync();
  }

  let currentPage = 0;
  let currentEntries = [];
  let pagesWritten = 0;
  let expectedSeq = 1;
  const flushPage = () => {
    if (currentEntries.length === 0) return;
    indexPages.writePage(dir, currentPage, { scope, generation, entries: currentEntries });
    pagesWritten += 1;
    currentEntries = [];
  };

  for (const info of infos) {
    const file = path.join(dir, JOURNAL_DIR, info.file);
    assertSafeNested(dir, file, 'file');
    const limit = info.bytes;
    let scanStopped = false;
    const scan = journal.scanSegment(
      file,
      (text, meta) => {
        if (scanStopped || meta.offset >= limit) {
          scanStopped = true;
          return;
        }
        if (
          meta.oversized ||
          text === null ||
          meta.offset + meta.length + 1 > limit
        ) {
          throw recoveryError('LEARNING_CORRUPT', `journal segment ${info.file} changed during recovery rebuild`);
        }
        let event;
        try {
          event = JSON.parse(text);
        } catch {
          throw recoveryError('LEARNING_CORRUPT', `journal segment ${info.file} changed during recovery rebuild`);
        }
        if (
          !event ||
          typeof event !== 'object' ||
          Array.isArray(event) ||
          !Number.isInteger(event.seq) ||
          event.seq !== expectedSeq ||
          typeof event.id !== 'string' ||
          typeof event.checksum !== 'string' ||
          !DIGEST_RE.test(event.checksum)
        ) {
          throw recoveryError('LEARNING_CORRUPT', `journal segment ${info.file} changed during recovery rebuild`);
        }
        expectedSeq += 1;
        const page = indexPages.pageForSeq(event.seq);
        if (page !== currentPage) {
          flushPage();
          currentPage = page;
        }
        currentEntries.push({
          seq: event.seq,
          id: event.id,
          segment: info.file,
          offset: meta.offset,
          length: meta.length,
          checksum: event.checksum,
        });
        if (currentEntries.length === indexPages.PAGE_SIZE) flushPage();
      },
      { shouldStop: () => scanStopped },
    );
    if (scan.stopped) scanStopped = true;
  }
  flushPage();
  if (expectedSeq - 1 !== lastSeq || pagesWritten !== lastPage) {
    throw recoveryError('LEARNING_CORRUPT', 'journal changed during recovery rebuild');
  }
}

// Reads verified entries from the journal with bounded working memory; used by
// the read-only degraded view after a failed recovery. Verification rules are
// the same as inspectJournal (checksummed, complete transactions, valid
// records), and onEntry(entry) may return true to stop early.
function scanVerifiedEntries({ dir, scope, onEntry }) {
  return inspectJournal({ dir, scope, head: null, onEntry });
}

function findVerifiedEntry({ dir, scope, seq, id }) {
  let found = null;
  inspectJournal({
    dir,
    scope,
    head: null,
    onEntry(entry) {
      if (entry.seq === seq && entry.id === id) {
        found = entry;
        return true;
      }
      return entry.seq >= seq;
    },
  });
  return found;
}

// Inspects and repairs the store's derived state. The caller holds the store
// lock and publishes the returned head last (journal and index first). Any
// unrepairable integrity problem aborts before a single byte or derived file
// is changed. Working memory stays bounded: inspection accumulates no entry
// list, and the index is rebuilt in a second streamed pass one page at a time.
function recoverStore({ dir, scope, head }) {
  const inspected = inspectJournal({ dir, scope, head });
  const readableCount = inspected.readableCount || 0;
  if (inspected.problems.length > 0) {
    return { ok: false, rebuilt: false, problems: inspected.problems, head: null, readableCount };
  }
  if (!inspected.head) {
    return { ok: true, rebuilt: false, problems: [], head: null, readableCount };
  }
  if (Buffer.byteLength(`${JSON.stringify(inspected.head)}\n`, 'utf8') > MAX_HEAD_WRITE_BYTES) {
    return {
      ok: false,
      rebuilt: false,
      problems: ['rebuilt learning head.json would exceed the maximum published size'],
      head: null,
      readableCount,
    };
  }
  for (const info of inspected.segmentInfos) {
    const file = path.join(dir, JOURNAL_DIR, info.file);
    if (info.repairOffset !== null) {
      assertSafeNested(dir, file, 'file');
      quarantineTail(dir, file, info.repairOffset, info.size);
      if (info.repairOffset === 0) {
        assertSafeNested(dir, file, 'file');
        fsx.retryBusy(() => fs.rmSync(file, { force: true }));
      }
    } else if (info.emptyUnpublished) {
      assertSafeNested(dir, file, 'file');
      fsx.retryBusy(() => fs.rmSync(file, { force: true }));
    }
  }
  const liveInfos = inspected.segmentInfos.filter((info) => info.events > 0 && info.firstSeq !== null);
  rebuildIndexFromJournal({
    dir,
    scope,
    generation: inspected.head.generation,
    infos: liveInfos,
    lastSeq: inspected.head.seq,
  });
  return {
    ok: true,
    rebuilt: true,
    problems: [],
    head: inspected.head,
    readableCount,
  };
}

module.exports = {
  inspectJournal,
  recoverStore,
  scanVerifiedEntries,
  findVerifiedEntry,
};
