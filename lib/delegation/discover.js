'use strict';

// P6 — CLI discovery. Source: the delegate-discover.v1 JSON file named by env
// MAESTRO_DISCOVERED_FIXTURE when set (tests; nothing is spawned), otherwise
// the stdout of the vendored delegates/skills/delegate-setup/scripts/
// discover.mjs (no arguments; exit 0 even when nothing is installed), run
// with process.execPath and no shell. Only supported engines (capabilities
// MATRIX) are returned; every other discovered key is dropped.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { isSupported } = require('./capabilities.js');

const DISCOVER_SCRIPT = path.join(
  __dirname,
  '..',
  '..',
  'delegates',
  'skills',
  'delegate-setup',
  'scripts',
  'discover.mjs',
);
const TIMEOUT_MS = 180000;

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

module.exports = { DISCOVER_SCRIPT, discover };
