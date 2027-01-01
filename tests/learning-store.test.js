'use strict';

// Phase 01 / p01t2 — the red storage suite for PHASE-03
// (tests/learning-store.test.js; SC-01, SC-08).
//
// PHASE-03 builds the crash-safe project and global stores under D-001: one
// versioned, checksummed JSONL journal per scope is the sole authority; the
// head and the lookup pages are derived and rebuildable. This suite is the
// contract for the TRUSTED INTERNAL API those phases implement — no CLI, no
// owner gate, no ranking (PHASE-05 and PHASE-06 own those).
//
// ============================================================================
// The API this suite codes against (lib/core/learning-store.js)
// ============================================================================
//
//   store.SCHEMA              'maestro-learning.v1'        journal event schema
//   store.RECORD_SCHEMA       'maestro-learning.record.v1' stored record schema
//   store.VERSION             current head version (integer >= 1)
//   store.SUPPORTED_VERSIONS  head versions this build reads (includes 1 and VERSION)
//   store.SCOPES              ['project', 'global']
//   store.ID_PREFIX           { project: 'PL-', global: 'GL-' }
//
//   store.storeDir({ scope, projectRoot, home }) -> absolute store path
//       project: <projectRoot>/.maestro/learning   global: <home>/learning
//       throws before creating anything when the root is unsafe.
//
//   const handle = store.open({ scope, projectRoot, home, rotateBytes? })
//       handle.dir                      the store directory
//       handle.append(record)           -> { id, seq }        one validated transaction
//       handle.appendBatch(records)     -> { ids, firstSeq, lastSeq }   bulk import
//       handle.get(id)                  -> { record, bytesRead, filesRead }
//                                         record is null when the id is unknown
//       handle.count()                  -> number of DISTINCT records
//       handle.list({ limit, after })   -> { records, next, bytesRead, filesRead }
//       handle.verify()                 -> { ok, problems: [string] }
//       handle.recover()                -> { ok, rebuilt, problems }
//       handle.migrate()                -> { migrated, from, to, backup }
//       handle.backup(dir)              -> { path, digest }
//       handle.close()
//   store.verifyBackup(dir, { digest } = {}) -> { ok, problems: [string] }
//       Offline: it never reads the source store, and `digest` is the value
//       the owner kept, so a backup whose data AND manifest were both replaced
//       is still detected.
//
// Layout the fault cases rely on (everything else is the implementer's
// choice):
//   <dir>/head.json    derived head: { schema, version, scope, generation, ... }
//   <dir>/journal/     the authoritative history: sealed JSONL segments, one
//                      committed event per line, each with a sequence number
//                      and a checksum over its own content
//   <dir>/index/       derived lookup pages; deleting it must lose nothing
//
// A record (English prose only, bounded, no unknown fields):
//   { schema: 'maestro-learning.record.v1',
//     title, category, description, cause, correction, prevention,
//     status: 'candidate' | 'confirmed' | 'approved' | 'deprecated' | 'rejected' | 'merged',
//     tags[], technologies[], os[], components[],
//     evidence: [{ kind: 'digest', sha256 }] }   opaque references, never raw text
//
// An id is the scope prefix plus a random lowercase UUID (PL-<uuid> /
// GL-<uuid>). A backup is a directory holding the same journal/ segments plus
// a manifest of sequence ranges, counts, lengths and hashes.
//
// Isolation: every path lives in one tests/fixtures/learning.js sandbox, and
// MAESTRO_HOME is pointed at the sandbox home before any core function runs in
// process. The real home and the real stores are never touched.
//
// Expected red cause on the current tree: lib/core/learning-store.js does not
// exist yet, so every test fails with MODULE_NOT_FOUND (recorded in the p01t2
// report). The assertions below are the behavior PHASE-03 must reach.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fx = require('./fixtures/learning.js');

const MODULE = path.join(fx.REPO_ROOT, 'lib', 'core', 'learning-store.js');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function loadStore() {
  try {
    return require(MODULE);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes('learning-store.js')) {
      throw new Error(`lib/core/learning-store.js is not implemented yet (PHASE-03): ${err.message}`);
    }
    throw err;
  }
}

// A sandbox per test, with MAESTRO_HOME isolated in process as well.
async function withStore(label, fn) {
  const sb = fx.sandbox(label);
  const saved = process.env.MAESTRO_HOME;
  process.env.MAESTRO_HOME = sb.home;
  try {
    return await fn(sb);
  } finally {
    if (saved === undefined) delete process.env.MAESTRO_HOME;
    else process.env.MAESTRO_HOME = saved;
    try {
      sb.cleanup();
    } catch {
      // Left for the exit hook; never deleted blindly.
    }
  }
}

