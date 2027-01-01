'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fx = require('./fixtures/learning-mission.js');

test('ordinary named review binds the current raw correction, verification run and attempt', () => {
  fx.withSandbox('review-provenance', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const taskId = 'proof-task';
    const task = fx.registerTask(sb, proj, taskId);
    fx.nativeWrite(sb, proj, path.join(proj, 'src/util.js'), 'module.exports = 1;\n', 'scope-writer');
    fx.runOk(sb, proj, ['review', 'diff', taskId], 'diff');
    fx.runOk(sb, proj, ['review', 'verify', taskId], 'verify');
    const observation = fx.lessons.observation({
      eventId: 'observed', contractRevision: task.contractRevision, attempt: 1,
    });
    const input = fx.writeJson(proj, '.maestro/notes/observation.json', observation);
    const lesson = fx.learningOk(sb, proj, ['record', '--file', input]).lesson;
    const proof = { eventId: 'verified', verdict: 'pass', taskId,
      contractRevision: task.contractRevision, attempt: 1 };
    const proofFile = fx.writeJson(proj, '.maestro/notes/proof.json', proof);
    const refuse = () => fx.learningRefuse(sb, proj, ['verify', lesson.id, '--file', proofFile], { code: 'LEARNING_INVALID' });
    refuse();
    const report = fx.writeFile(proj, '.maestro/notes/review.md', 'Verdict: pass\n');
    const same = sb.run(['review', 'independent', taskId, '--reviewer', task.task.implementer, '--report', report], { cwd: proj });
    assert.strictEqual(same.status, 3, same.stdout + same.stderr);
    // Names are self-declared. No host write attribution is required.
    fx.runOk(sb, proj, ['review', 'independent', taskId, '--reviewer', 'reviewer-z', '--report', report], 'review');
    const verified = fx.learningOk(sb, proj, ['verify', lesson.id, '--file', proofFile]);
    assert.strictEqual(verified.lesson.status, 'confirmed');
    fx.writeFile(proj, 'src/util.js', 'module.exports = 2;\n');
    refuse();
    fx.writeFile(proj, 'src/util.js', 'module.exports = 1;\n');
    fx.runOk(sb, proj, ['review', 'verify', taskId], 'rerun');
    refuse();
    fx.recordProvenReview(sb, proj, taskId, { report: 'Verdict: fail\n' });
    refuse();
    fx.recordProvenReview(sb, proj, taskId, { report: 'Verdict: inconclusive\n' });
    refuse();
    fx.recordProvenReview(sb, proj, taskId);
    fx.runOk(sb, proj, ['task', 'rework', taskId, '--reason', 'new attempt'], 'rework');
    refuse();
  });
});

test('a new review request supersedes an ordinary review for learning confirmation', () => {
  fx.withSandbox('review-request-supersedes', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const task = fx.registerTask(sb, proj, 'superseded');
    fx.runOk(sb, proj, ['review', 'diff', task.taskId], 'diff');
    fx.runOk(sb, proj, ['review', 'verify', task.taskId], 'verify');
    fx.recordProvenReview(sb, proj, task.taskId);
    const observation = fx.lessons.observation({
      eventId: 'observed', contractRevision: task.contractRevision, attempt: 1,
    });
    const input = fx.writeJson(proj, '.maestro/notes/observation.json', observation);
    const lesson = fx.learningOk(sb, proj, ['record', '--file', input]).lesson;
    const proof = fx.writeJson(proj, '.maestro/notes/proof.json', {
      eventId: 'verified', verdict: 'pass', taskId: task.taskId,
      contractRevision: task.contractRevision, attempt: 1,
    });
    fx.runOk(sb, proj, ['review', 'request', task.taskId], 'request');
    fx.learningRefuse(sb, proj, ['verify', lesson.id, '--file', proof], { code: 'LEARNING_INVALID' });
    const accept = sb.run(['task', 'accept', task.taskId], { cwd: proj });
    assert.strictEqual(accept.status, 3, accept.stdout + accept.stderr);
    assert.match(accept.stderr, /REVIEW_INCOMPLETE/);
    fx.recordProvenReview(sb, proj, task.taskId);
    const verified = fx.learningOk(sb, proj, ['verify', lesson.id, '--file', proof]);
    assert.strictEqual(verified.lesson.status, 'confirmed');
    fx.runOk(sb, proj, ['task', 'accept', task.taskId], 'accept');
  });
});

