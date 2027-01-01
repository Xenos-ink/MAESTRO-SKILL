'use strict';

// The mission shelf: a whole mission put aside and brought back exactly as it
// was.
//   .maestro/shelves/<name>/manifest.json  the manifest (schema maestro-shelf.v1)
//   .maestro/shelves/<name>/mission/       the mission's .maestro entries, except
//                                          the project-level folders (PROJECT_DIRS)
// The manifest records the state, the plan, the first line of GOAL.md, the git
// HEAD and the sha256 of every file under mission/. A resume verifies every
// file against the manifest before it moves anything (TAMPER_DETECTED), so a
// hand-edited shelf never reaches the working mission. A symlink, junction,
// special entry or hard-linked file is never hashed, moved or restored: it
// refuses the shelf. The shelf chain (container, shelf folder, manifest,
// mission folder) is validated with lstat before any mkdir, read, rename or
// cleanup, and trees that would be moved or discarded are preflighted
// recursively, so a link can never redirect a move into a learning store.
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
const kindProblem = (kind, child) =>
  kind === 'hardlink' ? `${child} is a hard-linked file, not a plain file` : notPlain(child);

// The kind of an entry: 'dir' or 'file' for a real directory or a plain,
// singly-linked file, 'hardlink' for a hard-linked file, null for a symlink,
// junction or special file. The dirent and lstat are both checked: a dirent
// type can lag behind a link.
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
  if (st.isFile()) return st.nlink > 1 ? 'hardlink' : 'file';
  return null;
}

// Recursively checks a directory tree that would be moved, restored or
// deleted: every entry must be a real directory or a plain, singly-linked
// file. Returns the first symlink, junction, special entry or hard-linked
// file, or null when the tree is plain.
function treeProblem(dir, rel = '') {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return `${dir} could not be read (${err.message})`;
  }
  for (const ent of entries) {
    const child = rel ? `${rel}/${ent.name}` : ent.name;
    const abs = path.join(dir, ent.name);
    let kind;
    try {
      kind = entryKind(abs, ent);
    } catch (err) {
      return err.message;
    }
    if (kind === 'dir') {
      const bad = treeProblem(abs, child);
      if (bad) return bad;
    } else if (kind !== 'file') {
      return kindProblem(kind, child);
    }
  }
  return null;
}

// The same check for one entry of a directory (a file or a whole directory).
function entryProblem(abs, ent, label) {
  let kind;
  try {
    kind = entryKind(abs, ent);
  } catch (err) {
    return err.message;
  }
  if (kind === 'dir') return treeProblem(abs, label);
  if (kind === 'file') return null;
  return kindProblem(kind, label);
}

// The first unsafe path in the shelf chain, or null: the shelves container,
// this shelf's folder, its manifest and its mission/ folder must be plain
// directories/files when they exist, never a symlink, junction or hard-linked
// file. Missing paths are fine: they are created later as plain folders.
function shelfPathProblem(root, name) {
  return (
    paths.unsafePath(root, manifestPath(root, name), 'file') ||
    paths.unsafePath(root, missionDir(root, name), 'dir')
  );
}

// {<path relative to dir, forward slashes>: sha256} of every file under dir.
// A folder that cannot be read is an error, never an empty folder: a manifest
// that misses a file refuses the shelf when it comes back (M-5). A symlink,
// junction, special entry or hard-linked file is an error too: only plain
// files and real folders are hashed.
function fileHashes(dir) {
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    throw new Error(`${dir} could not be read (${err.message})`);
  }
  if (!st.isDirectory()) throw new Error(`${dir} is not a plain directory`);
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
      else throw new Error(kindProblem(kind, child));
    }
  };
  walk('');
  return out;
}

// The path of a folder relative to the project root, for a message.
const rel = (root, abs) => path.relative(root, abs).split(path.sep).join('/');

