'use strict';

// P6 — CLI discovery. Source: the delegate-discover.v1 JSON file named by env
// MAESTRO_DISCOVERED_FIXTURE when set (tests; nothing is spawned), otherwise
// the stdout of the vendored delegates/skills/delegate-setup/scripts/
// discover.mjs (no arguments; exit 0 even when nothing is installed), run
// with process.execPath and no shell. Only supported engines (capabilities
// MATRIX) are returned; every other discovered key is dropped.
//
// Integrity (deviation 31): the vendored script AND every vendored file it
// imports at runtime (its import closure, transitively) are hash-verified
// against delegates/UPSTREAM.json BEFORE it is spawned, so a file whose bytes
// differ from the manifest is refused and never executed. The imported
// implementers.mjs is verified like the spawned discover.mjs itself: ADR-005
// promises that no unpinned vendored script executes, and an imported module
// executes too. The check is the one verifier of the delegation layer
// (verifyVendored), which the relay spawn (dispatch.js) uses as well.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { sha256 } = require('../core/fsx.js');
const { isSupported } = require('./capabilities.js');

const DELEGATES_ROOT = path.join(__dirname, '..', '..', 'delegates');
const DISCOVER_REL = 'skills/delegate-setup/scripts/discover.mjs';
const DISCOVER_SCRIPT = path.join(
  DELEGATES_ROOT,
  'skills',
  'delegate-setup',
  'scripts',
  'discover.mjs',
);
const TIMEOUT_MS = 180000;

// The import specifiers of one vendored module: the files it loads when it
// runs. The static forms (import ... from './x.mjs', export ... from
// './x.mjs', import './x.mjs') and a literal dynamic import are read; a bare
// specifier is a Node built-in, not a vendored file.
const STATIC_IMPORTS = /^[ \t]*(?:import|export)\b(?:[^'"]*?\bfrom\b[ \t]*)?['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORTS = /\bimport[ \t]*\([ \t]*['"]([^'"]+)['"]/g;

// The one verifier of the delegation layer: the bytes of one file of a relay
// root against the sha256 recorded for it in <root>/UPSTREAM.json
// ({files: {<rel path>: <sha256>}}). Throws when the manifest cannot be read
// or the bytes differ, so a file that is not verified is never spawned. The
// relay spawn (dispatch.js) and the discovery spawn (readReport below) both
// use it.
function verifyVendored(root, relName) {
  const manifestFile = path.join(root, 'UPSTREAM.json');
  const file = path.join(root, ...relName.split('/'));
  let expected;
  try {
    expected = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).files[relName];
  } catch (err) {
    throw new Error(`cannot read the vendored manifest ${manifestFile}: ${err.message}`);
  }
  if (typeof expected !== 'string') {
    throw new Error(`${file} is not listed in ${manifestFile}; refusing to run it`);
  }
  if (expected !== sha256(fs.readFileSync(file))) {
    throw new Error(`${file} does not match its sha256 in ${manifestFile}; refusing to run it`);
  }
}

// The manifest path a relative specifier names, resolved against the
// directory of the importing file ('.' and '..' folded). Null when the
// target leaves the vendored tree: such a file is not a vendored file.
function resolveRelative(fromRel, spec) {
  const parts = fromRel.split('/').slice(0, -1);
  for (const part of spec.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

// The vendored files one verified module imports at runtime. A target that is
// not on disk cannot run, so it is not verified; a target that is on disk is
// verified even when the manifest does not list it (an unpinned vendored
// file is refused, not run).
function vendoredImports(root, rel) {
  const file = path.join(root, ...rel.split('/'));
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const re of [STATIC_IMPORTS, DYNAMIC_IMPORTS]) {
    for (const match of source.matchAll(re)) {
      const spec = match[1];
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const target = resolveRelative(rel, spec);
      if (!target || seen.has(target)) continue;
      seen.add(target);
      if (fs.existsSync(path.join(root, ...target.split('/')))) out.push(target);
    }
  }
  return out;
}

// Every vendored file a spawned script loads: the file itself and the files
// it imports, transitively. Each one is verified with the one verifier
// (verifyVendored) against the same manifest, so a tampered file anywhere in
// the closure is refused before the spawn and never runs.
function verifyVendoredClosure(root, relName) {
  const seen = new Set();
  const queue = [relName];
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    verifyVendored(root, rel);
    for (const dep of vendoredImports(root, rel)) queue.push(dep);
  }
}

function parseReport(text, source) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`discovery: ${source} is not valid JSON (${err.message})`);
  }
}

function readReport() {
  const fixture = process.env.MAESTRO_DISCOVERED_FIXTURE;
  if (fixture) {
    const file = path.resolve(fixture);
    return parseReport(fs.readFileSync(file, 'utf8'), file);
  }
  // The vendored script and every vendored file it imports are verified
  // before it runs: an unverified file is refused, never spawned.
  verifyVendoredClosure(DELEGATES_ROOT, DISCOVER_REL);
  const res = spawnSync(process.execPath, [DISCOVER_SCRIPT], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) throw new Error(`discovery: cannot run ${DISCOVER_SCRIPT}: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`discovery: discover.mjs exited ${res.status}: ${(res.stderr || '').trim()}`);
  }
  return parseReport(res.stdout, 'discover.mjs output');
}

// [{ key, path, version }] for every discovered SUPPORTED engine, path and
// version copied verbatim; other per-entry fields are ignored.
function discover() {
  const report = readReport();
  if (!report || !Array.isArray(report.discovered)) {
    throw new Error('discovery: the report has no "discovered" array');
  }
  const seen = new Set();
  const out = [];
  for (const entry of report.discovered) {
    if (!entry || !isSupported(entry.key) || seen.has(entry.key)) continue;
    seen.add(entry.key);
    out.push({
      key: entry.key,
      path: entry.path,
      version: entry.version === undefined ? null : entry.version,
      models: entry.models && typeof entry.models === 'object' ? entry.models : null,
    });
  }
  return out;
}

module.exports = { DISCOVER_SCRIPT, verifyVendored, verifyVendoredClosure, discover };
