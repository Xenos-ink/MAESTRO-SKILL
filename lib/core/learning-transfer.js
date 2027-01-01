'use strict';

// Explicit owner operations for the two learning stores. The store lock remains
// at its original path throughout maintenance.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const store = require('./learning-store.js');
const schema = require('./learning-schema.js');
const backup = require('./learning-backup.js');
const journal = require('./learning-journal.js');
const fsx = require('./fsx.js');
const owner = require('./owner.js');

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}
const invalid = message => failure('LEARNING_INVALID', message);
const unsafe = message => failure('LEARNING_UNSAFE', message);
const recoveryRequired = message => failure('LEARNING_RECOVERY_REQUIRED', message);

function overlaps(a, b) {
  const fold = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  const within = (parent, child) => {
    const rel = path.relative(fold(parent), fold(child));
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  };
  return within(a, b) || within(b, a);
}

// Backup locations must be separate from both stores. Global-only operations
// do not resolve a project unless the caller supplied one.
function externalPath(options, location) {
  if (typeof location !== 'string' || !path.isAbsolute(location)) {
    throw invalid('backup path must be absolute');
  }
  const absolute = path.resolve(location);
  const root = path.parse(absolute).root;
  if (absolute === root) throw unsafe('backup path must not be a filesystem root');
  schema.assertSafePath(root, absolute, { leaf: 'dir' });
  // Resolve existing aliases (including Windows short names) before comparing
  // the destination with the canonical store paths.
  let prefix = absolute;
  const suffix = [];
  while (!fs.existsSync(prefix)) {
    suffix.unshift(path.basename(prefix));
    prefix = path.dirname(prefix);
  }
  const target = path.join(fs.realpathSync.native(prefix), ...suffix);
  if (/(?:^|[\\/])\.maestro[\\/]learning(?:[\\/]|$)/i.test(target)) {
    throw unsafe('backup path overlaps a project learning store');
  }
  const scopes = [options.scope, 'global'];
  if (options.projectRoot !== undefined) scopes.push('project');
  for (const scope of new Set(scopes)) {
    const dir = schema.storeDir({ ...options, scope });
    if (overlaps(dir, target)) throw unsafe('backup path overlaps a learning store');
  }
  return target;
}

function exportBackup(options, destination) {
  owner.requireOwnerTerminal('learning export');
  const target = externalPath(options, destination);
  const handle = store.open(options);
  try {
    if (fs.existsSync(path.join(handle.dir, 'recovery-required.json'))) {
      throw recoveryRequired('resolve the recovery marker before exporting');
    }
    return { scope: options.scope, ...handle.backup(target) };
  } finally {
    handle.close();
  }
}

function verifyRequired(source, digest) {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
    throw invalid('an owner-retained backup digest is required');
  }
  const result = backup.verifyBackup(source, { digest });
  if (!result.ok) throw failure('BACKUP_INVALID', result.problems[0] || 'backup verification failed');
}

function assertChild(dir, name, leaf) {
  return schema.assertSafePath(dir, path.join(dir, name), { leaf });
}

