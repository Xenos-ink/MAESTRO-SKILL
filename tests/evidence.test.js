'use strict';

// P4 — Bounded evidence retrieval (written before the code).
//
// CLI contract under test (master mission §6.4 partial retrieval, §7/P4):
//
//   maestro evidence record <task-id> --file <f> --as <name>
//       Records the file <f> as execution evidence named <name> under the
//       task's evidence directory .maestro/evidence/<phase>/<task>/.
//   maestro evidence show <task-id> [--full]
//       Default (partial retrieval): prints the evidence summary and the list
//       of recorded evidence file paths — AT MOST 20 lines of stdout — and
//       names the evidence paths (the string ".maestro/evidence" appears) and
//       the --as name of each recording. --full prints the recorded file
//       contents too, bounded: more than the default output for a large file,
//       but never more than 200 lines of stdout in total.
//
// The 500-line report proves the default stays bounded: if `evidence show`
// dumped the whole file, the <=20-line assertion fails; if --full did not
// print the content, the >20-line assertion fails.
//
// Each test walks a fresh temp project to state=executing with phase 01
// started and task t1 added (same walk as tests/phases.test.js, in the landed
// P2/P3 order: `plan approve` performs discussing->plan_approved itself,
// `plan freeze` performs plan_approved->plan_frozen itself, and
// `maestro phase new` runs BEFORE `plan freeze` so the phase file's sha256 is
// recorded — every step asserted exit 0 so a missing command fails the walk
// clearly).
//
// RED state: the P4 commands are not implemented yet, so the test fails
// inside the walk at the P4-owned `maestro phase new 01` ("unknown command
// \"phase\""); the P2/P3 steps before it already pass.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const validContractPath = path.resolve(__dirname, 'fixtures', 'contracts', 'valid.json');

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

function phaseFileText(acceptancePath) {
  return [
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
    `- ${acceptancePath}`,
    '',
    '## Verification commands',
    `- node ${acceptancePath}`,
    '',
    '## Atomic tasks',
    '- t1: make the acceptance test pass',
    '',
    '## Evidence',
    '- .maestro/evidence/01/',
    '',
  ].join('\n');
}

function writeFileIfMissing(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function runOk(root, env, args, what) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `walk: ${what} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, env));
}

function walkToPhaseStarted(root, env) {
  const projectDir = path.join(root, '.maestro', 'project');
  runOk(root, env, ['init'], 'maestro init');
  writeFileIfMissing(path.join(projectDir, 'GOAL.md'), GOAL_TEXT);
  runOk(root, env, ['state', 'transition', 'goal_defined', '--reason', 'walk'], 'state -> goal_defined');
  runOk(root, env, ['state', 'transition', 'analyzing', '--reason', 'walk'], 'state -> analyzing');
  runOk(root, env, ['state', 'transition', 'planning', '--reason', 'walk'], 'state -> planning');
  writeFileIfMissing(path.join(projectDir, 'PLAN.md'), PLAN_TEXT);
  writeFileIfMissing(path.join(projectDir, 'QUESTIONS.md'), QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'maestro plan submit');
  runOk(root, env, ['questions', 'check'], 'maestro questions check');
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk'], 'state -> questions_open');
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'walk'], 'state -> discussing');
  writeFileIfMissing(path.join(root, 'PHASE-01.md'), phaseFileText('acceptance/phase-01.test.js'));
  writeFileIfMissing(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
  // P4 command; runs BEFORE plan freeze so freeze hashes the phase file (§6.3).
  runOk(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md'], 'maestro phase new 01');
  // `plan approve` performs discussing -> plan_approved itself; `plan freeze`
  // performs plan_approved -> plan_frozen itself. Raw `state transition` calls
  // for those two edges are refused on purpose and never issued here.
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'maestro plan approve');
  runOk(root, env, ['plan', 'freeze'], 'maestro plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'state -> executing');
  runOk(root, env, ['phase', 'start', '01'], 'maestro phase start 01');
}

function addTask(root, env, taskId = 't1') {
  runOk(root, env, ['task', 'add', '01', taskId, '--contract', validContractPath], `maestro task add ${taskId}`);
}

function stdoutLines(res) {
  return res.stdout.trimEnd().split('\n');
}

test('evidence show prints at most 20 lines plus paths for a 500-line report', () => {
  inProject((root, env) => {
    walkToPhaseStarted(root, env);
    addTask(root, env, 't1');

    const reportLines = [];
    for (let i = 1; i <= 500; i += 1) {
      reportLines.push(`report line ${i}`);
    }
    const bigReport = path.join(root, 'big-report.md');
    fs.writeFileSync(bigReport, `${reportLines.join('\n')}\n`);

    runOk(
      root,
      env,
      ['evidence', 'record', 't1', '--file', bigReport, '--as', 'report'],
      'maestro evidence record t1',
    );

    const brief = runCli(['evidence', 'show', 't1'], { cwd: root, env });
    assert.strictEqual(brief.status, 0, `evidence show exits 0 (stderr: ${brief.stderr})`);
    assert.ok(
      stdoutLines(brief).length <= 20,
      `default show stays within 20 lines, got ${stdoutLines(brief).length}: ${brief.stdout}`,
    );
    assert.ok(
      brief.stdout.includes('.maestro/evidence'),
      `default show lists the evidence paths: ${brief.stdout}`,
    );
    assert.ok(brief.stdout.includes('report'), `default show names the recorded evidence: ${brief.stdout}`);

    const full = runCli(['evidence', 'show', 't1', '--full'], { cwd: root, env });
    assert.strictEqual(full.status, 0, `evidence show --full exits 0 (stderr: ${full.stderr})`);
    assert.ok(
      stdoutLines(full).length > 20,
      `--full prints more than the default output, got ${stdoutLines(full).length} lines`,
    );
    assert.ok(
      stdoutLines(full).length <= 200,
      `--full stays bounded at 200 lines, got ${stdoutLines(full).length}`,
    );
  });
});
