'use strict';

// PHASE-01 p01t3 — acceptance tests for PHASE-04 (lifecycle gates and mission
// shelf), review findings F-007, F-008, F-009, F-016, F-017 and F-018 of
// .maestro/review/20261215-1802/. Written test-first: every test case fails on
// the current code for the reason its finding states and passes once the
// finding's fix direction is implemented.
//
// Behaviour pinned (decisions, code words, exit codes and file state, not
// prose):
//   F-007  A near-miss question heading ("## Q-01: title" or "### Q-01 title")
//          is refused QUESTION_INVALID naming the line; a leading UTF-8 BOM is
//          stripped so a BOM-prefixed question is a real block and its open
//          status blocks `questions none` (QUESTIONS_OPEN). A valid QUESTIONS.md
//          still passes.
//   F-008  `mission resume` shelves (never deletes) a current mission holding
//          files beyond the init layout (a drafted GOAL.md); a truly fresh
//          init is still discarded.
//   F-009  A shelf move whose rename throws EPERM rolls .maestro/ back to its
//          original layout (and on Windows a transient busy rename is retried).
//   F-016  The unedited templates/GOAL.md is refused GOAL_INVALID naming a
//          placeholder; a filled goal still passes.
//   F-017  One invalid line in session notes.jsonl either archives with a
//          warning naming the file and line number, or fails with a message
//          naming the file and line number; valid notes still archive.
//   F-018  `task rework` and `phase start` with a prototype-chain id exit 2 as
//          a usage error; `memory set` refuses `__proto__`, `constructor` and
//          `prototype`; Object.prototype gains no property. A valid memory key
//          still round-trips.
//
// Isolation: temp projects and temp MAESTRO_HOME via tests/helpers.js; owner
// terminal env comes from tests/helpers.js withHome (session markers stripped),
// so mission shelve/resume run as the owner's terminal. No real engine CLI or
// npm is launched.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');
const shelf = require('../../lib/core/shelf.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const FIXTURES = path.join(repoRoot, 'tests', 'fixtures', 'r1802', 'p01t3');
const PHASES_MODULE = path.join(repoRoot, 'lib', 'core', 'phases.js');

const FILLED_GOAL = [
  '# Goal',
  '## Request', 'Ship the demo.',
  '## Intent', '- Literal ask: ship the demo.',
  '## End result', 'The demo works.',
  '## Problem', 'The demo does not work yet.',
  '## What exists now', 'An empty repository.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  '',
].join('\n');

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function initOk(root, env) {
  const res = runCli(['init'], { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stdout}${res.stderr}`);
  return res;
}

// {<relative path with forward slashes>: base64 of the bytes} of every file
// under dir; skipTop leaves a top-level entry name out (for .maestro/shelves).
function fileSnapshot(dir, skipTop) {
  const out = {};
  const walk = (abs, rel) => {
    if (!fs.existsSync(abs)) return;
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (rel === '' && skipTop && ent.name === skipTop) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(childAbs, childRel);
      else if (ent.isFile()) out[childRel] = fs.readFileSync(childAbs).toString('base64');
    }
  };
  walk(dir, '');
  return out;
}

function topEntries(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((ent) => ent.name)
    .filter((name) => name !== 'shelves')
    .sort();
}

function listFiles(dir, suffix) {
  const out = [];
  const walk = (abs) => {
    if (!fs.existsSync(abs)) return;
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(child);
      else if (ent.isFile() && child.endsWith(suffix)) out.push(child);
    }
  };
  walk(dir);
  return out.sort();
}

// --- F-007 -------------------------------------------------------------------

function checkMalformedQuestions(fixtureName, label, needle) {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    const dest = path.join(root, '.maestro', 'project', 'QUESTIONS.md');
    fs.copyFileSync(path.join(FIXTURES, fixtureName), dest);

    const res = runCli(['questions', 'check'], { cwd: root, env });
    assert.strictEqual(
      res.status,
      3,
      `${label}: questions check must refuse with exit 3 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
    );
    assert.ok(
      res.stderr.includes('QUESTION_INVALID'),
      `${label}: stderr must name QUESTION_INVALID (stderr: ${JSON.stringify(res.stderr)})`,
    );
    assert.ok(
      needle.test(res.stderr),
      `${label}: stderr must name the offending line or its number (stderr: ${JSON.stringify(res.stderr)})`,
    );
  });
}

