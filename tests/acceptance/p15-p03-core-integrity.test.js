'use strict';

// PHASE-01 p01t3 — acceptance tests for deviations 16, 17 and 18 (PHASE-03,
// "core integrity"; .maestro/setup/brownfield-analysis.md:275-293, ADR-002):
//
//   deviation 16  two concurrent runs never mint the same decision id — ids are
//                 minted from a line count in a module that requires no lock,
//                 while the history sequence is minted under the project lock
//                 (brownfield-analysis.md:275-280);
//   deviation 17  an integrity-bearing write is atomic, so a reader never reads
//                 a half-written file and a crash mid-write never leaves a
//                 snapshot that fails its pinned hash
//                 (brownfield-analysis.md:281-287). The deviation names two
//                 write sites — the audit snapshot (lib/core/audit.js:314) and
//                 the shelf manifest (lib/core/shelf.js:328), whose torn write
//                 makes the shelf unreadable (lib/core/shelf.js:361) — so it
//                 is pinned on both of them;
//   deviation 18  one torn line in .maestro/audit/audit.jsonl degrades one
//                 record instead of making every archive restore fail
//                 (brownfield-analysis.md:288-293), and the tolerated line is
//                 reported as a warning (PHASE-01 task p01t3, PHASE-03 task
//                 p03t2).
//
// Written before the fixes: every test fails on the current tree. Every
// top-level test name starts with its deviation id (PLAN.md D-009) and names
// the required behaviour, never an internal function or variable.
//
// Three tests need a child that keeps running while this process works
// (parallel writers; a reader polling a file that is being written) and one
// extra node argument (a fault-injection preload), which the shared harness's
// runCli does not offer: startCli below is that one variant. Every other
// command runs through the shared harness.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');

const { makeTempRoot, runCli, readJsonlTolerant } = require('./p15-p01-harness.test.js');

const BIN = path.resolve(__dirname, '..', '..', 'bin', 'maestro.js');

// The documented project files these tests read (brownfield-analysis.md and
// the file:line evidence it cites).
const snapshotFile = (root) => path.join(root, '.maestro', 'audit', 'snapshot.json');
const stateFile = (root) => path.join(root, '.maestro', 'project', 'state.json');
const decisionsFile = (root) => path.join(root, '.maestro', 'project', 'decisions.jsonl');
const auditFile = (root) => path.join(root, '.maestro', 'audit', 'audit.jsonl');
const shelfManifestFile = (root, name) => path.join(root, '.maestro', 'shelves', name, 'manifest.json');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// How many times the concurrent promotions of the deviation-16 test run. One
// round can be missed on a loaded machine (the three children start too far
// apart for the injected delay to hold them together); the rounds repeat the
// window so a missed one cannot let an unfixed tree pass.
const DECISION_ROUNDS = 3;

// The in-session markers of lib/core/owner.js (SESSION_MARKERS there) and the
// owner's escape: a child that carries one of them sits inside an agent
// session, and the commands that are the owner's act (maestro mission
// shelve|resume) refuse there (OWNER_TERMINAL_REQUIRED). The shared harness
// strips the same names from every child it starts; the list is repeated here
// because the harness does not export it.
const STRIPPED_ENV = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
  'MAESTRO_OWNER_TERMINAL',
];

// env minus every marker (case-insensitive: Windows env names are).
function childEnv() {
  const out = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!STRIPPED_ENV.includes(key.toUpperCase())) out[key] = value;
  }
  return out;
}

