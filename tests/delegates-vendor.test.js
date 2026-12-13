'use strict';

// Tests for the vendored delegate-skills subset in delegates/ (phase P5).
// Written before the vendored tree existed (RED first), per the phase
// test-first protocol in the master mission §7.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const delegatesDir = path.join(repoRoot, 'delegates');
const manifestPath = path.join(delegatesDir, 'UPSTREAM.json');
const verifyScript = path.join(repoRoot, 'scripts', 'verify-delegates.js');

// Read-only comparison source for the vendoring test (mission §7 P5): a
// directory holding a second hash-verified UPSTREAM.json. Only ever read; the
// test skips when the variable is unset or the directory does not exist.
const sourceDir = process.env.MAESTRO_DELEGATES_SOURCE;

// Files authored by this repo inside delegates/, not vendored from upstream.
const authoredFiles = new Set(['UPSTREAM.json', 'NOTICE.md']);

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...listFiles(path.join(dir, entry.name), rel));
    } else {
      out.push(rel);
    }
  }
  return out.sort();
}

test('every file listed in delegates/UPSTREAM.json matches its sha256', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const files = manifest.files;
  assert.ok(files && typeof files === 'object', 'UPSTREAM.json has a files map');
  assert.ok(Object.keys(files).length > 0, 'the files map is non-empty');
  for (const [rel, expected] of Object.entries(files)) {
    const file = path.join(delegatesDir, ...rel.split('/'));
    assert.ok(fs.existsSync(file), `listed file exists on disk: ${rel}`);
    assert.strictEqual(sha256File(file), expected, `sha256 matches for ${rel}`);
  }
});

test('the sha256 of every copied file equals the source UPSTREAM.json entry for the same path', (t) => {
  if (!sourceDir || !fs.existsSync(path.join(sourceDir, 'UPSTREAM.json'))) {
    t.skip(`source manifest not available (set MAESTRO_DELEGATES_SOURCE): ${sourceDir || '(unset)'}`);
    return;
  }
  const source = JSON.parse(
    fs.readFileSync(path.join(sourceDir, 'UPSTREAM.json'), 'utf8')
  );
  const vendored = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).files;
  const copied = listFiles(delegatesDir).filter(
    (rel) => !authoredFiles.has(rel)
  );
  assert.deepStrictEqual(
    copied,
    Object.keys(vendored).sort(),
    'the vendored tree and the files map list exactly the same paths'
  );
  for (const rel of Object.keys(vendored)) {
    assert.ok(
      Object.hasOwn(source.files, rel),
      `path is present in the source manifest: ${rel}`
    );
    assert.strictEqual(
      vendored[rel],
      source.files[rel],
      `sha256 equals the source entry for ${rel}`
    );
  }
});

test('a mutated temp copy makes verify-delegates.js exit 1', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-p5-mutate-'));
  try {
    fs.cpSync(delegatesDir, tmp, { recursive: true });
    fs.appendFileSync(path.join(tmp, 'LICENSE'), 'X');
    const run = spawnSync(process.execPath, [verifyScript, tmp], {
      encoding: 'utf8',
    });
    assert.strictEqual(
      run.status,
      1,
      `verify exits 1 on a mutated copy (got ${run.status})`
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