test('Git redirection and text conversion configuration are refused', () => {
  fx.withSandbox('review-git', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const task = fx.registerTask(sb, proj, 'git-task');
    const redirected = sb.run(['review', 'diff', task.taskId], { cwd: proj, env: { GIT_DIR: path.join(sb.root, 'other') } });
    assert.strictEqual(redirected.status, 3, redirected.stdout + redirected.stderr);
    const isolated = sb.run(['review', 'diff', task.taskId], { cwd: proj, env: { GIT_NO_REPLACE_OBJECTS: '1' } });
    assert.strictEqual(isolated.status, 0, isolated.stdout + isolated.stderr);
    const unsafe = sb.run(['review', 'diff', task.taskId], { cwd: proj, env: { GIT_NO_REPLACE_OBJECTS: '0' } });
    assert.strictEqual(unsafe.status, 3, unsafe.stdout + unsafe.stderr);

    const config = spawnSync('git', ['config', 'diff.example.textconv', 'unsafe-command'], {
      cwd: proj, env: sb.env(), encoding: 'utf8',
    });
    assert.strictEqual(config.status, 0, config.stderr);
    const result = sb.run(['review', 'diff', task.taskId], { cwd: proj });
    assert.strictEqual(result.status, 3, result.stdout + result.stderr);
  });
});

test('verification rejects a command that changes the scoped raw bytes', () => {
  fx.withSandbox('review-mutation', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    fx.writeFile(proj, 'src/util.js', 'original');
    fx.writeFile(proj, '.maestro/notes/mutate.js',
      "require('node:fs').writeFileSync('src/util.js', 'changed');");
    const task = fx.registerTask(sb, proj, 'mutating-task', {
      patch: { verification: ['"' + process.execPath + '" ".maestro/notes/mutate.js"'] },
    });
    fx.runOk(sb, proj, ['review', 'diff', task.taskId], 'diff');
    const result = sb.run(['review', 'verify', task.taskId], { cwd: proj });
    assert.strictEqual(result.status, 3, result.stdout + result.stderr);
    assert.match(result.stderr, /changed during verification/);
  });
});

test('task acceptance rejects bytes changed after a snapshot-bearing review', () => {
  fx.withSandbox('review-accept-stale', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    fx.writeFile(proj, 'src/util.js', 'original');
    const task = fx.registerTask(sb, proj, 'stale');
    fx.runOk(sb, proj, ['review', 'diff', task.taskId], 'diff');
    fx.runOk(sb, proj, ['review', 'verify', task.taskId], 'verify');
    const report = fx.writeFile(proj, '.maestro/notes/review.md', 'Verdict: pass\n');
    fx.runOk(sb, proj, ['review', 'independent', task.taskId, '--reviewer', 'reviewer', '--report', report], 'review');
    fx.writeFile(proj, 'src/util.js', 'changed');
    const result = sb.run(['task', 'accept', task.taskId], { cwd: proj });
    assert.strictEqual(result.status, 3, result.stdout + result.stderr);
    assert.match(result.stderr, /REVIEW_INCOMPLETE/);
  });
});

test('verification can invoke nested review without internal Git flags leaking', () => {
  fx.withSandbox('review-nested', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const inner = fx.registerTask(sb, proj, 'inner');
    const bin = path.join(fx.fx.REPO_ROOT, 'bin', 'maestro.js');
    fx.writeFile(proj, '.maestro/notes/nested.js', [
      "const { spawnSync } = require('node:child_process');",
      "if (process.env.GIT_NO_REPLACE_OBJECTS) process.exit(8);",
      'const r = spawnSync(process.execPath, [' + JSON.stringify(bin) + ", 'review', 'diff', 'inner'], { encoding: 'utf8' });",
      "if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(9); }",
    ].join('\n'));
    const outer = fx.registerTask(sb, proj, 'outer', {
      patch: { verification: ['"' + process.execPath + '" ".maestro/notes/nested.js"'] },
    });
    fx.runOk(sb, proj, ['review', 'verify', outer.taskId], 'nested verification');
    assert.ok(fx.readTask(sb, proj, inner.taskId).review.diff);
  });
});

test('review verdict requires a recognized label and rejects conflicting labels', () => {
  const { reportVerdictMatches } = require('../lib/core/learning-cli.js');
  assert.strictEqual(reportVerdictMatches('Review inconclusive', 'pass'), false);
  assert.strictEqual(reportVerdictMatches('Verdict: pass\nDisposition: fail', 'pass'), false);
  assert.strictEqual(reportVerdictMatches('Verdict: inconclusive', 'pass'), false);
  assert.strictEqual(reportVerdictMatches('Verdict: pass\nThe review is inconclusive.', 'pass'), false);
  assert.strictEqual(reportVerdictMatches('Verdict: pass\nDisposition: approved', 'pass'), true);
});

