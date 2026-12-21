'use strict';

// P3 — QUESTIONS.md parser, validator and answer flow (master mission §6.5).
// One block per question, starting at its "## Q-NN <title>" heading and
// running to the next such heading; text before the first block is ignored,
// so a file with zero blocks is a valid QUESTIONS.md. A leading UTF-8 BOM is
// ignored. A line that looks like a question heading but is not the exact
// "## Q-NN <title>" form is refused on every path that reads the file, so no
// gate can pass a malformed open question. A block needs:
//   **Why:** <reason>
//   ### A / ### B / ### C, each with a "Pros:" and a "Cons:" line
//   **Custom:** <free-text slot, may be empty>
//   **Status:** open|resolved
//   **Answer:** <empty until answered>

const fs = require('node:fs');
const path = require('node:path');

const { sha256, writeAtomic } = require('./fsx.js');
const { gateError } = require('./history.js');
const memory = require('./memory.js');
const paths = require('./paths.js');

const OPTIONS = ['A', 'B', 'C'];
const HEADING = /^## (Q-\d+)\s+(.*)$/;
// A line that looks like a question heading but is not the accepted form
// ("## Q-01: title", "### Q-01 title", "## q-01 title", "  ## Q-01 title",
// "## Q01 title"): it is refused, never skipped, so a malformed block cannot
// hide an open question.
const NEAR_MISS = /^ {0,3}#{1,6}\s*Q-?\d+/i;
const STATUS = /^\*\*Status:\*\*\s*(.*)$/;
const ANSWER = /^\*\*Answer:\*\*/;

const questionsPath = (root) => path.join(paths.projectDir(root), 'QUESTIONS.md');

// {lines, blocks:[{id, title, start, end, status}], malformed:[{line, text}]};
// end is exclusive. A leading UTF-8 BOM is stripped, so a BOM-prefixed file
// parses like the same file without it.
function parse(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const blocks = [];
  const malformed = [];
  lines.forEach((line, i) => {
    const m = HEADING.exec(line);
    if (!m) {
      if (NEAR_MISS.test(line)) malformed.push({ line: i + 1, text: line.trim() });
      return;
    }
    if (blocks.length) blocks[blocks.length - 1].end = i;
    blocks.push({ id: m[1], title: m[2].trim(), start: i, end: lines.length });
  });
  for (const block of blocks) {
    const statusLine = blockLines(lines, block).find((line) => STATUS.test(line));
    block.status = statusLine ? STATUS.exec(statusLine)[1].trim().toLowerCase() : null;
  }
  return { lines, blocks, malformed };
}

function blockLines(lines, block) {
  return lines.slice(block.start + 1, block.end);
}

