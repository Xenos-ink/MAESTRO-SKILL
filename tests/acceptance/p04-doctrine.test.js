'use strict';

// PHASE-01 t3 — acceptance tests for PHASE-04 (intent, goal, planning and
// delegation doctrine): proposals P1-P12 of .maestro/session/analysis/
// a2-doctrine.md, with the gate strictness of decision D-001 (Q-01 option C:
// `maestro goal check` is a hard gate on `state transition goal_defined` and
// on `plan submit`; the review `Verdict:` line is advisory, so nothing here
// makes `review independent` refuse a verdict-less report). Written
// test-first: each test fails on the current code for the proposal it names
// and passes once phase 04 lands.
//
// Channels: CLI tests spawn bin/maestro.js in a temp project with a temp
// MAESTRO_HOME (runCli/mkProject/withHome of tests/helpers.js), as in
// tests/review.test.js; a gate refusal is exit 3 with the code word on
// stderr. Doctrine tests are static reads of SKILL.md, references/ and
// templates/, as in tests/doctrine.test.js. Names pinned are the ones
// a2-doctrine.md fixes: GOAL_INVALID, GOAL_UNTRACED, the templates/GOAL.md
// headings, SC-NN ids, `## Goal criteria`, "Why this task exists",
// `## Report format` and its four sections, summary.md, REVIEW-BRIEF.md,
// `Verdict:`, BRIEF.md, "Decision it serves", "Depends on".
//
// The walk fixtures (GOAL, PLAN, PHASE) are already in the phase-04 shape
// (GOAL sections, SC-01, `## Goal criteria`), so they pass the hard gate once
// it lands and only the asserted behaviour decides each test.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');
const GOAL_REL = '.maestro/project/GOAL.md';

const GOAL_SECTIONS = [
  'Request',
  'Intent',
  'End result',
  'Problem',
  'What exists now',
  'Constraints',
  'Must not be touched',
  'Success criteria',
];

const RUNNABLE_SC = ['- SC-01: `node -e "process.exit(0)"` exits 0'];

const SECTION_BODY = {
  Request: 'Write the demo util module.',
  Intent: '- Literal ask: write src/util.js.\n- Underlying need: the phase 01 test passes.\n- Assumptions: none — demo project.',
  'End result': 'src/util.js exists and its test passes.',
  Problem: 'There is no util module.',
  'What exists now': 'An empty repository.',
  Constraints: '- Node >= 18; no new dependencies.',
  'Must not be touched': '- package.json',
};

// A GOAL.md in the a2 P3 shape. omit drops one section; criteria replaces the
// success-criteria items. The constraints heading carries a suffix on purpose
// (P3: heading match is a case-insensitive prefix).
function goalText({ omit = null, criteria = RUNNABLE_SC } = {}) {
  const out = ['# GOAL — demo', ''];
  for (const name of GOAL_SECTIONS) {
    if (name === omit) continue;
    out.push(name === 'Constraints' ? '## Constraints (non-negotiable)' : `## ${name}`);
    out.push(name === 'Success criteria' ? criteria.join('\n') : SECTION_BODY[name], '');
  }
  return out.join('\n');
}

const OBJECTIVE = 'Prove the phase lifecycle end to end.';

// goalCriteria: list of `- SC-NN` lines, or null for no `## Goal criteria`.
function phaseText(goalCriteria) {
  const out = ['# PHASE-01 — Demo phase', '', '## Objective', OBJECTIVE, ''];
  if (goalCriteria) out.push('## Goal criteria', ...goalCriteria, '');
  out.push(
    '## Scope', '- src/util.js', '',
    '## Out of scope', '- everything else', '',
    '## Owned files', '- src/util.js', '',
    '## Acceptance tests', '- acceptance/phase-01.test.js', '',
    '## Verification commands', '- node acceptance/phase-01.test.js', '',
    '## Atomic tasks', '- t1: make the acceptance test pass', '',
    '## Evidence', '- .maestro/evidence/01/', '',
  );
  return out.join('\n');
}

