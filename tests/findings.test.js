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
