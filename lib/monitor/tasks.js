'use strict';

// The directive side of the monitor: what each task was told to do.
//
//   .maestro/evidence/<phase>/<task>/contract.json — the registered contract
//   .maestro/evidence/<phase>/<task>/brief.md      — the brief of the run
//   .maestro/project/phases/PHASE-<NN>.md          — the phase file
//   .maestro/project/PLAN.md                       — the plan
//
// These are MAESTRO's own files: the objective, the constraints and the
// verification commands are what the owner wants to see. Nothing else is
// read, and every text is sanitized before it is published.
//
// The identifiers of a phase and of a task are validated before they are
// used in a path, and every read goes through the containment gate of
// safe.js: only the expected location of a contract or of a phase file is
// opened, and only when it stays inside the project.

const path = require('node:path');

const safe = require('./safe.js');

const CONTRACT_LISTS = ['scope', 'verification', 'completion_criteria'];
const CONTRACT_TEXT = ['objective', 'context', 'expected_output'];
const MAX_BRIEF = 6000; // the brief of a task, for the drill-down panel
const PHASE_DIR = '.maestro/project/phases/';

// The '## ' sections of a markdown file: {<heading>: [lines]}. The name of a
// heading is sanitized and bounded: it is a key, never a piece of content.
function parseSections(markdown) {
  const sections = {};
  let current = null;
  for (const line of String(markdown).split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const name = safe.sanitizeText(heading[1], 64).toLowerCase();
      current = name === '' ? null : name;
      if (current && !sections[current]) sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
  }
  return sections;
}

// The list items of a section.
function sectionList(sections, name) {
  const lines = sections[name] || [];
  const out = [];
  for (const line of lines) {
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) out.push(safe.sanitizeText(item[1], safe.MAX_TEXT));
  }
  return out;
}

// The paragraph of a section.
function sectionText(sections, name) {
  const lines = (sections[name] || []).map((line) => line.trim()).filter((line) => line !== '');
  return safe.sanitizeText(lines.join(' '), safe.MAX_TEXT);
}

// The title of a phase: the top heading `# PHASE-NN — <Title>` (or
// `# PHASE-NN - <Title>` / `# <Title>`). A bare `# PHASE-NN` has no title.
function parsePhaseTitle(markdown) {
  for (const line of String(markdown).split('\n')) {
    const heading = /^#\s+(.+?)\s*$/.exec(line);
    if (!heading) continue;
    let title = heading[1];
    const prefixed = /^PHASE-[A-Za-z0-9]+\s*[—–-]\s*(.+)$/i.exec(title);
    if (prefixed) title = prefixed[1];
    else if (/^PHASE-[A-Za-z0-9]+\s*$/i.test(title)) return '';
    return safe.sanitizeText(title, 80);
  }
  return '';
}

// The registered contract of a task: what it was asked to do and how it is
// verified. A corrupt contract is a warning, not a failure.
function readContract(root, id, task, warnings) {
  const empty = {
    objective: '',
    context: '',
    scope: [],
    constraints: [],
    assumptions: [],
    verification: [],
    expectedOutput: '',
    completionCriteria: [],
    path: null,
  };
  const phaseId = task && typeof task.phase === 'string' ? task.phase : '';
  if (!safe.validId(id) || (phaseId !== '' && !safe.validId(phaseId))) {
    warnings.push('a task has an invalid phase or task id (its contract was not read)');
    return empty;
  }
  const declared = task && task.contract && typeof task.contract.path === 'string' ? task.contract.path : null;
  if (!declared) return empty;
  const rel = safe.safeRelativePath(root, declared);
  if (!rel) {
    warnings.push('a task contract points outside the project (it was not read)');
    return empty;
  }
  // A contract belongs to the evidence directory of its own task. A path
  // that names another place is not read, even inside the project.
  const expected = [`.maestro/evidence/${id}/`];
  if (phaseId !== '') expected.unshift(`.maestro/evidence/${phaseId}/${id}/`);
  if (!expected.some((prefix) => rel.startsWith(prefix))) {
    warnings.push(`the contract of task ${safe.sanitizeText(id, 60)} is not in its evidence directory (it was not read)`);
    return { ...empty, path: rel };
  }
  const { value, missing, corrupt, truncated, refused } = safe.readProjectJson(
    root,
    path.join(root, ...rel.split('/')),
  );
  if (refused) {
    warnings.push(`${rel} is not a file of this project (it was not read)`);
    return { ...empty, path: rel };
  }
  if (missing) return { ...empty, path: rel };
  if (corrupt || !value || typeof value !== 'object') {
    warnings.push(safe.jsonFileWarning(rel, { corrupt, truncated }, 'the task directive'));
    return { ...empty, path: rel };
  }
  const out = { ...empty, path: rel };
  for (const key of CONTRACT_TEXT) {
    if (typeof value[key] === 'string') {
      out[key === 'expected_output' ? 'expectedOutput' : key] = safe.sanitizeText(value[key], safe.MAX_TEXT);
    }
  }
  for (const key of CONTRACT_LISTS) {
    if (value[key] !== undefined) {
      const name = key === 'completion_criteria' ? 'completionCriteria' : key;
      out[name] = safe.stringList(value[key]);
    }
  }
  if (value.constraints !== undefined) out.constraints = safe.stringList(value.constraints);
  if (value.assumptions !== undefined) out.assumptions = safe.stringList(value.assumptions);
  return out;
}