test('F-007: a near-miss heading "## Q-01: title" is refused QUESTION_INVALID naming the line', () => {
  checkMalformedQuestions(
    'questions-near-miss-colon.md',
    'F-007 colon heading',
    /Q-01: Which|line\s*3\b|:3\b/i,
  );
});

test('F-007: a near-miss heading "### Q-01 title" is refused QUESTION_INVALID naming the line', () => {
  checkMalformedQuestions(
    'questions-near-miss-h3.md',
    'F-007 h3 heading',
    /Q-01 Which|line\s*3\b|:3\b/i,
  );
});

test('F-007: a leading BOM before the heading is stripped so the open question is a block', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    const dest = path.join(root, '.maestro', 'project', 'QUESTIONS.md');
    fs.copyFileSync(path.join(FIXTURES, 'questions-bom.md'), dest);

    const check = runCli(['questions', 'check'], { cwd: root, env });
    assert.strictEqual(
      check.status,
      0,
      `F-007 BOM: the valid BOM-prefixed block must pass check (stdout: ${JSON.stringify(check.stdout)}, stderr: ${JSON.stringify(check.stderr)})`,
    );
    assert.match(
      check.stdout,
      /1 question\(s\), 1 open/,
      `F-007 BOM: check must see the BOM-prefixed open question as one block (stdout: ${JSON.stringify(check.stdout)})`,
    );
    const none = runCli(['questions', 'none', '--reason', 'no owner needed'], { cwd: root, env });
    assert.strictEqual(
      none.status,
      3,
      `F-007 BOM: an open BOM-prefixed question must block questions none with exit 3 (stdout: ${JSON.stringify(none.stdout)}, stderr: ${JSON.stringify(none.stderr)})`,
    );
    assert.ok(
      none.stderr.includes('QUESTIONS_OPEN'),
      `F-007 BOM: questions none must refuse QUESTIONS_OPEN (stderr: ${JSON.stringify(none.stderr)})`,
    );

    // Negative control: the existing valid fixture still passes.
    fs.copyFileSync(path.join(repoRoot, 'tests', 'fixtures', 'questions', 'two-open-questions.md'), dest);
    const valid = runCli(['questions', 'check'], { cwd: root, env });
    assert.strictEqual(
      valid.status,
      0,
      `F-007 control: a valid QUESTIONS.md must still pass (stderr: ${JSON.stringify(valid.stderr)})`,
    );
  });
});

// --- F-016 -------------------------------------------------------------------

