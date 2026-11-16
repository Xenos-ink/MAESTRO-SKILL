'use strict';

// Verifies that every file under delegates/ is byte-identical to the copy
// recorded in delegates/UPSTREAM.json (phase P5).
//
// Usage: node scripts/verify-delegates.js [delegates-dir]
//
// The optional argument points at an alternative delegates directory (used by
// the mutation test). Exit codes: 0 = verified; 1 = any hash mismatch, any
// file on disk that is not in the manifest (extra), or any manifest entry
// with no file on disk (missing); a missing or unreadable manifest is also 1.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const delegatesDir = path.resolve(
  process.argv[2] || path.join(__dirname, '..', 'delegates')
);
const manifestPath = path.join(delegatesDir, 'UPSTREAM.json');

// Authored by this repo inside delegates/, never vendored from upstream.
const authoredFiles = new Set(['UPSTREAM.json', 'NOTICE.md']);

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walkRelative(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRelative(full));
    else out.push(path.relative(delegatesDir, full).split(path.sep).join('/'));
  }
  return out.sort();
}

let expected;
try {
  expected = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).files;
  if (!expected || typeof expected !== 'object') throw new Error('no files map');
} catch (err) {
  console.error(`verify-delegates: FAILED — cannot read ${manifestPath}: ${err.message}`);
  process.exit(1);
}

const problems = [];
const onDisk = new Set(
  walkRelative(delegatesDir).filter((rel) => !authoredFiles.has(rel))
);

for (const rel of onDisk) {
  if (!Object.hasOwn(expected, rel)) problems.push(`extra file not in UPSTREAM.json: ${rel}`);
}
for (const [rel, hash] of Object.entries(expected)) {
  if (!onDisk.has(rel)) {
    problems.push(`missing file listed in UPSTREAM.json: ${rel}`);
    continue;
  }
  const actual = sha256File(path.join(delegatesDir, ...rel.split('/')));
  if (actual !== hash) {
    problems.push(`hash mismatch: ${rel} expected ${hash} got ${actual}`);
  }
}

if (problems.length > 0) {
  console.error(`verify-delegates: FAILED — ${problems.length} problem(s) in ${delegatesDir}`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `verify-delegates: OK — ${Object.keys(expected).length} vendored files match UPSTREAM.json sha256`
);
process.exit(0);
