'use strict';

// The mission shelf: a whole mission put aside and brought back exactly as it
// was.
//   .maestro/shelves/<name>/manifest.json  the manifest (schema maestro-shelf.v1)
//   .maestro/shelves/<name>/mission/       the mission's .maestro entries, except
//                                          the project-level folders (PROJECT_DIRS)
// The manifest records the state, the plan, the first line of GOAL.md, the git
// HEAD and the sha256 of every file under mission/. A resume verifies every
// file against the manifest before it moves anything (TAMPER_DETECTED), so a
// hand-edited shelf never reaches the working mission. A symlink, junction or
// special entry is never hashed, moved or restored: it refuses the shelf.
// Every rename of a move is retried while it is busy and rolled back when it
// still fails (F-009): .maestro/ is never left half in the shelf. A rollback
// that fails itself names every entry that stays where it is, and the caller
// (mission resume) puts the outgoing mission back only when the incoming move
// was rolled back completely. A folder is emptied without recursion: content
// that was not seen is never deleted.
// A manifest that cannot be built or written fails the command (M-5): the
// mission is put back where it came from. A discarded mission is emptied file
// by file: only the files the caller verified are removed, and a folder that
// still holds something keeps it (C-5).

const fs = require('node:fs');
const path = require('node:path');

const { sha256, retryBusy, writeAtomic } = require('./fsx.js');
const paths = require('./paths.js');

const SCHEMA = 'maestro-shelf.v1';
// A shelf name becomes a folder name: it must be safe on every platform.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const shelvesDir = (root) => path.join(paths.maestroDir(root), 'shelves');
const shelfDir = (root, name) => path.join(shelvesDir(root), name);
const missionDir = (root, name) => path.join(shelfDir(root, name), 'mission');
const manifestPath = (root, name) => path.join(shelfDir(root, name), 'manifest.json');

const isValidName = (name) => typeof name === 'string' && NAME_RE.test(name);

const notPlain = (child) => `${child} is a symlink, junction or special file, not a plain file`;

// The kind of an entry: 'dir' or 'file' for a real directory or a plain file,
// null for a symlink, junction or special file. The dirent and lstat are both
// checked: a dirent type can lag behind a link.
function entryKind(abs, ent) {
  if (ent.isSymbolicLink()) return null;
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    throw new Error(`${abs} could not be read (${err.message})`);
  }
  if (st.isSymbolicLink()) return null;
  if (st.isDirectory()) return 'dir';
  if (st.isFile()) return 'file';
  return null;
}

// {<path relative to dir, forward slashes>: sha256} of every file under dir.
// A folder that cannot be read is an error, never an empty folder: a manifest
// that misses a file refuses the shelf when it comes back (M-5). A symlink,
// junction or special entry is an error too: only plain files and real folders
// are hashed.
function fileHashes(dir) {
  const out = {};
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch (err) {
      throw new Error(`${path.join(dir, rel)} could not be read (${err.message})`);
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(dir, child);
      const kind = entryKind(abs, ent);
      if (kind === 'dir') walk(child);
      else if (kind === 'file') out[child] = sha256(fs.readFileSync(abs));
      else throw new Error(notPlain(child));
    }
  };
  walk('');
  return out;
}

// The path of a folder relative to the project root, for a message.
const rel = (root, abs) => path.relative(root, abs).split(path.sep).join('/');

// Moves the entries back to where they came from (a rename that failed after
// others had succeeded). The entries that cannot be moved back stay where they
// are: the caller names them and where they are.
function moveBack(names, from, to) {
  const moved = [];
  const left = [];
  for (const name of names) {
    try {
      retryBusy(() => fs.renameSync(path.join(from, name), path.join(to, name)));
      moved.push(name);
    } catch {
      left.push(name); // the entry stays where it is
    }
  }
  return { moved, left };
}

// Removes a folder that holds nothing; a folder that still holds something (or
// that is gone) is left alone.
function removeEmptyDir(dir) {
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // not empty, or gone
  }
}

