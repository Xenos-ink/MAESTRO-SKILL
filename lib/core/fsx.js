'use strict';

// P2 — filesystem helpers: atomic write (tmp + rename), sha256, JSONL
// append/read. Node built-ins only.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// Blocks the thread for `ms` milliseconds (no busy loop).
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Windows: a rename or delete onto a file another process has open (a reader,
// an antivirus scan) fails EPERM/EBUSY/EACCES for a moment. Retry `fn` a few
// times there; anywhere else, and after the last try, the error is thrown.
const BUSY = ['EPERM', 'EBUSY', 'EACCES'];
function retryBusy(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (process.platform !== 'win32' || !BUSY.includes(err.code) || attempt >= 10) throw err;
      sleep(attempt * 20);
    }
  }
}

// Write to a sibling temp file, then rename over the target, so readers never
// see a half-written file.
function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  try {
    retryBusy(() => fs.renameSync(tmp, file));
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function writeJson(file, obj) {
  writeAtomic(file, `${JSON.stringify(obj, null, 2)}\n`);
}

function appendJsonl(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
}

// Parsed lines of a JSONL file; [] when the file does not exist. Throws on a
// line that is not valid JSON.
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

module.exports = { sha256, sleep, retryBusy, writeAtomic, writeJson, appendJsonl, readJsonl };
