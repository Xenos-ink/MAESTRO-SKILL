'use strict';

// Phase 03, p03t3 — scoped learning backups and offline verification (D-001,
// D-004). A backup is one atomic snapshot of the published journal generation:
// a directory holding journal/ segments plus manifest.json with each segment's
// sequence range, event count, byte length and sha256. The returned digest is
// kept by the owner; verifyBackup(dir, { digest }) reads only that directory,
// validates every name/type/link before any access, streams each segment in
// bounded chunks and detects altered, missing, extra, reordered or truncated
// segments as well as a wholesale replacement.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const schema = require('./learning-schema.js');
const journal = require('./learning-journal.js');
const fsx = require('./fsx.js');
const paths = require('./paths.js');

const { SCHEMA, RECORD_SCHEMA, VERSION } = schema;
const BACKUP_SCHEMA = 'maestro-learning.backup.v1';
const MANIFEST_FILE = 'manifest.json';
const JOURNAL_DIR = 'journal';
const { MAX_MANIFEST_BYTES, MAX_TX_RECORDS } = journal;
const DIGEST_RE = /^[0-9a-f]{64}$/;

function backupError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const invalid = (message) => backupError('LEARNING_INVALID', message);
const corrupt = (message) => backupError('LEARNING_CORRUPT', message);
const unsafe = (message) => backupError('LEARNING_UNSAFE', message);
const recoveryRequired = (message) => backupError('LEARNING_RECOVERY_REQUIRED', message);

function isLocalAbsolute(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) return false;
  if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/.test(value);
  return value.startsWith('/') && !value.startsWith('//');
}

// Validates an absolute local path and every existing component for links,
// junctions and non-directory ancestors before it is used or created.
function safeAbsoluteDir(value, label) {
  if (!isLocalAbsolute(value)) throw invalid(`${label} must be an absolute local path`);
  const abs = path.resolve(value);
  const root = path.parse(abs).root;
  if (abs === root) throw unsafe(`${label} must not be a filesystem root`);
  schema.assertSafePath(root, abs, { leaf: 'dir' });
  return abs;
}

function overlaps(a, b) {
  const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const ra = fold(a);
  const rb = fold(b);
  const inside = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  return inside(ra, rb) || inside(rb, ra);
}

function canonicalManifest(manifest) {
  return {
    schema: manifest.schema,
    scope: manifest.scope,
    version: manifest.version,
    generation: manifest.generation,
    seq: manifest.seq,
    count: manifest.count,
    lastChecksum: manifest.lastChecksum,
    segments: (manifest.segments || []).map((segment) => ({
      file: segment.file,
      firstSeq: segment.firstSeq,
      lastSeq: segment.lastSeq,
      events: segment.events,
      bytes: segment.bytes,
      sha256: segment.sha256,
    })),
  };
}

function manifestDigest(manifest) {
  return fsx.sha256(JSON.stringify(canonicalManifest(manifest)));
}

// Copies exactly `bytes` from a published segment to a new backup file while
// hashing the stream, so a large segment is never loaded into memory.
function copySegment(source, dest, bytes) {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(64 * 1024);
  const srcFd = fs.openSync(source, 'r');
  let destFd = null;
  try {
    destFd = fs.openSync(dest, 'wx', 0o600);
    let position = 0;
    while (position < bytes) {
      const n = fs.readSync(srcFd, buf, 0, Math.min(buf.length, bytes - position), position);
      if (n === 0) throw recoveryRequired('journal segment is shorter than the published head; backup refused');
      hash.update(buf.subarray(0, n));
      let written = 0;
      while (written < n) written += fs.writeSync(destFd, buf, written, n - written);
      position += n;
    }
    fs.fsyncSync(destFd);
    return hash.digest('hex');
  } finally {
    if (destFd !== null) fs.closeSync(destFd);
    fs.closeSync(srcFd);
  }
}