const roots = (sb, proj) => ({ projectRoot: proj, home: sb.home });
const openProject = (store, sb, proj, extra = {}) => store.open({ scope: 'project', ...roots(sb, proj), ...extra });
const openGlobal = (store, sb, proj, extra = {}) => store.open({ scope: 'global', ...roots(sb, proj), ...extra });

// A valid record. Self-contained: its source is injected into the child
// process of the concurrency test.
function makeRecord(i) {
  return {
    schema: 'maestro-learning.record.v1',
    title: `Lesson ${i}: retry a rename that fails while a file is busy`,
    category: 'implementation',
    description: `A rename onto a busy file failed with EPERM in attempt ${i}.`,
    cause: 'Another process held the target file open.',
    correction: 'Retry the rename with a short backoff.',
    prevention: 'Use the shared retry helper for every rename.',
    status: 'candidate',
    tags: ['windows', 'rename'],
    technologies: ['node'],
    os: ['windows'],
    components: ['fsx'],
    evidence: [{ kind: 'digest', sha256: 'a'.repeat(64) }],
  };
}

// Every field the caller wrote must come back unchanged; derived fields (id,
// sequence, timestamps) may be added by the store.
function assertRecord(actual, expected, label) {
  assert.ok(actual && typeof actual === 'object', `${label}: a record is returned`);
  for (const [key, value] of Object.entries(expected)) {
    assert.deepStrictEqual(actual[key], value, `${label}: field ${key}`);
  }
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Every file under dir as "<rel>" -> sha256.
function fingerprint(dir) {
  const out = {};
  const walk = (current, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs, child);
      else if (ent.isFile()) out[child] = sha256(fs.readFileSync(abs));
      else out[child] = 'not-a-plain-file';
    }
  };
  walk(dir, '');
  return out;
}

const segments = (dir) => fs.readdirSync(path.join(dir, 'journal')).sort();

// The segment a writer appends to: the most recently modified one.
function newestSegment(dir) {
  const files = segments(dir);
  return files
    .map((name) => ({ name, mtime: fs.statSync(path.join(dir, 'journal', name)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name))
    .slice(-1)[0].name;
}

// True when some file under dir still holds `text` (damaged bytes preserved).
function anyFileContains(dir, text) {
  let found = false;
  const walk = (current) => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile() && fs.readFileSync(abs, 'utf8').includes(text)) found = true;
    }
  };
  walk(dir);
  return found;
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, ent.name);
    const dest = path.join(to, ent.name);
    if (ent.isDirectory()) copyTree(src, dest);
    else if (ent.isFile()) fs.copyFileSync(src, dest);
  }
}

// The store path is derived independently from the sandbox and the scope:
// handle.dir comes from the unimplemented module, so no fault injection or
// recursive delete below trusts it without this check.
function checkedDir(sb, proj, scope, handle) {
  const expected = scope === 'project' ? path.join(proj, '.maestro', 'learning') : path.join(sb.home, 'learning');
  assert.ok(fx.isContained(sb.root, handle.dir), `handle.dir must stay inside the sandbox: ${handle.dir}`);
  const actual = fx.assertContained(sb.root, handle.dir);
  const want = fx.assertContained(sb.root, expected);
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  assert.strictEqual(
    fold(actual),
    fold(want),
    `handle.dir must be the ${scope} store path (${expected}), got ${handle.dir}`,
  );
  return actual;
}

// A fault target beneath a checked store directory: resolved through the
// filesystem so a symlink or junction that leaves the sandbox is refused
// before anything is written or deleted.
function faultPath(sb, ...parts) {
  const target = path.join(...parts);
  assert.ok(fx.isContained(sb.root, target), `fault target must stay inside the sandbox: ${target}`);
  return fx.assertContained(sb.root, target);
}

// A child that appends N records to one store; used to prove that concurrent
// processes lose nothing.
const probeSource = (modulePath) => `'use strict';
const store = require(${JSON.stringify(modulePath)});
const makeRecord = ${makeRecord.toString()};
const [scope, projectRoot, home, count] = process.argv.slice(2);
const handle = store.open({ scope, projectRoot, home });
const ids = [];
for (let i = 0; i < Number(count); i += 1) ids.push(handle.append(makeRecord(i)).id);
handle.close();
process.stdout.write(JSON.stringify(ids));
`;

