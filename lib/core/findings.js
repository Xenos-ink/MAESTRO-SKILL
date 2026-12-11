'use strict';

// P09 — the review-folder validator behind `maestro findings check <dir>`
// (D-006). Stateless, like lib/core/contract.js: it reads the folder only.
// A folder holds INDEX.md, one F-NNN.md per finding and FIX-REQUEST.md.
// Each F-NNN.md carries the ten `## <section>` headings of
// skills/maestro-review/templates/FINDING.md; the severity is the body of
// `## Severity` (critical|high|medium|low) and the cited location is in the
// body of `## Where (file:line)`. INDEX.md is a markdown table whose data rows
// are the only thing parsed (the `## Coverage` prose after it is ignored, and
// an empty table with no F-files is a valid zero-findings review).

const fs = require('node:fs');
const path = require('node:path');

const { gateError } = require('./history.js');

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
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const FINDING_FILE = /^F-\d+\.md$/;
const FINDING_ID = /^F-\d+$/;
// A `path:line` citation: a non-space run ending in a colon and digits, which
// also matches a backticked `src/db.js:42`.
const FILE_LINE = /[^\s:]+:\d+/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function headingOf(text, name) {
  const re = new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length).split(/\r?\n/);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

function findingFiles(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => FINDING_FILE.test(name))
    .sort()
    .map((name) => ({ id: name.slice(0, -3), name, file: path.join(dir, name) }));
}

// The `F-NNN` ids of the INDEX.md table's data rows. The header row (`id`),
// the separator row (`---`), a placeholder row (`F-NNN`) and the Coverage
// section are not rows.
function indexIds(text) {
  const ids = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|');
    const id = (cells[0] || '').trim();
    if (FINDING_ID.test(id)) ids.push(id);
  }
  return ids;
}

// FINDING_INVALID reasons for every finding file, [] when all are valid.
function findingProblems(dir) {
  const problems = [];
  for (const finding of findingFiles(dir)) {
    const text = fs.readFileSync(finding.file, 'utf8');
    const missing = SECTIONS.filter((name) => headingOf(text, name) === null);
    for (const name of missing) {
      problems.push(`${finding.name}: missing section "## ${name}"`);
    }
    if (missing.includes('Severity')) continue;
    const severity = headingOf(text, 'Severity').replace(/[`*]/g, '').trim().toLowerCase();
    if (!SEVERITIES.includes(severity)) {
      problems.push(
        `${finding.name}: severity "${severity}" is not one of ${SEVERITIES.join(', ')}`,
      );
    }
    if (missing.includes('Where (file:line)')) continue;
    if (!FILE_LINE.test(headingOf(text, 'Where (file:line)') || '')) {
      problems.push(`${finding.name}: "## Where (file:line)" cites no path:line`);
    }
  }
  return problems;
}

// FINDINGS_INDEX_MISMATCH reasons for INDEX.md vs the F-files, [] when they agree.
function indexProblems(dir) {
  const indexFile = path.join(dir, 'INDEX.md');
  if (!fs.existsSync(indexFile)) return ['INDEX.md is missing'];
  const rows = indexIds(fs.readFileSync(indexFile, 'utf8'));
  const files = findingFiles(dir).map((f) => f.id);
  const problems = [];
  for (const id of rows) {
    if (!files.includes(id)) problems.push(`${id} has a row in INDEX.md but no ${id}.md`);
  }
  for (const id of files) {
    if (!rows.includes(id)) problems.push(`${id}.md has no row in INDEX.md`);
  }
  return problems;
}

function validate(dir) {
  const invalid = findingProblems(dir);
  if (invalid.length) throw gateError('FINDING_INVALID', invalid.join('; '));
  const mismatch = indexProblems(dir);
  if (mismatch.length) throw gateError('FINDINGS_INDEX_MISMATCH', mismatch.join('; '));
  return dir;
}

module.exports = { SECTIONS, SEVERITIES, headingOf, indexIds, findingProblems, indexProblems, validate };
