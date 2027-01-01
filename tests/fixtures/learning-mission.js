'use strict';

// Shared mission, review, proposal and archive fixture helpers for
// tests/learning-acceptance.test.js (phase 01, task p01t5). This module holds
// NO learning implementation: it builds on the disposable sandboxes of
// tests/fixtures/learning.js and the lesson fixtures of
// tests/fixtures/learning-lessons.js and drives the REAL CLI as a child
// process for every public action.
//
// House rules (see tests/fixtures/learning.js):
//   * every test runs in one sandbox (temporary root, temporary MAESTRO_HOME,
//     temporary user home, isolated git and npm environment);
//   * mission fixtures live under <project>/.maestro/notes/ (excluded from the
//     audit snapshot and from git diff) except the phase acceptance test,
//     which is written at acceptance/phase-01.test.js and attributed with the
//     real `maestro audit attribute` command before any audit gate; the
//     fixture's package.json manifest is attributed the same way right after
//     `maestro init` so the final phase close audit stays clean;
//   * the CLI-owned verify.log of `maestro phase evidence` is written by the
//     CLI itself; this fixture only writes the caller's --verify-log file
//     (verify-caller.log);
//   * no network, no live installation and no real owner store is touched.
//
// Exports:
//   withSandbox(label, fn)               one sandbox, cleaned even on failure
//   writeFile / writeJson / writeFileIfMissing
//   runOk(sb, proj, args, what, opts)    real CLI, exit 0 asserted
//   learning / learningOk / learningRefuse
//   fingerprint(dir) / anyFileContains(dir, needle)
//   project(sb, name, opts) / initProject / ensureMission
//   contractDoc / readTask / registerTask / reviewReport
//   recordIndependentReview / prepareReviewedTask / summarizeTask
//   observeAndVerify / seedVerified      explicit record + accepted proof
//   promoteProposal / approveProposal / promoteAndApprove
//   readBrief / lessonsSection
//   archiveNow / completeMissionAndArchive
//   assertArchiveCarriesNoLearning / assertShelfHoldsNoLearning
//   loadLearningStore / appendRecord     trusted seeding fixture (scenario E)
//   platformOs
//
// ASSUMPTIONS:
//   A1: lessons are verified through the real CLI (`learning verify --file`)
//       with a proof bound to a real independently reviewed task; the proof
//       and review text carry private canaries that must never be stored.
//   A2: scenario E seeds the structured topic/choice conflict records through
//       the trusted core store (the CLI record shape does not expose those
//       metadata fields); every public read/retrieval action still goes
//       through the real CLI.
//   A3: the fake update is the fixture's source change (bumpVersion) plus a
//       dry-run of the real update command; relinking uses the offline
//       lib/commands/link.js helpers of sb.linkSkills (no npm, no network).

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const fx = require('./learning.js');
const lessons = require('./learning-lessons.js');

const NODE_OK = `"${process.execPath}" -e "process.exit(0)"`;
const ARABIC_RE = /[\u0600-\u06FF]/;
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

const platformOs = () =>
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';

// --- lifecycle text fixtures (the same minimal shape tests/e2e.test.js uses) --

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship MAESTRO-SKILL per the approved goal.',
  '## Intent', '- Literal ask: ship MAESTRO-SKILL.',
  '## End result', 'MAESTRO-SKILL ships.',
  '## Problem', 'The mission is not complete.',
  '## What exists now', 'A repository with the mission state.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the maestro CLI per the approved goal.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing; no GUI.',
  '',
  '## Architecture',
  '- One CLI (bin/maestro.js) over lib/ modules; state under .maestro/.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- Gate ordering may need adjustment.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const ACCEPTANCE_TEST_TEXT = [
  "'use strict';",
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  '',
  "test('phase 01 acceptance: the CLI is alive', () => {",
  '  assert.ok(true);',
  '});',
  '',
].join('\n');