function runProbe(sb, probe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probe, ...args], { cwd: sb.root, env: sb.env() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('1. the module exposes the documented trusted API and both roots', async () => {
  await withStore('store-api', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();

    assert.strictEqual(store.SCHEMA, 'maestro-learning.v1');
    assert.strictEqual(store.RECORD_SCHEMA, 'maestro-learning.record.v1');
    assert.deepStrictEqual(store.SCOPES, ['project', 'global']);
    assert.deepStrictEqual(store.ID_PREFIX, { project: 'PL-', global: 'GL-' });
    assert.ok(Number.isInteger(store.VERSION) && store.VERSION >= 1, 'VERSION is an integer');
    assert.ok(Array.isArray(store.SUPPORTED_VERSIONS), 'SUPPORTED_VERSIONS is a list');
    assert.ok(store.SUPPORTED_VERSIONS.includes(1), 'the first released head version stays readable');
    assert.ok(store.SUPPORTED_VERSIONS.includes(store.VERSION), 'the current head version is readable');
    for (const name of ['storeDir', 'open', 'verifyBackup']) {
      assert.strictEqual(typeof store[name], 'function', `store.${name}`);
    }

    assert.strictEqual(
      store.storeDir({ scope: 'project', ...roots(sb, proj) }),
      path.join(proj, '.maestro', 'learning'),
      'the project store lives under the project .maestro/',
    );
    assert.strictEqual(
      store.storeDir({ scope: 'global', ...roots(sb, proj) }),
      path.join(sb.home, 'learning'),
      'the global store lives under MAESTRO_HOME',
    );

    const handle = openProject(store, sb, proj);
    assert.strictEqual(handle.dir, path.join(proj, '.maestro', 'learning'));
    for (const name of ['append', 'appendBatch', 'get', 'count', 'list', 'verify', 'recover', 'migrate', 'backup', 'close']) {
      assert.strictEqual(typeof handle[name], 'function', `handle.${name}`);
    }
    handle.close();
  });
});

test('2. the two roots are independent and ids are scoped', async () => {
  await withStore('store-independent', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const project = openProject(store, sb, proj);
    const global = openGlobal(store, sb, proj);

    const p = project.append(makeRecord(1));
    assert.match(p.id, /^PL-/, 'a project record carries the PL- prefix');
    assert.ok(UUID_RE.test(p.id.slice(3)), `the id is a random UUID: ${p.id}`);
    assert.strictEqual(global.count(), 0, 'a project write never reaches the global store');

    const g = global.append(makeRecord(1));
    assert.match(g.id, /^GL-/, 'a global record carries the GL- prefix');
    assert.ok(UUID_RE.test(g.id.slice(3)), `the id is a random UUID: ${g.id}`);
    assert.notStrictEqual(p.id, g.id, 'the two scopes never share an id');
    assert.strictEqual(project.count(), 1, 'a global write never reaches the project store');

    assertRecord(project.get(p.id).record, makeRecord(1), 'project record');
    assertRecord(global.get(g.id).record, makeRecord(1), 'global record');
    assert.strictEqual(project.get(g.id).record, null, 'a GL- id is unknown in the project scope');
    assert.strictEqual(global.get(p.id).record, null, 'a PL- id is unknown in the global scope');

    const ids = new Set();
    for (let i = 0; i < 25; i += 1) ids.add(project.append(makeRecord(i)).id);
    assert.strictEqual(ids.size, 25, 'ids are unique under repeated writes');

    project.close();
    global.close();
  });
});

test('3. reading a missing store is empty and creates nothing', async () => {
  await withStore('store-missing', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const dir = store.storeDir({ scope: 'project', ...roots(sb, proj) });

    const handle = openProject(store, sb, proj);
    assert.strictEqual(handle.count(), 0, 'an absent store counts zero');
    assert.strictEqual(handle.get(`PL-${'0'.repeat(8)}-0000-0000-0000-000000000000`).record, null, 'an absent store has no records');
    assert.deepStrictEqual(handle.list({ limit: 10 }).records, [], 'an absent store lists nothing');
    assert.ok(!fs.existsSync(dir), 'a read never creates the store directory');
    handle.close();
  });
});

test('4. an unsafe root is refused before anything is written', async () => {
  await withStore('store-unsafe', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();

    // The project store must never land in the global home.
    assert.throws(
      () => store.open({ scope: 'project', projectRoot: sb.home, home: sb.home }),
      /home|global|unsafe|refus/i,
      'a project root that is MAESTRO_HOME is refused',
    );
    assert.ok(!fs.existsSync(path.join(sb.home, '.maestro', 'learning')), 'nothing was created in the home');

    // A link that carries the project store out of the project.
    const outside = sb.path('outside-project');
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(path.join(proj, '.maestro'), { recursive: true });
    fs.symlinkSync(outside, path.join(proj, '.maestro', 'learning'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () => openProject(store, sb, proj),
      /link|junction|outside|unsafe|refus/i,
      'a store path that leaves the project root is refused',
    );
    assert.deepStrictEqual(fingerprint(outside), {}, 'nothing was written through the link');

    assert.throws(() => store.open({ scope: 'both', ...roots(sb, proj) }), /scope/i, 'an unknown scope is refused');
  });
});

