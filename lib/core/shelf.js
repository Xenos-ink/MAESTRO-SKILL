'use strict';

// The mission shelf: a whole mission put aside and brought back exactly as it
// was.
//   .maestro/shelves/<name>/manifest.json  the manifest (schema maestro-shelf.v1)
//   .maestro/shelves/<name>/mission/       the .maestro/ contents of the mission
// The manifest records the state, the plan, the first line of GOAL.md, the git
// HEAD and the sha256 of every file under mission/. A resume verifies every
// file against the manifest before it moves anything (TAMPER_DETECTED), so a
// hand-edited shelf never reaches the working mission.

const fs = require('node:fs');
const path = require('node:path');

const { sha256 } = require('./fsx.js');
const paths = require('./paths.js');

const SCHEMA = 'maestro-shelf.v1';
// A shelf name becomes a folder name: it must be safe on every platform.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const shelvesDir = (root) => path.join(paths.maestroDir(root), 'shelves');
const shelfDir = (root, name) => path.join(shelvesDir(root), name);
const missionDir = (root, name) => path.join(shelfDir(root, name), 'mission');
const manifestPath = (root, name) => path.join(shelfDir(root, name), 'manifest.json');

const isValidName = (name) => typeof name === 'string' && NAME_RE.test(name);

// {<path relative to dir, forward slashes>: sha256} of every file under dir.
function fileHashes(dir) {
  const out = {};
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return; // vanished or unreadable
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(dir, child);
      if (ent.isDirectory()) walk(child);
      else if (ent.isFile()) out[child] = sha256(fs.readFileSync(abs));
    }
  };
  walk('');
  return out;
}

// Moves every entry of .maestro/ except shelves/ into the shelf's mission/.
function moveOut(root, name) {
  const maestro = paths.maestroDir(root);
  const dest = missionDir(root, name);
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(maestro, { withFileTypes: true })) {
    if (ent.name === 'shelves') continue;
    fs.renameSync(path.join(maestro, ent.name), path.join(dest, ent.name));
  }
  return dest;
}

// Moves a shelf's mission/ back to .maestro/ and removes the shelf folder.
function moveIn(root, name) {
  const src = missionDir(root, name);
  const maestro = paths.maestroDir(root);
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    fs.renameSync(path.join(src, ent.name), path.join(maestro, ent.name));
  }
  fs.rmSync(shelfDir(root, name), { recursive: true, force: true });
}

// Deletes every entry of .maestro/ except shelves/ (a fresh mission nobody
// touched is discarded, not shelved).
function discardCurrent(root) {
  const maestro = paths.maestroDir(root);
  for (const ent of fs.readdirSync(maestro, { withFileTypes: true })) {
    if (ent.name === 'shelves') continue;
    fs.rmSync(path.join(maestro, ent.name), { recursive: true, force: true });
  }
}

function writeManifest(root, name, manifest) {
  fs.mkdirSync(shelfDir(root, name), { recursive: true });
  fs.writeFileSync(manifestPath(root, name), `${JSON.stringify(manifest, null, 2)}\n`);
}

function readManifest(root, name) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(root, name), 'utf8'));
  } catch {
    return null;
  }
}

// The shelves, by name; each with its manifest (null when unreadable).
function list(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(shelvesDir(root), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((ent) => ent.isDirectory())
    .map((ent) => ent.name)
    .sort()
    .map((name) => ({ name, manifest: readManifest(root, name) }));
}

// Checks the shelf against its manifest: every recorded file must be there
// with the recorded sha256, and no other file may be there.
function verify(root, name) {
  const manifest = readManifest(root, name);
  if (!manifest || manifest.schema !== SCHEMA) {
    return { ok: false, reason: `the manifest is missing or not ${SCHEMA}` };
  }
  const dir = missionDir(root, name);
  if (!fs.existsSync(dir)) return { ok: false, reason: 'the mission/ folder is missing' };
  const actual = fileHashes(dir);
  const recorded = manifest.files || {};
  for (const [rel, sha] of Object.entries(recorded)) {
    if (!(rel in actual)) return { ok: false, reason: `${rel} is missing from the shelf` };
    if (actual[rel] !== sha) return { ok: false, reason: `${rel} does not match its recorded sha256` };
  }
  for (const rel of Object.keys(actual)) {
    if (!(rel in recorded)) return { ok: false, reason: `${rel} is not recorded in the manifest` };
  }
  return { ok: true, manifest };
}

module.exports = {
  SCHEMA,
  NAME_RE,
  isValidName,
  shelvesDir,
  shelfDir,
  missionDir,
  manifestPath,
  fileHashes,
  moveOut,
  moveIn,
  discardCurrent,
  writeManifest,
  readManifest,
  list,
  verify,
};
