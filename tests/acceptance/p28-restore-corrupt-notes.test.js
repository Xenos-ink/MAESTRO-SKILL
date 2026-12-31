'use strict';

// Acceptance tests for PHASE-02 — tolerant restore and session memory with
// corrupt .maestro/session/default/notes.jsonl (SC-01).
// Written test-first in PHASE-01: expected to fail against pre-PHASE-02 code
// where restoreSessionNotes and session memory reads use strict readJsonl and
// restore text mode omits items['8'].warnings.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const VALID_AND_TORN_NOTES = [
  JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', key: 'a', value: '1' }),
  '{bad json',
  JSON.stringify({ ts: '2026-01-01T00:00:02.000Z', key: 'b', value: '2' }),
  '',
].join('\n');

const notesPath = (root) => path.join(root, '.maestro', 'session', 'default', 'notes.jsonl');

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(
    res.status,
    0,
    `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stdout: ${res.stdout}; stderr: ${res.stderr}`,
  );
  return res;
}

function inProjectWithCompactArchive(notesContent, fn) {
  const root = mkProject();
  return withHome((_home, env) => {
    runOk(root, env, ['init']);
    const file = notesPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, notesContent, 'utf8');
    runOk(root, env, ['archive', '--reason', 'compact']);
    return fn(root, env, file);
  });
}

function warningLines(stderr) {
  return String(stderr || '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('maestro: warning:'));
}

test('1: maestro restore with valid+torn notes.jsonl exits 0, keeps file byte-identical, and warns on stderr naming the torn line', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env, file) => {
    const before = fs.readFileSync(file);
    const res = runOk(root, env, ['restore']);

    assert.strictEqual(
      Buffer.compare(fs.readFileSync(file), before),
      0,
      'notes.jsonl must remain byte-identical (newer notes not overwritten, torn line not removed)',
    );
    const warnings = warningLines(res.stderr);
    assert.ok(
      warnings.some((line) => line.includes('notes.jsonl') && /line 2\b/.test(line)),
      `stderr must include a maestro: warning: line naming notes.jsonl and line 2; stderr: ${JSON.stringify(res.stderr)}`,
    );
  });
});

test('2: maestro restore after deleting notes.jsonl exits 0, rewrites the 2 archived notes, and prints item 8 warning on stderr', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env, file) => {
    fs.rmSync(file);
    assert.strictEqual(fs.existsSync(file), false);

    const res = runOk(root, env, ['restore']);

    assert.strictEqual(fs.existsSync(file), true, 'deleted notes.jsonl must be rewritten from archive item 8');
    const lines = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    assert.deepStrictEqual(
      lines.map((entry) => ({ key: entry.key, value: entry.value })),
      [
        { key: 'a', value: '1' },
        { key: 'b', value: '2' },
      ],
      'rewritten notes.jsonl must hold the 2 archived notes',
    );

    const warnings = warningLines(res.stderr);
    assert.ok(
      warnings.some((line) => line.includes('skipped invalid JSON in line 2') && line.includes('notes.jsonl')),
      `stderr must print item 8 warning as maestro: warning:; stderr: ${JSON.stringify(res.stderr)}`,
    );
  });
});

test('3: maestro restore with torn-only notes.jsonl keeps original bytes in notes.jsonl.corrupt-*, writes archived notes, and warns naming kept file', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env, file) => {
    const tornOnly = '{only bad json\nnot-json-either\n';
    const tornBytes = Buffer.from(tornOnly, 'utf8');
    fs.writeFileSync(file, tornBytes);

    const res = runOk(root, env, ['restore']);

    const dir = path.dirname(file);
    const corruptCopies = fs.readdirSync(dir).filter((name) => /^notes\.jsonl\.corrupt-/.test(name));
    assert.strictEqual(
      corruptCopies.length,
      1,
      `expected one notes.jsonl.corrupt-* file in ${dir}, found: ${corruptCopies.join(', ')}`,
    );
    assert.strictEqual(
      Buffer.compare(fs.readFileSync(path.join(dir, corruptCopies[0])), tornBytes),
      0,
      'kept notes.jsonl.corrupt-* file must preserve original torn bytes verbatim',
    );

    const restoredNotes = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    assert.deepStrictEqual(
      restoredNotes.map((entry) => ({ key: entry.key, value: entry.value })),
      [
        { key: 'a', value: '1' },
        { key: 'b', value: '2' },
      ],
      'notes.jsonl must hold the 2 archived notes after moving torn-only file aside',
    );

    const warnings = warningLines(res.stderr);
    assert.ok(
      warnings.some((line) => line.includes(corruptCopies[0])),
      `stderr must emit a maestro: warning: naming ${corruptCopies[0]}; stderr: ${JSON.stringify(res.stderr)}`,
    );
  });
});