const PLAN_TEXT = [
  '# PLAN', '',
  '## Objective', 'Ship the demo util.', '',
  '## Assumptions', '- Node >= 18 is available.', '',
  '## Non-goals', '- No publishing.', '',
  '## Architecture', '- One module, src/util.js.', '',
  '## Phases index', '- PHASE-01 — Demo phase — SC-01 — depends on none — acceptance/phase-01.test.js', '',
  '## Risks', '- none known — retired by PHASE-01', '',
  '## Verification strategy', '- node acceptance/phase-01.test.js', '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';
const ACCEPTANCE_TEST_TEXT = "'use strict';\nrequire('node:assert').ok(true);\n";
const NATIVE_REPORT_TEXT = '# Report t1\n\nThe implementer report.\n';
const REVIEW_REPORT_TEXT = '# Independent review of t1\n\nNo critical findings.\n';

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `${what} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function assertRefused(res, code, detail) {
  assert.strictEqual(res.status, 3, `expected exit 3 ${code} (got ${res.status}); stdout: ${res.stdout} stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes(code), `stderr names ${code}: ${res.stderr}`);
  if (detail) assert.match(res.stderr, detail, `stderr names ${detail}: ${res.stderr}`);
}

const goalFile = (root) => path.join(root, '.maestro', 'project', 'GOAL.md');

// init; write GOAL.md; state -> planning (goal_defined needs a passing goal).
function walkToPlanning(root, env, goal = goalText()) {
  runOk(root, env, ['init'], 'maestro init');
  write(goalFile(root), goal);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'walk'], `state -> ${to}`);
  }
  write(path.join(root, '.maestro', 'project', 'PLAN.md'), PLAN_TEXT);
  write(path.join(root, '.maestro', 'project', 'QUESTIONS.md'), QUESTIONS_TEXT);
}