// The brief of a task: the instruction the executor was given.
function readBrief(root, phase, id, warnings) {
  if (!safe.validId(phase) || !safe.validId(id)) {
    warnings.push('a task has an invalid phase or task id (its brief was not read)');
    return { path: null, text: '' };
  }
  const rel = `.maestro/evidence/${phase}/${id}/brief.md`;
  const { text, missing, refused } = safe.readProjectText(root, path.join(root, ...rel.split('/')), MAX_BRIEF * 2);
  if (refused) {
    warnings.push(`${rel} is not a file of this project (it was not read)`);
    return { path: rel, text: '' };
  }
  if (missing || text === null) return { path: rel, text: '' };
  return { path: rel, text: safe.sanitizeBlock(text, MAX_BRIEF) };
}

// The phase file: the objective, the scope and the verification commands.
function readPhase(root, id, phase, warnings) {
  const details = {
    path: null,
    title: '',
    objective: '',
    scope: [],
    outOfScope: [],
    verification: [],
    acceptanceTests: [],
    ownedFiles: [],
    atomicTasks: [],
    evidence: '',
  };
  if (!safe.validId(id)) {
    warnings.push('a phase has an invalid id (its details are unknown)');
    return details;
  }
  let rel = null;
  const declared = phase && typeof phase.file === 'string' ? phase.file : null;
  if (declared) {
    const safeRel = safe.safeRelativePath(root, declared);
    // A phase file lives in the phases directory of the project.
    if (safeRel && safeRel.startsWith(PHASE_DIR)) rel = safeRel;
    else if (safeRel) {
      warnings.push('a phase file is not in the phases directory of the project (it was not read)');
    }
  }
  if (!rel) rel = `${PHASE_DIR}PHASE-${id}.md`;
  details.path = rel;
  const { text, missing, refused } = safe.readProjectText(root, path.join(root, ...rel.split('/')), safe.MAX_BLOCK * 4);
  if (refused) {
    warnings.push(`${rel} is not a file of this project (the phase details are unknown)`);
    return details;
  }
  if (missing || text === null) {
    warnings.push(`${rel} is missing (the phase details are unknown)`);
    return details;
  }
  const sections = parseSections(text);
  details.title = parsePhaseTitle(text);
  details.objective = sectionText(sections, 'objective');
  details.scope = sectionList(sections, 'scope');
  details.outOfScope = sectionList(sections, 'out of scope');
  details.verification = sectionList(sections, 'verification commands');
  details.acceptanceTests = sectionList(sections, 'acceptance tests');
  details.ownedFiles = sectionList(sections, 'owned files');
  details.atomicTasks = sectionList(sections, 'atomic tasks');
  details.evidence = sectionText(sections, 'evidence');
  return details;
}

// The plan of the project.
function readPlan(root, warnings) {
  const rel = '.maestro/project/PLAN.md';
  const abs = path.join(root, ...rel.split('/'));
  const { text, missing, refused } = safe.readProjectText(root, abs, safe.MAX_BLOCK * 4);
  if (refused) {
    warnings.push(`${rel} is not a file of this project (the plan is unknown)`);
    return { path: rel, text: '' };
  }
  if (missing || text === null) {
    warnings.push(`${rel} is missing (the plan is unknown)`);
    return { path: rel, text: '' };
  }
  return { path: rel, text: safe.sanitizeBlock(text, safe.MAX_BLOCK) };
}

module.exports = {
  parseSections,
  parsePhaseTitle,
  sectionList,
  sectionText,
  readContract,
  readBrief,
  readPhase,
  readPlan,
};
