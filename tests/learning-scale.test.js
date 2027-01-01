'use strict';

// Phase 01 / p01t2 — the red scale suite for PHASE-03 / PHASE-09
// (tests/learning-scale.test.js; SC-08).
//
// SC-08 asks for measured, bounded storage and retrieval at 10,000 and
// 100,000 DISTINCT learning records per scope, with no dependency or service
// additions. This suite builds both sizes per scope through the documented
// batch path, then proves that a lookup stays bounded, that a reopen and an
// index rebuild lose nothing, and it reports the measured numbers.
//
// It uses the same trusted internal API as tests/learning-store.test.js
// (documented there): store.open / handle.appendBatch / handle.append /
// handle.get / handle.count / handle.list / handle.verify / handle.recover /
// handle.close. It deliberately does NOT use search, ranking or TF-IDF:
// retrieval quality is PHASE-06, and this suite must stay independent of it.
//
// Isolation: one tests/fixtures/learning.js sandbox per case, MAESTRO_HOME
// pointed at the sandbox home before any core function runs in process. No
// real store, home or installation is touched.
//
// Expected red cause on the current tree: lib/core/learning-store.js does not
// exist yet (recorded in the p01t2 report).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const fx = require('./fixtures/learning.js');

const MODULE = path.join(fx.REPO_ROOT, 'lib', 'core', 'learning-store.js');
const SCOPES = ['project', 'global'];
const SIZES = [10_000, 100_000];
const BATCH = 1000;
const INCREMENTAL = 100;
const SAMPLES = 200;
// The budgets a bounded read must respect, whatever the store size.
const LOOKUP_BUDGET_BYTES = 256 * 1024;
const LOOKUP_BUDGET_FILES = 8;
const PAGE_BUDGET_BYTES = 512 * 1024;
const RSS_BUDGET_BYTES = 1024 * 1024 * 1024;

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

// A valid, distinct record (see tests/learning-store.test.js for the shape).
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

function assertRecord(actual, expected, label) {
  assert.ok(actual && typeof actual === 'object', `${label}: a record is returned`);
  for (const [key, value] of Object.entries(expected)) {
    assert.deepStrictEqual(actual[key], value, `${label}: field ${key}`);
  }
}

function diskBytes(dir) {
  let total = 0;
  const walk = (current) => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile()) total += fs.statSync(abs).size;
    }
  };
  walk(dir);
  return total;
}

const ms = (started) => Number(process.hrtime.bigint() - started) / 1e6;