const PHASE_01_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Prove the phase lifecycle end to end.',
  '',
  '## Scope',
  '- src/util.js',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/util.js',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  `- ${NODE_OK}`,
  '',
  '## Atomic tasks',
  '- t1: make the acceptance test pass',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

const PHASE_REPORT_TEXT = '# PHASE-REPORT 01\n\nAll tasks accepted; verification passed.\n';
const FINAL_AUDIT_TEXT = '# FINAL AUDIT\n\nIndependent audit of the finished mission; no critical findings are open.\n';
const FINAL_REPORT_TEXT = '# FINAL REPORT\n\nThe mission is complete; results, evidence references and known limits are recorded.\n';

// --- sandbox + CLI helpers ----------------------------------------------------

function cleanupSandbox(sb) {
  try {
    sb.cleanup();
  } catch {
    // Left for the exit hook; never deleted blindly.
  }
}

function withSandbox(label, fn) {
  const sb = fx.sandbox(label);
  try {
    return fn(sb);
  } finally {
    cleanupSandbox(sb);
  }
}

function writeFile(proj, rel, text) {
  const file = path.join(proj, ...String(rel).split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function writeJson(proj, rel, value) {
  return writeFile(proj, rel, `${JSON.stringify(value, null, 2)}\n`);
}

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return file;
}

function runOk(sb, proj, args, what, opts = {}) {
  const res = sb.run(args, { cwd: proj, ...opts });
  assert.strictEqual(
    res.status,
    0,
    `${what} must exit 0 (got ${res.status}); stdout=${res.stdout} stderr=${res.stderr}`,
  );
  return res;
}

function learning(sb, proj, args, opts = {}) {
  return sb.run(['learning', ...args], { cwd: proj, json: true, ...opts });
}

function learningOk(sb, proj, args, opts = {}) {
  const res = learning(sb, proj, args, opts);
  assert.strictEqual(
    res.status,
    0,
    `maestro learning ${args.join(' ')} must exit 0 (got ${res.status}); stdout=${res.stdout} stderr=${res.stderr}`,
  );
  assert.ok(
    res.json && typeof res.json === 'object',
    `maestro learning ${args[0]} prints one JSON document: ${res.stdout.slice(0, 200)}`,
  );
  assert.strictEqual(res.json.ok, true, `maestro learning ${args[0]} reports ok:true: ${JSON.stringify(res.json)}`);
  return res.json;
}

function learningRefuse(sb, proj, args, { code, exit = 3, env } = {}) {
  const res = learning(sb, proj, args, { env });
  assert.strictEqual(
    res.status,
    exit,
    `maestro learning ${args.join(' ')} must exit ${exit} (got ${res.status}); stdout=${res.stdout} stderr=${res.stderr}`,
  );
  assert.ok(res.json && typeof res.json === 'object', `refusal prints one JSON document: ${res.stdout.slice(0, 200)}`);
  assert.strictEqual(res.json.ok, false, `refusal reports ok:false: ${JSON.stringify(res.json)}`);
  if (code) assert.strictEqual(res.json.code, code, `refusal code ${code}: ${JSON.stringify(res.json)}`);
  return res;
}

// Every file under dir as "<rel>" -> sha256; {} when dir does not exist.
function fingerprint(dir) {
  const out = {};
  const walk = (current, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs, child);
      else if (ent.isFile()) out[child] = sha256(fs.readFileSync(abs));
      else out[child] = 'not-a-plain-file';
    }
  };
  walk(dir, '');
  return out;
}

function anyFileContains(dir, needle) {
  let found = false;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile() && fs.readFileSync(abs, 'utf8').includes(needle)) found = true;
    }
  };
  walk(dir);
  return found;
}

// --- project and mission walk -------------------------------------------------

// An isolated git project with the Node stack manifest written BEFORE
// `maestro init`, so the manifest is part of the audit baseline and passive
// stack discovery resolves Node 22.
function project(sb, name, { manifest } = {}) {
  const proj = sb.project(name);
  const doc = manifest === false ? null : manifest || { name, engines: { node: '22.x' }, dependencies: {} };
  if (doc) writeJson(proj, 'package.json', doc);
  return proj;
}