function registerPhase(root, env, goalCriteria) {
  write(path.join(root, 'PHASE-01.md'), phaseText(goalCriteria));
  write(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
}

// Full walk to executing with phase 01 in_progress; the phase cites SC-01
// and is registered before `plan submit`, which checks the trace (P4).
function walkToPhaseStarted(root, env) {
  walkToPlanning(root, env);
  registerPhase(root, env, ['- SC-01']);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function delegate(root, env, contractFile) {
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'maestro delegate t1');
  return fs.readFileSync(path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md'), 'utf8');
}

const goalCheck = (root, env) => runCli(['goal', 'check', GOAL_REL], { cwd: root, env });

// --- static doctrine helpers (as in tests/doctrine.test.js) ---------------------

function readRepoFile(rel) {
  try {
    return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`file missing: ${rel} (phase 04 has not landed yet)`);
    throw err;
  }
}

function paragraphs(text) {
  return text.split(/\n[ \t]*\n+/).map((p) => p.trim()).filter((p) => p !== '');
}

// Blocks between markdown headings (## to ####), heading line included.
function headingBlocks(text) {
  return text.split(/\n(?=#{2,4}\s)/);
}

// Body lines of the `## <heading>` section (case-insensitive prefix match).
function section(text, heading) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^##\\s+${heading}`, 'i').test(l));
  if (at === -1) return null;
  const end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
  return lines.slice(at + 1, end === -1 ? undefined : end).join('\n');
}

const h2Headings = (text) => [...text.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) => m[1]);

// === P1 — intent capture ========================================================

test('P1: lifecycle.md step 2 captures the intent (literal ask, underlying need, assumptions with three dispositions)', () => {
  const lifecycle = readRepoFile('references/lifecycle.md');
  const words = ['literal ask', 'underlying need', 'assumption', 'ask now', 'QUESTIONS.md', 'decide'];
  const hit = headingBlocks(lifecycle).find((b) => words.every((w) => b.toLowerCase().includes(w.toLowerCase())));
  assert.ok(hit, `no heading block of references/lifecycle.md names all of: ${words.join(', ')}`);
});

test('P1/P3: SKILL.md lifecycle row 2 writes GOAL.md from templates/GOAL.md and runs `maestro goal check`', () => {
  const row = readRepoFile('SKILL.md').split(/\r?\n/).find((l) => /^\|\s*2\s*\|/.test(l));
  assert.ok(row, 'SKILL.md has no lifecycle table row 2');
  assert.ok(row.includes('templates/GOAL.md'), `row 2 must name templates/GOAL.md: ${row}`);
  assert.ok(row.includes('maestro goal check'), `row 2 must name \`maestro goal check\`: ${row}`);
});

// === P2 — non-English requests ===================================================

test('P2: SKILL.md has the language rule (user language, request verbatim, headings and markers stay English)', () => {
  const hit = paragraphs(readRepoFile('SKILL.md')).find((p) =>
    /language/i.test(p) && /verbatim/i.test(p) && /English/.test(p) && (/heading/i.test(p) || p.includes('**Why:**')),
  );
  assert.ok(hit, 'no SKILL.md paragraph names "language", "verbatim", "English" and the parsed headings/markers');
});

// === P3 — templates/GOAL.md and `maestro goal check` ===============================

test('P3: templates/GOAL.md has every required section and SC-NN criteria', () => {
  const tpl = readRepoFile('templates/GOAL.md');
  const headings = h2Headings(tpl).map((h) => h.toLowerCase());
  for (const name of GOAL_SECTIONS) {
    assert.ok(headings.some((h) => h.startsWith(name.toLowerCase())), `templates/GOAL.md lacks ## ${name} (has: ${headings.join(', ')})`);
  }
  assert.match(section(tpl, 'Success criteria') || '', /SC-\d\d/, 'templates/GOAL.md ## Success criteria shows SC-NN items');
});

test('P3: `maestro goal check` passes a complete GOAL.md (Constraints heading with a suffix)', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText());
    const res = goalCheck(root, env);
    assert.strictEqual(res.status, 0, `a valid GOAL.md passes (got ${res.status}); stderr: ${res.stderr}`);
  });
});

test('P3: `maestro goal check` refuses GOAL_INVALID for a missing section, naming it', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText({ omit: 'What exists now' }));
    assertRefused(goalCheck(root, env), 'GOAL_INVALID', /What exists now/);
  });
});

test('P3: `maestro goal check` refuses GOAL_INVALID for criteria without SC-NN ids', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText({ criteria: ['- `node -e "process.exit(0)"` exits 0'] }));
    assertRefused(goalCheck(root, env), 'GOAL_INVALID');
  });
});

test('P3: `maestro goal check` refuses GOAL_INVALID when no criterion is runnable', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText({ criteria: ['- SC-01: (manual) the owner reads the README'] }));
    assertRefused(goalCheck(root, env), 'GOAL_INVALID');
  });
});

test('P3 (D-001): `state transition goal_defined` refuses GOAL_INVALID for a GOAL.md that fails the check', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), '# Goal\n\nShip the demo per the approved goal.\n');
    assertRefused(runCli(['state', 'transition', 'goal_defined', '--reason', 'thin goal'], { cwd: root, env }), 'GOAL_INVALID');
    write(goalFile(root), goalText());
    runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'goal ok'], 'goal_defined with a passing GOAL.md');
  });
});

test('P3 (D-001): `plan submit` refuses GOAL_INVALID when GOAL.md no longer passes the check', () => {
  inProject((root, env) => {
    walkToPlanning(root, env);
    write(goalFile(root), goalText({ omit: 'Success criteria' }));
    assertRefused(runCli(['plan', 'submit'], { cwd: root, env }), 'GOAL_INVALID');
  });
});