// A CLI child that keeps running: { done } resolves with
// { status, stdout, stderr } when the process exits.
function startCli(args, { root, nodeArgs = [], home } = {}) {
  const child = spawn(process.execPath, [...nodeArgs, BIN, ...args], {
    cwd: root,
    env: { ...childEnv(), MAESTRO_HOME: home || makeTempRoot('home') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const done = new Promise((resolve) => {
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  return { child, done };
}

// Why the text at the pinned snapshot path is not a complete snapshot
// document, or null when it is one (a complete document is a JSON object with
// a files map, brownfield-analysis.md:281-287 and lib/core/audit.js:232-239).
function snapshotProblem(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return `not complete JSON (${err.message})`;
  }
  if (!doc || typeof doc !== 'object') return 'not a JSON object';
  if (!doc.files || typeof doc.files !== 'object') return 'no files map';
  return null;
}

// Why the text at the pinned shelf-manifest path is not a complete manifest
// document, or null when it is one (a complete document is a JSON object with
// the shelf schema and a files map, lib/core/shelf.js:5 and lib/core/shelf.js:326).
function manifestProblem(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return `not complete JSON (${err.message})`;
  }
  if (!doc || typeof doc !== 'object') return 'not a JSON object';
  if (typeof doc.schema !== 'string' || doc.schema === '') return 'no schema';
  if (!doc.files || typeof doc.files !== 'object') return 'no files map';
  return null;
}

// Fault injection for deviation 17: the write of the audit snapshot is split
// in two with a pause in between, so a writer that writes in place is
// observable half way through. It hooks node:fs only; nothing in the product
// is named, and every other write is left alone.
const SLOW_SNAPSHOT_WRITE = `'use strict';
const fs = require('node:fs');
const original = fs.writeFileSync;
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
fs.writeFileSync = function (file, data, ...rest) {
  if (typeof file === 'string' && file.includes('snapshot.json')) {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    original.call(fs, file, text.slice(0, Math.floor(text.length / 2)), ...rest);
    block(1500);
    original.call(fs, file, text, ...rest);
    return;
  }
  return original.call(fs, file, data, ...rest);
};
`;

// Fault injection for deviation 17, second write site: the write of the shelf
// manifest is split in two with a pause in between, so a writer that writes in
// place is observable half way through. It hooks node:fs only; nothing in the
// product is named, and every other write is left alone. A writer that goes
// through a temp file and renames it over the target keeps the split write
// inside that temp file: the pinned path never holds a partial manifest.
const SLOW_MANIFEST_WRITE = `'use strict';
const fs = require('node:fs');
const original = fs.writeFileSync;
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
fs.writeFileSync = function (file, data, ...rest) {
  if (typeof file === 'string' && file.includes('manifest.json')) {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    original.call(fs, file, text.slice(0, Math.floor(text.length / 2)), ...rest);
    block(1500);
    original.call(fs, file, text, ...rest);
    return;
  }
  return original.call(fs, file, data, ...rest);
};
`;

// Fault injection for deviation 16: every write to the decision log is
// delayed, so the window between "read the log to mint the id" and "append the
// line" stays wide open and two runs that mint an id without the project lock
// collide. It hooks node:fs only; nothing in the product is named. The delay
// is 1500 ms on purpose: it must outlast the spread between the runs that
// read the log (a loaded machine starts the three children far enough apart
// to miss a short window), and it must stay short enough that the three runs
// still fit under the project lock's own 10 s timeout (lib/core/lock.js:20)
// once the id is minted under that lock.
const SLOW_DECISION_APPEND = `'use strict';
const fs = require('node:fs');
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (const name of ['appendFileSync', 'writeFileSync']) {
  const original = fs[name];
  fs[name] = function (file, data, ...rest) {
    if (typeof file === 'string' && file.includes('decisions.jsonl')) block(1500);
    return original.call(fs, file, data, ...rest);
  };
}
`;

/* ==========================================================================
   deviation 16 — concurrent runs never mint the same decision id
   ========================================================================== */

test(
  'deviation 16 concurrent runs never mint the same decision id: every promotion logs its own id, no id repeats, and the id a run reports is the id it wrote',
  { timeout: 180000 },
  async () => {
    // The defect shows up when two runs read the decision log before either of
    // them appends to it. The injected delay keeps that window open, and the
    // rounds repeat it: a single round can be missed on a loaded machine (the
    // three children start too far apart), and a missed round would let an
    // unfixed tree pass. Every round is a fresh project, so every round mints
    // its ids from an empty log.
    for (let round = 1; round <= DECISION_ROUNDS; round += 1) {
      try {
        await runDecisionRound();
      } catch (err) {
        err.message = `round ${round} of ${DECISION_ROUNDS}: ${err.message}`;
        throw err;
      }
    }
  },
);

// One round of the deviation-16 test: three promotions at the same time, and
// every promise the deviation makes about their ids.
async function runDecisionRound() {
  const root = makeTempRoot('decisions');

  const init = runCli(['init'], { root });
  assert.strictEqual(init.status, 0, `maestro init exits 0 (stderr: ${init.stderr})`);

  const keys = ['k1', 'k2', 'k3'];
  for (const key of keys) {
    const set = runCli(['memory', 'set', key, `value of ${key}`], { root });
    assert.strictEqual(set.status, 0, `maestro memory set ${key} exits 0 (stderr: ${set.stderr})`);
  }

  const preload = path.join(root, 'slow-decision-append.js');
  fs.writeFileSync(preload, SLOW_DECISION_APPEND);

  // Every promotion runs at the same time, each in its own process, each
  // with its own global home so nothing but the decision log is contended.
  const runs = keys.map((key) =>
    startCli(['memory', 'promote', key, '--from', 'project', '--to', 'global'], {
      root,
      nodeArgs: ['--require', preload],
      home: makeTempRoot('home'),
    }),
  );
  const results = await Promise.all(runs.map((run) => run.done));

  results.forEach((res, i) => {
    assert.strictEqual(res.status, 0, `maestro memory promote ${keys[i]} exits 0 (stderr: ${res.stderr})`);
  });

  const log = readJsonlTolerant(decisionsFile(root));
  assert.deepStrictEqual(log.torn, [], 'the decision log holds whole lines only');
  assert.strictEqual(log.records.length, keys.length, `every promotion logged exactly one decision (got ${log.records.length})`);

  const ids = log.records.map((record) => record.id);
  for (const id of ids) assert.match(id, /^D-\d{3}$/, `a decision id is D-NNN (got ${JSON.stringify(id)})`);
  assert.strictEqual(new Set(ids).size, ids.length, `no decision id repeats under concurrent writes (${JSON.stringify(ids)})`);

  const reported = results.map((res) => (res.stdout.match(/\((D-\d{3})\)/) || [])[1]);
  assert.ok(
    reported.every(Boolean),
    `every promotion reports the id it wrote (stdout: ${JSON.stringify(results.map((res) => res.stdout))})`,
  );
  assert.strictEqual(new Set(reported).size, reported.length, `no two promotions report the same id (${JSON.stringify(reported)})`);
  assert.deepStrictEqual([...reported].sort(), [...ids].sort(), 'the ids the runs report are the ids in the decision log');

  const logged = log.records.map((record) => record.decision);
  for (const key of keys) {
    assert.ok(
      logged.some((decision) => typeof decision === 'string' && decision.includes(`"${key}"`)),
      `the decision log records the promotion of ${key} (${JSON.stringify(logged)})`,
    );
  }
}

/* ==========================================================================
   deviation 17 — a reader never reads a half-written integrity-bearing file
   ========================================================================== */

test(
  'deviation 17 a reader never reads a half-written integrity-bearing file: the audit snapshot at its pinned path is always a complete document that matches the hash the baseline pins',
  { timeout: 120000 },
  async () => {
    const root = makeTempRoot('atomic');
    for (let i = 0; i < 5; i += 1) {
      fs.writeFileSync(path.join(root, `file-${i}.txt`), `content ${i}\n`);
    }

    const preload = path.join(root, 'slow-snapshot-write.js');
    fs.writeFileSync(preload, SLOW_SNAPSHOT_WRITE);

    // The writer is slowed inside its write; this process reads the pinned
    // path over and over while the command runs.
    const halfWritten = [];
    const run = startCli(['init'], { root, nodeArgs: ['--require', preload] });
    let exited = false;
    run.done.then(() => {
      exited = true;
    });
    while (!exited) {
      let text = null;
      try {
        text = fs.readFileSync(snapshotFile(root), 'utf8');
      } catch {
        // absent, or unreadable at this instant: nothing was read
      }
      if (text !== null) {
        const problem = snapshotProblem(text);
        if (problem) halfWritten.push({ bytes: text.length, problem });
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const res = await run.done;

    assert.strictEqual(res.status, 0, `maestro init exits 0 (stderr: ${res.stderr})`);
    assert.deepStrictEqual(
      halfWritten,
      [],
      `no reader ever read a half-written snapshot at the pinned path (${JSON.stringify(halfWritten.slice(0, 3))})`,
    );

    const text = fs.readFileSync(snapshotFile(root), 'utf8');
    assert.strictEqual(snapshotProblem(text), null, 'the snapshot on disk is a complete document');
    const pinned = JSON.parse(fs.readFileSync(stateFile(root), 'utf8')).audit_baseline.snapshot_sha256;
    assert.strictEqual(sha256(text), pinned, 'the snapshot content matches the hash the audit baseline pins');
  },
);

/* ==========================================================================
   deviation 17 — the shelf manifest is an integrity-bearing file too
   ========================================================================== */

test(
  'deviation 17 a reader never reads a half-written shelf manifest: the manifest at its pinned path is always a complete document and the shelved mission stays readable',
  { timeout: 120000 },
  async () => {
    const root = makeTempRoot('shelf');
    const name = 'demo';

    const init = runCli(['init'], { root });
    assert.strictEqual(init.status, 0, `maestro init exits 0 (stderr: ${init.stderr})`);

    const preload = path.join(root, 'slow-manifest-write.js');
    fs.writeFileSync(preload, SLOW_MANIFEST_WRITE);

    // The manifest is written while this process reads its pinned path over
    // and over.
    const manifest = shelfManifestFile(root, name);
    const halfWritten = [];
    const run = startCli(['mission', 'shelve', name, '--by', 'owner', '--note', 'the manifest must be written atomically'], {
      root,
      nodeArgs: ['--require', preload],
    });
    let exited = false;
    run.done.then(() => {
      exited = true;
    });
    while (!exited) {
      let text = null;
      try {
        text = fs.readFileSync(manifest, 'utf8');
      } catch {
        // absent, or unreadable at this instant: nothing was read
      }
      if (text !== null) {
        const problem = manifestProblem(text);
        if (problem) halfWritten.push({ bytes: text.length, problem });
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const res = await run.done;

    assert.strictEqual(res.status, 0, `maestro mission shelve exits 0 (stderr: ${res.stderr})`);
    assert.deepStrictEqual(
      halfWritten,
      [],
      `no reader ever read a half-written shelf manifest at the pinned path (${JSON.stringify(halfWritten.slice(0, 3))})`,
    );

    const text = fs.readFileSync(manifest, 'utf8');
    assert.strictEqual(manifestProblem(text), null, 'the shelf manifest on disk is a complete document');

    // The shelf the manifest describes is readable: the mission comes back.
    // A torn manifest would leave the shelf unreadable and the mission would
    // be refused instead of restored.
    const listed = runCli(['mission', 'list'], { root });
    assert.strictEqual(listed.status, 0, `maestro mission list exits 0 (stderr: ${listed.stderr})`);
    assert.match(
      listed.stdout,
      new RegExp(`^${name}[ |]`, 'm'),
      `the shelved mission is listed (stdout: ${JSON.stringify(listed.stdout)})`,
    );

    const resumed = runCli(['mission', 'resume', name, '--by', 'owner', '--note', 'back to the first job'], { root });
    assert.strictEqual(
      resumed.status,
      0,
      `maestro mission resume exits 0 with the shelved mission (stdout: ${JSON.stringify(resumed.stdout)} stderr: ${JSON.stringify(resumed.stderr)})`,
    );
    assert.ok(
      !/TAMPER_DETECTED/.test(resumed.stdout + resumed.stderr),
      `the shelf is not refused as tampered (stdout: ${JSON.stringify(resumed.stdout)} stderr: ${JSON.stringify(resumed.stderr)})`,
    );
  },
);

/* ==========================================================================
   deviation 18 — one torn audit line does not fail a whole restore
   ========================================================================== */

// The diagnostic that says the torn line of the audit log was tolerated: a
// line of the restore's output that names the audit log, says that something
// in it was skipped or warned about, and is not one of the reports that an
// archive was rejected (those name an archive, not a line of the log). The
// wording is not pinned: the warning may name the file, the line or both, and
// it may reach the caller on stderr or inside the returned record.
function toleratedLineReports(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => /audit/i.test(line))
    .filter((line) => /skip|warn|torn|malformed|unreadable|invalid|ignor|tolerat|degrad/i.test(line))
    .filter((line) => !/ARCHIVE_UNRECORDED|ARCHIVE_CORRUPT|NO_ARCHIVE|RESTORE_FAILED/.test(line));
}

test('deviation 18 one torn line in the archive audit log degrades one record instead of failing every restore: the recorded archive is still restored', () => {
  const root = makeTempRoot('restore');

  const init = runCli(['init'], { root });
  assert.strictEqual(init.status, 0, `maestro init exits 0 (stderr: ${init.stderr})`);

  const archived = runCli(['archive'], { root });
  assert.strictEqual(archived.status, 0, `maestro archive exits 0 (stderr: ${archived.stderr})`);
  const sha = (archived.stdout.match(/sha256 ([0-9a-f]{64})/) || [])[1];
  assert.ok(sha, `maestro archive reports the archive sha256 (stdout: ${JSON.stringify(archived.stdout)})`);

  const before = readJsonlTolerant(auditFile(root));
  const recorded = before.records.filter((line) => line.type === 'ARCHIVED' && line.sha256 === sha);
  assert.strictEqual(recorded.length, 1, 'the archive is recorded in the audit log');
  const archivePath = recorded[0].path;

  // A torn append: a line cut off mid-write, what a crash leaves behind.
  fs.appendFileSync(auditFile(root), '{"ts":"2026-12-25T10:00:00.000Z","type":"ARCH');

  const after = readJsonlTolerant(auditFile(root));
  assert.strictEqual(after.torn.length, 1, 'the audit log now holds exactly one torn line');
  assert.ok(
    after.records.some((line) => line.type === 'ARCHIVED' && line.sha256 === sha),
    'the ARCHIVED line of the archive is still intact next to the torn one',
  );

  const restored = runCli(['restore', '--json'], { root });
  assert.strictEqual(
    restored.status,
    0,
    `maestro restore --json exits 0 with a torn audit line (stdout: ${JSON.stringify(restored.stdout)} stderr: ${JSON.stringify(restored.stderr)})`,
  );
  const doc = JSON.parse(restored.stdout);
  assert.strictEqual(doc.sha256, sha, 'the restore uses the archive the audit log records');
  assert.strictEqual(doc.restored_from, archivePath, 'the restore names the recorded archive file');
  assert.ok(
    !/ARCHIVE_UNRECORDED/.test(restored.stderr),
    `the recorded archive is not reported as unrecorded (stderr: ${JSON.stringify(restored.stderr)})`,
  );

  // The tolerated line is reported, not only survived: the restore says that
  // it skipped the line it could not read (PHASE-01 task p01t3, PHASE-03 task
  // p03t2). The wording and the stream are not pinned.
  const reports = toleratedLineReports(`${restored.stdout}\n${restored.stderr}`);
  assert.ok(
    reports.length > 0,
    `the restore reports the tolerated line of the audit log (stdout: ${JSON.stringify(restored.stdout)} stderr: ${JSON.stringify(restored.stderr)})`,
  );
});