// The store path is derived independently from the sandbox and the scope:
// handle.dir comes from the unimplemented module, so the recursive index
// delete below never trusts it without this check.
function checkedStoreDir(sb, scope, proj, handle) {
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

// Sampled lookups: every record must come back exactly, and no lookup may
// read more than the fixed budget.
function lookupSamples(handle, samples, label) {
  const timings = [];
  let maxBytes = 0;
  let maxFiles = 0;
  for (const [index, id] of samples) {
    const started = process.hrtime.bigint();
    const hit = handle.get(id);
    timings.push(ms(started));
    assertRecord(hit.record, makeRecord(index), `${label}: record ${index}`);
    maxBytes = Math.max(maxBytes, hit.bytesRead);
    maxFiles = Math.max(maxFiles, hit.filesRead);
  }
  assert.ok(maxBytes <= LOOKUP_BUDGET_BYTES, `${label}: a lookup reads at most ${LOOKUP_BUDGET_BYTES} bytes (read ${maxBytes})`);
  assert.ok(maxFiles <= LOOKUP_BUDGET_FILES, `${label}: a lookup opens at most ${LOOKUP_BUDGET_FILES} files (opened ${maxFiles})`);
  timings.sort((a, b) => a - b);
  return { maxBytes, maxFiles, p50: timings[Math.floor(timings.length / 2)], p95: timings[Math.floor(timings.length * 0.95)] };
}

for (const scope of SCOPES) {
  for (const size of SIZES) {
    test(`${scope}: ${size} distinct records — batch build, bounded lookup, reopen and index rebuild`, async (t) => {
      await withStore(`scale-${scope}-${size}`, (sb) => {
        const proj = sb.project('p1');
        const store = loadStore();
        const handle = store.open({ scope, projectRoot: proj, home: sb.home });
        const dir = checkedStoreDir(sb, scope, proj, handle);

        // Build in batches, sampling a deterministic spread of indexes.
        const wanted = new Set();
        for (let k = 0; k < SAMPLES; k += 1) wanted.add(Math.floor((k * size) / SAMPLES));
        const samples = [];
        const baseline = process.memoryUsage();
        let peakRss = baseline.rss;
        const buildStarted = process.hrtime.bigint();
        for (let offset = 0; offset < size; offset += BATCH) {
          const batch = [];
          for (let i = offset; i < Math.min(offset + BATCH, size); i += 1) batch.push(makeRecord(i));
          const result = handle.appendBatch(batch);
          assert.strictEqual(result.ids.length, batch.length, 'every record of a batch is committed');
          result.ids.forEach((id, k) => {
            if (wanted.has(offset + k)) samples.push([offset + k, id]);
          });
          peakRss = Math.max(peakRss, process.memoryUsage().rss);
        }
        const buildMs = ms(buildStarted);
        assert.strictEqual(handle.count(), size, 'the store holds every distinct record');

        const cold = lookupSamples(handle, samples, 'after the build');
        const page = handle.list({ limit: 100 });
        assert.strictEqual(page.records.length, 100, 'a page returns exactly its limit');
        assert.ok(page.bytesRead <= PAGE_BUDGET_BYTES, `a page reads at most ${PAGE_BUDGET_BYTES} bytes (read ${page.bytesRead})`);

        // Individual incremental writes, measured separately from the bulk build.
        const incStarted = process.hrtime.bigint();
        for (let i = size; i < size + INCREMENTAL; i += 1) handle.append(makeRecord(i));
        const incrementalMs = ms(incStarted);
        const total = size + INCREMENTAL;
        assert.strictEqual(handle.count(), total, 'incremental appends add their records');

        const countStarted = process.hrtime.bigint();
        assert.strictEqual(handle.count(), total, 'the count is stable');
        const countElapsed = ms(countStarted);

        handle.close();

        // Reopen: no replay of the whole history is needed to answer a lookup.
        const reopenStarted = process.hrtime.bigint();
        const reopened = store.open({ scope, projectRoot: proj, home: sb.home });
        const reopenMs = ms(reopenStarted);
        assert.strictEqual(reopened.count(), total, 'reopen loses nothing');
        const warm = lookupSamples(reopened, samples.slice(0, 20), 'after reopen');

        // The derived index is disposable; the target is derived from the
        // sandbox and checked before the recursive delete.
        const rebuildStarted = process.hrtime.bigint();
        const indexDir = fx.assertContained(sb.root, path.join(dir, 'index'));
        fs.rmSync(indexDir, { recursive: true, force: true });
        reopened.recover();
        const rebuildMs = ms(rebuildStarted);
        assert.strictEqual(reopened.count(), total, 'the index rebuild loses nothing');
        const rebuilt = lookupSamples(reopened, samples.slice(0, 20), 'after the index rebuild');

        const verifyStarted = process.hrtime.bigint();
        const check = reopened.verify();
        const verifyMs = ms(verifyStarted);
        assert.strictEqual(check.ok, true, `the store verifies: ${JSON.stringify(check.problems)}`);
        reopened.close();

        const bytes = diskBytes(dir);
        const rssDelta = peakRss - baseline.rss;
        assert.ok(rssDelta <= RSS_BUDGET_BYTES, `peak RSS grows by at most ${RSS_BUDGET_BYTES} bytes (grew ${rssDelta})`);

        t.diagnostic(
          [
            `scope=${scope} records=${total} (${size} bulk + ${INCREMENTAL} incremental) batch=${BATCH}`,
            `build_ms=${buildMs.toFixed(1)} incremental_ms=${incrementalMs.toFixed(1)} (${(incrementalMs / INCREMENTAL).toFixed(2)} ms/record)`,
            `count_ms=${countElapsed.toFixed(2)} reopen_ms=${reopenMs.toFixed(1)} index_rebuild_ms=${rebuildMs.toFixed(1)} verify_ms=${verifyMs.toFixed(1)}`,
            `disk_bytes=${bytes} (${(bytes / total).toFixed(0)} B/record) peak_rss_delta_bytes=${rssDelta}`,
            `lookup cold p50=${cold.p50.toFixed(2)}ms p95=${cold.p95.toFixed(2)}ms max_bytes=${cold.maxBytes} max_files=${cold.maxFiles}`,
            `lookup warm p50=${warm.p50.toFixed(2)}ms p95=${warm.p95.toFixed(2)}ms max_bytes=${warm.maxBytes} max_files=${warm.maxFiles}`,
            `lookup rebuilt p50=${rebuilt.p50.toFixed(2)}ms p95=${rebuilt.p95.toFixed(2)}ms max_bytes=${rebuilt.maxBytes} max_files=${rebuilt.maxFiles}`,
            `page bytes_read=${page.bytesRead}`,
          ].join('\n'),
        );
      });
    });
  }
}