function initProject(sb, proj) {
  runOk(sb, proj, ['init'], 'maestro init');
  if (fs.existsSync(path.join(proj, 'package.json'))) {
    runOk(
      sb,
      proj,
      ['audit', 'attribute', 'package.json', '--by', 'owner', '--note', 'fixture project manifest'],
      'audit attribute package.json',
    );
  }
}

// Walk the sandbox project to state=executing with phase 01 in_progress
// (tests/e2e.test.js walk pattern). The phase file and review artifacts live
// under .maestro/notes/ so only acceptance/phase-01.test.js is a changed
// product path; it is attributed with the real owner command.
function ensureMission(sb, proj) {
  const projectDir = path.join(proj, '.maestro', 'project');
  const phasesPath = path.join(projectDir, 'phases.json');
  if (fs.existsSync(phasesPath)) {
    const doc = JSON.parse(fs.readFileSync(phasesPath, 'utf8'));
    if (doc.phases && doc.phases['01'] && doc.phases['01'].status === 'in_progress') return;
  }
  if (!fs.existsSync(path.join(projectDir, 'state.json'))) initProject(sb, proj);
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(sb, proj, ['state', 'transition', to, '--reason', 'learning acceptance walk'], `state -> ${to}`);
  }
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(sb, proj, ['plan', 'submit'], 'maestro plan submit');
  runOk(sb, proj, ['questions', 'check'], 'maestro questions check');
  runOk(sb, proj, ['state', 'transition', 'questions_open', '--reason', 'learning acceptance walk'], 'state -> questions_open');
  runOk(sb, proj, ['state', 'transition', 'discussing', '--reason', 'learning acceptance walk'], 'state -> discussing');
  const phaseFile = writeFileIfMissing(path.join(proj, '.maestro', 'notes', 'PHASE-01.md'), PHASE_01_TEXT);
  writeFileIfMissing(path.join(proj, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(sb, proj, ['phase', 'new', '01', '--file', phaseFile], 'maestro phase new 01');
  runOk(sb, proj, ['plan', 'approve', '--by', 'owner', '--note', 'learning acceptance walk'], 'maestro plan approve');
  runOk(sb, proj, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(sb, proj, ['state', 'transition', 'executing', '--reason', 'learning acceptance walk'], 'state -> executing');
  runOk(sb, proj, ['phase', 'start', '01'], 'maestro phase start 01');
  runOk(
    sb,
    proj,
    ['audit', 'attribute', 'acceptance/phase-01.test.js', '--by', 'owner', '--note', 'acceptance fixture test'],
    'audit attribute acceptance test',
  );
}

// --- tasks and independent reviews -------------------------------------------

function contractDoc(taskId, patch = {}) {
  const base = JSON.parse(
    fs.readFileSync(path.join(fx.REPO_ROOT, 'tests', 'fixtures', 'contracts', 'valid.json'), 'utf8'),
  );
  return { ...base, task_id: taskId, verification: [NODE_OK], ...patch };
}

function readTask(sb, proj, taskId) {
  const phasesPath = path.join(proj, '.maestro', 'project', 'phases.json');
  return JSON.parse(fs.readFileSync(phasesPath, 'utf8')).tasks[taskId];
}

function summarizeTask(sb, proj, taskId) {
  const task = readTask(sb, proj, taskId);
  assert.ok(task, `task ${taskId} is registered`);
  const review = task.review && task.review.independent;
  return {
    taskId,
    contractRevision: task.contract.sha256,
    attempt: task.attempt || 1,
    implementer: task.implementer,
    reviewer: review ? review.reviewer : null,
    reviewDigest: review ? review.sha256 : null,
    reviewPath: review ? review.path : null,
  };
}

// Simulate a host delivering a native write hook with its agent_id. This
// exercises the real hook and audit format in a disposable sandbox.
function nativeWrite(sb, proj, file, text, agentId) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const hook = path.join(fx.REPO_ROOT, 'hooks', 'core', 'maestro-hook.js');
  const result = spawnSync(process.execPath, [hook, '--host', 'claude-code', '--event', 'post_tool_use'], {
    cwd: proj, env: sb.env(), encoding: 'utf8',
    input: JSON.stringify({ cwd: proj, agent_id: agentId, tool_name: 'Write', tool_input: { file_path: file } }),
  });
  assert.strictEqual(result.status, 0, result.stderr);
}

function recordProvenReview(sb, proj, taskId, { reviewer = 'reviewer-z', report, canary } = {}) {
  const task = readTask(sb, proj, taskId);
  let reportFile;
  if (task.review_request) {
    const req = task.review_request;
    const brief = fs.readFileSync(path.join(proj, req.brief), 'utf8');
    const line = brief.split('\n').find((entry) => entry.startsWith('Learning-Review: '));
    assert.ok(line);
    reportFile = req.report;
    writeFile(proj, reportFile, (report || reviewReport({ verdict: 'pass', canary })) + '\n' + line + '\n');
  } else {
    reportFile = writeFile(proj, `.maestro/notes/review-${taskId}.md`,
      report || reviewReport({ verdict: 'pass', canary }));
  }
  runOk(sb, proj, ['review', 'independent', taskId, '--reviewer', reviewer, '--report', reportFile],
    'review independent ' + taskId);
}

// Register a task, delegate it on the native route, and return its report.
function registerTask(sb, proj, taskId, { patch = {}, report } = {}) {
  ensureMission(sb, proj);
  const doc = contractDoc(taskId, patch);
  const contractFile = writeJson(proj, `.maestro/notes/contract-${taskId}.json`, doc);
  runOk(sb, proj, ['task', 'add', '01', taskId, '--contract', contractFile], `task add ${taskId}`);
  runOk(sb, proj, ['delegate', '--contract', contractFile, '--tier', 'heavy'], `delegate ${taskId}`);
  const reportFile = path.join(proj, '.maestro', 'evidence', '01', taskId, 'report.md');
  nativeWrite(sb, proj, reportFile, report || '# Report ' + taskId + '\nThe implementer report.\n', 'implementer-' + taskId);
  runOk(sb, proj, ['task', 'returned', taskId, '--report', reportFile], `task returned ${taskId}`);
  const task = readTask(sb, proj, taskId);
  return { taskId, contractFile, contract: doc, contractRevision: task.contract.sha256, task };
}

function reviewReport({ verdict = 'pass', canary, findings, note } = {}) {
  const pass = verdict === 'pass';
  const rows =
    Array.isArray(findings) && findings.length > 0
      ? findings
      : [
          {
            id: 'F1',
            severity: pass ? 'minor' : 'major',
            blocking: pass ? 'no' : 'yes',
            location: 'src/util.js:1',
            evidence: 'diff.patch',
            fix: pass ? 'none' : 'correct the failed verification',
          },
        ];
  const lines = [
    '# Independent review',
    '',
    `Verdict: ${verdict}`,
    '',
    '| ID | Severity | Blocking | File:line | Evidence | Required fix |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      (row) => `| ${row.id} | ${row.severity} | ${row.blocking} | ${row.location} | ${row.evidence} | ${row.fix} |`,
    ),
    '',
  ];
  if (note) lines.push(note, '');
  if (canary) lines.push(canary, '');
  return lines.join('\n');
}

