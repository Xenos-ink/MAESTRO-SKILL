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
//
// Hardening (09-p9t2 M1, L1-L4): finding file names match case-insensitively
// but must be spelled F-NNN.md; only regular files are read (a symlink or a
// directory is refused); the first `# F-NNN` heading must name the file's id;
// duplicate INDEX rows are refused; the INDEX severity must agree with the
// file; a path:line is a colon followed by digits whose left side is not only
// digits (so `Makefile:12` is one and `12:30` is not); and no field body is
// echoed to stderr.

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
// Case-insensitive discovery, so `f-001.md` is checked instead of skipped;
// the canonical spelling is required below.
const FINDING_FILE = /^F-\d+\.md$/i;
const CANONICAL_FILE = /^F-\d+\.md$/;
const FINDING_ID = /^F-\d+$/;
// A `path:line` citation: any non-space token ending in a colon and digits, so
// a bare file name (`Makefile:12`, `Dockerfile:3`) counts; an all-digit left
// side is a clock time (`12:30`), not a file.
const FILE_LINE = /([^\s:]+):(\d+)/g;

function citesPathLine(text) {
  for (const match of text.matchAll(FILE_LINE)) {
    if (!/^\d+$/.test(match[1])) return true;
  }
  return false;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function headingOf(text, name) {
  const re = new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length).split(/\r?\n/);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

function titleOf(text) {
  const m = /^#\s+(.+?)\s*$/m.exec(text);
  return m ? m[1].trim() : null;
}

function findingFiles(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => FINDING_FILE.test(name))
    .sort()
    .map((name) => ({ id: name.slice(0, -3), name, file: path.join(dir, name) }));
}

// [{id, severity}] for the INDEX.md table's data rows. The header row (`id`),
// the separator row (`---`), a placeholder row (`F-NNN`) and the Coverage
// section are not rows.
function indexRows(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|');
    const id = (cells[0] || '').trim();
    if (FINDING_ID.test(id)) {
      rows.push({ id, severity: (cells[1] || '').replace(/[`*]/g, '').trim().toLowerCase() });
    }
  }
  return rows;
}

function indexIds(text) {
  return indexRows(text).map((row) => row.id);
}

function severityOf(text) {
  return (headingOf(text, 'Severity') || '').replace(/[`*]/g, '').trim().toLowerCase();
}

// FINDING_INVALID reasons for every finding file, [] when all are valid.
function findingProblems(dir) {
  const problems = [];
  for (const finding of findingFiles(dir)) {
    let stat;
    try {
      stat = fs.lstatSync(finding.file);
    } catch {
      problems.push(`${finding.name}: cannot be read`);
      continue;
    }
    if (!stat.isFile()) {
      problems.push(`${finding.name}: not a regular file`);
      continue;
    }
    if (!CANONICAL_FILE.test(finding.name)) {
      problems.push(`${finding.name}: must be named F-NNN.md`);
      continue;
    }
    const text = fs.readFileSync(finding.file, 'utf8');
    const title = titleOf(text);
    if (!title || !new RegExp(`^${finding.id}(\\s|$)`).test(title)) {
      problems.push(`${finding.name}: the first "# " heading must start with "${finding.id}"`);
    }
    const missing = SECTIONS.filter((name) => headingOf(text, name) === null);
    for (const name of missing) {
      problems.push(`${finding.name}: missing section "## ${name}"`);
    }
    if (missing.includes('Severity')) continue;
    const severity = severityOf(text);
    if (!SEVERITIES.includes(severity)) {
      problems.push(`${finding.name}: "## Severity" is not one of ${SEVERITIES.join(', ')}`);
    }
    if (missing.includes('Where (file:line)')) continue;
    if (!citesPathLine(headingOf(text, 'Where (file:line)') || '')) {
      problems.push(`${finding.name}: "## Where (file:line)" cites no path:line`);
    }
  }
  return problems;
}

// FINDINGS_INDEX_MISMATCH reasons for INDEX.md vs the F-files, [] when they agree.
function indexProblems(dir) {
  const indexFile = path.join(dir, 'INDEX.md');
  let stat;
  try {
    stat = fs.lstatSync(indexFile);
  } catch {
    return ['INDEX.md is missing'];
  }
  if (!stat.isFile()) return ['INDEX.md is not a regular file'];
  const rows = indexRows(fs.readFileSync(indexFile, 'utf8'));
  const files = findingFiles(dir)
    .filter((finding) => CANONICAL_FILE.test(finding.name))
    .map((finding) => finding.id);
  const problems = [];
  const seen = new Set();
  for (const { id } of rows) {
    if (seen.has(id)) problems.push(`${id} has more than one row in INDEX.md`);
    seen.add(id);
  }
  for (const id of seen) {
    if (!files.includes(id)) problems.push(`${id} has a row in INDEX.md but no ${id}.md`);
  }
  for (const id of files) {
    if (!seen.has(id)) problems.push(`${id}.md has no row in INDEX.md`);
  }
  for (const row of rows) {
    if (!row.severity || !files.includes(row.id)) continue;
    const text = fs.readFileSync(path.join(dir, `${row.id}.md`), 'utf8');
    const severity = severityOf(text);
    if (severity && severity !== row.severity) {
      problems.push(`${row.id}: INDEX.md severity does not match ${row.id}.md`);
    }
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

module.exports = { SECTIONS, SEVERITIES, headingOf, indexRows, indexIds, findingProblems, indexProblems, validate };