test('P3/P4: references/cli.md documents `maestro goal check`, GOAL_INVALID and GOAL_UNTRACED', () => {
  const cli = readRepoFile('references/cli.md');
  for (const name of ['maestro goal check', 'GOAL_INVALID', 'GOAL_UNTRACED']) {
    assert.ok(cli.includes(name), `references/cli.md must name ${name}`);
  }
});

// === P4 — every phase traced to a goal criterion =====================================

test('P4: `maestro goal check` refuses GOAL_UNTRACED for a criterion no phase cites', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText({ criteria: [...RUNNABLE_SC, '- SC-02: `node -e "process.exit(0)"` still exits 0'] }));
    registerPhase(root, env, ['- SC-01']);
    assertRefused(goalCheck(root, env), 'GOAL_UNTRACED', /SC-02/);
  });
});

test('P4: `maestro goal check` refuses GOAL_UNTRACED for a phase with no `## Goal criteria`', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText());
    registerPhase(root, env, null);
    assertRefused(goalCheck(root, env), 'GOAL_UNTRACED', /PHASE-01|phase 01/i);
  });
});

test('P4: `maestro goal check` refuses GOAL_UNTRACED for a phase citing an unknown SC id, passes full coverage', () => {
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText());
    registerPhase(root, env, ['- SC-09']);
    assertRefused(goalCheck(root, env), 'GOAL_UNTRACED');
  });
  inProject((root, env) => {
    runOk(root, env, ['init'], 'maestro init');
    write(goalFile(root), goalText());
    registerPhase(root, env, ['- SC-01']);
    const res = goalCheck(root, env);
    assert.strictEqual(res.status, 0, `full coverage passes (got ${res.status}); stderr: ${res.stderr}`);
  });
});

test('P4 (D-001): `plan submit` refuses GOAL_UNTRACED when a criterion is cited by no phase', () => {
  inProject((root, env) => {
    walkToPlanning(root, env, goalText({ criteria: [...RUNNABLE_SC, '- SC-02: `node -e "process.exit(0)"` still exits 0'] }));
    registerPhase(root, env, ['- SC-01']);
    assertRefused(runCli(['plan', 'submit'], { cwd: root, env }), 'GOAL_UNTRACED', /SC-02/);
  });
});

test('P4: templates/PHASE.md has `## Goal criteria`; templates/PLAN.md phases index cites SC ids', () => {
  assert.ok(h2Headings(readRepoFile('templates/PHASE.md')).includes('Goal criteria'), 'templates/PHASE.md lacks ## Goal criteria');
  assert.match(section(readRepoFile('templates/PLAN.md'), 'Phases index') || '', /SC/, 'templates/PLAN.md ## Phases index must cite SC ids');
});

// === P5 / P6 — the brief carries the why and a fixed report format ==================

test('P5: the rendered brief has a "Why this task exists" section with the phase objective, its SC ids and GOAL.md', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'maestro task add t1');
    const brief = delegate(root, env, VALID_CONTRACT);
    assert.match(brief, /^##\s.*Why this task exists/m, `brief lacks the "Why this task exists" section:\n${brief}`);
    assert.ok(brief.includes(OBJECTIVE), `brief must carry the PHASE-01 objective:\n${brief}`);
    assert.ok(brief.includes('SC-01'), `brief must carry the goal criteria the phase serves:\n${brief}`);
    assert.ok(brief.includes(GOAL_REL), `brief must point at ${GOAL_REL}:\n${brief}`);
  });
});

test('P6: the rendered brief fixes the report sections and asks for summary.md', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'maestro task add t1');
    const brief = delegate(root, env, VALID_CONTRACT);
    assert.match(brief, /^##\s+Report format/m, `brief lacks ## Report format:\n${brief}`);
    for (const name of ['Changes', 'Verification', 'Assumptions made', 'Deviations and open issues']) {
      assert.match(brief, new RegExp(`^\\s*[-*]\\s*\\**${name}\\b`, 'm'), `brief must list the report section "${name}":\n${brief}`);
    }
    assert.ok(brief.includes('.maestro/evidence/01/t1/summary.md'), `brief must name the summary.md path:\n${brief}`);
  });
});