// Record a real independent review through the existing review gate.
function recordIndependentReview(sb, proj, taskId, { reviewer = 'reviewer-z', verdict = 'pass', canary, name } = {}) {
  const reportFile = writeFile(
    proj,
    `.maestro/notes/review-${name || taskId}.md`,
    reviewReport({ verdict, canary }),
  );
  runOk(
    sb,
    proj,
    ['review', 'independent', taskId, '--reviewer', reviewer, '--report', reportFile],
    `review independent ${taskId}`,
  );
  return summarizeTask(sb, proj, taskId);
}

// Register (or reuse) taskId and record diff, verify and an independent pass
// review. Returns the trusted binding the learning verify CLI resolves.
function prepareReviewedTask(sb, proj, taskId, { reviewer = 'reviewer-z', canary, report } = {}) {
  ensureMission(sb, proj);
  const existing = readTask(sb, proj, taskId);
  if (!existing) registerTask(sb, proj, taskId);
  const task = readTask(sb, proj, taskId);
  if (!(task.review && task.review.independent)) {
    runOk(sb, proj, ['review', 'diff', taskId], `review diff ${taskId}`);
    runOk(sb, proj, ['review', 'verify', taskId], `review verify ${taskId}`);
    recordProvenReview(sb, proj, taskId, { reviewer, canary, report });
  }
  return summarizeTask(sb, proj, taskId);
}

