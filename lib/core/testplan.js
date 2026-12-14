'use strict';

// P10 — the TEST-PLAN.md validator behind `maestro testplan check <file>`
// (D-006). Stateless, like lib/core/findings.js: it reads the file only.
// A plan holds one `## S-NNN <title>` block per scenario, each carrying the
// nine SCENARIO.md fields as `**<Field>:**` lines (Steps as a numbered list
// under `**Steps:**`, the expected result labelled `Expected result` or
// `Expected result (exact)`). A field's value may continue on the following
// lines (a code block, JSON or bullet list) and may be written as a
// paragraph after a blank line, but never past a `---` or a heading: a
// trailing `---` or heading is not a value. A value of nothing but fence
// markers is empty. Inside a fenced code block every
// line belongs to the value, a `#` comment and a `---` line included. The file
// is split at the scenario headings before the fences are read, so a fence
// never crosses a scenario heading and a stray fence cannot hide the next
// scenario from the validation. A scenario is invalid when a field is missing,
// its category is not Automated/UI/Manual (case-insensitive), its ID differs
// from its heading, a heading repeats, or its expected result is empty or a
// vague value ("works", "ok", "passes", ...): the expected result must name
// the one observable outcome.

const fs = require('node:fs');

const { gateError } = require('./history.js');

const FIELDS = [
  'ID',
  'Category',
  'Path / entry point',
  'Preconditions',
  'Test data',
  'Steps',
  'Expected result',
  'Evidence',
  'Status',
];
const CATEGORIES = ['Automated', 'UI', 'Manual'];
// Values that state no observable outcome. Compared after normalizing case,
// surrounding quotes, inner whitespace and trailing punctuation; a backticked
// literal (`true`, `none`) is exact and is not looked up.
const VAGUE = new Set([
  '',
  'works',
  'work',
  'it works',
  'works fine',
  'works as expected',
  'should work',
  'ok',
  'okay',
  'pass',
  'passes',
  'passed',
  'success',
  'succeeds',
  'successful',
  'as expected',
  'expected',
  'n/a',
  'na',
  'none',
  'nothing',
  'no errors',
  'good',
  'fine',
  'correct',
  'true',
  'yes',
  'all good',
]);

function normalizeLabel(label) {
  const text = label.trim();
  return text === 'Expected result (exact)' ? 'Expected result' : text;
}

function normalizeValue(value) {
  return value
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!;,]+$/, '')
    .toLowerCase();
}

// The lines that belong to a fenced code block, from its opening fence to its
// closing fence. Only a bare fence closes a block (CommonMark): an opener
// with an info string (` ```bash `) never closes another block. An unclosed
// fence is not a fence: its lines are read as ordinary text.
function fenceMask(lines) {
  const inside = new Array(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})/.exec(lines[i]);
    if (!open) continue;
    const close = new RegExp(`^\\s*${open[1][0]}{${open[1].length},}\\s*$`);
    for (let j = i + 1; j < lines.length; j++) {
      if (!close.test(lines[j])) continue;
      for (let k = i; k <= j; k++) inside[k] = true;
      i = j;
      break;
    }
  }
  return inside;
}

// One block per `## S-NNN <title>` heading: {id, title, fields, steps, line}.
// The file is split at the scenario headings first and the fences are masked
// inside each body, so a fence never crosses a scenario heading: a stray
// fence cannot swallow the next scenario. A field's value runs from its label
// line to the next `**Field:**` line, so a code block, JSON or bullet list on
// the following lines belongs to it.
function blocks(text) {
  const list = [];
  let current = null;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const heading = /^##\s+(S-\d+)\b(.*)$/.exec(line);
    if (heading) {
      current = { id: heading[1], title: heading[2].trim(), body: [], line: index + 1 };
      list.push(current);
      return;
    }
    if (current) current.body.push(line);
  });
  for (const block of list) {
    Object.assign(block, parseBody(block.body));
    delete block.body;
  }
  return list;
}