// Problems of one block, each naming the missing part; [] when well-formed.
function validateBlock(lines, block) {
  const body = blockLines(lines, block);
  const where = `${block.id} "${block.title}"`;
  const errors = [];
  if (!block.title) errors.push(`${where}: missing title after the heading`);
  if (!body.some((line) => /^\*\*Why:\*\*\s*\S/.test(line))) errors.push(`${where}: missing **Why:** line`);
  for (const option of OPTIONS) {
    const at = body.findIndex((line) => line.trim() === `### ${option}`);
    if (at === -1) {
      errors.push(`${where}: missing option ${option} (### ${option})`);
      continue;
    }
    let end = at + 1;
    while (end < body.length && !/^(###? |\*\*)/.test(body[end])) end++;
    const section = body.slice(at + 1, end);
    for (const part of ['Pros', 'Cons']) {
      if (!section.some((line) => new RegExp(`^${part}:\\s*\\S`).test(line))) {
        errors.push(`${where}: option ${option} is missing its ${part}: line`);
      }
    }
  }
  if (!body.some((line) => /^\*\*Custom:\*\*/.test(line))) errors.push(`${where}: missing **Custom:** slot`);
  if (!['open', 'resolved'].includes(block.status)) errors.push(`${where}: **Status:** must be open or resolved`);
  if (!body.some((line) => ANSWER.test(line))) errors.push(`${where}: missing **Answer:** line`);
  return errors;
}

// The problem of every near-miss heading line, naming its line number.
function malformedErrors(malformed) {
  return malformed.map(({ line, text }) => `line ${line}: "${text}" is not a question heading; use "## Q-NN <title>"`);
}

// Throws QUESTION_INVALID when the file holds a near-miss heading, the way
// validate refuses it: no path may pass a malformed open question.
function refuseMalformed(parsed, label) {
  if (parsed.malformed.length) {
    throw gateError('QUESTION_INVALID', `${label}: ${malformedErrors(parsed.malformed).join('; ')}`);
  }
}

// Throws QUESTION_INVALID listing every problem; returns the parse otherwise.
function validate(text, label) {
  const parsed = parse(text);
  const errors = parsed.blocks.flatMap((block) => validateBlock(parsed.lines, block));
  errors.push(...malformedErrors(parsed.malformed));
  const seen = new Set();
  for (const block of parsed.blocks) {
    if (seen.has(block.id)) errors.push(`${block.id} appears more than once`);
    seen.add(block.id);
  }
  if (errors.length) throw gateError('QUESTION_INVALID', `${label}: ${errors.join('; ')}`);
  return parsed;
}

// The decision line recorded for question id (the latest), or undefined.
function decisionFor(root, id) {
  return [...memory.readDecisions(root)].reverse().find((d) => d.question_id === id);
}

// H3 — ids of blocks whose **Status:** says resolved but that have no
// decision in decisions.jsonl (a hand edit, not `questions answer`). They
// count as open.
function undecided(root, blocks) {
  return blocks.filter((b) => b.status === 'resolved' && !decisionFor(root, b.id)).map((b) => b.id);
}

function refuseUndecided(ids) {
  if (ids.length) {
    throw gateError(
      'QUESTION_UNDECIDED',
      `question(s) ${ids.join(', ')} are marked resolved in QUESTIONS.md but have no decision in decisions.jsonl; they count as open — answer them with "maestro questions answer <Q-NN> --choice ..."`,
    );
  }
}

// Validates .maestro/project/QUESTIONS.md (QUESTION_INVALID when missing,
// QUESTION_UNDECIDED for a resolved block without a decision).
function check(root) {
  const file = questionsPath(root);
  if (!fs.existsSync(file)) throw gateError('QUESTION_INVALID', '.maestro/project/QUESTIONS.md is missing');
  const parsed = validate(fs.readFileSync(file, 'utf8'), '.maestro/project/QUESTIONS.md');
  refuseUndecided(undecided(root, parsed.blocks));
  return parsed;
}

// Ids of open questions in QUESTIONS.md, resolved-without-decision included
// ([] when the file does not exist). A near-miss heading refuses the call,
// so the approve path cannot pass a malformed open question.
function openIds(root) {
  const file = questionsPath(root);
  if (!fs.existsSync(file)) return [];
  const parsed = parse(fs.readFileSync(file, 'utf8'));
  refuseMalformed(parsed, '.maestro/project/QUESTIONS.md');
  const missing = new Set(undecided(root, parsed.blocks));
  return parsed.blocks.filter((b) => b.status !== 'resolved' || missing.has(b.id)).map((b) => b.id);
}

// Throws QUESTION_UNDECIDED when any resolved question lacks its decision,
// and QUESTION_INVALID when the file holds a near-miss heading.
function assertDecided(root) {
  const file = questionsPath(root);
  if (!fs.existsSync(file)) return;
  const parsed = parse(fs.readFileSync(file, 'utf8'));
  refuseMalformed(parsed, '.maestro/project/QUESTIONS.md');
  refuseUndecided(undecided(root, parsed.blocks));
}

// Identity of a question: normalized title + body, without its id, Status and
// Answer lines (those change when it is answered or renumbered).
function questionHash(lines, block) {
  const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const body = blockLines(lines, block).filter((line) => !STATUS.test(line) && !ANSWER.test(line));
  return sha256(`${norm(block.title)}\n${norm(body.join('\n'))}`);
}

// Appends the open blocks of an input file to QUESTIONS.md, renumbered after
// the highest existing id. Refuses QUESTION_INVALID / QUESTION_ALREADY_RESOLVED;
// a question that is already open is skipped. Returns {added, skipped}.
function add(root, inputFile) {
  const input = validate(fs.readFileSync(inputFile, 'utf8'), inputFile);
  const file = questionsPath(root);
  const existingText = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '# QUESTIONS\n';
  const existing = parse(existingText);
  const known = new Map(existing.blocks.map((b) => [questionHash(existing.lines, b), b]));

  for (const block of input.blocks) {
    const prior = known.get(questionHash(input.lines, block));
    if (prior && prior.status === 'resolved') {
      const decision = decisionFor(root, prior.id);
      const cite = decision ? `decision ${decision.id}` : 'no decision id recorded';
      throw gateError(
        'QUESTION_ALREADY_RESOLVED',
        `${block.id} "${block.title}" was already resolved as ${prior.id} (${cite})`,
      );
    }
  }

  let next = Math.max(0, ...existing.blocks.map((b) => Number(b.id.slice(2))));
  const added = [];
  const skipped = [];
  const chunks = [];
  for (const block of input.blocks) {
    if (block.status !== 'open') continue;
    const prior = known.get(questionHash(input.lines, block));
    if (prior) {
      skipped.push(prior.id);
      continue;
    }
    const id = `Q-${String(++next).padStart(2, '0')}`;
    const body = blockLines(input.lines, block);
    while (body.length && body[body.length - 1].trim() === '') body.pop();
    chunks.push([`## ${id} ${block.title}`, ...body].join('\n'));
    added.push(id);
  }
  if (chunks.length) {
    writeAtomic(file, `${existingText.replace(/\s*$/, '')}\n\n${chunks.join('\n\n')}\n`);
  }
  return { added, skipped };
}

// Resolves question id with choice A|B|C|custom: appends the decision and
// rewrites the block's Status/Answer lines. A block marked resolved without a
// decision (H3) is still open and can be answered. Returns the decision line.
function answer(root, id, choice, text) {
  const file = questionsPath(root);
  if (!fs.existsSync(file)) throw gateError('QUESTION_INVALID', '.maestro/project/QUESTIONS.md is missing');
  const parsed = validate(fs.readFileSync(file, 'utf8'), '.maestro/project/QUESTIONS.md');
  const block = parsed.blocks.find((b) => b.id === id);
  if (!block) throw new Error(`no question ${id} in .maestro/project/QUESTIONS.md`);
  const prior = decisionFor(root, id);
  if (block.status === 'resolved' && prior) {
    throw gateError('QUESTION_ALREADY_RESOLVED', `${id} is already resolved (decision ${prior.id})`);
  }
  const decisionText = choice === 'custom' ? `custom: ${text}` : `option ${choice}`;
  const decision = memory.appendDecision(root, {
    questionId: id,
    decision: decisionText,
    rationale: text || '',
  });
  const { lines } = parsed;
  for (let i = block.start + 1; i < block.end; i++) {
    if (STATUS.test(lines[i])) lines[i] = '**Status:** resolved';
    else if (ANSWER.test(lines[i])) lines[i] = `**Answer:** ${decision.id} — ${decisionText}`;
  }
  writeAtomic(questionsPath(root), lines.join('\n'));
  return decision;
}

// The owner's rule "when the user is not needed, do not create artificial
// discussion": records that no decision needs the owner. Writes a
// QUESTIONS.md with zero question blocks (resolved blocks already there are
// kept) plus the reason, and appends one decision. Refuses QUESTIONS_OPEN
// while any question is open (QUESTION_INVALID for a malformed file).
// Returns the decision line.
function none(root, reason) {
  const file = questionsPath(root);
  const existing = fs.existsSync(file) ? validate(fs.readFileSync(file, 'utf8'), '.maestro/project/QUESTIONS.md') : null;
  const open = existing ? openIds(root) : [];
  if (open.length) {
    throw gateError('QUESTIONS_OPEN', `open question(s) ${open.join(', ')} still need the owner; answer them instead of "questions none"`);
  }
  const decision = memory.appendDecision(root, { decision: 'no decision needs the owner', rationale: reason });
  const record = [`No decision needs the owner (${decision.id}).`, '', `Reason: ${reason}`, ''];
  if (!existing) {
    writeAtomic(file, ['# QUESTIONS', '', ...record].join('\n'));
    return decision;
  }
  // Placed before the first block so no resolved block's body (and hash) changes.
  const { lines, blocks } = existing;
  const at = blocks.length ? blocks[0].start : lines.length;
  writeAtomic(file, [...lines.slice(0, at), ...record, ...lines.slice(at)].join('\n'));
  return decision;
}

module.exports = { questionsPath, parse, validate, check, openIds, assertDecided, add, answer, none };