test('light tasks with empty scope complete the ordinary review gate', () => {
  fx.withSandbox('review-light', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    fx.ensureMission(sb, proj);
    const contract = fx.writeJson(proj, '.maestro/notes/light.json', fx.contractDoc('light', { scope: [] }));
    fx.runOk(sb, proj, ['task', 'add', '01', 'light', '--contract', contract], 'add');
    fx.runOk(sb, proj, ['delegate', '--contract', contract, '--tier', 'light'], 'delegate');
    const report = fx.writeFile(proj, '.maestro/evidence/01/light/report.md', 'Read-only analysis.\n');
    fx.runOk(sb, proj, ['task', 'returned', 'light', '--report', report], 'returned');
    fx.runOk(sb, proj, ['review', 'diff', 'light'], 'diff');
    fx.runOk(sb, proj, ['review', 'verify', 'light'], 'verify');
    const review = fx.writeFile(proj, '.maestro/notes/light-review.md', 'Verdict: pass\n');
    fx.runOk(sb, proj, ['review', 'independent', 'light', '--reviewer', 'reviewer', '--report', review], 'review');
    fx.runOk(sb, proj, ['task', 'accept', 'light'], 'accept');
    assert.strictEqual(fx.readTask(sb, proj, 'light').status, 'accepted');
  });
});

test('Unix null Git configuration permits nested review', { skip: process.platform === 'win32' }, () => {
  fx.withSandbox('review-null-config', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const task = fx.registerTask(sb, proj, 'null-config');
    const result = sb.run(['review', 'diff', task.taskId], {
      cwd: proj, env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    assert.strictEqual(result.status, 0, result.stdout + result.stderr);
    const redirected = sb.run(['review', 'diff', task.taskId], {
      cwd: proj, env: { GIT_CONFIG_GLOBAL: path.join(proj, '.git', 'config') },
    });
    assert.strictEqual(redirected.status, 3, redirected.stdout + redirected.stderr);
  });
});

test('requested review cannot be replaced or accepted without explicit approval', () => {
  fx.withSandbox('review-request-gate', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const task = fx.registerTask(sb, proj, 'requested');
    fx.runOk(sb, proj, ['review', 'diff', task.taskId], 'diff');
    fx.runOk(sb, proj, ['review', 'verify', task.taskId], 'verify');
    fx.runOk(sb, proj, ['review', 'request', task.taskId], 'request');
    const other = fx.writeFile(proj, '.maestro/notes/unrelated.md', 'Verdict: pass\n');
    const bypass = sb.run(['review', 'independent', task.taskId, '--reviewer', 'other', '--report', other], { cwd: proj });
    assert.strictEqual(bypass.status, 3, bypass.stdout + bypass.stderr);
    fx.recordProvenReview(sb, proj, task.taskId, { report: 'Verdict: fail\n' });
    const accept = sb.run(['task', 'accept', task.taskId], { cwd: proj });
    assert.strictEqual(accept.status, 3, accept.stdout + accept.stderr);
    assert.match(accept.stderr, /REVIEW_INCOMPLETE/);
  });
});

test('verification can write a project lesson with the platform null Git config', () => {
  fx.withSandbox('review-nested-learning', (sb) => {
    const proj = sb.project('project');
    fx.initProject(sb, proj);
    const observation = fx.lessons.observation({ eventId: 'nested-observation', contractRevision: 'a'.repeat(64), attempt: 1 });
    fx.writeJson(proj, '.maestro/notes/observation.json', observation);
    const bin = path.join(fx.fx.REPO_ROOT, 'bin', 'maestro.js');
    fx.writeFile(proj, '.maestro/notes/learn.js', [
      "const { spawnSync } = require('node:child_process');",
      'if (process.env.GIT_CONFIG_GLOBAL !== ' + JSON.stringify(process.platform === 'win32' ? 'NUL' : '/dev/null') + ') process.exit(8);',
      'const result = spawnSync(process.execPath, [' + JSON.stringify(bin) +
        ", '--json', 'learning', 'record', '--file', '.maestro/notes/observation.json'], { encoding: 'utf8' });",
      "if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(9); }",
      "if (JSON.parse(result.stdout).lesson.status !== 'candidate') process.exit(10);",
    ].join('\n'));
    const task = fx.registerTask(sb, proj, 'nested-learning', {
      patch: { verification: ['"' + process.execPath + '" ".maestro/notes/learn.js"'] },
    });
    fx.runOk(sb, proj, ['review', 'verify', task.taskId], 'nested learning verification');
    const lessons = fx.learningOk(sb, proj, ['list', '--project']).lessons;
    assert.strictEqual(lessons.length, 1);
    assert.strictEqual(lessons[0].status, 'candidate');
    const redirected = sb.run(['learning', 'record', '--file', '.maestro/notes/observation.json'], {
      cwd: proj, env: { GIT_CONFIG_GLOBAL: path.join(proj, '.git', 'config') }, json: true,
    });
    assert.strictEqual(redirected.status, 3, redirected.stdout + redirected.stderr);
    assert.strictEqual(redirected.json.code, 'LEARNING_INVALID');
  });
});