function orderedPublishedSegments(head) {
  const list = [];
  for (const segment of head.segments || []) {
    if (!segment || typeof segment !== 'object') throw corrupt('learning head.json segment entry is invalid');
    list.push({ meta: segment });
  }
  if (!head.active || typeof head.active !== 'object') throw corrupt('learning head.json active segment is invalid');
  list.push({ meta: head.active });
  const seen = new Set();
  for (const item of list) {
    const number = typeof item.meta.file === 'string' ? journal.segmentNumber(item.meta.file) : null;
    if (number === null) throw corrupt('learning head.json names an invalid segment');
    if (seen.has(item.meta.file)) throw corrupt('learning head.json lists a duplicate segment');
    if (
      !Number.isInteger(item.meta.firstSeq) ||
      item.meta.firstSeq < 1 ||
      !Number.isInteger(item.meta.lastSeq) ||
      item.meta.lastSeq < item.meta.firstSeq ||
      !Number.isInteger(item.meta.events) ||
      item.meta.events < 1 ||
      !Number.isInteger(item.meta.bytes) ||
      item.meta.bytes < 1
    ) {
      throw corrupt('learning head.json segment metadata is invalid');
    }
    seen.add(item.meta.file);
  }
  list.sort((a, b) => journal.segmentNumber(a.meta.file) - journal.segmentNumber(b.meta.file));
  const activeNumber = journal.segmentNumber(head.active.file);
  if (journal.segmentNumber(list[list.length - 1].meta.file) !== activeNumber) {
    throw corrupt('learning head.json active segment is not the newest segment');
  }
  return list;
}