test('5. strict validation rejects a bad record and writes nothing', async () => {
  await withStore('store-validation', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj);
    handle.append(makeRecord(0));
    const dir = checkedDir(sb, proj, 'project', handle);
    const before = fingerprint(dir);
    const arabic = 'درس عن إعادة المحاولة';

    const cases = [
      ['an unknown field', { ...makeRecord(1), injected: 'no' }],
      ['a wrong type', { ...makeRecord(1), title: 42 }],
      ['a missing field', (() => {
        const bad = makeRecord(1);
        delete bad.cause;
        return bad;
      })()],
      ['an oversized field', { ...makeRecord(1), title: 'x'.repeat(100_000) }],
      ['an oversized collection', { ...makeRecord(1), tags: Array.from({ length: 5000 }, (_, i) => `tag-${i}`) }],
      ['non-English prose', { ...makeRecord(1), title: arabic }],
      ['raw evidence text', { ...makeRecord(1), evidence: [{ kind: 'text', text: 'a stack trace' }] }],
      ['an unknown status', { ...makeRecord(1), status: 'trusted' }],
    ];

    for (const [label, record] of cases) {
      let error = null;
      try {
        handle.append(record);
      } catch (err) {
        error = err;
      }
      assert.ok(error, `${label} must be rejected`);
      assert.ok(!String(error.message).includes(arabic), `${label}: the rejected text is not echoed`);
      assert.deepStrictEqual(fingerprint(dir), before, `${label}: nothing is written`);
      assert.strictEqual(handle.count(), 1, `${label}: the store still holds only the valid record`);
    }
    handle.close();
  });
});

test('6. append, reopen: ids, order and history survive', async () => {
  await withStore('store-reopen', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj);
    const written = [];
    for (let i = 0; i < 5; i += 1) written.push({ id: handle.append(makeRecord(i)).id, i });
    handle.close();

    const reopened = openProject(store, sb, proj);
    assert.strictEqual(reopened.count(), 5, 'every committed record is still there');
    for (const { id, i } of written) {
      assertRecord(reopened.get(id).record, makeRecord(i), `record ${i} after reopen`);
    }
    const listed = reopened.list({ limit: 10 });
    assert.strictEqual(listed.records.length, 5, 'the whole store is listed');
    assert.deepStrictEqual(
      listed.records.map((r) => r.title),
      written.map(({ i }) => makeRecord(i).title),
      'the journal order is preserved',
    );
    assert.strictEqual(reopened.verify().ok, true, `a clean store verifies: ${JSON.stringify(reopened.verify())}`);
    reopened.close();
  });
});