// --- lessons: explicit record + accepted proof --------------------------------

function observeAndVerify(sb, proj, task, { key, observation = {}, proofCanary, proofText } = {}) {
  const component = observation.component || 'fsx';
  const obs = lessons.observation({
    eventId: `evt-${key}`,
    cause: `The ${component} component failed for case ${key}.`,
    correction: `Apply the fix for case ${key} in the ${component} component.`,
    prevention: `Guard the ${component} component against case ${key}.`,
    summary: `Failure observed in ${component} for case ${key}.`,
    tags: ['case', key],
    ...observation,
    eventId: observation.eventId || `evt-${key}`,
    contractRevision: task.contractRevision,
    attempt: observation.attempt || task.attempt || 1,
    evidence: observation.evidence || [lessons.digest(`observation:${key}`)],
  });
  const obsFile = writeJson(proj, `.maestro/notes/obs-${key}.json`, obs);
  const created = learningOk(sb, proj, ['record', '--file', obsFile]);
  assert.ok(created.lesson && typeof created.lesson === 'object', 'record returns a lesson');
  assert.match(created.lesson.id, /^PL-/, 'a recorded lesson carries a PL- id');
  assert.strictEqual(created.lesson.status, 'candidate', 'a recorded observation starts as a candidate');

  // The proof evidence path matches the shape tests/learning-owner.test.js
  // pins (a project-relative file at evidence/); the owner attributes it so
  // the audit gate stays clean for a later final archive.
  const proofRel = `evidence/proof-${key}.txt`;
  const proofBody = proofText || `independent verification proof for ${key}: ${proofCanary || key}\n`;
  writeFile(proj, proofRel, proofBody);
  runOk(
    sb,
    proj,
    ['audit', 'attribute', proofRel, '--by', 'owner', '--note', 'fixture verification proof'],
    `audit attribute ${proofRel}`,
  );
  const proof = {
    eventId: `verify-${key}`,
    verdict: 'pass',
    taskId: task.taskId,
    contractRevision: task.contractRevision,
    attempt: task.attempt || 1,
    evidence: [{ path: proofRel, sha256: sha256(proofBody) }],
  };
  const proofFile = writeJson(proj, `.maestro/notes/proof-${key}.json`, proof);
  const verified = learningOk(sb, proj, ['verify', created.lesson.id, '--file', proofFile]);
  assert.ok(verified.lesson && typeof verified.lesson === 'object', 'verify returns a lesson');
  assert.strictEqual(verified.lesson.status, 'confirmed', 'the accepted proof confirms the lesson');
  return {
    id: created.lesson.id,
    status: verified.lesson.status,
    lesson: verified.lesson,
    observation: obs,
    obsFile,
    proof,
    proofFile,
    proofRel,
    proofCanary: proofCanary || null,
  };
}

