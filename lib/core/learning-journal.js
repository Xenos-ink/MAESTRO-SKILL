'use strict';

// Phase 03, p03t2 — the authoritative learning journal primitives (D-001,
// D-004). One JSONL event per line; every event carries its sequence number,
// a scope-prefixed ordinal UUID, the checksum of the previous event and a
// checksum over its own content. Segments are numbered 000001.jsonl,
// 000002.jsonl, ... and are only appended to as whole transactions.
//
// ID layout: the first 8 hex digits of the UUID are the event sequence in
// lowercase hex so a lookup can map an ID to one bounded index page without
// scanning the journal; the remaining 24 hex digits are random (96 bits).
// Every lookup validates full ID equality against the indexed entry, so the
// ordinal prefix never weakens uniqueness.
//
// Future revision events: `type` is already a field ('record' now); a future
// revision event will carry the same id at a new seq and update the record's
// index entry rather than adding a distinct record. Readers and verify check
// the event type explicitly.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fsx = require('./fsx.js');
const schema = require('./learning-schema.js');

const GENESIS = '0'.repeat(64);
const SEGMENT_RE = /^(\d{6,})\.jsonl$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
// A single event line is one bounded record plus its envelope and checksum;
// an index entry's length is refused before any buffer is allocated for it.
const MAX_EVENT_BYTES = 64 * 1024;
// Format bounds shared by the writer, recovery, backup and verification so
// every artifact the writer publishes stays within what every reader accepts.
const MAX_TX_RECORDS = 4096;
const MAX_TX_BYTES = 16 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 64 * 1024 * 1024;
// An interrupted transaction may extend the active segment past its published
// size before recovery trims it; readers allow this bounded tail.
const MAX_SEGMENT_TAIL_BYTES = MAX_TX_BYTES + 4 * 1024 * 1024;
const MAX_HEAD_BYTES = 1024 * 1024;
// A head is published only within a budget that also leaves room for the
// backup manifest derived from the same segment metadata.
const MAX_HEAD_WRITE_BYTES = MAX_HEAD_BYTES - 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
// Integrity diagnostics keep at most this many strings; a larger corrupt
// journal is counted (total/suppressed) instead of retained line by line.
const MAX_PROBLEM_STRINGS = 100;

// Bounded integrity-diagnostic collector: `push` retains at most `limit`
// problem strings while counting every problem in `total` and every dropped
// string in `suppressed`. `list()` returns an array capped at `limit`; when
// anything was suppressed its last slot carries a summary and any retained
// problem displaced by that summary is counted among those suppressed, so
// retained entries plus reported omissions always equal `total`.
function createProblems(limit = MAX_PROBLEM_STRINGS) {
  const retained = [];
  let total = 0;
  let suppressed = 0;
  return {
    push(problem) {
      total += 1;
      if (retained.length < limit) retained.push(String(problem));
      else suppressed += 1;
      return retained.length;
    },
    some(predicate) {
      return retained.some(predicate);
    },
    get length() {
      return retained.length;
    },
    get total() {
      return total;
    },
    get suppressed() {
      return suppressed;
    },
    list() {
      const out = retained.slice();
      if (suppressed > 0) {
        const replacesLast = out.length >= limit && out.length > 0;
        const omitted = suppressed + (replacesLast ? 1 : 0);
        const summary = `... ${omitted} additional problem(s) suppressed (${total} total)`;
        if (replacesLast) out[out.length - 1] = summary;
        else out.push(summary);
      }
      return out;
    },
  };
}

function eventError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const corrupt = (message) => eventError('LEARNING_CORRUPT', message);

function segmentName(n) {
  return `${String(n).padStart(6, '0')}.jsonl`;
}

function segmentNumber(name) {
  const match = SEGMENT_RE.exec(name);
  return match ? Number(match[1]) : null;
}