test('7. rotation seals segments at a transaction boundary, including a batch crossing the threshold', async () => {
  await withStore('store-rotation', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj, { rotateBytes: 4096 });
    const ids = [];
    for (let i = 0; i < 40; i += 1) ids.push(handle.append(makeRecord(i)).id);
    const dir = checkedDir(sb, proj, 'project', handle);
    const early = segments(dir);
    assert.ok(early.length >= 2, `rotation produced more than one segment: ${early.join(', ')}`);

    // One batch whose serialized size alone crosses the rotation threshold:
    // the whole batch must be committed with intact segment boundaries.
    const batchRecords = [];
    for (let i = 40; i < 70; i += 1) batchRecords.push(makeRecord(i));
    const batchBytes = Buffer.byteLength(batchRecords.map((record) => JSON.stringify(record)).join('\n'));
    assert.ok(batchBytes > 4096, `the batch itself exceeds the rotation threshold (${batchBytes} bytes)`);
    const batch = handle.appendBatch(batchRecords);
    assert.strictEqual(batch.ids.length, batchRecords.length, 'every record of the batch is committed');
    assert.ok(Number.isInteger(batch.firstSeq) && Number.isInteger(batch.lastSeq), 'the batch reports its sequence range');
    assert.ok(batch.firstSeq <= batch.lastSeq, 'the batch sequence range is ordered');
    ids.push(...batch.ids);

    // A further transaction forces the seal at the next transaction boundary.
    const nextAppend = handle.append(makeRecord(70));
    ids.push(nextAppend.id);
    assert.ok(Number.isInteger(nextAppend.seq), 'the follow-up append reports its sequence');
    ids.push(handle.append(makeRecord(71)).id);

    const late = segments(dir);
    assert.ok(early.every((file) => late.includes(file)), 'a sealed segment is never removed (retention without pruning)');
    assert.ok(
      late.length > early.length,
      `the threshold-crossing batch led to a new sealed segment: ${early.join(', ')} -> ${late.join(', ')}`,
    );

    // Every line is a complete event and sequence numbers stay strictly
    // increasing across the sorted segments (no split transaction, no reuse).
    const seqSegment = new Map();
    let previousSeq = null;
    for (const file of late) {
      const target = faultPath(sb, dir, 'journal', file);
      const lines = fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.trim() !== '');
      for (const line of lines) {
        let event;
        try {
          event = JSON.parse(line);
        } catch (err) {
          assert.fail(`${file} holds a split or torn event line: ${line.slice(0, 80)} (${err.message})`);
        }
        assert.ok(Number.isInteger(event.seq), `${file} event carries an integer sequence: ${line.slice(0, 80)}`);
        assert.ok(
          previousSeq === null || event.seq > previousSeq,
          `sequence numbers stay strictly increasing (${previousSeq} -> ${event.seq} in ${file})`,
        );
        previousSeq = event.seq;
        seqSegment.set(event.seq, file);
      }
    }

    // The oversized batch is ONE transaction: every sequence in its reported
    // range must live in a single segment (a batch split across two segments
    // would still pass the strictly-increasing check above).
    const batchSegments = new Set();
    for (let seq = batch.firstSeq; seq <= batch.lastSeq; seq += 1) {
      const file = seqSegment.get(seq);
      assert.ok(file, `sequence ${seq} of the batch range ${batch.firstSeq}..${batch.lastSeq} is committed`);
      batchSegments.add(file);
    }
    assert.strictEqual(
      batchSegments.size,
      1,
      `the entire batch ${batch.firstSeq}..${batch.lastSeq} stays in one segment, got ${[...batchSegments].join(', ')}`,
    );
    const batchSegment = [...batchSegments][0];

    // The batch crossed the rotation threshold, so the very next transaction
    // must rotate into a segment after the sealed batch segment.
    const nextSegment = seqSegment.get(nextAppend.seq);
    assert.ok(nextSegment, `the next transaction ${nextAppend.seq} is committed`);
    assert.notStrictEqual(
      nextSegment,
      batchSegment,
      `the next transaction ${nextAppend.seq} rotates into a new segment (still in ${nextSegment})`,
    );
    assert.ok(
      late.indexOf(nextSegment) > late.indexOf(batchSegment),
      `the next transaction ${nextAppend.seq} lands in a later segment (${batchSegment} -> ${nextSegment})`,
    );

    assert.strictEqual(handle.count(), ids.length, 'no record was dropped by rotation or the batch');
    for (let i = 0; i < ids.length; i += 1) {
      assertRecord(handle.get(ids[i]).record, makeRecord(i), `record ${i} after rotation`);
    }
    const check = handle.verify();
    assert.strictEqual(check.ok, true, `the rotated journal verifies: ${JSON.stringify(check.problems)}`);
    handle.close();
  });
});

test('8. a torn tail is reported, committed data survives and damaged bytes are preserved', async () => {
  await withStore('store-torn', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj);
    const ids = [];
    for (let i = 0; i < 5; i += 1) ids.push(handle.append(makeRecord(i)).id);
    const dir = checkedDir(sb, proj, 'project', handle);
    handle.close();

    const torn = '{"schema":"maestro-learning.v1","seq":99,"id":"PL-';
    fs.appendFileSync(faultPath(sb, dir, 'journal', newestSegment(dir)), torn); // a crash mid-append

    const reopened = openProject(store, sb, proj);
    assert.strictEqual(reopened.count(), 5, 'only committed events count');
    for (const id of ids) assert.ok(reopened.get(id).record, `committed record ${id} survives the torn tail`);
    const check = reopened.verify();
    assert.strictEqual(check.ok, false, 'a torn tail is reported');
    assert.ok(
      check.problems.some((p) => /torn|tail|truncat|incomplete|partial/i.test(p)),
      `the problem names the torn tail: ${JSON.stringify(check.problems)}`,
    );

    reopened.recover();
    assert.strictEqual(reopened.verify().ok, true, 'recovery restores a consistent store');
    assert.strictEqual(reopened.count(), 5, 'recovery neither loses nor invents a record');
    assert.ok(anyFileContains(dir, torn), 'the damaged bytes are preserved, never silently discarded');
    reopened.close();
  });
});