// Removes the shelf folder of a mission that is back where it belongs: the
// mission/ folder first, then the manifest, then the folder itself. Every
// removal is without recursion: a folder that still holds something is kept
// and the failure is thrown, so content nobody saw is never deleted.
function removeShelf(root, name) {
  const mission = missionDir(root, name);
  try {
    fs.rmdirSync(mission);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  try {
    fs.unlinkSync(manifestPath(root, name));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  try {
    fs.rmdirSync(shelfDir(root, name));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

// Discards a mission that is set aside: the files the caller verified (the
// init layout) are removed and the layout folders are removed when they are
// empty. Nothing is removed recursively: a file that was written while the
// mission was being discarded keeps its folder alive. The entries that stay
// are named, so the caller can report where they are.
function discardStaged(root, name, files) {
  const dir = missionDir(root, name);
  const kept = [];
  for (const file of files) {
    try {
      fs.unlinkSync(path.join(dir, file));
    } catch (err) {
      if (err.code !== 'ENOENT') kept.push(file);
    }
  }
  for (const d of paths.LAYOUT_DIRS) {
    try {
      fs.rmdirSync(path.join(dir, d));
    } catch (err) {
      if (err.code !== 'ENOENT') kept.push(d);
    }
  }
  return kept;
}

// Moves every entry of .maestro/ except shelves/ and the project-level folders
// (PROJECT_DIRS: setup, review, test, which belong to the project and stay)
// into the shelf's mission/. A busy rename (a file another process holds open)
// is retried; when one still fails, the entries already moved go back and the
// error is thrown (F-009): a
// half-moved .maestro/ splits the mission's state in two places. A rollback
// that fails itself names every entry that stays where it is. A symlink,
// junction or special entry is refused before any rename: a link is never
// shelved, so a later manifest failure cannot strand it.
function moveOut(root, name) {
  const maestro = paths.maestroDir(root);
  const dest = missionDir(root, name);
  const shelvesWereThere = fs.existsSync(shelvesDir(root));
  fs.mkdirSync(dest, { recursive: true });
  const moved = [];
  try {
    const entries = fs
      .readdirSync(maestro, { withFileTypes: true })
      .filter((ent) => ent.name !== 'shelves' && !paths.PROJECT_DIRS.includes(ent.name));
    for (const ent of entries) {
      if (entryKind(path.join(maestro, ent.name), ent) === null) {
        throw new Error(notPlain(rel(root, path.join(maestro, ent.name))));
      }
    }
    for (const ent of entries) {
      retryBusy(() => fs.renameSync(path.join(maestro, ent.name), path.join(dest, ent.name)));
      moved.push(ent.name);
    }
  } catch (err) {
    const { left } = moveBack(moved, dest, maestro);
    if (left.length === 0) {
      let kept = '';
      try {
        removeShelf(root, name);
        if (!shelvesWereThere) removeEmptyDir(shelvesDir(root));
      } catch (cleanupErr) {
        kept = `; the empty shelf ${name} could not be removed (${cleanupErr.message})`;
      }
      err.message = `${err.message}; the move was rolled back, nothing changed${kept}`;
    } else {
      err.message = `${err.message}; the rollback could not move ${left.length} entr${left.length === 1 ? 'y' : 'ies'} back; ${left.join(', ')} stay in ${rel(root, dest)}`;
    }
    throw err;
  }
  return dest;
}

// Moves a shelf's mission/ back to .maestro/ and leaves the empty shelf where
// it is: the caller removes it once the move is complete, so a clean-up that
// fails is never mistaken for a failed move. A rename that still fails after
// the retry puts the entries already moved back into the shelf and throws
// (F-009): the shelf keeps what it held. The error says how far the rollback
// came:
//   err.rollback === 'complete'  .maestro/ is as it was before the move
//   err.rollback === 'partial'    entries of the mission are still active in
//                                  .maestro/ (err.stranded) and the ones that
//                                  never moved are still in the shelf
//                                  (err.shelved); they must not be overwritten
// A shelf whose mission/ holds a project-level folder (PROJECT_DIRS, a legacy
// shelf) or a symlink, junction or special entry is refused before any rename:
// a project-level folder never comes back over the live project and a link is
// never moved back.
function moveIn(root, name) {
  const src = missionDir(root, name);
  const maestro = paths.maestroDir(root);
  const moved = [];
  let entries;
  let link = null;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
    link = entries.find((ent) => entryKind(path.join(src, ent.name), ent) === null);
  } catch (err) {
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  const projectLevel = entries.find((ent) => paths.PROJECT_DIRS.includes(ent.name));
  if (projectLevel) {
    const err = new Error(
      `${rel(root, path.join(src, projectLevel.name))} is project-level, not mission state: the shelf cannot be moved back`,
    );
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  if (link) {
    const err = new Error(
      `${notPlain(rel(root, path.join(src, link.name)))}: the shelf cannot be moved back`,
    );
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    try {
      retryBusy(() => fs.renameSync(path.join(src, ent.name), path.join(maestro, ent.name)));
    } catch (err) {
      const { left } = moveBack(moved, maestro, src);
      if (left.length === 0) {
        err.rollback = 'complete';
        err.message = `${err.message}; the move was rolled back, the shelf still holds the mission, nothing changed`;
      } else {
        err.rollback = 'partial';
        err.stranded = left.map((n) => ({ name: n, where: rel(root, path.join(maestro, n)) }));
        err.shelved = entries.slice(i).map((e) => ({ name: e.name, where: rel(root, path.join(src, e.name)) }));
        err.message = `${err.message}; the rollback could not move ${left.length} entr${left.length === 1 ? 'y' : 'ies'} back; ${left.join(', ')} stay in ${rel(root, maestro)}`;
      }
      throw err;
    }
    moved.push(ent.name);
  }
}

// Moves the entries of a shelf's mission/ back into .maestro/, one by one,
// and leaves the shelf folder where it is: the outgoing mission of a resume is
// put back this way when the incoming move fails. The entries that cannot be
// moved back stay in the shelf, and the caller names them: a name already
// taken in .maestro/ is never overwritten, a project-level folder (PROJECT_DIRS)
// never comes back over the live project, and a symlink, junction or special
// entry is never moved back. A shelf that cannot be read is reported as an
// error: nothing was restored, nothing is known to be lost, and the shelf must
// not be cleaned up.
function restoreInto(root, name) {
  const src = missionDir(root, name);
  const maestro = paths.maestroDir(root);
  const moved = [];
  const left = [];
  let entries;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (err) {
    return { moved, left, error: err }; // the shelf could not be read
  }
  for (const ent of entries) {
    if (paths.PROJECT_DIRS.includes(ent.name)) {
      left.push(ent.name); // project-level: never moved back over the live project
      continue;
    }
    let kind = null;
    try {
      kind = entryKind(path.join(src, ent.name), ent);
    } catch {
      kind = null; // the entry could not be read: it stays in the shelf
    }
    if (kind === null) {
      left.push(ent.name); // a symlink, junction or special entry stays in the shelf
      continue;
    }
    const dest = path.join(maestro, ent.name);
    if (fs.existsSync(dest)) {
      left.push(ent.name); // .maestro/ holds that name already: it is never overwritten
      continue;
    }
    try {
      retryBusy(() => fs.renameSync(path.join(src, ent.name), dest));
      moved.push(ent.name);
    } catch {
      left.push(ent.name); // the entry stays in the shelf
    }
  }
  return { moved, left };
}

function writeManifest(root, name, manifest) {
  writeAtomic(manifestPath(root, name), `${JSON.stringify(manifest, null, 2)}\n`);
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
// with the recorded sha256, and no other file may be there. A symlink, junction
// or special entry refuses the shelf: fileHashes throws and the shelf is read
// as unreadable.
function verify(root, name) {
  const manifest = readManifest(root, name);
  if (!manifest || manifest.schema !== SCHEMA) {
    return { ok: false, reason: `the manifest is missing or not ${SCHEMA}` };
  }
  const dir = missionDir(root, name);
  if (!fs.existsSync(dir)) return { ok: false, reason: 'the mission/ folder is missing' };
  let actual;
  try {
    actual = fileHashes(dir);
  } catch (err) {
    return { ok: false, reason: `the shelf could not be read (${err.message})` };
  }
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
  restoreInto,
  removeShelf,
  discardStaged,
  writeManifest,
  readManifest,
  list,
  verify,
};
