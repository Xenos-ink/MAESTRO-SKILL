'use strict';

// P3/P4 — GOAL.md validator and trace check (D-001). A goal is valid when it
// has the eight sections below and a `## Success criteria` list of
// `- SC-NN: <text>` items with at least one runnable command. A criterion or
// a section body that still carries one of the template placeholders
// ("<runnable command>") is refused. A valid goal is traced when every
// criterion is cited by the `## Goal criteria` section of a registered phase.
// An accepted phase still counts the criteria it served when its file and
// section exist, but is never refused for a missing file or section, so a
// mission whose early phases closed before the section existed still passes.

const fs = require('node:fs');
const path = require('node:path');

const { isRunnable, templatePlaceholders } = require('./contract.js');
const { gateError } = require('./history.js');
const paths = require('./paths.js');

const SECTIONS = [
  'Request',
  'Intent',
  'End result',
  'Problem',
  'What exists now',
  'Constraints',
  'Must not be touched',
  'Success criteria',
];

const SC_ITEM = /^(SC-\d+)\s*:\s*(.+)$/;

// Body lines of the first `## <name>` section (case-insensitive prefix), or
// null. The section ends at the next `#`/`##` heading, as in the templates.
function section(lines, name) {
  const at = lines.findIndex((line) => {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    return m && m[1].toLowerCase().startsWith(name.toLowerCase());
  });
  if (at === -1) return null;
  const body = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body;
}

function items(lines, name) {
  return (section(lines, name) || [])
    .map((line) => /^[-*]\s+(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map((m) => m[1]);
}

// Criteria of a GOAL.md: [{id, text}] and the list items that are not shaped
// `- SC-NN: <text>`. Only items at column 0 are criteria; an indented
// sub-bullet belongs to the item above it.
function parse(text) {
  const lines = text.split(/\r?\n/);
  const criteria = [];
  const malformed = [];
  for (const item of items(lines, 'Success criteria')) {
    const m = SC_ITEM.exec(item);
    if (m) criteria.push({ id: m[1], text: m[2] });
    else malformed.push(item);
  }
  return { lines, criteria, malformed };
}

// Throws GOAL_INVALID naming every problem; returns the parse.
function validate(text, label) {
  const parsed = parse(text);
  const errors = [];
  for (const name of SECTIONS) {
    const body = section(parsed.lines, name);
    if (body === null) {
      errors.push(`## ${name} is missing`);
      continue;
    }
    if (name === 'Success criteria') continue; // its criteria are checked below
    for (const placeholder of templatePlaceholders(body.join('\n'))) {
      errors.push(`## ${name} still contains the template placeholder ${placeholder}`);
    }
  }
  if (parsed.criteria.length === 0 && parsed.malformed.length === 0) {
    errors.push('## Success criteria lists no "- SC-NN: ..." criterion');
  }
  for (const item of parsed.malformed) {
    errors.push(`"${item}" is not shaped "- SC-NN: <criterion>"`);
  }
  for (const { id, text } of parsed.criteria) {
    for (const placeholder of templatePlaceholders(text)) {
      errors.push(`${id} still contains the template placeholder ${placeholder}`);
    }
  }
  const seen = new Set();
  for (const { id } of parsed.criteria) {
    if (seen.has(id)) errors.push(`${id} is duplicated in ## Success criteria`);
    seen.add(id);
  }
  const runnable = parsed.criteria.some((c) => !/^\(manual\)/i.test(c.text) && isRunnable(c.text));
  if (parsed.criteria.length && !runnable) {
    errors.push('no success criterion is runnable (a backticked command or a known runner); "(manual)" never counts as runnable');
  }
  if (errors.length) throw gateError('GOAL_INVALID', `${label}: ${errors.join('; ')}`);
  return parsed;
}

// SC ids cited by a phase file's `## Goal criteria` section, or null when it
// has none.
function phaseCitations(text) {
  const lines = text.split(/\r?\n/);
  if (section(lines, 'Goal criteria') === null) return null;
  const refs = [];
  for (const item of items(lines, 'Goal criteria')) {
    for (const m of item.matchAll(/SC-\d+/g)) refs.push(m[0]);
  }
  return refs;
}

// Throws GOAL_UNTRACED unless every criterion is cited by some registered
// phase (and every non-accepted phase cites only known criteria). An accepted
// phase adds the citations it carries but is never refused for a missing file
// or section. With no phases registered only the goal itself is checked.
function trace(root, criteria) {
  const phases = require('./phases.js');
  const store = phases.load(root);
  const registered = Object.entries(store.phases || {});
  if (registered.length === 0) return;

  const ids = criteria.map((c) => c.id);
  const cited = new Set();
  const errors = [];
  for (const [id, phase] of registered) {
    const accepted = phase.status === 'accepted';
    const file = path.join(paths.projectDir(root), 'phases', `PHASE-${id}.md`);
    if (!fs.existsSync(file)) {
      if (!accepted) errors.push(`PHASE-${id} has no phase file to trace to GOAL.md`);
      continue;
    }
    const refs = phaseCitations(fs.readFileSync(file, 'utf8'));
    if (refs === null || refs.length === 0) {
      if (!accepted) errors.push(`PHASE-${id} has no "## Goal criteria" section citing a SC-NN`);
      continue;
    }
    for (const ref of refs) {
      if (ids.includes(ref)) cited.add(ref);
      else if (!accepted) errors.push(`PHASE-${id} cites ${ref}, which is not a criterion in GOAL.md`);
    }
  }
  for (const id of ids) {
    if (!cited.has(id)) errors.push(`${id} is cited by no registered phase`);
  }
  if (errors.length) throw gateError('GOAL_UNTRACED', errors.join('; '));
}

// Validates the goal file and traces its criteria to the registered phases;
// throws GOAL_INVALID or GOAL_UNTRACED. Returns the parse.
function check(root, file) {
  const parsed = validate(fs.readFileSync(file, 'utf8'), file);
  trace(root, parsed.criteria);
  return parsed;
}

module.exports = { SECTIONS, parse, validate, phaseCitations, trace, check };