test('4: maestro restore --json populates top-level warnings with restore-time notes warning and keeps items["8"].warnings shape', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env) => {
    const res = runOk(root, env, ['restore', '--json']);
    const doc = JSON.parse(res.stdout);

    assert.strictEqual(doc.ok, true);
    assert.strictEqual(typeof doc.restored_from, 'string');
    assert.strictEqual(typeof doc.sha256, 'string');
    assert.ok(Array.isArray(doc.skipped));
    assert.ok(Array.isArray(doc.warnings), 'top-level warnings must be an array');
    assert.ok(
      doc.warnings.some((w) => typeof w === 'string' && w.includes('notes.jsonl') && /line 2\b/.test(w)),
      `top-level warnings must include restore-time notes warning; got: ${JSON.stringify(doc.warnings)}`,
    );

    assert.ok(doc.items && doc.items['8'], 'items["8"] must exist');
    assert.ok(Array.isArray(doc.items['8'].warnings), 'items["8"].warnings must remain an array');
    assert.ok(
      doc.items['8'].warnings.some((w) => typeof w === 'string' && w.includes('skipped invalid JSON in line 2')),
      `items["8"].warnings must retain archive-time warning; got: ${JSON.stringify(doc.items['8'].warnings)}`,
    );
  });
});

test('5: after restore with valid+torn file, maestro memory get a and b --scope session exit 0 printing 1 and 2 with stderr warning', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env) => {
    runOk(root, env, ['restore']);

    const getA = runOk(root, env, ['memory', 'get', 'a', '--scope', 'session']);
    assert.strictEqual(getA.stdout.trim(), '1');
    assert.ok(
      /warning/i.test(getA.stderr) && getA.stderr.includes('notes.jsonl') && /line 2\b/.test(getA.stderr),
      `memory get a stderr must warn about the torn line; stderr: ${JSON.stringify(getA.stderr)}`,
    );

    const getB = runOk(root, env, ['memory', 'get', 'b', '--scope', 'session']);
    assert.strictEqual(getB.stdout.trim(), '2');
    assert.ok(
      /warning/i.test(getB.stderr) && getB.stderr.includes('notes.jsonl') && /line 2\b/.test(getB.stderr),
      `memory get b stderr must warn about the torn line; stderr: ${JSON.stringify(getB.stderr)}`,
    );
  });
});

test('6: maestro memory promote a --from session --to project exits 0 and preserves torn line verbatim in original relative position', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env, file) => {
    runOk(root, env, ['restore']);

    runOk(root, env, ['memory', 'promote', 'a', '--from', 'session', '--to', 'project']);

    const remainingLines = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line !== '');
    assert.strictEqual(
      remainingLines.length,
      2,
      `expected torn line and key b line remaining, got: ${JSON.stringify(remainingLines)}`,
    );
    assert.strictEqual(
      remainingLines[0],
      '{bad json',
      'torn line must remain verbatim in its original position before key b',
    );
    const parsedB = JSON.parse(remainingLines[1]);
    assert.strictEqual(parsedB.key, 'b');
    assert.strictEqual(parsedB.value, '2');

    const getProjectA = runOk(root, env, ['memory', 'get', 'a', '--scope', 'project']);
    assert.strictEqual(getProjectA.stdout.trim(), '1');

    const getSessionA = runCli(['memory', 'get', 'a', '--scope', 'session'], { cwd: root, env });
    assert.notStrictEqual(getSessionA.status, 0, 'key a must be removed from session scope after promote');
  });
});

test('7: maestro memory set c 3 --scope session then memory get c --scope session works with torn line present', () => {
  inProjectWithCompactArchive(VALID_AND_TORN_NOTES, (root, env, file) => {
    runOk(root, env, ['restore']);

    runOk(root, env, ['memory', 'set', 'c', '3', '--scope', 'session']);
    const getC = runOk(root, env, ['memory', 'get', 'c', '--scope', 'session']);
    assert.strictEqual(getC.stdout.trim(), '3');
    assert.ok(
      /warning/i.test(getC.stderr) && getC.stderr.includes('notes.jsonl') && /line 2\b/.test(getC.stderr),
      `memory get c stderr must warn about the torn line; stderr: ${JSON.stringify(getC.stderr)}`,
    );
    assert.ok(
      fs.readFileSync(file, 'utf8').split(/\r?\n/).includes('{bad json'),
      'torn line must still be present in notes.jsonl after set/get',
    );
  });
});