// Writes one complete snapshot of the store's published generation into the
// target directory (staged beside it, then renamed atomically). The caller
// holds the store lock and supplies the head read in that same generation.
function writeBackup({ dir, scope, head, target }) {
  const targetAbs = safeAbsoluteDir(target, 'backup destination');
  if (overlaps(dir, targetAbs)) throw invalid('backup destination overlaps the learning store; refused');
  let targetExists = false;
  try {
    const st = fs.lstatSync(targetAbs);
    if (!st.isDirectory()) throw invalid('backup destination must be a directory path');
    if (fs.readdirSync(targetAbs).length > 0) throw invalid('backup destination is not empty');
    targetExists = true;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const ordered = head ? orderedPublishedSegments(head) : [];
  const journalDir = path.join(dir, JOURNAL_DIR);
  let journalStat = null;
  try {
    journalStat = fs.lstatSync(journalDir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (head) {
    if (!journalStat) throw recoveryRequired('learning journal directory is missing; recovery is required before backup');
    const problem = paths.unsafePath(dir, journalDir, 'dir');
    if (problem) throw recoveryRequired('learning journal directory is not safe; backup refused');
  } else if (journalStat) {
    const problem = paths.unsafePath(dir, journalDir, 'dir');
    if (problem) throw unsafe('unsafe learning journal path; refused');
    const names = fs.readdirSync(journalDir).filter((name) => journal.segmentNumber(name) !== null);
    if (names.length > 0) {
      throw recoveryRequired('a learning journal exists without head.json; recovery is required before backup');
    }
  }

  const parentDir = path.dirname(targetAbs);
  const stage = path.join(
    parentDir,
    `.${path.basename(targetAbs)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.staging`,
  );
  const stageRoot = path.parse(stage).root;
  if (stage === stageRoot) throw unsafe('backup staging path is invalid');
  schema.assertSafePath(stageRoot, stage, { leaf: 'dir' });
  fs.mkdirSync(parentDir, { recursive: true });

  let stageCreated = false;
  try {
    fs.mkdirSync(stage, { mode: 0o700 });
    stageCreated = true;
    const stageJournal = path.join(stage, JOURNAL_DIR);
    fs.mkdirSync(stageJournal, { mode: 0o700 });
    const manifestSegments = [];
    if (head) {
      const publishedNames = new Set(ordered.map((item) => item.meta.file));
      const onDisk = fs.readdirSync(journalDir).filter((name) => journal.segmentNumber(name) !== null);
      for (const name of onDisk) {
        if (!publishedNames.has(name)) {
          throw recoveryRequired(
            `journal segment ${name} is not published in head.json; recovery is required before backup`,
          );
        }
      }
      for (const item of ordered) {
        const meta = item.meta;
        const source = path.join(journalDir, meta.file);
        const problem = paths.unsafePath(dir, source, 'file');
        if (problem) {
          throw recoveryRequired(`published journal segment ${meta.file} is not a safe plain file; backup refused`);
        }
        let st;
        try {
          st = fs.lstatSync(source);
        } catch {
          throw recoveryRequired(`published journal segment ${meta.file} is missing; backup refused`);
        }
        if (!st.isFile() || st.size !== meta.bytes) {
          throw recoveryRequired(
            `published journal segment ${meta.file} does not match head.json; backup refused`,
          );
        }
        const sha256 = copySegment(source, path.join(stageJournal, meta.file), meta.bytes);
        if (Object.prototype.hasOwnProperty.call(meta, 'sha256') && meta.sha256 !== sha256) {
          throw recoveryRequired(
            `published journal segment ${meta.file} does not match its sealed hash; backup refused`,
          );
        }
        manifestSegments.push({
          file: meta.file,
          firstSeq: meta.firstSeq,
          lastSeq: meta.lastSeq,
          events: meta.events,
          bytes: meta.bytes,
          sha256,
        });
      }
    }
    const manifest = {
      schema: BACKUP_SCHEMA,
      scope,
      version: head ? head.version : VERSION,
      generation: head ? head.generation : 0,
      seq: head ? head.seq : 0,
      count: head ? head.count : 0,
      lastChecksum: head && head.seq > 0 ? head.lastChecksum : journal.GENESIS,
      segments: manifestSegments,
      createdAt: new Date().toISOString(),
    };
    const digest = manifestDigest(manifest);
    manifest.digest = digest;
    const manifestText = `${JSON.stringify(manifest)}\n`;
    if (Buffer.byteLength(manifestText, 'utf8') > MAX_MANIFEST_BYTES) {
      throw backupError('LEARNING_LIMIT', 'backup manifest would exceed the maximum size; refused');
    }
    fsx.writeAtomic(path.join(stage, MANIFEST_FILE), manifestText, { fsync: true });
    // Verify the staged snapshot (published hashes, checksum chain, records and
    // counts) before it becomes visible; damaged source bytes never leave a
    // backup behind.
    const staged = verifyBackup(stage);
    if (!staged.ok) {
      throw recoveryRequired(
        `backup snapshot failed verification: ${staged.problems[0] || 'integrity check failed'}`,
      );
    }
    if (targetExists) fs.rmdirSync(targetAbs);
    fsx.retryBusy(() => fs.renameSync(stage, targetAbs));
    stageCreated = false;
    return { path: targetAbs, digest };
  } finally {
    if (stageCreated) {
      try {
        fs.rmSync(stage, { recursive: true, force: true });
      } catch {
        // best effort: staging never becomes a visible backup
      }
    }
  }
}

function validateManifestShape(manifest, problems) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    problems.push('backup manifest is malformed');
    return false;
  }
  const allowed = new Set([
    'schema',
    'scope',
    'version',
    'generation',
    'seq',
    'count',
    'lastChecksum',
    'segments',
    'createdAt',
    'digest',
  ]);
  for (const key of Object.keys(manifest)) {
    if (!allowed.has(key)) problems.push(`backup manifest has an unknown field: ${key}`);
  }
  if (manifest.schema !== BACKUP_SCHEMA) problems.push('backup manifest schema is not supported');
  if (!schema.SCOPES.includes(manifest.scope)) problems.push('backup manifest scope is not supported');
  if (!schema.isSupportedVersion(manifest.version)) problems.push('backup manifest version is not supported');
  if (!Number.isInteger(manifest.generation) || manifest.generation < 0) {
    problems.push('backup manifest generation is invalid');
  }
  if (!Number.isInteger(manifest.seq) || manifest.seq < 0) problems.push('backup manifest sequence is invalid');
  if (!Number.isInteger(manifest.count) || manifest.count < 0) problems.push('backup manifest count is invalid');
  if (manifest.seq > 0) {
    if (typeof manifest.lastChecksum !== 'string' || !DIGEST_RE.test(manifest.lastChecksum)) {
      problems.push('backup manifest checksum link is invalid');
    }
  } else if (manifest.lastChecksum !== journal.GENESIS) {
    problems.push('backup manifest checksum link is invalid');
  }
  if (typeof manifest.digest !== 'string' || !DIGEST_RE.test(manifest.digest)) {
    problems.push('backup manifest digest is invalid');
  }
  if (manifest.createdAt !== undefined && typeof manifest.createdAt !== 'string') {
    problems.push('backup manifest timestamp is invalid');
  }
  if (!Array.isArray(manifest.segments)) {
    problems.push('backup manifest segments are invalid');
    return false;
  }
  let expectedSeq = 1;
  let previousNumber = 0;
  const seen = new Set();
  for (const segment of manifest.segments) {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) {
      problems.push('backup manifest segment entry is malformed');
      continue;
    }
    const keys = Object.keys(segment);
    const fields = ['file', 'firstSeq', 'lastSeq', 'events', 'bytes', 'sha256'];
    if (keys.length !== fields.length || !fields.every((field) => Object.prototype.hasOwnProperty.call(segment, field))) {
      problems.push('backup manifest segment entry has an invalid shape');
      continue;
    }
    const number = typeof segment.file === 'string' ? journal.segmentNumber(segment.file) : null;
    if (number === null || journal.segmentName(number) !== segment.file) {
      problems.push('backup manifest names an invalid segment');
      continue;
    }
    if (seen.has(segment.file)) {
      problems.push(`backup manifest lists duplicate segment ${segment.file}`);
      continue;
    }
    if (number <= previousNumber) problems.push(`backup manifest segment ${segment.file} is out of order`);
    previousNumber = number;
    seen.add(segment.file);
    if (!Number.isInteger(segment.firstSeq) || segment.firstSeq !== expectedSeq) {
      problems.push(`backup manifest segment ${segment.file} has a mismatched sequence range`);
    }
    if (!Number.isInteger(segment.lastSeq) || !Number.isInteger(segment.firstSeq) || segment.lastSeq < segment.firstSeq) {
      problems.push(`backup manifest segment ${segment.file} has an invalid sequence range`);
    }
    if (!Number.isInteger(segment.events) || segment.events < 1) {
      problems.push(`backup manifest segment ${segment.file} has an invalid event count`);
    }
    if (!Number.isInteger(segment.bytes) || segment.bytes < 1) {
      problems.push(`backup manifest segment ${segment.file} has an invalid byte length`);
    }
    if (typeof segment.sha256 !== 'string' || !DIGEST_RE.test(segment.sha256)) {
      problems.push(`backup manifest segment ${segment.file} has an invalid hash`);
    }
    if (
      Number.isInteger(segment.lastSeq) &&
      Number.isInteger(segment.firstSeq) &&
      Number.isInteger(segment.events) &&
      segment.events !== segment.lastSeq - segment.firstSeq + 1
    ) {
      problems.push(`backup manifest segment ${segment.file} range and event count disagree`);
    }
    if (Number.isInteger(segment.lastSeq)) expectedSeq = segment.lastSeq + 1;
  }
  if (manifest.seq !== expectedSeq - 1) {
    problems.push('backup manifest sequence does not match its segments');
  }
  if (manifest.segments.length === 0 && manifest.seq !== 0) {
    problems.push('backup manifest has no segments for a non-empty store');
  }
  return problems.total === 0;
}