test('9. corruption is detected and never served or invented', async () => {
  await withStore('store-corruption', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj, { rotateBytes: 4096 });
    const ids = [];
    for (let i = 0; i < 40; i += 1) ids.push(handle.append(makeRecord(i)).id);
    const dir = checkedDir(sb, proj, 'project', handle);
    handle.close();

    // A flipped byte inside a committed event of the first sealed segment.
    const first = faultPath(sb, dir, 'journal', segments(dir)[0]);
    const lines = fs.readFileSync(first, 'utf8').split('\n').filter(Boolean);
    const at = lines[1].indexOf('"title"');
    const mutated = `${lines[1].slice(0, at + 8)}X${lines[1].slice(at + 9)}`;
    lines[1] = mutated;
    fs.writeFileSync(first, `${lines.join('\n')}\n`);
    const expected = new Map(ids.map((id, i) => [id, makeRecord(i)]));

    const reopened = openProject(store, sb, proj);
    const check = reopened.verify();
    assert.strictEqual(check.ok, false, 'a checksum mismatch is detected');
    assert.ok(check.problems.length > 0, 'the problem is named');

    const serve = (id) => {
      try {
        return reopened.get(id).record;
      } catch {
        return null; // refusing to serve a corrupted event is equally correct
      }
    };
    const lost = [];
    for (const [id, record] of expected) {
      const served = serve(id);
      if (served === null) lost.push(id);
      else assertRecord(served, record, `record ${id} after the corruption`);
    }
    assert.ok(lost.length >= 1, 'the corrupted event is no longer served');

    // A damaged scope leaves the other scope usable.
    const global = openGlobal(store, sb, proj);
    global.append(makeRecord(1));
    assert.strictEqual(global.count(), 1, 'the global scope still works');
    global.close();

    reopened.recover();
    for (const id of lost) assert.strictEqual(serve(id), null, 'recovery never invents a corrupted record');
    assert.strictEqual(reopened.count(), ids.length - lost.length, 'a corrupted event is not counted as a record');
    assert.ok(anyFileContains(dir, mutated), 'the damaged bytes are preserved');
    reopened.close();
  });
});

test('10. a missing sealed segment is reported, never invented', async () => {
  await withStore('store-missing-segment', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj, { rotateBytes: 4096 });
    const ids = [];
    for (let i = 0; i < 40; i += 1) ids.push(handle.append(makeRecord(i)).id);
    const dir = checkedDir(sb, proj, 'project', handle);
    handle.close();

    const sealed = segments(dir);
    assert.ok(sealed.length >= 2, 'the fixture needs at least two segments');
    sb.remove(faultPath(sb, dir, 'journal', sealed[0]));
    const journal = faultPath(sb, dir, 'journal');
    const remaining = fingerprint(journal);

    const reopened = openProject(store, sb, proj);
    const check = reopened.verify();
    assert.strictEqual(check.ok, false, 'a missing segment is reported');
    const serve = (id) => {
      try {
        return reopened.get(id).record;
      } catch {
        return null;
      }
    };
    const lost = ids.filter((id) => serve(id) === null);
    assert.ok(lost.length >= 1, 'a record of the missing segment is never invented');
    assert.ok(lost.includes(ids[0]), 'the first appended record lived in the deleted segment');
    assertRecord(serve(ids[ids.length - 1]), makeRecord(ids.length - 1), 'the newest record of a surviving segment');

    reopened.recover();
    for (const id of lost) assert.strictEqual(serve(id), null, 'recovery never invents the missing history');
    assert.deepStrictEqual(fingerprint(journal), remaining, 'recovery rewrites no committed segment');
    reopened.close();
  });
});

test('11. a stale or missing derived index recovers every committed id without duplicates', async () => {
  await withStore('store-index', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj);
    const first = [];
    for (let i = 0; i < 10; i += 1) first.push(handle.append(makeRecord(i)).id);
    const dir = checkedDir(sb, proj, 'project', handle);

    // The derived state (head + lookup pages) before the next commits. This is
    // what a crash leaves behind when the journal commit succeeds but the
    // publication of the derived files does not.
    const stale = sb.path('stale-derived');
    fs.mkdirSync(stale, { recursive: true });
    const headPath = faultPath(sb, dir, 'head.json');
    if (fs.existsSync(headPath)) fs.copyFileSync(headPath, path.join(stale, 'head.json'));
    const indexDir = faultPath(sb, dir, 'index');
    if (fs.existsSync(indexDir)) copyTree(indexDir, path.join(stale, 'index'));

    const second = [];
    for (let i = 10; i < 20; i += 1) second.push(handle.append(makeRecord(i)).id);
    handle.close();

    // Interrupted publication: revert head.json and index/ to the old
    // generation while the journal keeps all 20 committed events, then leave a
    // half-written temp page beside the stale pages.
    if (fs.existsSync(path.join(stale, 'head.json'))) {
      fs.copyFileSync(path.join(stale, 'head.json'), headPath);
    } else {
      sb.remove(headPath);
    }
    sb.remove(indexDir);
    if (fs.existsSync(path.join(stale, 'index'))) copyTree(path.join(stale, 'index'), indexDir);
    fs.mkdirSync(indexDir, { recursive: true });
    fs.writeFileSync(faultPath(sb, dir, 'index', 'page-000001.json.tmp'), '{"generation":');

    const ids = [...first, ...second];
    const journal = faultPath(sb, dir, 'journal');
    const journalBefore = fingerprint(journal);

    const reopened = openProject(store, sb, proj);
    reopened.recover();
    assert.strictEqual(reopened.count(), 20, 'the journal alone rebuilds the record count');
    for (let i = 0; i < ids.length; i += 1) {
      assertRecord(reopened.get(ids[i]).record, makeRecord(i), `record ${i} after the index recovery`);
    }
    const page = reopened.list({ limit: 100 });
    assert.strictEqual(page.records.length, 20, 'every committed record is listed exactly once');
    assert.deepStrictEqual(
      page.records.map((record) => record.title),
      ids.map((_, i) => makeRecord(i).title),
      'no duplicate and no missing record after recovery',
    );
    assert.strictEqual(reopened.verify().ok, true, 'the rebuilt store verifies');
    assert.deepStrictEqual(fingerprint(journal), journalBefore, 'recovery rewrites no committed segment');
    reopened.close();

    // A completely lost index plus publication debris rebuilds the same way.
    sb.remove(faultPath(sb, dir, 'index'));
    fs.mkdirSync(faultPath(sb, dir, 'index'), { recursive: true });
    fs.writeFileSync(faultPath(sb, dir, 'index', 'page-000001.json.tmp'), '{"generation":');
    const again = openProject(store, sb, proj);
    again.recover();
    assert.strictEqual(again.count(), 20, 'a missing index rebuilds from the journal');
    assert.strictEqual(again.verify().ok, true, 'the rebuilt store verifies again');
    again.close();
  });
});