function readManifest(dir) {
  const file = assertChild(dir, 'manifest.json', 'file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function markInterrupted(dir, scope, operation, snapshot) {
  const file = assertChild(dir, 'recovery-required.json', 'file');
  if (fs.existsSync(file)) throw recoveryRequired('existing recovery marker must be resolved first');
  fsx.writeAtomic(file, JSON.stringify({
    schema: 'maestro-learning.recovery-required.v1',
    scope,
    problems: [operation + ' interrupted; inspect preserved files before recovery'],
    ...(snapshot ? { snapshot } : {}),
    recordedAt: new Date().toISOString(),
  }) + '\n', { fsync: true });
}

function removeMarker(dir) {
  fsx.retryBusy(() => fs.unlinkSync(assertChild(dir, 'recovery-required.json', 'file')));
}

// Stage on the target filesystem and publish the complete journal in one
// rename. Generic recovery can see either no journal or the complete journal.
function restoreBackup(options, source, digest) {
  owner.requireOwnerTerminal('learning import');
  const sourceDir = externalPath(options, source);
  verifyRequired(sourceDir, digest);
  const manifest = readManifest(sourceDir);
  if (manifest.scope !== options.scope) throw failure('SCOPE_MISMATCH', 'backup scope does not match target scope');

  const handle = store.open(options);
  try {
    return handle.withWriteLock(() => {
      const dir = handle.dir;
      const entries = fs.readdirSync(dir);
      // Cleared archives are retained under recovery. Everything else,
      // including a recovery marker or unpublished journal, blocks import.
      if (entries.some(name => name !== '.lock' && name !== 'recovery')) {
        throw invalid('restore requires an empty matching learning store');
      }
      if (entries.includes('recovery')) {
        const recoveryDir = assertChild(dir, 'recovery', 'dir');
        for (const name of fs.readdirSync(recoveryDir)) {
          if (!/^cleared-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(name)) {
            throw recoveryRequired('existing recovery evidence must be resolved before restore');
          }
          assertChild(recoveryDir, name, 'dir');
        }
      }
      const recoveryDir = assertChild(dir, 'recovery', 'dir');
      fs.mkdirSync(recoveryDir, { recursive: true, mode: 0o700 });
      markInterrupted(dir, options.scope, 'restore', { digest, seq: manifest.seq, count: manifest.count });
      const stage = path.join(recoveryDir, 'import-' + crypto.randomUUID());
      try {
        fs.mkdirSync(stage, { mode: 0o700 });
        const stagedJournal = path.join(stage, 'journal');
        fs.mkdirSync(stagedJournal, { mode: 0o700 });
        fs.copyFileSync(assertChild(sourceDir, 'manifest.json', 'file'), path.join(stage, 'manifest.json'), fs.constants.COPYFILE_EXCL);
        for (const segment of manifest.segments) {
          if (journal.segmentNumber(segment.file) === null) throw failure('BACKUP_INVALID', 'invalid segment name');
          const sourceFile = assertChild(sourceDir, path.join('journal', segment.file), 'file');
          const dest = path.join(stagedJournal, segment.file);
          fs.copyFileSync(sourceFile, dest, fs.constants.COPYFILE_EXCL);
          const fd = fs.openSync(dest, 'r+');
          try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        }
        verifyRequired(stage, digest);
        const stagedManifest = readManifest(stage);
        if (stagedManifest.scope !== options.scope) throw failure('SCOPE_MISMATCH', 'backup scope does not match target scope');
        if (stagedManifest.seq === 0) {
          removeMarker(dir);
          fs.unlinkSync(path.join(stage, 'manifest.json'));
          fs.rmdirSync(stagedJournal);
          fs.rmdirSync(stage);
          return { scope: options.scope, restored: true, count: 0 };
        }
        const journalDir = assertChild(dir, 'journal', 'dir');
        fsx.retryBusy(() => fs.renameSync(stagedJournal, journalDir));
        const result = handle.recover();
        if (!result.ok) throw recoveryRequired('restored journal requires recovery');
        const checked = handle.verify();
        if (!checked.ok || handle.count() !== stagedManifest.count) {
          throw recoveryRequired('restored store failed verification');
        }
        // recover() clears the marker after rebuilding successfully.
        // A completed import no longer needs its staging copy. If cleanup
        // fails, retain the receipt for deliberate inspection.
        let receipt = stage;
        try {
          fs.unlinkSync(path.join(stage, 'manifest.json'));
          fs.rmdirSync(stage);
          receipt = null;
        } catch { /* preserve remaining staging evidence */ }
        return { scope: options.scope, restored: true, count: stagedManifest.count, receipt };
      } catch (err) {
        // The marker and any copied bytes remain available for inspection.
        if (!fs.existsSync(path.join(dir, 'recovery-required.json'))) markInterrupted(dir, options.scope, 'restore');
        throw recoveryRequired('restore did not complete; preserve the target and inspect ' + stage + ' and recovery-required.json: ' + err.message);
      }
    });
  } finally {
    handle.close();
  }
}

// Clear moves the current verified generation into a private in-store archive.
// It never deletes history or earlier recovery evidence. The marker blocks
// writers if a move is interrupted.
function clearScope(options, confirmation = {}) {
  owner.requireOwnerTerminal('learning clear');
  if (!confirmation || confirmation.confirm !== true) throw invalid('clear requires explicit confirmation');
  const handle = store.open(options);
  try {
    return handle.withWriteLock(() => {
      const dir = handle.dir;
      const entries = fs.readdirSync(dir);
      if (entries.includes('recovery-required.json')) throw recoveryRequired('existing recovery marker must be resolved first');
      const active = entries.filter(name => name !== '.lock' && name !== 'recovery');
      for (const name of active) {
        const isDir = name === 'journal' || name === 'index';
        if (!isDir && name !== 'head.json' && !/^search-[a-f0-9-]+\.idx$/.test(name)) {
          throw recoveryRequired('unexpected store entry; clear refused');
        }
        assertChild(dir, name, isDir ? 'dir' : 'file');
      }
      if (entries.includes('recovery')) assertChild(dir, 'recovery', 'dir');
      const checked = handle.verify();
      if (!checked.ok) throw recoveryRequired('store failed verification; clear refused');
      const count = handle.count();
      if (!active.length) return { scope: options.scope, cleared: true, count, archive: null };
      markInterrupted(dir, options.scope, 'clear');
      const recoveryDir = assertChild(dir, 'recovery', 'dir');
      fs.mkdirSync(recoveryDir, { recursive: true, mode: 0o700 });
      const archive = path.join(recoveryDir, 'cleared-' + crypto.randomUUID());
      fs.mkdirSync(archive, { mode: 0o700 });
      try {
        // Move the head last. The stable lock and marker remain in place.
        active.sort((a, b) => Number(a === 'head.json') - Number(b === 'head.json'));
        for (const name of active) {
          fsx.retryBusy(() => fs.renameSync(path.join(dir, name), path.join(archive, name)));
        }
        removeMarker(dir);
      } catch (err) {
        throw recoveryRequired('clear interrupted; preserved files are in ' + archive + ': ' + err.message);
      }
      return { scope: options.scope, cleared: true, count, archive };
    });
  } finally {
    handle.close();
  }
}

module.exports = { exportBackup, restoreBackup, clearScope };