// A value grows with the lines that follow it: the first line of the value,
// then every further line under it.
function appendValue(value, line) {
  return value ? `${value}\n${line}` : line;
}

function parseBody(body) {
  const fields = {};
  let field = null;
  const fenced = fenceMask(body);
  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    if (fenced[i]) {
      // A fenced code block belongs to the value of the field above it; the
      // `#` comment and the `---` line inside it are part of it.
      if (field) fields[field] = appendValue(fields[field], line);
      continue;
    }
    // A second-level heading ends the scenario: the lines after it belong to
    // no scenario.
    if (/^##\s/.test(line)) break;
    const match = /^\*\*(.+?):\*\*\s*(.*)$/.exec(line);
    if (match) {
      field = normalizeLabel(match[1]);
      fields[field] = match[2].trim();
    } else if (field) {
      // A field's value ends at a horizontal rule and at a heading; a
      // paragraph after a blank line is part of the value.
      if (continuationEnds(line)) {
        field = null;
        continue;
      }
      fields[field] = appendValue(fields[field], line);
    }
  }
  for (const name of Object.keys(fields)) fields[name] = fields[name].trim();
  return { fields, steps: stepsOf(fields.Steps || '') };
}

// True when the continuation of a field ends at this line: a horizontal rule
// or a heading. A paragraph after a blank line continues the value.
function continuationEnds(line) {
  if (/^\s*---+\s*$/.test(line)) return true;
  if (/^\s*#{1,6}\s/.test(line)) return true;
  return false;
}

// Steps as a numbered list: `1. ` or `1) `, one per line or inline after the
// label.
function stepsOf(text) {
  return text
    .split(/\r?\n/)
    .map((line) => /^\s*\d+[.)]\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => match[1].trim());
}

// A value made only of fence markers (a lone ``` or an empty fenced block) is
// empty: a fence is not a value.
function withoutFences(value) {
  return value.replace(/^\s*(`{3,}|~{3,}).*$/gm, '').trim();
}

const hasField = (block, name) =>
  name === 'Steps' ? block.steps.length > 0 : Boolean(withoutFences(block.fields[name] || ''));

// TESTPLAN_INVALID reasons for the file text, [] when it is valid.
function problems(text) {
  const found = blocks(text);
  if (found.length === 0) return ['no scenario blocks headed "## S-NNN <title>"'];
  const out = [];
  const seen = new Set();
  for (const block of found) {
    if (seen.has(block.id)) out.push(`${block.id}: duplicate scenario heading`);
    seen.add(block.id);
    for (const name of FIELDS) {
      if (!hasField(block, name)) out.push(`${block.id}: missing field "${name}"`);
    }
    const id = withoutFences(block.fields.ID || '');
    if (id && id !== block.id) out.push(`${block.id}: "ID" must match the heading id`);
    const category = block.fields.Category;
    if (category && !CATEGORIES.some((name) => name.toLowerCase() === category.trim().toLowerCase())) {
      out.push(`${block.id}: "Category" must be Automated, UI or Manual`);
    }
    if (hasField(block, 'Expected result') && VAGUE.has(normalizeValue(block.fields['Expected result']))) {
      out.push(`${block.id}: "Expected result" is not specific; state the one observable outcome`);
    }
  }
  return out;
}

// Throws TESTPLAN_INVALID for a plan file that is not valid; returns the path.
function validate(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    throw gateError('TESTPLAN_INVALID', `${file}: no such file`);
  }
  if (!stat.isFile()) throw gateError('TESTPLAN_INVALID', `${file}: not a regular file`);
  const invalid = problems(fs.readFileSync(file, 'utf8'));
  if (invalid.length) throw gateError('TESTPLAN_INVALID', invalid.join('; '));
  return file;
}

module.exports = { FIELDS, CATEGORIES, VAGUE, blocks, problems, validate };