function makeId(scope, seq) {
  const prefix = schema.ID_PREFIX[scope];
  if (!prefix) throw eventError('LEARNING_INVALID', 'unknown learning scope; expected project or global');
  const ordinal = seq.toString(16).padStart(8, '0');
  if (ordinal.length > 8) throw eventError('LEARNING_INVALID', 'sequence exceeds the id range');
  const random = crypto.randomBytes(12).toString('hex');
  const uuid = `${ordinal}-${random.slice(0, 4)}-${random.slice(4, 8)}-${random.slice(8, 12)}-${random.slice(12, 24)}`;
  return `${prefix}${uuid}`;
}

// { seq } for a well-formed id of this scope, or null (wrong prefix, malformed
// UUID or a sequence the id part cannot encode).
function parseId(scope, id) {
  const prefix = schema.ID_PREFIX[scope];
  if (!prefix || typeof id !== 'string' || !id.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  if (!UUID_RE.test(rest)) return null;
  const seq = Number.parseInt(rest.slice(0, 8), 16);
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  return { seq };
}

// One event line. The checksum covers the serialized payload without the
// checksum field; the checksum is appended last so re-serializing the parsed
// payload minus checksum reproduces the exact hashed text.
function makeEvent({ seq, id, prev, tx, txIndex, txSize, record, type = 'record', ts }) {
  const payload = {
    schema: schema.SCHEMA,
    seq,
    type,
    id,
    ts: ts || new Date().toISOString(),
    prev,
    tx,
    txIndex,
    txSize,
    record,
  };
  const text = JSON.stringify(payload);
  const checksum = fsx.sha256(text);
  const event = { ...payload, checksum };
  return { event, line: JSON.stringify(event), checksum };
}

// Parses one committed event line and recomputes its checksum. Throws
// LEARNING_CORRUPT on malformed JSON, a missing checksum or a mismatch. The
// error never carries the rejected line or a JSON parser excerpt of it.
function parseEventLine(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw corrupt('journal line is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw corrupt('journal line is not an event object');
  }
  const { checksum, ...rest } = parsed;
  if (typeof checksum !== 'string' || !DIGEST_RE.test(checksum)) {
    throw corrupt('journal event checksum is missing');
  }
  if (fsx.sha256(JSON.stringify(rest)) !== checksum) {
    throw corrupt('journal event checksum mismatch');
  }
  return parsed;
}

// Appends a whole transaction buffer to one segment, flushing (fsync) before
// returning. expectedSize pins the file length the head was built against so a
// torn tail or an interrupted publication is refused instead of overwritten.
function appendSegment(file, buffer, expectedSize) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (expectedSize !== undefined && size !== expectedSize) {
    throw eventError('LEARNING_RECOVERY_REQUIRED', `journal segment ${path.basename(file)} does not match the published head; recovery is required`);
  }
  const fd = fs.openSync(file, 'a');
  try {
    let written = 0;
    while (written < buffer.length) {
      written += fs.writeSync(fd, buffer, written, buffer.length - written);
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return size + buffer.length;
}

// sha256 of a whole segment, read in fixed-size chunks so sealing a large
// active segment never allocates its full size in memory.
function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, position);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
      position += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

// Reads exactly `length` bytes at `offset` from one segment through one open
// descriptor (the caller accounts for the file open and bytes returned).
function openSegmentReader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw eventError('LEARNING_MISSING_SEGMENT', `journal segment ${path.basename(file)} is missing`);
    }
    throw err;
  }
  let size;
  try {
    size = fs.fstatSync(fd).size;
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
  let closed = false;
  return {
    read(offset, length) {
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(length) ||
        length <= 0 ||
        length > MAX_EVENT_BYTES
      ) {
        throw corrupt(`journal segment ${path.basename(file)} read bounds are invalid`);
      }
      if (offset + length > size) {
        throw corrupt(`journal segment ${path.basename(file)} is shorter than the indexed event`);
      }
      const buf = Buffer.allocUnsafe(length);
      let total = 0;
      while (total < length) {
        const n = fs.readSync(fd, buf, total, length - total, offset + total);
        if (n === 0) break;
        total += n;
      }
      if (total !== length) {
        throw corrupt(`journal segment ${path.basename(file)} is shorter than the indexed event`);
      }
      return { text: buf.toString('utf8', 0, total), bytesRead: total };
    },
    close() {
      if (!closed) {
        closed = true;
        fs.closeSync(fd);
      }
    },
  };
}

