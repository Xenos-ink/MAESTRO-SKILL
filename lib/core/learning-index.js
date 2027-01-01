'use strict';

// Phase 03, p03t2 — derived lookup pages for a learning store (D-001). The
// journal is the sole authority; pages only map an event sequence (encoded in
// the ID's ordinal prefix) to the journal segment, byte offset and length of
// the verified event line. Deleting index/ loses nothing: every page can be
// rebuilt from the journal (p03t3 recovery).
//
// Layout: <dir>/index/page-000001.json, ... one bounded page of PAGE_SIZE
// entries per sequence block. Pages are published atomically (temp + rename)
// through guarded nested paths, and untrusted entry offsets/lengths are
// bounded before any read allocates.

const fs = require('node:fs');
const path = require('node:path');

const fsx = require('./fsx.js');
const journal = require('./learning-journal.js');
const paths = require('./paths.js');

const INDEX_SCHEMA = 'maestro-learning.index.v1';
const PAGE_SIZE = 128;
const MAX_PAGE_BYTES = 256 * 1024;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const MAX_ID_BYTES = 64;

function pageForSeq(seq) {
  return Math.floor((seq - 1) / PAGE_SIZE) + 1;
}

function pageName(page) {
  return `page-${String(page).padStart(6, '0')}.json`;
}

function pagePath(dir, page) {
  return path.join(dir, 'index', pageName(page));
}

function indexError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const corrupt = (message) => indexError('LEARNING_CORRUPT', message);
const unsafe = (message) => indexError('LEARNING_UNSAFE', message);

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

function assertSafeIndexFile(dir, file) {
  const problem = paths.unsafePath(dir, file, 'file');
  if (problem) throw unsafe(`unsafe learning index path (${problem}); refused`);
}

function validateEntry(entry, page) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw corrupt(`learning index page ${page} has a malformed entry`);
  }
  if (!Number.isInteger(entry.seq) || entry.seq < 1 || pageForSeq(entry.seq) !== page) {
    throw corrupt(`learning index page ${page} has an entry with an invalid sequence`);
  }
  if (
    typeof entry.id !== 'string' ||
    entry.id.length === 0 ||
    Buffer.byteLength(entry.id, 'utf8') > MAX_ID_BYTES
  ) {
    throw corrupt(`learning index page ${page} has an entry with an invalid id`);
  }
  if (typeof entry.segment !== 'string' || journal.segmentNumber(entry.segment) === null) {
    throw corrupt(`learning index page ${page} has an entry with an invalid segment`);
  }
  if (!Number.isInteger(entry.offset) || entry.offset < 0) {
    throw corrupt(`learning index page ${page} has an entry with an invalid offset`);
  }
  if (!Number.isInteger(entry.length) || entry.length < 1 || entry.length > journal.MAX_EVENT_BYTES) {
    throw corrupt(`learning index page ${page} has an entry with an out-of-bounds length`);
  }
  if (typeof entry.checksum !== 'string' || !DIGEST_RE.test(entry.checksum)) {
    throw corrupt(`learning index page ${page} has an entry with an invalid checksum`);
  }
}

function hasNextPage(dir, page) {
  if (!Number.isInteger(page) || page < 1) return false;
  if (!assertSafeStoreDir(dir)) return false;
  const file = pagePath(dir, page);
  assertSafeIndexFile(dir, file);
  return fs.existsSync(file);
}

// Reads one page; increments counters when supplied. Returns null when the
// page does not exist (no file is opened, nothing is created).
function readPage(dir, page, counters) {
  if (!Number.isInteger(page) || page < 1) throw corrupt('learning index page number is invalid');
  if (!assertSafeStoreDir(dir)) return null;
  const file = pagePath(dir, page);
  assertSafeIndexFile(dir, file);
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!st.isFile()) throw corrupt(`learning index page ${page} is not a plain file`);
  if (st.size > MAX_PAGE_BYTES) throw corrupt(`learning index page ${page} exceeds the maximum page size`);
  const buf = fs.readFileSync(file);
  if (counters) {
    counters.bytesRead += buf.length;
    counters.filesRead += 1;
  }
  let doc;
  try {
    doc = JSON.parse(buf.toString('utf8'));
  } catch (err) {
    throw corrupt(`learning index page ${page} is not valid JSON`);
  }
  if (
    !doc ||
    typeof doc !== 'object' ||
    Array.isArray(doc) ||
    doc.schema !== INDEX_SCHEMA ||
    !Array.isArray(doc.entries)
  ) {
    throw corrupt(`learning index page ${page} is malformed`);
  }
  if (doc.page !== page) throw corrupt(`learning index page ${page} names a different page`);
  if (!Number.isInteger(doc.generation) || doc.generation < 0) {
    throw corrupt(`learning index page ${page} has an invalid generation`);
  }
  if (doc.entries.length > PAGE_SIZE) {
    throw corrupt(`learning index page ${page} exceeds the maximum entry count`);
  }
  let lastSeq = 0;
  for (const entry of doc.entries) {
    validateEntry(entry, page);
    if (entry.seq <= lastSeq) throw corrupt(`learning index page ${page} entries are not strictly ordered`);
    lastSeq = entry.seq;
  }
  return doc;
}

function writePage(dir, page, { scope, generation, entries }) {
  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  if (sorted.length > PAGE_SIZE) {
    throw corrupt(`learning index page ${page} exceeds the maximum entry count`);
  }
  for (const entry of sorted) validateEntry(entry, page);
  assertSafeStoreDir(dir);
  const indexDir = path.join(dir, 'index');
  const indexProblem = paths.unsafePath(dir, indexDir, 'dir');
  if (indexProblem) throw unsafe(`unsafe learning index path (${indexProblem}); refused`);
  const file = pagePath(dir, page);
  assertSafeIndexFile(dir, file);
  const doc = { schema: INDEX_SCHEMA, scope, page, generation, entries: sorted };
  fsx.writeAtomic(file, `${JSON.stringify(doc)}\n`);
}

function mergePageEntries(existing, incoming) {
  const bySeq = new Map();
  for (const entry of existing || []) {
    if (entry && Number.isInteger(entry.seq)) bySeq.set(entry.seq, entry);
  }
  for (const entry of incoming || []) {
    if (entry && Number.isInteger(entry.seq)) bySeq.set(entry.seq, entry);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

module.exports = {
  INDEX_SCHEMA,
  PAGE_SIZE,
  MAX_PAGE_BYTES,
  pageForSeq,
  pageName,
  pagePath,
  hasNextPage,
  readPage,
  writePage,
  mergePageEntries,
};