test('P6: SKILL.md native launch and delegation-tiers.md both name summary.md', () => {
  const launch = /^- Native launch[\s\S]*?(?=\n- |\n\s*\n)/m.exec(readRepoFile('SKILL.md'));
  assert.ok(launch, 'SKILL.md has no "- Native launch" item');
  assert.ok(launch[0].includes('summary.md'), `SKILL.md native launch must name summary.md:\n${launch[0]}`);
  assert.ok(readRepoFile('references/delegation-tiers.md').includes('summary.md'), 'delegation-tiers.md must name summary.md');
});

// === P7 — the rework brief carries this round's evidence ===========================

test("P7: the rework brief names this round's review.md, failed verify.log and diff.patch", () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
    doc.verification = ['node -e "process.exit(1)"'];
    const contractFile = path.join(root, 'contract-t1.json');
    write(contractFile, `${JSON.stringify(doc, null, 2)}\n`);
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'maestro task add t1');
    delegate(root, env, contractFile);
    const reportAbs = path.join(root, '.maestro', 'evidence', '01', 't1', 'report.md');
    write(reportAbs, NATIVE_REPORT_TEXT);
    runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs], 'maestro task returned t1');
    runOk(root, env, ['review', 'diff', 't1'], 'maestro review diff t1');
    const verify = runCli(['review', 'verify', 't1'], { cwd: root, env });
    assert.strictEqual(verify.status, 1, `the failing verification exits 1 (stderr: ${verify.stderr})`);
    // D-001: the Verdict line is advisory, so a verdict-less report is still recorded.
    write(path.join(root, 'review-t1.md'), REVIEW_REPORT_TEXT);
    runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', path.join(root, 'review-t1.md')], 'maestro review independent t1');
    runOk(root, env, ['task', 'rework', 't1', '--reason', 'verification fails'], 'maestro task rework t1');

    const brief = delegate(root, env, contractFile);
    assert.ok(brief.includes('verification fails'), `rework brief carries the reason:\n${brief}`);
    for (const rel of ['review.md', 'verify.log', 'diff.patch']) {
      assert.ok(brief.includes(`.maestro/evidence/01/t1/${rel}`), `rework brief must cite .maestro/evidence/01/t1/${rel}:\n${brief}`);
    }
  });
});

// === P8 — reviewer brief template =================================================

test('P8: templates/REVIEW-BRIEF.md has a Verdict line, a severity/blocking findings table and the final-audit SC table', () => {
  const tpl = readRepoFile('templates/REVIEW-BRIEF.md');
  assert.ok(tpl.includes('Verdict:'), 'REVIEW-BRIEF.md must have a `Verdict:` line');
  const header = tpl.split(/\r?\n/).find((l) => /^\s*\|/.test(l) && /severity/i.test(l) && /blocking/i.test(l));
  assert.ok(header, 'REVIEW-BRIEF.md must have a findings table with severity and blocking columns');
  for (const word of ['critical', 'diff.patch', 'verify.log', 'SC-']) {
    assert.ok(tpl.includes(word), `REVIEW-BRIEF.md must name ${word}`);
  }
  assert.ok(readRepoFile('references/review-gate.md').includes('templates/REVIEW-BRIEF.md'), 'review-gate.md must reference templates/REVIEW-BRIEF.md');
});

// === P9 — planning rules ==========================================================

test('P9: phases.md sizes and orders phases; PLAN.md risks name a phase; PHASE.md has "Depends on"', () => {
  const hit = paragraphs(readRepoFile('references/phases.md')).find((p) =>
    /risk/i.test(p) && /depend/i.test(p) && /\b(1\s*(-|–|to)\s*5|one to five)\b/i.test(p),
  );
  assert.ok(hit, 'no references/phases.md paragraph names risk, depends and a 1-5 task bound');
  assert.match(section(readRepoFile('templates/PLAN.md'), 'Risks') || '', /PHASE-/, 'templates/PLAN.md ## Risks must name the retiring PHASE-NN');
  assert.ok(readRepoFile('templates/PHASE.md').includes('Depends on'), 'templates/PHASE.md must have a "Depends on" line');
});