function seedVerified(sb, proj, { key, taskId = `t-${key}`, observation = {}, reviewCanary, proofCanary, taskOptions = {} } = {}) {
  const task = prepareReviewedTask(sb, proj, taskId, { canary: reviewCanary, ...taskOptions });
  const seeded = observeAndVerify(sb, proj, task, { key, observation, proofCanary });
  return { ...seeded, task, reviewCanary: reviewCanary || null };
}

// --- proposals ----------------------------------------------------------------

function promoteProposal(sb, proj, lessonId, { draft, key } = {}) {
  const args = ['promote', lessonId, '--global'];
  if (draft) {
    const file = writeJson(proj, `.maestro/notes/draft-${key || 'global'}.json`, draft);
    args.push('--file', file);
  }
  const promoted = learningOk(sb, proj, args);
  assert.ok(promoted.proposal && typeof promoted.proposal === 'object', 'promote returns a proposal');
  assert.strictEqual(promoted.proposal.state, 'pending', 'a new proposal is pending');
  assert.match(promoted.proposal.digest, /^[0-9a-f]{64}$/, 'the proposal carries a sha256 digest');
  return promoted.proposal;
}

function approveProposal(sb, proj, proposal, opts = {}) {
  const approved = learningOk(sb, proj, ['approve', proposal.id, '--digest', proposal.digest], opts);
  assert.ok(approved.lesson && typeof approved.lesson === 'object', 'approve returns the published lesson');
  return approved;
}

function promoteAndApprove(sb, proj, lessonId, opts = {}) {
  const proposal = promoteProposal(sb, proj, lessonId, opts);
  const approved = approveProposal(sb, proj, proposal);
  return { proposal, lesson: approved.lesson };
}

// --- briefs -------------------------------------------------------------------

function readBrief(proj, taskId, phase = '01') {
  return fs.readFileSync(path.join(proj, '.maestro', 'evidence', phase, taskId, 'brief.md'), 'utf8');
}

// The lesson section of a brief: heading through the next `## ` heading (or
// the end of the brief) — the same extraction tests/learning-workflow.test.js
// pins.
function lessonsSection(brief, label) {
  const heading = /^##(?:\s+\d+\.)?\s+Relevant engineering lessons\b[^\n]*$/im.exec(brief);
  assert.ok(heading, `${label}: brief.md carries a "Relevant engineering lessons" section:\n${brief.slice(0, 1200)}`);
  const rest = brief.slice(heading.index);
  const next = /^##\s/m.exec(rest.slice(heading[0].length));
  return next ? rest.slice(0, heading[0].length + next.index) : rest;
}

// --- archives and mission completion -----------------------------------------

function archiveNow(sb, proj, reason, opts = {}) {
  const res = runOk(sb, proj, ['archive', '--reason', reason], `maestro archive --reason ${reason}`, opts);
  const line = res.stdout.trim();
  const match = /^maestro: archived (\S+) (.+) sha256 ([0-9a-f]{64})$/.exec(line);
  assert.ok(match, `archive stdout names the kind, path and sha256: ${line}`);
  const file = path.resolve(proj, match[2]);
  assert.ok(fs.existsSync(file), `the ${reason} archive exists at ${file}`);
  return {
    res,
    kind: match[1],
    rel: match[2],
    file,
    sha256: match[3],
    archive: JSON.parse(fs.readFileSync(file, 'utf8')),
  };
}