test('F-016: the unedited templates/GOAL.md is refused GOAL_INVALID naming a placeholder; a filled goal passes', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    fs.copyFileSync(path.join(repoRoot, 'templates', 'GOAL.md'), path.join(root, 'GOAL-template.md'));

    const res = runCli(['goal', 'check', 'GOAL-template.md'], { cwd: root, env });
    assert.strictEqual(
      res.status,
      3,
      `F-016: the unedited template must be refused with exit 3 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
    );
    assert.ok(
      res.stderr.includes('GOAL_INVALID'),
      `F-016: stderr must name GOAL_INVALID (stderr: ${JSON.stringify(res.stderr)})`,
    );
    assert.ok(
      /<[^>\n]+>/.test(res.stderr),
      `F-016: stderr must name a template placeholder (stderr: ${JSON.stringify(res.stderr)})`,
    );

    // Negative control: a filled goal still passes.
    put(path.join(root, 'GOAL-filled.md'), FILLED_GOAL);
    const filled = runCli(['goal', 'check', 'GOAL-filled.md'], { cwd: root, env });
    assert.strictEqual(
      filled.status,
      0,
      `F-016 control: a filled goal must still pass (stdout: ${JSON.stringify(filled.stdout)}, stderr: ${JSON.stringify(filled.stderr)})`,
    );
  });
});

// --- F-008 -------------------------------------------------------------------

test('F-008: mission resume shelves a mission holding drafted files instead of deleting it', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    let res = runCli(['mission', 'shelve', 'A', '--by', 'owner', '--note', 'first mission'], { cwd: root, env });
    assert.strictEqual(res.status, 0, `F-008: shelve A failed: ${res.stdout}${res.stderr}`);

    // The fresh mission B: a drafted GOAL.md, no state transition or event.
    const draft = '# Goal\nDraft of mission B that must not be lost.\n';
    const draftPath = path.join(root, '.maestro', 'project', 'GOAL.md');
    put(draftPath, draft);

    res = runCli(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to A'], { cwd: root, env });
    assert.strictEqual(res.status, 0, `F-008: resume A failed: ${res.stdout}${res.stderr}`);

    const shelvesDir = path.join(root, '.maestro', 'shelves');
    const shelfNames = fs.existsSync(shelvesDir)
      ? fs.readdirSync(shelvesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
      : [];
    let holder = null;
    for (const name of shelfNames) {
      const copy = path.join(shelvesDir, name, 'mission', 'project', 'GOAL.md');
      if (fs.existsSync(copy) && fs.readFileSync(copy, 'utf8') === draft) holder = name;
    }
    assert.ok(
      holder,
      `F-008: the drafted GOAL.md must survive in a shelf after resume (shelves: ${shelfNames.join(', ') || '(none)'})`,
    );

    // Negative control: a truly fresh init is still discarded, not shelved.
    const freshRoot = mkProject();
    initOk(freshRoot, env);
    let fr = runCli(['mission', 'shelve', 'FreshA', '--by', 'owner', '--note', 'first mission'], { cwd: freshRoot, env });
    assert.strictEqual(fr.status, 0, `F-008 control: shelve FreshA failed: ${fr.stdout}${fr.stderr}`);
    fr = runCli(['mission', 'resume', 'FreshA', '--by', 'owner', '--note', 'back'], { cwd: freshRoot, env });
    assert.strictEqual(fr.status, 0, `F-008 control: resume FreshA failed: ${fr.stdout}${fr.stderr}`);
    assert.match(fr.stdout, /the fresh mission was discarded/i, `F-008 control: stdout: ${fr.stdout}`);
    const freshShelves = path.join(freshRoot, '.maestro', 'shelves');
    const leftover = fs.existsSync(freshShelves)
      ? fs
          .readdirSync(freshShelves, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
      : [];
    assert.deepStrictEqual(leftover, [], `F-008 control: no shelf is created for a fresh mission (found: ${leftover.join(', ')})`);
  });
});

// --- F-009 -------------------------------------------------------------------

// Stubs fs.renameSync to throw EPERM for the third .maestro/ entry (excluding
// shelves) and calls shelf.moveOut; restores fs.renameSync in finally.
function moveOutWithThirdEntryBusy(root, failOnce) {
  const maestro = path.join(root, '.maestro');
  const entries = fs
    .readdirSync(maestro, { withFileTypes: true })
    .map((ent) => ent.name)
    .filter((name) => name !== 'shelves');
  assert.ok(entries.length >= 3, `F-009 setup: expected at least 3 .maestro entries, found ${entries.join(', ')}`);
  const third = entries[2];
  const original = fs.renameSync;
  let failed = false;
  fs.renameSync = function stubRename(src, dst) {
    if (path.basename(String(src)) === third && (!failOnce || !failed)) {
      failed = true;
      const err = new Error(`EPERM: operation not permitted, rename '${src}' -> '${dst}'`);
      err.code = 'EPERM';
      throw err;
    }
    return original.call(fs, src, dst);
  };
  try {
    let error = null;
    try {
      shelf.moveOut(root, 'A');
    } catch (err) {
      error = err;
    }
    return { error, third };
  } finally {
    fs.renameSync = original;
  }
}

test('F-009: a shelf rename that keeps failing EPERM rolls .maestro/ back to its original layout', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    const maestro = path.join(root, '.maestro');
    const beforeTree = fileSnapshot(maestro, 'shelves');
    const beforeTop = topEntries(maestro);

    const { error, third } = moveOutWithThirdEntryBusy(root, false);

    assert.ok(error, `F-009: shelf.moveOut must fail when renaming ${third} throws EPERM`);
    assert.match(String(error.message), /EPERM/i, `F-009: the error must report the busy rename (got: ${error.message})`);
    assert.deepStrictEqual(
      topEntries(maestro),
      beforeTop,
      `F-009: every .maestro/ entry must be back after the failed move (before: ${beforeTop.join(', ')}, after: ${topEntries(maestro).join(', ')})`,
    );
    assert.deepStrictEqual(
      fileSnapshot(maestro, 'shelves'),
      beforeTree,
      'F-009: the files under .maestro/ must be restored to their original layout after rollback',
    );
  });
});

test(
  'F-009: a transient EPERM on a shelf rename is retried on Windows',
  { skip: process.platform !== 'win32' && 'retryBusy retries busy renames only on Windows' },
  () => {
    withHome((home, env) => {
      const root = mkProject();
      initOk(root, env);
      const maestro = path.join(root, '.maestro');
      const beforeTree = fileSnapshot(maestro, 'shelves');

      const { error, third } = moveOutWithThirdEntryBusy(root, true);

      assert.strictEqual(
        error,
        null,
        `F-009 retry: a transient EPERM on ${third} must be retried and succeed (error: ${error ? error.message : 'none'})`,
      );
      const mission = shelf.missionDir(root, 'A');
      assert.deepStrictEqual(
        fileSnapshot(mission),
        beforeTree,
        'F-009 retry: the whole mission moved into the shelf after the busy rename was retried',
      );
    });
  },
);

// --- F-017 -------------------------------------------------------------------

function containsLineNumber(value, lineNo) {
  if (value === lineNo || value === String(lineNo)) return true;
  if (typeof value === 'string') {
    return new RegExp(`(^|\\D)${lineNo}(\\D|$)`).test(value) && /line|notes/i.test(value);
  }
  if (Array.isArray(value)) return value.some((item) => containsLineNumber(item, lineNo));
  if (value && typeof value === 'object') {
    return Object.values(value).some((item) => containsLineNumber(item, lineNo));
  }
  return false;
}

// True when some object pairs the notes-file path with the skipped line number.
function hasNotesWarning(value, fileNeedle, lineNo) {
  if (Array.isArray(value)) return value.some((item) => hasNotesWarning(item, fileNeedle, lineNo));
  if (value && typeof value === 'object') {
    const vals = Object.values(value);
    const namesFile = vals.some((v) => typeof v === 'string' && v.includes(fileNeedle));
    const hasLine = vals.some((v) => containsLineNumber(v, lineNo));
    if (namesFile && hasLine) return true;
    return vals.some((v) => hasNotesWarning(v, fileNeedle, lineNo));
  }
  return false;
}

test('F-017: one invalid session-notes line is skipped with a warning naming the file and line, or archive fails naming them', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    const notesFile = path.join(root, '.maestro', 'session', 'default', 'notes.jsonl');
    put(
      notesFile,
      [
        JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', key: 'keep', value: 'keep-this-note' }),
        '{"ts":"2026-01-01T00:00:01.000Z","key":"torn","value":}',
        JSON.stringify({ ts: '2026-01-01T00:00:02.000Z', key: 'after', value: 'after-note' }),
        '',
      ].join('\n'),
    );

    const res = runCli(['archive', '--reason', 'compact'], { cwd: root, env });

    if (res.status === 0) {
      assert.strictEqual(
        res.status,
        0,
        `F-017: archive succeeded (stdout: ${res.stdout}, stderr: ${res.stderr})`,
      );
      const files = listFiles(path.join(root, '.maestro', 'archive', 'compact'), '.json');
      assert.strictEqual(files.length, 1, `F-017: expected one compact archive, found ${files.join(', ')}`);
      const archive = JSON.parse(fs.readFileSync(files[0], 'utf8'));
      assert.ok(
        hasNotesWarning(archive, 'notes.jsonl', 2),
        `F-017: the archive must record a warning naming notes.jsonl and line 2 (item 8: ${JSON.stringify(archive.items && archive.items['8'])})`,
      );
      assert.ok(
        JSON.stringify(archive.items && archive.items['8']).includes('keep-this-note'),
        `F-017 control: the valid notes lines are still archived (item 8: ${JSON.stringify(archive.items && archive.items['8'])})`,
      );
      return;
    }

    const message = `${res.stdout}\n${res.stderr}`;
    assert.ok(
      message.includes('notes.jsonl'),
      `F-017: a failed archive must name the notes file (exit ${res.status}: ${JSON.stringify(message.trim())})`,
    );
    assert.ok(
      new RegExp(`(^|\\D)2(\\D|$)`).test(message),
      `F-017: a failed archive must name the bad line number (exit ${res.status}: ${JSON.stringify(message.trim())})`,
    );
  });
});

// --- F-018 -------------------------------------------------------------------

test('F-018: task rework with a prototype-chain id exits 2 as a usage error and Object.prototype gains no property', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    for (const id of ['__proto__', 'constructor', 'prototype']) {
      const res = runCli(['task', 'rework', id, '--reason', 'x'], { cwd: root, env });
      assert.strictEqual(
        res.status,
        2,
        `F-018: maestro task rework ${id} must be a usage error with exit 2 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
      );
    }

    // In a child process, call the core function directly and check that
    // Object.prototype gained no property.
    const probe = [
      `const phases = require(${JSON.stringify(PHASES_MODULE)});`,
      'try { phases.reworkTask(process.argv[1], "__proto__", "x"); } catch (err) {}',
      'const keys = ["review", "rework_reason", "rework_evidence", "returned"];',
      'const polluted = keys.some((key) => Object.prototype.hasOwnProperty.call(Object.prototype, key));',
      'process.stdout.write(JSON.stringify({ polluted }));',
    ].join('\n');
    const child = spawnSync(process.execPath, ['-e', probe, root], { cwd: root, env, encoding: 'utf8' });
    assert.strictEqual(child.status, 0, `F-018 probe failed: ${child.stderr}`);
    const verdict = JSON.parse(child.stdout.trim());
    assert.deepStrictEqual(
      verdict,
      { polluted: false },
      `F-018: Object.prototype must gain no property during the test (got ${child.stdout.trim()})`,
    );
  });
});