// === P10 — tier label =============================================================

test('P10: the heavy native subagent class says cheapest, not strongest', () => {
  const tiers = require(path.join(repoRoot, 'lib', 'delegation', 'tiers.js'));
  assert.doesNotMatch(tiers.SUBAGENT_CLASS.heavy, /strongest/i);
  assert.match(tiers.route('heavy', false).subagent, /cheapest/i);
});

// === P11 — context rule and the pre-plan brief template =============================

test('P11: templates/BRIEF.md exists; contract.md field 3 asks for paths and decision ids', () => {
  const tpl = readRepoFile('templates/BRIEF.md');
  assert.ok(tpl.includes('Decision it serves'), 'templates/BRIEF.md must have "Decision it serves"');
  assert.ok(tpl.includes('file:line'), 'templates/BRIEF.md must ask for file:line findings');
  const row = readRepoFile('references/contract.md').split(/\r?\n/).find((l) => /^\|\s*3\s*\|/.test(l));
  assert.ok(row, 'references/contract.md has no field 3 row');
  assert.ok(row.includes('D-') && /path/i.test(row), `contract.md row 3 must name paths and D-NNN ids: ${row}`);
});

// === P12 — template defects ========================================================

test('P12: templates/FINAL-REPORT.md says `maestro archive --reason final` performs reporting -> archived', () => {
  const tpl = readRepoFile('templates/FINAL-REPORT.md');
  assert.ok(tpl.includes('maestro archive --reason final'), 'FINAL-REPORT.md must name `maestro archive --reason final`');
  assert.match(tpl, /reporting\s*(->|→)\s*archived/, 'FINAL-REPORT.md must say archive performs reporting -> archived');
  for (const m of tpl.matchAll(/state transition archived/g)) {
    const before = tpl.slice(Math.max(0, m.index - 40), m.index);
    assert.match(before, /\b(never|not)\b/i, `FINAL-REPORT.md must not instruct a manual \`state transition archived\`: ...${before}${m[0]}`);
  }
});

test('P12: templates/CONTRACT.md example is a valid contract whose expected_output names report.md and summary.md', () => {
  const tpl = readRepoFile('templates/CONTRACT.md');
  const json = /```json\s*\n([\s\S]*?)```/.exec(tpl);
  assert.ok(json, 'templates/CONTRACT.md has a ```json example');
  const doc = JSON.parse(json[1]);
  require(path.join(repoRoot, 'lib', 'core', 'contract.js')).validate(doc);
  assert.match(doc.expected_output, /report\.md/, `expected_output must put the full report in report.md: ${doc.expected_output}`);
  assert.match(doc.expected_output, /summary\.md/, `expected_output must name summary.md: ${doc.expected_output}`);
});

test('P12: karpathy.md points at a GOAL.md heading that templates/GOAL.md has', () => {
  const headings = h2Headings(readRepoFile('templates/GOAL.md'));
  const lines = readRepoFile('references/karpathy.md').split(/\r?\n/).filter((l) => l.includes('GOAL.md'));
  const cited = lines.flatMap((l) => [...l.matchAll(/##\s+([A-Za-z][A-Za-z ]*[A-Za-z])/g)].map((m) => m[1]));
  assert.ok(cited.length > 0, `karpathy.md's GOAL.md mention names no ## heading: ${lines.join(' | ')}`);
  for (const name of cited) {
    assert.ok(headings.some((h) => h.toLowerCase().startsWith(name.toLowerCase())), `karpathy.md cites ## ${name}, not a templates/GOAL.md heading`);
  }
});
