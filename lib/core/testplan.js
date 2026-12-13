'use strict';

// P10 — the TEST-PLAN.md validator behind `maestro testplan check <file>`
// (D-006). Stateless, like lib/core/findings.js: it reads the file only.
// A plan holds one `## S-NNN <title>` block per scenario, each carrying the
// nine SCENARIO.md fields as `**<Field>:**` lines (Steps as a numbered list
// under `**Steps:**`, the expected result labelled `Expected result` or
// `Expected result (exact)`). A field's value may continue on the following
// lines. A scenario is invalid when a field is missing, its category is not
// Automated/UI/Manual (case-insensitive), its ID differs from its heading, a
// heading repeats, or its expected result is empty or a vague value ("works",
// "ok", "passes", ...): the expected result must name the one observable
// outcome.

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

// One block per `## S-NNN <title>` heading: {id, title, fields, steps, line}.
// A field's value runs from its label line to the next `**Field:**` line, so a
// code block, JSON or bullet list on the following lines belongs to it.
function blocks(text) {
  const list = [];
  let current = null;
  text.split(/\r?\n/).forEach((line, index) => {
    const heading = /^##\s+(S-\d+)\b(.*)$/.exec(line);
    if (heading) {
      current = { id: heading[1], title: heading[2].trim(), body: [], line: index + 1 };
      list.push(current);
      return;
    }
    if (/^##\s/.test(line)) {
      current = null;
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

function parseBody(body) {
  const fields = {};
  let field = null;
  for (const line of body) {
    const match = /^\*\*(.+?):\*\*\s*(.*)$/.exec(line);
    if (match) {
      field = normalizeLabel(match[1]);
      fields[field] = match[2].trim();
    } else if (field) {
      fields[field] = fields[field] ? `${fields[field]}\n${line}` : line;
    }
  }
  for (const name of Object.keys(fields)) fields[name] = fields[name].trim();
  return { fields, steps: stepsOf(fields.Steps || '') };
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

const hasField = (block, name) =>
  name === 'Steps' ? block.steps.length > 0 : Boolean((block.fields[name] || '').trim());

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
    const id = (block.fields.ID || '').trim();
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
