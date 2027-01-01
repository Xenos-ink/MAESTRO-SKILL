'use strict';

// P2 — filesystem helpers: atomic write (tmp + rename), sha256, JSONL
// append/read. Node built-ins only.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const paths = require('./paths.js');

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
// see a half-written file. The temp file is created exclusively with an
// unpredictable name; with { fsync: true } it is flushed to disk before the
// rename makes it visible.
function writeAtomic(file, content, { fsync = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let tmp;
  let fd;
  for (;;) {
    tmp = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fd = fs.openSync(tmp, 'wx');
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  try {
    try {
      fs.writeFileSync(fd, content);
      if (fsync) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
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

// Same as readJsonl, but a torn or corrupt line is reported instead of thrown:
// {records, torn: [{line, text, reason}]}. Used where one bad line must not
// block the reader (deviation 18).
function readJsonlTolerant(file) {
  const records = [];
  const torn = [];
  if (!fs.existsSync(file)) return { records, torn };
  fs.readFileSync(file, 'utf8')
    .split('\n')
    .forEach((text, index) => {
      if (text.trim() === '') return;
      try {
        records.push(JSON.parse(text));
      } catch (err) {
        torn.push({ line: index + 1, text, reason: err.message });
      }
    });
  return { records, torn };
}

// The global configuration file <MAESTRO_HOME>/config.json.
function configPath() {
  return path.join(paths.globalHome(), 'config.json');
}

// The parsed config, or null when it does not exist yet. A config that cannot
// be read or parsed is an error that names the file (F-019), so the owner can
// find it; `config --reset-wizard` is the only way back.
function readConfig() {
  const file = configPath();
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read the configuration ${file}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(
      `cannot parse the configuration ${file}: ${err.message}; run "maestro config --reset-wizard" to recover it`,
    );
  }
}

module.exports = { sha256, sleep, retryBusy, writeAtomic, writeJson, appendJsonl, readJsonl, readJsonlTolerant, configPath, readConfig };