test('F-018: phase start with a prototype-chain id exits 2 as a usage error', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    for (const id of ['constructor', '__proto__', 'prototype']) {
      const res = runCli(['phase', 'start', id], { cwd: root, env });
      assert.strictEqual(
        res.status,
        2,
        `F-018: maestro phase start ${id} must be a usage error with exit 2 (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
      );
    }
  });
});

test('F-018: memory set refuses __proto__, constructor and prototype; a valid key still round-trips', () => {
  withHome((home, env) => {
    const root = mkProject();
    initOk(root, env);
    const memFile = path.join(root, '.maestro', 'project', 'memory.json');
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const res = runCli(['memory', 'set', key, 'v', '--scope', 'project'], { cwd: root, env });
      assert.notStrictEqual(
        res.status,
        0,
        `F-018: memory set ${key} must be refused (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
      );
      if (fs.existsSync(memFile)) {
        const text = fs.readFileSync(memFile, 'utf8');
        assert.ok(
          !text.includes(`"${key}"`),
          `F-018: memory.json must not store ${key} (memory.json: ${text})`,
        );
      }
    }

    // Negative control: a valid key still round-trips.
    const set = runCli(['memory', 'set', 'theme', 'dark', '--scope', 'project'], { cwd: root, env });
    assert.strictEqual(set.status, 0, `F-018 control: memory set theme failed: ${set.stdout}${set.stderr}`);
    const get = runCli(['memory', 'get', 'theme', '--scope', 'project'], { cwd: root, env });
    assert.strictEqual(get.status, 0, `F-018 control: memory get theme failed: ${get.stdout}${get.stderr}`);
    assert.ok(get.stdout.includes('dark'), `F-018 control: stdout: ${get.stdout}`);
  });
});