function readLineAt(file, offset, length) {
  const reader = openSegmentReader(file);
  try {
    return reader.read(offset, length);
  } finally {
    reader.close();
  }
}

// Streams a segment line by line in fixed-size chunks (bounded memory) for
// recovery, verification and offline backup verification. Calls onLine(text,
// { offset, length, oversized }) for every newline-terminated line; `length`
// excludes the newline and `oversized` is true when the line exceeds
// maxLineBytes (text is then null and no unbounded buffer is held). A final
// unterminated line is reported as tornTail { offset, length } instead of being
// passed to onLine. An optional shouldStop() is polled between lines so a
// bounded lookup can end an otherwise streaming scan as soon as it has its
// entry (stopped is then true and tornTail/sha256 are not meaningful). Returns
// { size, committedBytes, tornTail, stopped, sha256 } where committedBytes is
// the byte length of the newline-terminated prefix and sha256 (when requested)
// covers the whole file in streaming chunks.
function scanSegment(file, onLine, { maxLineBytes = MAX_EVENT_BYTES, hash = false, shouldStop } = {}) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const hasher = hash ? crypto.createHash('sha256') : null;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    let lineOffset = 0;
    let lineLength = 0;
    let pieces = [];
    let oversized = false;
    let stopped = false;
    const take = (buf) => {
      if (buf.length === 0) return;
      if (!oversized) {
        if (lineLength + buf.length > maxLineBytes) {
          oversized = true;
          pieces = [];
        } else {
          pieces.push(Buffer.from(buf));
        }
      }
      lineLength += buf.length;
    };
    const finish = () => {
      const meta = { offset: lineOffset, length: lineLength, oversized };
      let text = null;
      if (!oversized) {
        text = pieces.length === 1 ? pieces[0].toString('utf8') : Buffer.concat(pieces).toString('utf8');
      }
      lineOffset += lineLength + 1;
      lineLength = 0;
      pieces = [];
      oversized = false;
      return { text, meta };
    };
    for (;;) {
      if (shouldStop && shouldStop()) {
        stopped = true;
        break;
      }
      const n = fs.readSync(fd, chunk, 0, chunk.length, position);
      if (n === 0) break;
      if (hasher) hasher.update(chunk.subarray(0, n));
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(0x0a, start);
        if (nl < 0 || nl >= n) break;
        take(chunk.subarray(start, nl));
        const { text, meta } = finish();
        onLine(text, meta);
        start = nl + 1;
        if (shouldStop && shouldStop()) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
      if (start < n) take(chunk.subarray(start, n));
      position += n;
    }
    const tornTail = !stopped && lineLength > 0 ? { offset: lineOffset, length: lineLength } : null;
    return {
      size,
      committedBytes: lineOffset,
      tornTail,
      stopped,
      sha256: hasher ? hasher.digest('hex') : undefined,
    };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = {
  GENESIS,
  MAX_EVENT_BYTES,
  MAX_TX_RECORDS,
  MAX_TX_BYTES,
  MAX_SEGMENT_BYTES,
  MAX_SEGMENT_TAIL_BYTES,
  MAX_HEAD_BYTES,
  MAX_HEAD_WRITE_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_PROBLEM_STRINGS,
  createProblems,
  segmentName,
  segmentNumber,
  makeId,
  parseId,
  makeEvent,
  parseEventLine,
  hashFile,
  appendSegment,
  openSegmentReader,
  readLineAt,
  scanSegment,
};
