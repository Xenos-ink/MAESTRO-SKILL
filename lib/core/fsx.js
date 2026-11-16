'use strict';

// P2 — filesystem helpers: atomic write (tmp + rename), sha256, JSONL
// append/read. Node built-ins only.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// Write to a sibling temp file, then rename over the target, so readers never
// see a half-written file.
function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  try {
    fs.renameSync(tmp, file);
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

module.exports = { sha256, writeAtomic, writeJson, appendJsonl, readJsonl };