// Offline verification: reads only the given backup directory. Every name,
// type and link is validated before content is opened; segments are streamed
// and checked against the manifest and the optionally retained owner digest.
function verifyBackup(dir, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw invalid('verifyBackup expects an options object');
  }
  const abs = safeAbsoluteDir(dir, 'backup directory');
  let expectedDigest = null;
  if (options.digest !== undefined) {
    if (typeof options.digest !== 'string' || !DIGEST_RE.test(options.digest)) {
      throw invalid('backup digest must be 64 lowercase hex characters');
    }
    expectedDigest = options.digest;
  }
  const problems = journal.createProblems();

  let dirStat;
  try {
    dirStat = fs.lstatSync(abs);
  } catch (err) {
    if (err.code === 'ENOENT') return { ok: false, problems: ['backup directory is missing'] };
    throw err;
  }
  if (!dirStat.isDirectory()) return { ok: false, problems: ['backup path is not a directory'] };

  const manifestPath = path.join(abs, MANIFEST_FILE);
  const journalPath = path.join(abs, JOURNAL_DIR);
  let haveManifest = false;
  let manifestSize = 0;
  let haveJournal = false;
  for (const name of fs.readdirSync(abs).sort()) {
    const child = path.join(abs, name);
    let st;
    try {
      st = fs.lstatSync(child);
    } catch {
      problems.push(`backup entry ${name} is unreadable`);
      continue;
    }
    if (st.isSymbolicLink()) {
      problems.push(`backup entry ${name} is a link; refused`);
      continue;
    }
    if (name === MANIFEST_FILE) {
      if (!st.isFile()) {
        problems.push('backup manifest is not a plain file');
        continue;
      }
      if (st.nlink > 1) {
        problems.push('backup manifest is hard-linked; refused');
        continue;
      }
      if (st.size > MAX_MANIFEST_BYTES) {
        problems.push('backup manifest exceeds the maximum size');
        continue;
      }
      haveManifest = true;
      manifestSize = st.size;
    } else if (name === JOURNAL_DIR) {
      if (!st.isDirectory()) {
        problems.push('backup journal is not a plain directory');
        continue;
      }
      if (paths.unsafePath(abs, child, 'dir')) {
        problems.push('backup journal path is unsafe');
        continue;
      }
      haveJournal = true;
    } else {
      problems.push(`unexpected entry in backup: ${name}`);
    }
  }
  if (!haveManifest) {
    if (!problems.some((problem) => problem.includes('manifest'))) problems.push('backup manifest is missing');
    return { ok: false, problems: problems.list() };
  }
  if (!haveJournal) {
    if (!problems.some((problem) => problem.includes('journal'))) {
      problems.push('backup journal directory is missing');
    }
    return { ok: false, problems: problems.list() };
  }

  const diskSegments = new Map();
  try {
    for (const name of fs.readdirSync(journalPath).sort()) {
      const child = path.join(journalPath, name);
      let st;
      try {
        st = fs.lstatSync(child);
      } catch {
        problems.push(`backup journal entry ${name} is unreadable`);
        continue;
      }
      if (st.isSymbolicLink()) {
        problems.push(`backup journal entry ${name} is a link; refused`);
        continue;
      }
      if (!st.isFile()) {
        problems.push(`backup journal entry ${name} is not a plain file`);
        continue;
      }
      if (st.nlink > 1) {
        problems.push(`backup journal entry ${name} is hard-linked; refused`);
        continue;
      }
      if (journal.segmentNumber(name) === null) {
        problems.push(`unexpected file in backup journal: ${name}`);
        continue;
      }
      if (paths.unsafePath(abs, child, 'file')) {
        problems.push(`backup journal entry ${name} is an unsafe path`);
        continue;
      }
      diskSegments.set(name, { file: child, size: st.size });
    }
  } catch {
    problems.push('backup journal directory could not be read');
  }

  let manifest;
  let manifestText;
  try {
    manifestText = fs.readFileSync(manifestPath);
  } catch {
    problems.push('backup manifest could not be read');
    return { ok: false, problems: problems.list() };
  }
  if (manifestText.length !== manifestSize) problems.push('backup manifest changed while reading');
  try {
    manifest = JSON.parse(manifestText.toString('utf8'));
  } catch {
    problems.push('backup manifest is not valid JSON');
    return { ok: false, problems: problems.list() };
  }
  const shapeOk = validateManifestShape(manifest, problems);
  if (shapeOk) {
    const computed = manifestDigest(manifest);
    if (manifest.digest !== computed) {
      problems.push('backup manifest digest does not match its content');
    }
    if (expectedDigest !== null && expectedDigest !== computed) {
      problems.push('backup owner digest does not match the backup');
    }
  }

  if (!shapeOk) return { ok: false, problems: problems.list() };

  const segments = manifest.segments;
  const expectedNames = new Set(segments.map((segment) => segment.file));
  for (const segment of segments) {
    if (!diskSegments.has(segment.file)) {
      problems.push(`backup journal segment ${segment.file} is missing`);
    }
  }
  for (const name of diskSegments.keys()) {
    if (!expectedNames.has(name)) problems.push(`unexpected journal segment ${name} in backup`);
  }

  let expectedSeq = 1;
  let prev = journal.GENESIS;
  let lastChecksum = journal.GENESIS;
  let lastSeq = 0;
  let anyScanFailed = false;
  // Valid ids encode their sequence and sequence gaps/duplicates are reported,
  // so distinct records are counted without retaining every id in memory.
  let distinctCount = 0;
  let lastDistinctSeq = 0;
  for (const segment of segments) {
    const disk = diskSegments.get(segment.file);
    if (!disk) continue;
    if (disk.size !== segment.bytes) {
      problems.push(`backup journal segment ${segment.file} length does not match the manifest`);
      anyScanFailed = true;
      continue;
    }
    let fileEvents = 0;
    let fileFirst = null;
    let fileLast = null;
    let pendingTx = null;
    let scan;
    try {
      scan = journal.scanSegment(
        disk.file,
        (text, meta) => {
          if (meta.oversized) {
            problems.push(`backup journal segment ${segment.file}: event line exceeds the maximum size`);
            if (pendingTx) {
              problems.push(`backup journal segment ${segment.file}: incomplete transaction before a damaged line`);
              pendingTx = null;
            }
            anyScanFailed = true;
            return;
          }
          if (text.trim() === '') {
            problems.push(`backup journal segment ${segment.file} has an empty event line`);
            if (pendingTx) {
              problems.push(`backup journal segment ${segment.file}: incomplete transaction before an empty line`);
              pendingTx = null;
            }
            anyScanFailed = true;
            return;
          }
          let event;
          try {
            event = journal.parseEventLine(text);
          } catch (err) {
            problems.push(`backup journal segment ${segment.file}: ${err.message}`);
            if (pendingTx) {
              problems.push(`backup journal segment ${segment.file}: incomplete transaction before a damaged event`);
              pendingTx = null;
            }
            anyScanFailed = true;
            return;
          }
          const seqLabel = Number.isInteger(event.seq) ? event.seq : 'unknown';
          if (event.schema !== SCHEMA) {
            problems.push(`backup journal segment ${segment.file}: unsupported event schema at seq ${seqLabel}`);
          }
          if (event.type !== 'record') {
            problems.push(`backup journal segment ${segment.file}: unknown event type at seq ${seqLabel}`);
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
            problems.push(`backup journal segment ${segment.file}: transaction metadata is invalid at seq ${seqLabel}`);
            if (pendingTx) {
              problems.push(`backup journal segment ${segment.file}: incomplete transaction before an invalid event`);
              pendingTx = null;
            }
          } else {
            if (pendingTx && pendingTx.tx !== event.tx) {
              problems.push(`backup journal segment ${segment.file}: incomplete transaction before seq ${seqLabel}`);
              pendingTx = null;
            }
            if (!pendingTx) pendingTx = { tx: event.tx, txSize: event.txSize, count: 0 };
            if (event.txSize !== pendingTx.txSize || event.txIndex !== pendingTx.count) {
              problems.push(`backup journal segment ${segment.file}: transaction sequence is invalid at seq ${seqLabel}`);
              pendingTx = null;
            } else {
              pendingTx.count += 1;
              if (pendingTx.count === pendingTx.txSize) pendingTx = null;
            }
          }
          if (event.prev !== prev) {
            problems.push(`backup journal segment ${segment.file}: broken checksum link at seq ${seqLabel}`);
          }
          if (!Number.isInteger(event.seq) || event.seq !== expectedSeq) {
            problems.push(`backup journal segment ${segment.file}: sequence gap or duplicate at seq ${seqLabel}`);
          }
          if (Number.isInteger(event.seq)) expectedSeq = event.seq + 1;
          const parsedId = journal.parseId(manifest.scope, event.id);
          if (!parsedId) {
            problems.push(`backup journal segment ${segment.file}: invalid record id at seq ${seqLabel}`);
          } else if (parsedId.seq !== event.seq) {
            problems.push(`backup journal segment ${segment.file}: record id does not match its sequence at seq ${seqLabel}`);
          }
          if (!event.record || event.record.schema !== RECORD_SCHEMA) {
            problems.push(`backup journal segment ${segment.file}: record schema is invalid at seq ${seqLabel}`);
          } else {
            try {
              schema.validateRecord(event.record);
            } catch (err) {
              problems.push(`backup journal segment ${segment.file}: invalid record at seq ${seqLabel}: ${err.message}`);
            }
          }
          if (typeof event.checksum === 'string' && DIGEST_RE.test(event.checksum)) prev = event.checksum;
          lastChecksum = prev;
          if (Number.isInteger(event.seq)) lastSeq = event.seq;
          fileEvents += 1;
          if (fileFirst === null && Number.isInteger(event.seq)) fileFirst = event.seq;
          if (Number.isInteger(event.seq)) fileLast = event.seq;
          if (parsedId && parsedId.seq === event.seq && event.seq > lastDistinctSeq) {
            distinctCount += 1;
            lastDistinctSeq = event.seq;
          }
        },
        { hash: true },
      );
    } catch {
      problems.push(`backup journal segment ${segment.file} could not be read`);
      anyScanFailed = true;
      continue;
    }
    if (pendingTx) {
      problems.push(`backup journal segment ${segment.file}: incomplete trailing transaction`);
      pendingTx = null;
    }
    if (scan.tornTail) {
      problems.push(`backup journal segment ${segment.file} has a torn tail`);
      anyScanFailed = true;
    }
    if (scan.size !== segment.bytes) {
      problems.push(`backup journal segment ${segment.file} length does not match the manifest`);
    }
    if (scan.sha256 !== segment.sha256) {
      problems.push(`backup journal segment ${segment.file} hash does not match the manifest`);
    }
    if (fileEvents !== segment.events) {
      problems.push(`backup journal segment ${segment.file} event count does not match the manifest`);
    }
    if (fileFirst !== segment.firstSeq) {
      problems.push(`backup journal segment ${segment.file} first sequence does not match the manifest`);
    }
    if (fileLast !== segment.lastSeq) {
      problems.push(`backup journal segment ${segment.file} last sequence does not match the manifest`);
    }
  }
  if (!anyScanFailed) {
    if (lastSeq !== manifest.seq) problems.push('backup journal sequence does not match the manifest');
    if (lastChecksum !== manifest.lastChecksum) {
      problems.push('backup journal checksum link does not match the manifest');
    }
    if (distinctCount !== manifest.count) {
      problems.push('backup journal record count does not match the manifest');
    }
  }
  return { ok: problems.total === 0, problems: problems.list() };
}

module.exports = {
  BACKUP_SCHEMA,
  writeBackup,
  verifyBackup,
};
