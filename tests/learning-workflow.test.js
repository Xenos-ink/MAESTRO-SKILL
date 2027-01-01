'use strict';

// Phase 01 / p01t4 — the red workflow suite for PHASE-07
// (tests/learning-workflow.test.js; SC-05, SC-07, SC-10).
//
// PHASE-07 delivers applicable lessons before work on both delegation routes,
// captures structured engineering events automatically, correlates a verified
// fix with an independent review, and proposes recurring setup decisions
// without ever editing setup documents or the global store automatically.
// The suite drives the REAL CLI as a child process inside
// tests/fixtures/learning.js sandboxes.
//
// ============================================================================
// Contract this suite codes against
// ============================================================================
//
//   Brief delivery (lib/commands/delegate.js renderBrief, shared by the native
//   and CLI routes)
//     `brief.md` carries a separate advisory section
//     `## 10. Relevant engineering lessons` (heading matched case-insensitively
//     with or without a number prefix) after section 9 and before Working
//     rules. Its body:
//       * has a `PROJECT LESSONS` and a `GLOBAL LESSONS` label;
//       * lists each selected lesson's ID, scope, status and short
//         recommendation, bounded to 2,048 UTF-8 bytes;
//       * is DATA only: the nine-field contract and the stored contract.json
//         stay unchanged (exact keys, validated by `maestro contract check`);
//       * is identical on the native route and the CLI route for the same
//         project store state and contract.
//
//   Automatic workflow capture
//     A failed `maestro review verify` records a project learning candidate
//     through the shared evidence module (English template prose, digest-only
//     evidence). `maestro task rework` correlates the same round instead of
//     creating a duplicate lesson. The raw verification stderr, implementer
//     report, review report and rework reason are never copied into either
//     learning store (English-only prose, no raw claims).
//
//     A passing `maestro review verify` alone does not confirm the candidate.
//     A `maestro review independent` report by the contract's implementer is
//     refused by the existing gate (REVIEWER_NOT_INDEPENDENT) and confirms
//     nothing. A distinct reviewer's report with `Verdict: fail` is not a
//     confirmation. Only the distinct reviewer's `Verdict: pass` report,
//     bound to the task's current contract revision and the stored review
//     digest, confirms the candidate; `learning show <id>` reports the
//     measured `verifications` count and `outcomes` counters.
//
//     Raw claims are refused: `learning record` refuses unknown claim fields
//     and `learning verify` refuses a proof with self-claimed implementer /
//     reviewer identities that is not bound to the task's recorded
//     independent review (LEARNING_INVALID, exit 3, no state change).
//
//   No inferred application
//     Retrieving a lesson and including it in a brief records the separate
//     `retrieved` and `included` outcomes of that lesson (reported by
//     `learning show <id>` in `outcomes`). `applied` stays 0 after retrieval,
//     delegation and review; only an explicit
//     `maestro learning outcome <id> applied` increments it.
//
//   Setup decision lifecycle (p07t4)
//     After at least three distinct verified task occurrences (lessons
//     confirmed through real independently reviewed tasks) share the same
//     category and component, `maestro --json learning suggest --architecture`
//     returns a pending, project-local preview:
//       { ok:true, suggestions:[{ id, status:'pending', kind, target,
//         category, component, occurrences, mistake, cause, evidenceIds,
//         constraint, benefits, downsides, alternatives, consequences }] }
//     With fewer than three it returns no suggestion. A preview never edits
//     `.maestro/setup/` documents/manifest, never writes the global store and
//     never establishes policy by itself. The only change path is the existing
//     explicit owner flow: `maestro setup adr new <title> --status proposed`,
//     then `maestro setup adr approve <ADR-id> --by owner --note <text>`.
//     Protected architecture docs 01-09 are never edited by learning.
//
//   Companion skills (SC-05)
//     SKILL.md and skills/maestro-{review,test,setup}/SKILL.md name the shared
//     learning CLI/MCP mechanism (`maestro learning` or
//     `maestro_memory_search`) and state that stored learning prose is
//     English-only.
//
// Isolation: one tests/fixtures/learning.js sandbox per test (temp project,
// temp MAESTRO_HOME, temp user home, isolated git/npm env). Lessons are seeded
// through the trusted core store or real reviewed-task workflow evidence with
// tests/fixtures/learning-lessons.js. The real home, the real installation and
// this repository are never written.
//
// Expected red causes on the current tree:
//   * the brief renderer has no Relevant engineering lessons section and no
//     workflow capture exists — PHASE-07;
//   * `maestro learning` and `lib/core/learning-store.js` are missing —
//     PHASE-03/05;
//   * `learning suggest` is missing — PHASE-07;
//   * the four skill files carry no learning instructions — PHASE-07.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const fx = require('./fixtures/learning.js');
const lessons = require('./fixtures/learning-lessons.js');
const mission = require('./fixtures/learning-mission.js');

const NODE_OK = `"${process.execPath}" -e "process.exit(0)"`;
const ARABIC_RE = /[\u0600-\u06FF]/;