// Complete the executing mission through the real lifecycle gates and write
// the final archive: task accept -> phase evidence/close -> final_audit ->
// audit final -> reporting -> archive --reason final.
function completeMissionAndArchive(sb, proj, taskId) {
  runOk(sb, proj, ['task', 'accept', taskId], `task accept ${taskId}`);
  const callerLog = writeFile(proj, '.maestro/notes/verify-caller.log', 'exit 0\n');
  const phaseReport = writeFile(proj, '.maestro/notes/PHASE-REPORT-01.md', PHASE_REPORT_TEXT);
  runOk(
    sb,
    proj,
    ['phase', 'evidence', '01', '--verify-log', callerLog, '--report', phaseReport],
    'phase evidence 01',
  );
  runOk(sb, proj, ['phase', 'close', '01'], 'phase close 01');
  runOk(sb, proj, ['state', 'transition', 'final_audit', '--reason', 'learning acceptance walk'], 'state -> final_audit');
  const auditReport = writeFile(proj, '.maestro/notes/FINAL-AUDIT.md', FINAL_AUDIT_TEXT);
  runOk(
    sb,
    proj,
    ['audit', 'final', '--report', auditReport, '--reviewer', 'reviewer-z', '--open-critical', '0'],
    'audit final',
  );
  runOk(sb, proj, ['state', 'transition', 'reporting', '--reason', 'learning acceptance walk'], 'state -> reporting');
  writeFile(proj, '.maestro/project/FINAL-REPORT.md', FINAL_REPORT_TEXT);
  return archiveNow(sb, proj, 'final');
}

// The archive carries no authoritative copy of either learning store: the
// archive schema has exactly its nine items and no learning payload field,
// no raw lesson record schema and no restorable learning path.
function assertArchiveCarriesNoLearning(info, label) {
  const { archive } = info;
  assert.strictEqual(archive.schema, 'maestro-archive.v1', `${label}: archive schema`);
  assert.deepStrictEqual(
    Object.keys(archive).sort(),
    ['item_sha', 'items', 'kind', 'schema', 'sha256', 'ts'],
    `${label}: no learning payload field is added to the archive`,
  );
  assert.deepStrictEqual(
    Object.keys(archive.items).sort(),
    ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
    `${label}: the archive carries exactly the nine items`,
  );
  const text = JSON.stringify(archive);
  assert.ok(!text.includes(lessons.RECORD_SCHEMA), `${label}: no raw learning record is copied into the archive`);
  assert.ok(!text.includes('.maestro/learning'), `${label}: no learning store path is archived as restorable state`);
}

// No file of a shelved mission lives under a learning directory.
function assertShelfHoldsNoLearning(shelfMissionDir, label) {
  assert.ok(fs.existsSync(shelfMissionDir), `${label}: the shelf mission directory exists`);
  const walk = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const first = childRel.split('/')[0].toLowerCase();
      assert.notStrictEqual(first, 'learning', `${label}: the shelf carries no learning entry (${childRel})`);
      if (ent.isDirectory()) walk(path.join(dir, ent.name), childRel);
    }
  };
  walk(shelfMissionDir, '');
}

// --- trusted core seeding (scenario E conflict metadata) ----------------------

function loadLearningStore() {
  const file = path.join(fx.REPO_ROOT, 'lib', 'core', 'learning-store.js');
  try {
    return require(file);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes('learning-store.js')) {
      throw new Error(`lib/core/learning-store.js is not implemented yet: ${err.message}`);
    }
    throw err;
  }
}

function appendRecord(store, sb, proj, scope, record) {
  const handle = store.open({ scope, projectRoot: proj, home: sb.home });
  try {
    const { id } = handle.append(record);
    return id;
  } finally {
    handle.close();
  }
}

module.exports = {
  fx,
  lessons,
  ARABIC_RE,
  NODE_OK,
  sha256,
  platformOs,
  withSandbox,
  cleanupSandbox,
  writeFile,
  writeJson,
  writeFileIfMissing,
  runOk,
  learning,
  learningOk,
  learningRefuse,
  fingerprint,
  anyFileContains,
  project,
  initProject,
  ensureMission,
  contractDoc,
  readTask,
  summarizeTask,
  registerTask,
  nativeWrite,
  recordProvenReview,
  reviewReport,
  recordIndependentReview,
  prepareReviewedTask,
  observeAndVerify,
  seedVerified,
  promoteProposal,
  approveProposal,
  promoteAndApprove,
  readBrief,
  lessonsSection,
  archiveNow,
  completeMissionAndArchive,
  assertArchiveCarriesNoLearning,
  assertShelfHoldsNoLearning,
  loadLearningStore,
  appendRecord,
};
