'use strict';

// P09 — `maestro findings check <dir>` parses only the INDEX.md table rows
// (N4 of the 09-p9t1 review): a `## Coverage` bullet that mentions `F-NNN` is
// not a row, and a review folder with zero findings (empty table, no F-files)
// is valid.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const SECTIONS = [
  'Summary',
  'Category',
  'Severity',
  'Where (file:line)',
  'How it happens',
  'Trigger scenario',
  'Impact',
  'Evidence/proof',
  'Fix direction',
  'Verification for the fix',
];

function reviewFolder(files) {
  const cwd = mkProject();
  const dir = path.join(cwd, '.maestro', 'review', '20261129-1200');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return { cwd, dir };
}

function check({ cwd, dir }) {
  return withHome((home, env) => runCli(['findings', 'check', dir], { cwd, env }));
}

function finding(id, title) {
  const body = {
    Summary: `${title}.`,
    Category: 'silent error',
    Severity: 'medium',
    'Where (file:line)': 'src/api.js:17',
    'How it happens': 'The failure is swallowed.',
    'Trigger scenario': 'A write fails; the caller is told it succeeded.',
    Impact: 'The write is lost.',
    'Evidence/proof': 'Line src/api.js:17 ignores the result.',
    'Fix direction': 'Check the result and surface the failure.',
    'Verification for the fix': 'A test makes the write fail and expects an error.',
  };
  return [`# ${id} ${title}`, '', ...SECTIONS.flatMap((name) => [`## ${name}`, '', body[name], ''])].join('\n');
}

const INDEX_HEAD = '# Review findings\n\n| id | severity | category | file:line | title |\n|---|---|---|---|---|\n';

test('findings check accepts a zero-findings review folder (empty table, Coverage mentioning an id)', () => {
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}\n## Coverage\n\n- Everything read; no finding. Candidate F-001 was dropped as unproven.\n`,
    'FIX-REQUEST.md': '# Fix request\n\nNothing to fix.\n',
  });
  const res = check(folder);
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

test('findings check ignores F-NNN mentions in Coverage: only the table rows count', () => {
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n\n## Coverage\n\n- Candidates F-002 and F-003 were dropped as unproven, so they are not rows.\n`,
    'F-001.md': finding('F-001', 'Write failure swallowed'),
    'FIX-REQUEST.md': '# Fix request\n\nFix F-001.\n',
  });
  const res = check(folder);
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

// ---------------------------------------------------------------------------
// 09-p9t2 regressions: M1, L1-L4
// ---------------------------------------------------------------------------

function assertInvalid(res, code, extra) {
  assert.strictEqual(res.status, 3, `exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr must carry ${code}: ${res.stderr}`);
  if (extra) assert.ok(res.stderr.includes(extra), `stderr must name "${extra}": ${res.stderr}`);
}

test('findings check checks a lower-case f-001.md instead of skipping it (M1)', () => {
  const folder = reviewFolder({
    'INDEX.md': INDEX_HEAD,
    'f-001.md': finding('F-001', 'Write failure swallowed'),
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const res = check(folder);
  assertInvalid(res, 'FINDING_INVALID', 'F-NNN.md');
  assert.ok(res.stderr.includes('f-001.md'), `stderr must name f-001.md: ${res.stderr}`);
});

test('findings check refuses a symlinked F-file instead of following it (L1)', (t) => {
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n`,
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const outside = path.join(folder.cwd, 'outside-finding.md');
  fs.writeFileSync(outside, finding('F-001', 'Write failure swallowed'));
  try {
    fs.symlinkSync(outside, path.join(folder.dir, 'F-001.md'), 'file');
  } catch (err) {
    t.skip(`cannot create a file symlink here: ${err.code || err.message}`);
    return;
  }
  const res = check(folder);
  assertInvalid(res, 'FINDING_INVALID', 'not a regular file');
});

test('findings check does not echo the offending severity text in its error (L1)', () => {
  const text = finding('F-001', 'Write failure swallowed').replace(
    '## Severity\n\nmedium',
    '## Severity\n\nsup3r-s3cret-value',
  );
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n`,
    'F-001.md': text,
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const res = check(folder);
  assertInvalid(res, 'FINDING_INVALID');
  assert.ok(!res.stderr.includes('sup3r-s3cret-value'), `stderr must not echo the field body: ${res.stderr}`);
});

test('findings check requires the first # heading to name the file id (L2)', () => {
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n`,
    'F-001.md': finding('F-007', 'Write failure swallowed'),
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const res = check(folder);
  assertInvalid(res, 'FINDING_INVALID', 'F-001');
});

test('findings check refuses a duplicate INDEX row (L2)', () => {
  const row = '| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n';
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}${row}${row}`,
    'F-001.md': finding('F-001', 'Write failure swallowed'),
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const res = check(folder);
  assertInvalid(res, 'FINDINGS_INDEX_MISMATCH', 'more than one row');
});

test('findings check refuses an INDEX severity that differs from the file (L2)', () => {
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | high | silent error | src/api.js:17 | Write failure swallowed |\n`,
    'F-001.md': finding('F-001', 'Write failure swallowed'),
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const res = check(folder);
  assertInvalid(res, 'FINDINGS_INDEX_MISMATCH', 'severity does not match');
});

test('findings check does not accept a clock time as a file:line (L3)', () => {
  const text = finding('F-001', 'Write failure swallowed').replace(
    '## Where (file:line)\n\nsrc/api.js:17',
    '## Where (file:line)\n\nseen at 12:30',
  );
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n`,
    'F-001.md': text,
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  const res = check(folder);
  assertInvalid(res, 'FINDING_INVALID', 'path:line');
});

for (const where of ['Makefile:12', '`Dockerfile:3`', 'Jenkinsfile:40', 'Procfile:1']) {
  test(`findings check accepts a bare file name with a line number: ${where} (P3)`, () => {
    const text = finding('F-001', 'Write failure swallowed').replace(
      '## Where (file:line)\n\nsrc/api.js:17',
      `## Where (file:line)\n\n${where}`,
    );
    const folder = reviewFolder({
      'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n`,
      'F-001.md': text,
      'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
    });
    const res = check(folder);
    assert.strictEqual(res.status, 0, `exit 0 expected for ${where} (stdout: ${res.stdout} stderr: ${res.stderr})`);
  });
}

test('findings check refuses a directory named like a finding cleanly (L4)', () => {
  const folder = reviewFolder({
    'INDEX.md': `${INDEX_HEAD}| F-001 | medium | silent error | src/api.js:17 | Write failure swallowed |\n`,
    'FIX-REQUEST.md': '# Fix request\n\nNothing.\n',
  });
  fs.mkdirSync(path.join(folder.dir, 'F-001.md'));
  const res = check(folder);
  assertInvalid(res, 'FINDING_INVALID', 'not a regular file');
  assert.ok(!/EISDIR/.test(res.stderr), `stderr must not carry a raw EISDIR: ${res.stderr}`);
});