function loadModule(rel, name) {
  const file = path.join(fx.REPO_ROOT, rel);
  try {
    return require(file);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes(name)) {
      throw new Error(`${rel} is not implemented yet: ${err.message}`);
    }
    throw err;
  }
}

function cleanupSandbox(sb) {
  try {
    sb.cleanup();
  } catch {
    // Left for the exit hook; never deleted blindly.
  }
}

function withSandbox(label, fn) {
  const sb = fx.sandbox(label);
  const saved = process.env.MAESTRO_HOME;
  process.env.MAESTRO_HOME = sb.home;
  try {
    return fn(sb);
  } finally {
    if (saved === undefined) delete process.env.MAESTRO_HOME;
    else process.env.MAESTRO_HOME = saved;
    cleanupSandbox(sb);
  }
}

const platformOs = () =>
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';

function writeFile(proj, rel, text) {
  const file = path.join(proj, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function writeJson(proj, rel, value) {
  return writeFile(proj, rel, `${JSON.stringify(value, null, 2)}\n`);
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
  assert.ok(res.json && typeof res.json === 'object', `learning ${args[0]} prints one JSON document: ${res.stdout.slice(0, 200)}`);
  assert.strictEqual(res.json.ok, true, `learning ${args[0]} reports ok:true: ${JSON.stringify(res.json)}`);
  return res.json;
}

function learningRefuse(sb, proj, args, { code, exit = 3 } = {}) {
  const res = learning(sb, proj, args);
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
      else if (ent.isFile()) out[child] = lessons.sha256(fs.readFileSync(abs));
      else out[child] = 'not-a-plain-file';
    }
  };
  walk(dir, '');
  return out;
}

function anyFileMatches(dir, predicate) {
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
      else if (ent.isFile() && predicate(fs.readFileSync(abs, 'utf8'))) found = true;
    }
  };
  walk(dir);
  return found;
}

const anyFileContains = (dir, needle) => anyFileMatches(dir, (text) => text.includes(needle));