// Moves the entries back to where they came from (a rename that failed after
// others had succeeded). The entries that cannot be moved back stay where they
// are: the caller names them and where they are. An unsafe source or
// destination directory (a link in the path chain) moves nothing back.
function moveBack(root, names, from, to) {
  const moved = [];
  const left = [];
  if (paths.unsafePath(root, from, 'dir') || paths.unsafePath(root, to, 'dir')) {
    return { moved, left: [...names] };
  }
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

// Removes a folder that holds nothing; a folder that still holds something, a
// link or that is gone is left alone.
function removeEmptyDir(dir) {
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || fs.readdirSync(dir).length !== 0) return;
    fs.rmdirSync(dir);
  } catch {
    // not empty, a link, or gone
  }
}

// Removes the shelf folder of a mission that is back where it belongs: the
// mission/ folder first, then the manifest, then the folder itself. Every
// removal is without recursion: a folder that still holds something is kept
// and the failure is thrown, so content nobody saw is never deleted. An unsafe
// shelf path (a linked container, shelf folder, manifest or mission folder) is
// refused before anything is removed.
function removeShelf(root, name) {
  const unsafe = shelfPathProblem(root, name);
  if (unsafe) throw new Error(`unsafe shelf path: ${unsafe}`);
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
// are named, so the caller can report where they are. An unsafe shelf path or
// a staged tree holding a link, junction, special entry or hard-linked file is
// refused: nothing is removed and every entry is reported as kept.
function discardStaged(root, name, files) {
  const dir = missionDir(root, name);
  const refused = [...files, ...paths.LAYOUT_DIRS];
  if (shelfPathProblem(root, name)) return refused;
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    return refused;
  }
  if (!st.isDirectory() || treeProblem(dir)) return refused;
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
// (PROJECT_DIRS: setup, review, test, learning; canonical names or case
// aliases, which belong to the project and stay) into the shelf's mission/. A
// busy rename (a file another process holds open) is retried; when one still
// fails, the entries already moved go back and the error is thrown (F-009): a
// half-moved .maestro/ splits the mission's state in two places. A rollback
// that fails itself names every entry that stays where it is. The shelf chain
// (container, shelf folder, manifest, mission folder) is validated with lstat
// before anything is created, and every entry that would be moved is
// preflighted recursively: a symlink, junction, special entry or hard-linked
// file anywhere is refused before any rename, so a link is never shelved and a
// later manifest failure cannot strand it.
function moveOut(root, name) {
  const maestro = paths.maestroDir(root);
  const dest = missionDir(root, name);
  const unsafe = shelfPathProblem(root, name);
  if (unsafe) throw new Error(`unsafe shelf path: ${unsafe}`);
  const shelvesWereThere = fs.existsSync(shelvesDir(root));
  const moved = [];
  try {
    const entries = fs
      .readdirSync(maestro, { withFileTypes: true })
      .filter((ent) => ent.name !== 'shelves' && !paths.isProjectLevelDir(ent.name));
    for (const ent of entries) {
      const abs = path.join(maestro, ent.name);
      const bad = entryProblem(abs, ent, rel(root, abs));
      if (bad) throw new Error(bad);
    }
    fs.mkdirSync(dest, { recursive: true });
    for (const ent of entries) {
      retryBusy(() => fs.renameSync(path.join(maestro, ent.name), path.join(dest, ent.name)));
      moved.push(ent.name);
    }
  } catch (err) {
    const { left } = moveBack(root, moved, dest, maestro);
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
// shelf) or a symlink, junction, special entry or hard-linked file is refused
// before any rename: a project-level folder never comes back over the live
// project and a link is never moved back. The shelf chain itself is validated
// with lstat before the mission/ folder is read, so a linked mission root
// cannot move live entries out.
function moveIn(root, name) {
  const src = missionDir(root, name);
  const maestro = paths.maestroDir(root);
  const moved = [];
  const unsafe = shelfPathProblem(root, name);
  if (unsafe) {
    const err = new Error(`unsafe shelf path: ${unsafe}: the shelf cannot be moved back`);
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  let entries;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (err) {
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  const projectLevel = entries.find((ent) => paths.isProjectLevelDir(ent.name));
  if (projectLevel) {
    const err = new Error(
      `${rel(root, path.join(src, projectLevel.name))} is project-level, not mission state: the shelf cannot be moved back`,
    );
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  let problem = null;
  for (const ent of entries) {
    const abs = path.join(src, ent.name);
    problem = entryProblem(abs, ent, rel(root, abs));
    if (problem) break;
  }
  if (problem) {
    const err = new Error(`${problem}: the shelf cannot be moved back`);
    err.rollback = 'complete'; // nothing was moved
    throw err;
  }
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    try {
      retryBusy(() => fs.renameSync(path.join(src, ent.name), path.join(maestro, ent.name)));
    } catch (err) {
      const { left } = moveBack(root, moved, maestro, src);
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
  const unsafe = shelfPathProblem(root, name);
  if (unsafe) return { moved, left, error: new Error(`unsafe shelf path: ${unsafe}`) };
  let entries;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (err) {
    return { moved, left, error: err }; // the shelf could not be read
  }
  for (const ent of entries) {
    if (paths.isProjectLevelDir(ent.name)) {
      left.push(ent.name); // project-level: never moved back over the live project
      continue;
    }
    const abs = path.join(src, ent.name);
    let problem = null;
    try {
      problem = entryProblem(abs, ent, rel(root, abs));
    } catch {
      problem = 'the entry could not be read';
    }
    if (problem) {
      left.push(ent.name); // a symlink, junction, special or hard-linked entry stays in the shelf
      continue;
    }
    const dest = path.join(maestro, ent.name);
    if (fs.existsSync(dest)) {
      left.push(ent.name); // .maestro/ holds that name already: it is never overwritten
      continue;
    }
    try {
      retryBusy(() => fs.renameSync(abs, dest));
      moved.push(ent.name);
    } catch {
      left.push(ent.name); // the entry stays in the shelf
    }
  }
  return { moved, left };
}

function writeManifest(root, name, manifest) {
  const unsafe = shelfPathProblem(root, name);
  if (unsafe) throw new Error(`unsafe shelf path: ${unsafe}`);
  writeAtomic(manifestPath(root, name), `${JSON.stringify(manifest, null, 2)}\n`);
}

function readManifest(root, name) {
  if (shelfPathProblem(root, name)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath(root, name), 'utf8'));
  } catch {
    return null;
  }
}

// The shelves, by name; each with its manifest (null when unreadable).
function list(root) {
  let entries = [];
  if (paths.unsafePath(root, shelvesDir(root), 'dir')) return [];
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
// with the recorded sha256, and no other file may be there. The shelf chain
// (container, shelf folder, manifest, mission folder) is validated with lstat
// first, so a linked mission root is never followed and hashed or moved. A
// symlink, junction, special entry or hard-linked file refuses the shelf:
// fileHashes throws and the shelf is read as unreadable.
function verify(root, name) {
  const unsafe = shelfPathProblem(root, name);
  if (unsafe) return { ok: false, reason: `unsafe shelf path: ${unsafe}` };
  const manifest = readManifest(root, name);
  if (!manifest || manifest.schema !== SCHEMA) {
    return { ok: false, reason: `the manifest is missing or not ${SCHEMA}` };
  }
  const dir = missionDir(root, name);
  if (!fs.existsSync(dir)) return { ok: false, reason: 'the mission/ folder is missing' };
  let top;
  try {
    top = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return { ok: false, reason: `the shelf could not be read (${err.message})` };
  }
  const projectLevel = top.find((ent) => paths.isProjectLevelDir(ent.name));
  if (projectLevel) {
    return {
      ok: false,
      reason: `${projectLevel.name} is project-level, not mission state: an old or hostile shelf cannot be restored`,
    };
  }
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