test('12. concurrent processes appending to one store lose nothing', async () => {
  await withStore('store-concurrent', async (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const probe = sb.write('probe/append.js', probeSource(MODULE));

    const children = await Promise.all(
      [0, 1, 2, 3].map(() => runProbe(sb, probe, ['project', proj, sb.home, '50'])),
    );
    const ids = [];
    for (const child of children) {
      assert.strictEqual(child.status, 0, `a writer failed: ${child.stderr}`);
      ids.push(...JSON.parse(child.stdout));
    }
    assert.strictEqual(ids.length, 200, 'every writer reported its records');
    assert.strictEqual(new Set(ids).size, 200, 'no two writers were given the same id');

    const handle = openProject(store, sb, proj);
    assert.strictEqual(handle.count(), 200, 'no committed record was lost or overwritten');
    for (const id of ids) assert.ok(handle.get(id).record, `record ${id} is readable`);
    const check = handle.verify();
    assert.strictEqual(check.ok, true, `the concurrent journal verifies: ${JSON.stringify(check.problems)}`);
    handle.close();
  });
});

test('13. a backup verifies offline and detects every tampering', async () => {
  await withStore('store-backup', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj, { rotateBytes: 4096 });
    for (let i = 0; i < 10; i += 1) handle.append(makeRecord(i));
    const dir = checkedDir(sb, proj, 'project', handle);

    // A backup path returned by the module is never trusted: it must be the
    // sandbox destination the test named before anything reads it.
    const backupDir = sb.path('backup-project');
    const backup = handle.backup(backupDir);
    assert.ok(
      fx.isContained(backupDir, backup.path, { allowRoot: true }),
      `the backup must be written inside ${backupDir}, got ${backup.path}`,
    );
    const backupPath = fx.assertContained(sb.root, backup.path);
    handle.close();

    assert.strictEqual(store.verifyBackup(backupPath).ok, true, 'a fresh backup verifies');
    assert.strictEqual(store.verifyBackup(backupPath, { digest: backup.digest }).ok, true, 'the owner digest matches');

    // Offline: the source store is gone and another home is in use.
    sb.remove(dir);
    process.env.MAESTRO_HOME = sb.newHome('clean-home');
    assert.strictEqual(
      store.verifyBackup(backupPath, { digest: backup.digest }).ok,
      true,
      'verification never reads the source store',
    );

    const work = (name) => {
      const target = sb.path(name);
      copyTree(backupPath, target);
      return target;
    };

    const altered = work('backup-altered');
    const segs = fs.readdirSync(faultPath(sb, altered, 'journal')).sort();
    assert.ok(segs.length >= 2, 'the backup holds the rotated segments');
    const victim = faultPath(sb, altered, 'journal', segs[0]);
    const original = fs.readFileSync(victim, 'utf8');
    assert.ok(original.includes('Lesson 1:'), 'the fixture segment holds the record the test alters');
    fs.writeFileSync(victim, original.replace('Lesson 1:', 'Lesson X:'));
    assert.strictEqual(store.verifyBackup(altered).ok, false, 'an altered segment is detected');
    assert.strictEqual(store.verifyBackup(altered, { digest: backup.digest }).ok, false, 'the digest detects it too');

    const truncated = work('backup-truncated');
    const cut = faultPath(sb, truncated, 'journal', fs.readdirSync(faultPath(sb, truncated, 'journal')).sort()[0]);
    fs.writeFileSync(cut, fs.readFileSync(cut, 'utf8').split('\n').slice(0, -2).join('\n'));
    assert.strictEqual(store.verifyBackup(truncated).ok, false, 'a truncated segment is detected');

    const missing = work('backup-missing');
    const gone = faultPath(sb, missing, 'journal', fs.readdirSync(faultPath(sb, missing, 'journal')).sort()[0]);
    sb.remove(gone);
    assert.strictEqual(store.verifyBackup(missing).ok, false, 'a missing segment is detected');

    const extra = work('backup-extra');
    const sourceSegment = faultPath(sb, extra, 'journal', fs.readdirSync(faultPath(sb, extra, 'journal')).sort()[0]);
    fs.copyFileSync(sourceSegment, faultPath(sb, extra, 'journal', '999999.jsonl'));
    assert.strictEqual(store.verifyBackup(extra).ok, false, 'a duplicated or unknown segment is detected');

    const reordered = work('backup-reordered');
    const names = fs.readdirSync(faultPath(sb, reordered, 'journal')).sort();
    const a = faultPath(sb, reordered, 'journal', names[0]);
    const b = faultPath(sb, reordered, 'journal', names[1]);
    const text = fs.readFileSync(a, 'utf8');
    fs.writeFileSync(a, fs.readFileSync(b, 'utf8'));
    fs.writeFileSync(b, text);
    assert.strictEqual(store.verifyBackup(reordered).ok, false, 'reordered segments are detected');

    // Data AND manifest replaced by another consistent backup: only the digest
    // the owner kept can tell.
    const other = openGlobal(store, sb, proj);
    for (let i = 0; i < 3; i += 1) other.append(makeRecord(i));
    const replacementDir = sb.path('backup-global');
    const replacement = other.backup(replacementDir);
    assert.ok(
      fx.isContained(replacementDir, replacement.path, { allowRoot: true }),
      `the global backup must stay inside ${replacementDir}, got ${replacement.path}`,
    );
    const replacementPath = fx.assertContained(sb.root, replacement.path);
    other.close();
    const swapped = work('backup-swapped');
    sb.remove(swapped);
    copyTree(replacementPath, swapped);
    assert.strictEqual(
      store.verifyBackup(swapped, { digest: backup.digest }).ok,
      false,
      'the owner digest detects a wholesale replacement',
    );
  });
});