// --- real mission and task walk (tests/review.test.js pattern) --------------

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

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function ensureMission(sb, proj) {
  const projectDir = path.join(proj, '.maestro', 'project');
  const phasesPath = path.join(projectDir, 'phases.json');
  if (fs.existsSync(phasesPath)) {
    const doc = JSON.parse(fs.readFileSync(phasesPath, 'utf8'));
    if (doc.phases && doc.phases['01'] && doc.phases['01'].status === 'in_progress') return;
  }
  if (!fs.existsSync(path.join(projectDir, 'state.json'))) runOk(sb, proj, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(sb, proj, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(sb, proj, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(sb, proj, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(sb, proj, ['plan', 'submit'], 'maestro plan submit');
  runOk(sb, proj, ['questions', 'check'], 'maestro questions check');
  runOk(sb, proj, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(sb, proj, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(proj, 'PHASE-01.md'), PHASE_01_TEXT);
  writeFileIfMissing(path.join(proj, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(sb, proj, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  runOk(sb, proj, ['plan', 'approve', '--by', 'owner', '--note', 'walk'], 'maestro plan approve');
  runOk(sb, proj, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(sb, proj, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(sb, proj, ['phase', 'start', '01'], 'maestro phase start 01');
}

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

// Register a task, delegate it on the native route, and return its report.
function registerTask(sb, proj, taskId, { patch = {}, report, delegate = true } = {}) {
  ensureMission(sb, proj);
  const doc = contractDoc(taskId, patch);
  const contractFile = writeJson(proj, `inputs/contract-${taskId}.json`, doc);
  runOk(sb, proj, ['task', 'add', '01', taskId, '--contract', contractFile], `task add ${taskId}`);
  if (delegate) {
    runOk(sb, proj, ['delegate', '--contract', contractFile, '--tier', 'heavy'], `delegate ${taskId}`);
    const reportAbs = path.join(proj, '.maestro', 'evidence', '01', taskId, 'report.md');
    fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
    mission.nativeWrite(sb, proj, reportAbs, report || '# Report ' + taskId + '\nThe implementer report.\n', 'implementer-' + taskId);
    runOk(sb, proj, ['task', 'returned', taskId, '--report', reportAbs], `task returned ${taskId}`);
  }
  const task = readTask(sb, proj, taskId);
  return { taskId, contractFile, contract: doc, contractRevision: task.contract.sha256, task };
}

// Register (or reuse) taskId and record the real review-gate artifacts: diff,
// verify and an independent review by reviewer-z. Returns the trusted binding
// the learning verify CLI resolves (tests/learning-owner.test.js
// prepareReviewedTask pattern).
function prepareReviewedTask(sb, proj, taskId) {
  ensureMission(sb, proj);
  const existing = readTask(sb, proj, taskId);
  if (!(existing && existing.review && existing.review.independent)) {
    if (!existing) registerTask(sb, proj, taskId);
    runOk(sb, proj, ['review', 'diff', taskId], `review diff ${taskId}`);
    runOk(sb, proj, ['review', 'verify', taskId], `review verify ${taskId}`);
    mission.recordProvenReview(sb, proj, taskId);
  }
  const task = readTask(sb, proj, taskId);
  const review = task.review.independent;
  return {
    taskId,
    contractRevision: task.contract.sha256,
    implementer: task.implementer,
    reviewer: review.reviewer,
    reviewDigest: review.sha256,
  };
}

// Record one architecture observation bound to a real reviewed task's current
// contract revision and stage a local proof file; verifyTaskLesson confirms it
// through that task's recorded independent review
// (tests/learning-owner.test.js seedVerified pattern).
function recordTaskLesson(sb, proj, task, key) {
  // Four materially different English causes inside the same architectural
  // violation (presentation code bypassing the application boundary), so a
  // normalized-cause deduplicator cannot merge these distinct occurrences.
  const variants = {
    ta: {
      cause:
        'The presentation controller constructed the persistence repository directly instead of calling the application service.',
      summary:
        'A presentation controller instantiated the persistence repository without the application service.',
    },
    tb: {
      cause:
        'A view model imported the database context to read lookup rows because no application service method existed.',
      summary:
        'A view model read lookup rows from the database context without an application service method.',
    },
    'ta-duplicate': {
      cause:
        'The request handler executed an inline persistence query to avoid adding an application service method.',
      summary:
        'A request handler ran an inline persistence query instead of calling the application service.',
    },
    tc: {
      cause:
        'A presentation component held a direct connection to the data store instead of delegating through the application boundary.',
      summary:
        'A presentation component opened a direct data store connection outside the application boundary.',
    },
  };
  const variant = variants[key];
  assert.ok(variant, `unknown task lesson fixture key: ${key}`);
  const obs = lessons.observation({
    eventId: `evt-${key}`,
    category: 'architecture',
    component: 'architecture',
    cause: variant.cause,
    correction: 'Route persistence access through the application service boundary.',
    prevention: 'Verify layered projects never reference persistence from presentation code.',
    summary: variant.summary,
    tags: ['architecture', 'layer', 'boundary'],
    technologies: ['node'],
    os: [...lessons.ALL_OS],
    contractRevision: task.contractRevision,
    attempt: 1,
    evidence: [lessons.digest(`observation:${key}`)],
  });
  const obsFile = writeJson(proj, `inputs/observation-${key}.json`, obs);
  const created = learningOk(sb, proj, ['record', '--file', obsFile]).lesson;
  assert.match(created.id, /^PL-/, 'a recorded lesson has a PL- id');
  assert.strictEqual(created.status, 'candidate', 'a recorded observation starts as a candidate');
  const proofRel = `evidence/proof-${key}.txt`;
  const proofText = `independent verification proof for ${key}\n`;
  writeFile(proj, proofRel, proofText);
  const proofFile = writeJson(proj, `inputs/proof-${key}.json`, {
    eventId: `verify-${key}`,
    verdict: 'pass',
    taskId: task.taskId,
    contractRevision: task.contractRevision,
    attempt: 1,
    evidence: [{ path: proofRel, sha256: lessons.sha256(proofText) }],
  });
  return { id: created.id, obsFile, proofFile };
}

function verifyTaskLesson(sb, proj, lesson, key) {
  const verified = learningOk(sb, proj, ['verify', lesson.id, '--file', lesson.proofFile]).lesson;
  assert.strictEqual(verified.status, 'confirmed', `the ${key} lesson is confirmed by its independent review`);
  return verified;
}

function appendRecord(store, sb, proj, scope, record) {
  const handle = store.open({ scope, projectRoot: proj, home: sb.home });
  const { id } = handle.append(record);
  handle.close();
  return id;
}

function applicableRecord(overrides = {}) {
  return lessons.record({
    title: 'Use the shared retry helper for a busy file rename EPERM',
    category: 'implementation',
    description: 'A busy file rename fails with EPERM when another process holds the target file open; retry the rename with a short backoff.',
    cause: 'Another process held the target file open during the busy rename EPERM.',
    correction: 'Use the shared retry helper to retry the busy file rename EPERM after a short backoff.',
    prevention: 'Use the shared retry helper for every busy file rename in src/util.js.',
    tags: ['rename', 'busy', 'EPERM', 'retry', 'helper'],
    technologies: ['node'],
    os: [platformOs()],
    components: ['fsx'],
    status: 'approved',
    evidence: [lessons.digest('workflow:default')],
    ...overrides,
  });
}

// The lesson section of a brief: heading through the next `## ` heading (or
// the end of the brief).
function lessonsSection(brief, label) {
  const heading = /^##(?:\s+\d+\.)?\s+Relevant engineering lessons\b[^\n]*$/im.exec(brief);
  assert.ok(heading, `${label}: brief.md carries a "Relevant engineering lessons" section:\n${brief.slice(0, 1200)}`);
  const rest = brief.slice(heading.index);
  const next = /^##\s/m.exec(rest.slice(heading[0].length));
  return next ? rest.slice(0, heading[0].length + next.index) : rest;
}

// A fake relay in the sandbox HOME (outside the project) for the CLI route.
function layRelay(sb) {
  const relayRoot = sb.path('relay-fixture');
  const dest = path.join(relayRoot, 'skills', 'kimi-delegate', 'scripts', 'relay.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(fx.REPO_ROOT, 'tests', 'fixtures', 'fake-relay', 'ok.mjs'), dest);
  return relayRoot;
}

// --- the tests ---------------------------------------------------------------

test('1. native and CLI delegation briefs share the same bounded lessons section and leave the contract unchanged', () => {
  withSandbox('workflow-brief', (sb) => {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    const proj = sb.project('brief-parity');
    fs.writeFileSync(
      path.join(proj, 'package.json'),
      `${JSON.stringify({ name: 'node-app', engines: { node: '22.x' }, dependencies: {} }, null, 2)}\n`,
    );
    ensureMission(sb, proj);

    const projectId = appendRecord(
      store,
      sb,
      proj,
      'project',
      applicableRecord({ evidence: [lessons.digest('workflow:brief-project')] }),
    );
    const globalId = appendRecord(
      store,
      sb,
      proj,
      'global',
      applicableRecord({
        title: 'Retry busy file rename EPERM with the shared retry helper',
        evidence: [lessons.digest('workflow:brief-global')],
      }),
    );
    const objective = 'Implement src/util.js using the shared retry helper for a busy file rename EPERM.';
    const context = 'A busy rename fails with EPERM when another process holds the target file open; retry the rename with a short backoff.';

    const nativeTask = registerTask(sb, proj, 't-native', { patch: { objective, context } });
    const nativeBrief = fs.readFileSync(
      path.join(proj, '.maestro', 'evidence', '01', 't-native', 'brief.md'),
      'utf8',
    );

    const cliDoc = contractDoc('t-cli', { objective, context });
    const cliContract = writeJson(proj, 'inputs/contract-t-cli.json', cliDoc);
    runOk(sb, proj, ['task', 'add', '01', 't-cli', '--contract', cliContract], 'task add t-cli');
    const relayRoot = layRelay(sb);
    const cliRes = sb.run(
      ['-d', 'delegate', '--contract', cliContract, '--tier', 'heavy', '--cli', 'kimi'],
      { cwd: proj, env: { MAESTRO_RELAY_ROOT: relayRoot } },
    );
    assert.strictEqual(
      cliRes.status,
      0,
      `the CLI route delegate must complete with the fake relay (got ${cliRes.status}): ${cliRes.stdout}${cliRes.stderr}`,
    );
    const cliBrief = fs.readFileSync(
      path.join(proj, '.maestro', 'evidence', '01', 't-cli', 'brief.md'),
      'utf8',
    );

    const nativeSection = lessonsSection(nativeBrief, 'native');
    const cliSection = lessonsSection(cliBrief, 'cli');
    assert.strictEqual(
      nativeSection,
      cliSection,
      'native and CLI delegation briefs render the exact same relevant lessons section',
    );
    const body = nativeSection.slice(nativeSection.indexOf('\n') + 1);
    assert.match(body, /\bPROJECT LESSONS\b/i, 'the section labels project lessons');
    assert.match(body, /\bGLOBAL LESSONS\b/i, 'the section labels global lessons');
    assert.ok(body.includes(projectId), 'the project lesson id is included in the brief');
    assert.ok(body.includes(globalId), 'the global lesson id is included in the brief');
    assert.match(body, /approved/i, 'the lesson status is shown');
    assert.ok(
      Buffer.byteLength(body, 'utf8') <= 2048,
      `the rendered lessons text stays within 2,048 UTF-8 bytes (got ${Buffer.byteLength(body, 'utf8')})`,
    );

    // The nine-field contract and the stored contract.json are untouched.
    const stored = JSON.parse(
      fs.readFileSync(path.join(proj, '.maestro', 'evidence', '01', 't-native', 'contract.json'), 'utf8'),
    );
    assert.deepStrictEqual(stored, nativeTask.contract, 'the stored contract.json equals the validated contract');
    const cliStored = JSON.parse(
      fs.readFileSync(path.join(proj, '.maestro', 'evidence', '01', 't-cli', 'contract.json'), 'utf8'),
    );
    assert.deepStrictEqual(cliStored, cliDoc, 'the CLI route stores the same unchanged contract');
    const check = sb.run(['contract', 'check', nativeTask.contractFile, '--tier', 'heavy'], { cwd: proj });
    assert.strictEqual(check.status, 0, `the unchanged contract still validates (stderr: ${check.stderr})`);
    assert.ok(!JSON.stringify(stored).includes(projectId), 'learning content never enters the contract');
  });
});

test('2. failed verification and rework capture one English candidate; only a distinct pass review confirms it; raw claims are refused', () => {
  withSandbox('workflow-capture', (sb) => {
    const proj = sb.project('capture-project');
    ensureMission(sb, proj);
    writeFile(
      proj,
      'verify-task.js',
      [
        "'use strict';",
        "const fs = require('node:fs');",
        "if (!fs.existsSync('fixed.txt')) {",
        "  process.stderr.write('VERIFY-RAW-CANARY-9c1\\n');",
        '  process.exit(1);',
        '}',
        'process.exit(0);',
        '',
      ].join('\n'),
    );
    const verifyCommand = `"${process.execPath}" verify-task.js`;
    const task = registerTask(sb, proj, 't1', {
      patch: {
        objective: 'Make the verification command pass for src/util.js.',
        verification: [verifyCommand],
      },
      report: '# Report t1\n\nREPORT-CLAIM-CANARY-4b2: I verified the fix independently.\nVerdict: pass\n',
    });
    const storeDir = path.join(proj, '.maestro', 'learning');

    runOk(sb, proj, ['review', 'diff', 't1'], 'review diff t1');
    const failed = sb.run(['review', 'verify', 't1'], { cwd: proj });
    assert.strictEqual(failed.status, 3, `the failing verification exits 3 (got ${failed.status}): ${failed.stderr}`);

    const created = learningOk(sb, proj, ['list', '--project']);
    assert.strictEqual(created.lessons.length, 1, 'a failed verification records one project candidate automatically');
    const lessonId = created.lessons[0].id;
    assert.match(lessonId, /^PL-/, 'the captured lesson carries a PL- id');
    assert.strictEqual(created.lessons[0].status, 'candidate', 'automatic capture starts as a candidate');
    const shown = learningOk(sb, proj, ['show', lessonId]).lesson;
    assert.strictEqual(shown.status, 'candidate');
    assert.ok(shown.title && shown.correction && shown.prevention, 'the candidate carries English template prose');
    assert.ok(!ARABIC_RE.test(JSON.stringify(shown)), 'stored lesson prose is English-only');
    assert.ok(
      Array.isArray(shown.evidence) && shown.evidence.length > 0 &&
        shown.evidence.every((e) => e && e.kind === 'digest' && /^[0-9a-f]{64}$/.test(e.sha256)),
      'evidence references are opaque digests only',
    );
    assert.strictEqual(shown.verifications, 0, 'no verification is counted yet');

    // Raw claims: unknown claim fields and self-claimed proofs are refused
    // without changing the store.
    const beforeClaims = fingerprint(storeDir);
    const claimFile = writeJson(proj, 'inputs/claim.json', {
      ...lessons.observation({ eventId: 'evt-raw-claim' }),
      rawReport: 'REPORT-CLAIM-CANARY-4b2',
    });
    const claimRes = learningRefuse(sb, proj, ['record', '--file', claimFile], { code: 'LEARNING_INVALID' });
    assert.ok(!`${claimRes.stdout}${claimRes.stderr}`.includes('REPORT-CLAIM-CANARY-4b2'), 'a refused raw claim is not echoed');
    const forgedProof = writeJson(proj, 'inputs/forged-proof.json', {
      eventId: 'verify-claim-1',
      verdict: 'pass',
      taskId: 't1',
      contractRevision: task.contractRevision,
      attempt: 1,
      implementer: 'kimi',
      reviewer: 'reviewer-z',
      evidence: [lessons.digest('workflow:forged-claim')],
    });
    const forgedRes = learningRefuse(sb, proj, ['verify', lessonId, '--file', forgedProof], { code: 'LEARNING_INVALID' });
    assert.match(
      `${forgedRes.stdout}${forgedRes.stderr}`,
      /review|independ/i,
      'the refusal names the missing trusted independent review binding',
    );
    assert.deepStrictEqual(fingerprint(storeDir), beforeClaims, 'refused raw claims change no learning state');
    assert.strictEqual(learningOk(sb, proj, ['show', lessonId]).lesson.status, 'candidate', 'raw claims never confirm');

    // A failed independent review records the round so task rework is legal;
    // it is not a confirmation.
    const failReview = writeFile(
      proj,
      'inputs/review-fail.md',
      [
        'Verdict: fail',
        '',
        '| ID | Severity | Blocking | File:line | Evidence | Required fix |',
        '|---|---|---|---|---|---|',
        '| F1 | major | yes | src/util.js:1 | verify.log | fix the failing verification |',
        '',
        'REVIEW-FAIL-CANARY-6d4',
        '',
      ].join('\n'),
    );
    runOk(
      sb,
      proj,
      ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', failReview],
      'review independent fail verdict',
    );
    assert.notStrictEqual(
      learningOk(sb, proj, ['show', lessonId]).lesson.status,
      'confirmed',
      'a failing review verdict does not confirm the lesson',
    );

    // Rework with a non-English orchestrator reason: no duplicate lesson and
    // no raw reason text in the learning store.
    const reason = `REWORK-REASON-CANARY-1e9 ${'أصلح الخطأ في التحقق'}`;
    runOk(sb, proj, ['task', 'rework', 't1', '--reason', reason], 'task rework t1');
    assert.strictEqual(
      learningOk(sb, proj, ['list', '--project']).lessons.length,
      1,
      'rework correlates the round instead of creating a duplicate lesson',
    );
    assert.ok(!anyFileContains(storeDir, 'REWORK-REASON-CANARY-1e9'), 'the raw rework reason is never stored');
    assert.ok(!anyFileMatches(storeDir, (text) => ARABIC_RE.test(text)), 'the learning store stays English-only');

    // Fix, re-delegate, and pass verification: still no confirmation until a
    // distinct independent review passes.
    writeFile(proj, 'fixed.txt', 'fixed\n');
    runOk(sb, proj, ['delegate', '--contract', task.contractFile, '--tier', 'heavy'], 're-delegate t1');
    writeFile(
      proj,
      '.maestro/evidence/01/t1/report.md',
      '# Report t1\n\nREPORT-CLAIM-CANARY-4b2: the failing verification was fixed.\n',
    );
    runOk(
      sb,
      proj,
      ['task', 'returned', 't1', '--report', path.join(proj, '.maestro', 'evidence', '01', 't1', 'report.md')],
      'task returned t1 (round 2)',
    );
    runOk(sb, proj, ['review', 'diff', 't1'], 'review diff t1 (round 2)');
    runOk(sb, proj, ['review', 'verify', 't1'], 'review verify t1 (round 2)');
    const afterPass = learningOk(sb, proj, ['show', lessonId]).lesson;
    assert.strictEqual(afterPass.status, 'candidate', 'a passing verification alone does not confirm');
    assert.strictEqual(afterPass.verifications, 0, 'a passing verification without independent review adds no verification');

    const passReview = writeFile(
      proj,
      'inputs/review-pass.md',
      [
        'Verdict: pass',
        '',
        '| ID | Severity | Blocking | File:line | Evidence | Required fix |',
        '|---|---|---|---|---|---|',
        '| F1 | major | no | src/util.js:1 | verify.log | none |',
        '',
        'REVIEW-PASS-CANARY-7a3',
        '',
      ].join('\n'),
    );
    const selfReview = sb.run(
      ['review', 'independent', 't1', '--reviewer', 'kimi', '--report', passReview],
      { cwd: proj },
    );
    assert.strictEqual(selfReview.status, 3, 'the implementer cannot review its own task');
    assert.match(selfReview.stderr, /REVIEWER_NOT_INDEPENDENT/, 'the self-review refusal is typed');
    assert.strictEqual(
      learningOk(sb, proj, ['show', lessonId]).lesson.status,
      'candidate',
      'a refused self-review confirms nothing',
    );

    runOk(
      sb,
      proj,
      ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', failReview],
      'review independent fail verdict (round 2)',
    );
    assert.notStrictEqual(
      learningOk(sb, proj, ['show', lessonId]).lesson.status,
      'confirmed',
      'a distinct reviewer with a failing verdict does not confirm',
    );

    runOk(
      sb,
      proj,
      ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', passReview],
      'review independent pass verdict (round 2)',
    );
    const confirmed = learningOk(sb, proj, ['show', lessonId]).lesson;
    assert.strictEqual(confirmed.status, 'confirmed', 'a distinct passing independent review confirms the correlated lesson');
    assert.ok(confirmed.verifications >= 1, 'the measured verification count rises');
    assert.strictEqual((confirmed.outcomes && confirmed.outcomes.applied) || 0, 0, 'confirmation never infers application');

    const check = learningOk(sb, proj, ['check', '--project']);
    assert.deepStrictEqual(check.problems, [], 'the project store verifies after the workflow capture');
    assert.strictEqual(learningOk(sb, proj, ['list', '--project']).lessons.length, 1, 'still exactly one correlated lesson');

    for (const needle of [
      'VERIFY-RAW-CANARY-9c1',
      'REPORT-CLAIM-CANARY-4b2',
      'REVIEW-FAIL-CANARY-6d4',
      'REVIEW-PASS-CANARY-7a3',
    ]) {
      assert.ok(!anyFileContains(storeDir, needle), `raw evidence text is never stored (${needle})`);
    }
    const passTask = readTask(sb, proj, 't1');
    const reviewDigest = passTask.review.independent.sha256;
    assert.ok(anyFileContains(storeDir, reviewDigest), 'the trusted independent review digest is stored as evidence');
  });
});

test('3. brief inclusion records retrieved and included separately and never infers application', () => {
  withSandbox('workflow-outcomes', (sb) => {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    const proj = sb.project('outcome-project');
    fs.writeFileSync(
      path.join(proj, 'package.json'),
      `${JSON.stringify({ name: 'node-app', engines: { node: '22.x' }, dependencies: {} }, null, 2)}\n`,
    );
    ensureMission(sb, proj);
    const lessonId = appendRecord(
      store,
      sb,
      proj,
      'project',
      applicableRecord({ status: 'confirmed', evidence: [lessons.digest('workflow:outcome')] }),
    );
    const objective = 'Implement src/util.js using the shared retry helper for a busy file rename EPERM.';
    const context = 'A busy rename fails with EPERM when another process holds the target file open; retry the rename with a short backoff.';
    registerTask(sb, proj, 't1', { patch: { objective, context } });
    const brief = fs.readFileSync(path.join(proj, '.maestro', 'evidence', '01', 't1', 'brief.md'), 'utf8');
    assert.ok(brief.includes(lessonId), 'the delegated brief includes the applicable lesson');

    const afterBrief = learningOk(sb, proj, ['show', lessonId]).lesson;
    assert.ok(afterBrief.outcomes && typeof afterBrief.outcomes === 'object', 'learning show reports measured outcomes');
    assert.ok(afterBrief.outcomes.retrieved >= 1, 'retrieval is recorded as its own outcome');
    assert.ok(afterBrief.outcomes.included >= 1, 'brief inclusion is recorded as its own outcome');
    assert.strictEqual(afterBrief.outcomes.applied, 0, 'retrieval and inclusion never imply application');

    const passReview = writeFile(
      proj,
      'inputs/review-pass.md',
      'Verdict: pass\n\n| ID | Severity | Blocking | File:line | Evidence | Required fix |\n|---|---|---|---|---|---|\n| F1 | minor | no | src/util.js:1 | diff.patch | none |\n',
    );
    runOk(sb, proj, ['review', 'diff', 't1'], 'review diff t1');
    runOk(sb, proj, ['review', 'verify', 't1'], 'review verify t1');
    runOk(
      sb,
      proj,
      ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', passReview],
      'review independent t1',
    );
    const afterReview = learningOk(sb, proj, ['show', lessonId]).lesson;
    assert.strictEqual(afterReview.outcomes.applied, 0, 'a completed review still never infers application');
    assert.strictEqual(afterReview.status, 'confirmed', 'the seeded lesson keeps its status');

    const applied = learningOk(sb, proj, ['outcome', lessonId, 'applied']).lesson;
    assert.strictEqual(applied.outcomes.applied, 1, 'an explicit applied outcome is counted once');
    assert.strictEqual(
      learningOk(sb, proj, ['show', lessonId]).lesson.outcomes.applied,
      1,
      'learning show reflects the explicit application',
    );
  });
});

test('4. three distinct verified task occurrences yield a pending setup preview; only explicit owner ADR steps change setup and global stays untouched', () => {
  withSandbox('workflow-setup', (sb) => {
    const proj = sb.project('setup-project');
    ensureMission(sb, proj);
    runOk(sb, proj, ['setup', 'init', '--mode', 'greenfield'], 'maestro setup init');
    const setupDir = path.join(proj, '.maestro', 'setup');
    const globalDir = path.join(sb.home, 'learning');
    const docsOnly = (dir) => {
      const all = fingerprint(dir);
      return Object.fromEntries(Object.entries(all).filter(([name]) => /^0[1-9]-.*\.md$/.test(name) || name === 'INDEX.md'));
    };

    // Two real independently reviewed tasks, each confirming its own lesson:
    // fewer than three distinct verified task occurrences.
    const taskA = prepareReviewedTask(sb, proj, 'ta');
    const lessonA = recordTaskLesson(sb, proj, taskA, 'ta');
    verifyTaskLesson(sb, proj, lessonA, 'ta');
    const taskB = prepareReviewedTask(sb, proj, 'tb');
    const lessonB = recordTaskLesson(sb, proj, taskB, 'tb');
    verifyTaskLesson(sb, proj, lessonB, 'tb');
    const below = learningOk(sb, proj, ['suggest', '--architecture']);
    assert.ok(Array.isArray(below.suggestions), 'learning suggest returns a suggestions array');
    assert.strictEqual(
      below.suggestions.length,
      0,
      'fewer than three distinct verified task occurrences yield no suggestion',
    );

    // A duplicate occurrence: a second confirmed lesson verified by task A
    // still counts as one distinct task, so three confirmed lessons do not trigger.
    const duplicate = recordTaskLesson(sb, proj, taskA, 'ta-duplicate');
    verifyTaskLesson(sb, proj, duplicate, 'ta-duplicate');
    const duplicated = learningOk(sb, proj, ['suggest', '--architecture']);
    assert.strictEqual(
      duplicated.suggestions.length,
      0,
      'a duplicate task occurrence never counts as a third distinct verified task',
    );

    // An unverified occurrence: task C is independently reviewed, but its
    // recorded lesson stays a candidate until the proof confirms it.
    const taskC = prepareReviewedTask(sb, proj, 'tc');
    const lessonC = recordTaskLesson(sb, proj, taskC, 'tc');
    const unverified = learningOk(sb, proj, ['suggest', '--architecture']);
    assert.strictEqual(
      unverified.suggestions.length,
      0,
      'an unverified candidate lesson yields no suggestion',
    );

    verifyTaskLesson(sb, proj, lessonC, 'tc');

    const setupBefore = fingerprint(setupDir);
    const docsBefore = docsOnly(setupDir);
    const globalBefore = fingerprint(globalDir);
    const suggested = learningOk(sb, proj, ['suggest', '--architecture']);
    assert.ok(suggested.suggestions.length >= 1, 'three distinct verified task occurrences produce a suggestion');
    const suggestion = suggested.suggestions.find(
      (s) => Array.isArray(s.evidenceIds) && s.evidenceIds.includes(lessonC.id),
    );
    assert.ok(suggestion, `a suggestion cites the verified lesson ids: ${JSON.stringify(suggested.suggestions)}`);
    assert.strictEqual(suggestion.status, 'pending', 'a suggestion is a pending project-local preview');
    assert.ok(typeof suggestion.id === 'string' && suggestion.id.length > 0, 'the suggestion has an id');
    assert.ok(typeof suggestion.target === 'string' && suggestion.target.length > 0, 'the suggestion names a setup target');
    assert.ok(suggestion.occurrences >= 3, 'the suggestion counts at least three distinct verified occurrences');
    assert.ok(
      Array.isArray(suggestion.evidenceIds) && suggestion.evidenceIds.length >= 3,
      'the preview cites the supporting lesson ids',
    );
    assert.ok(
      suggestion.evidenceIds.includes(lessonB.id) &&
        (suggestion.evidenceIds.includes(lessonA.id) || suggestion.evidenceIds.includes(duplicate.id)) &&
        suggestion.evidenceIds.includes(lessonC.id),
      'the preview cites supporting evidence from each of the three distinct verified tasks',
    );
    const nonEmpty = (v) =>
      (typeof v === 'string' && v.trim() !== '') ||
      (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.trim() !== ''));
    for (const field of ['mistake', 'cause', 'constraint', 'benefits', 'downsides', 'alternatives', 'consequences']) {
      assert.ok(nonEmpty(suggestion[field]), `the preview states ${field}: ${JSON.stringify(suggestion)}`);
    }
    assert.deepStrictEqual(fingerprint(setupDir), setupBefore, 'a suggestion never edits or creates setup files');
    assert.deepStrictEqual(docsOnly(setupDir), docsBefore, 'no architecture document is edited');
    assert.deepStrictEqual(fingerprint(globalDir), globalBefore, 'a setup suggestion never writes the global store');

    const adrNew = sb.run(
      ['setup', 'adr', 'new', 'Require application boundary for persistence', '--status', 'proposed', '--domain', 'architecture'],
      { cwd: proj, json: true },
    );
    assert.strictEqual(adrNew.status, 0, `setup adr new exits 0 (stderr: ${adrNew.stderr})`);
    assert.strictEqual(adrNew.json.status, 'proposed', 'the ADR starts proposed');
    const adrId = adrNew.json.id;
    assert.match(adrId, /^ADR-\d{3}$/, 'an ADR id is assigned');
    assert.deepStrictEqual(docsOnly(setupDir), docsBefore, 'proposing an ADR never edits architecture docs 01-09');
    assert.deepStrictEqual(fingerprint(globalDir), globalBefore, 'the explicit ADR proposal never writes global');

    const adrApprove = sb.run(
      ['setup', 'adr', 'approve', adrId, '--by', 'owner', '--note', 'accepted after reviewing the learning suggestion preview'],
      { cwd: proj, json: true },
    );
    assert.strictEqual(adrApprove.status, 0, `setup adr approve exits 0 (stderr: ${adrApprove.stderr})`);
    assert.strictEqual(adrApprove.json.status, 'accepted', 'the explicit owner step accepts the ADR');
    assert.deepStrictEqual(docsOnly(setupDir), docsBefore, 'learning never edits protected architecture documents');
    assert.deepStrictEqual(fingerprint(globalDir), globalBefore, 'the accepted setup decision never writes the global store');
    const adrList = sb.run(['setup', 'adr', 'list'], { cwd: proj, json: true });
    assert.strictEqual(adrList.status, 0, `setup adr list exits 0 (stderr: ${adrList.stderr})`);
    const recorded = Array.isArray(adrList.json) ? adrList.json.find((entry) => entry.id === adrId) : null;
    assert.ok(recorded && recorded.status === 'accepted', `the explicit owner flow records the accepted ADR: ${adrList.stdout}`);
  });
});

test('5. the four companion skills name the shared learning mechanism and the English-only rule', () => {
  withSandbox('workflow-skills', () => {
    const files = [
      'SKILL.md',
      'skills/maestro-review/SKILL.md',
      'skills/maestro-test/SKILL.md',
      'skills/maestro-setup/SKILL.md',
    ];
    for (const rel of files) {
      const text = fs.readFileSync(path.join(fx.REPO_ROOT, rel), 'utf8');
      assert.match(
        text,
        /maestro\s+learning|maestro_memory_search/,
        `${rel} names the shared learning CLI or MCP mechanism`,
      );
      assert.match(text, /english/i, `${rel} states that stored learning prose is English-only`);
    }
  });
});