test('14. migration preserves ids and history, and a future version is refused', async () => {
  await withStore('store-migration', (sb) => {
    const proj = sb.project('p1');
    const store = loadStore();
    const handle = openProject(store, sb, proj);
    const written = [];
    for (let i = 0; i < 5; i += 1) written.push({ id: handle.append(makeRecord(i)).id, i });
    const dir = checkedDir(sb, proj, 'project', handle);
    handle.close();

    // A store written by the oldest supported release: the head declares it.
    const headPath = faultPath(sb, dir, 'head.json');
    const head = JSON.parse(fs.readFileSync(headPath, 'utf8'));
    head.version = 1;
    fs.writeFileSync(headPath, `${JSON.stringify(head, null, 2)}\n`);

    const reopened = openProject(store, sb, proj);
    const result = reopened.migrate();
    assert.strictEqual(result.to, store.VERSION, 'migration targets the current version');
    assert.strictEqual(JSON.parse(fs.readFileSync(headPath, 'utf8')).version, store.VERSION, 'the head declares it');
    assert.strictEqual(reopened.count(), 5, 'no record is lost');
    for (const { id, i } of written) assertRecord(reopened.get(id).record, makeRecord(i), `record ${i} after migration`);
    if (store.VERSION > 1) {
      assert.strictEqual(result.migrated, true, 'an older head is migrated');
      assert.ok(result.backup, 'a backup is taken before the migration');
      assert.strictEqual(store.verifyBackup(result.backup).ok, true, 'the migration backup verifies');
    } else {
      assert.strictEqual(result.migrated, false, 'an up-to-date store is not rewritten');
    }
    const again = reopened.migrate();
    assert.strictEqual(again.migrated, false, 'migration is idempotent');
    assert.strictEqual(reopened.count(), 5, 'a second migration adds nothing');
    reopened.close();

    // A version this build does not know: never written to.
    const future = JSON.parse(fs.readFileSync(headPath, 'utf8'));
    future.version = store.VERSION + 1;
    fs.writeFileSync(headPath, `${JSON.stringify(future, null, 2)}\n`);
    const before = fingerprint(dir);
    let refused = false;
    try {
      const unknown = openProject(store, sb, proj);
      try {
        unknown.append(makeRecord(99));
      } catch {
        refused = true;
      } finally {
        unknown.close();
      }
    } catch {
      refused = true;
    }
    assert.ok(refused, 'a future version is never written to');
    assert.deepStrictEqual(fingerprint(dir), before, 'the unknown store is left exactly as it was');

    const global = openGlobal(store, sb, proj);
    global.append(makeRecord(1));
    assert.strictEqual(global.count(), 1, 'the other scope stays usable');
    global.close();
  });
});
