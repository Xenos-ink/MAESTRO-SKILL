'use strict';

// OpenCode model configuration and forwarding tests:
// - wizard asks/requires a model when opencode is discovered/selected
// - `maestro config model` updates models in config.json without resetting wizard
// - `maestro -d delegate` forwards `--model` and `--variant` to the relay

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const FAKE_ARGV_ECHO = path.join(__dirname, 'fixtures', 'fake-relay', 'argv-echo.mjs');

function makeOpencodeFixture(dir) {
  const file = path.join(dir, 'discovered-opencode.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      ok: true,
      version: 'delegate-discover.v1',
      discovered: [
        {
          key: 'claude',
          skill: 'claude-delegate',
          binary: 'claude',
          version: '1.0.88',
          path: '/opt/fake-bin/claude',
          authenticated: true,
          models: { status: 'aliases', values: ['sonnet', 'opus'] },
        },
        {
          key: 'opencode',
          skill: 'opencode-delegate',
          binary: 'opencode',
          version: '1.19.6',
          path: '/opt/fake-bin/opencode',
          authenticated: true,
          models: {
            status: 'reported',
            values: ['opencode/hy4-flash-free', 'opencode/beam-free'],
          },
        },
        {
          key: 'zcode',
          skill: 'zcode-delegate',
          binary: 'zcode',
          version: '0.17.1',
          path: '/opt/fake-bin/zcode',
          authenticated: null,
        },
      ],
      missing: [],
    }),
  );
  return file;
}

function setupExecutingProject(cwd, env) {
  assert.strictEqual(runCli(['init'], { cwd, env }).status, 0);
  fs.writeFileSync(path.join(cwd, '.maestro', 'project', 'GOAL.md'), [
    '# Goal',
    '## Request', 'Ship feature.',
    '## Intent', '- Literal ask: ship the feature.',
    '## End result', 'The feature ships.',
    '## Problem', 'The feature is missing.',
    '## What exists now', 'A repository without the feature.',
    '## Constraints', '- Node >= 18; no new dependencies.',
    '## Must not be touched', '- package.json',
    '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  ].join('\n'));
  assert.strictEqual(runCli(['state', 'transition', 'goal_defined', '--reason', 'goal'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['state', 'transition', 'analyzing', '--reason', 'analyze'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['state', 'transition', 'planning', '--reason', 'plan'], { cwd, env }).status, 0);
  fs.writeFileSync(
    path.join(cwd, '.maestro', 'project', 'PLAN.md'),
    '# PLAN\n\n## Objective\nShip.\n\n## Assumptions\n- None\n\n## Non-goals\n- None\n\n## Architecture\n- Simple\n\n## Phases index\n- 01\n\n## Risks\n- None\n\n## Verification strategy\n- node --test\n',
  );
  fs.mkdirSync(path.join(cwd, 'acceptance'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'acceptance', 'p1.test.js'),
    "const { test } = require('node:test');\ntest('ok', () => {});\n",
  );
  const phaseDraft = path.join(cwd, '.maestro', 'session', 'phase01.md');
  fs.writeFileSync(
    phaseDraft,
    '# PHASE-01 — Work\n\n## Objective\nWork.\n\n## Goal criteria\n- SC-01\n\n## Scope\n- src/a.js\n\n## Out of scope\n- other\n\n## Owned files\n- src/a.js\n\n## Acceptance tests\n- acceptance/p1.test.js\n\n## Verification commands\n- node --test acceptance/p1.test.js\n\n## Atomic tasks\n- t1: do work\n\n## Evidence\n- .maestro/evidence/01/\n',
  );
  assert.strictEqual(runCli(['phase', 'new', '01', '--file', phaseDraft], { cwd, env }).status, 0);
  fs.writeFileSync(path.join(cwd, '.maestro', 'project', 'QUESTIONS.md'), '# QUESTIONS\n\nNo open questions.\n');
  assert.strictEqual(runCli(['plan', 'submit'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['state', 'transition', 'questions_open', '--reason', 'none'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['state', 'transition', 'discussing', '--reason', 'none'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['plan', 'approve', '--by', 'owner', '--note', 'yes'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['plan', 'freeze'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['state', 'transition', 'executing', '--reason', 'go'], { cwd, env }).status, 0);
  assert.strictEqual(runCli(['phase', 'start', '01'], { cwd, env }).status, 0);

  const contractPath = path.join(cwd, '.maestro', 'session', 't1.json');
  fs.writeFileSync(
    contractPath,
    JSON.stringify({
      task_id: 't1',
      objective: 'Implement feature',
      context: 'Phase 01',
      scope: ['src/a.js'],
      constraints: 'Keep it simple.',
      assumptions: 'Node 18+',
      verification: ['node --test acceptance/p1.test.js'],
      expected_output: 'Report in .maestro/evidence/01/t1/report.md',
      completion_criteria: ['node --test acceptance/p1.test.js exits 0'],
      implementer: 'opencode',
    }),
  );
  assert.strictEqual(runCli(['task', 'add', '01', 't1', '--contract', contractPath], { cwd, env }).status, 0);
  return contractPath;
}

test('wizard --json reports model_required and discovered models for opencode', () => {
  const cwd = mkProject();
  withHome((home, baseEnv) => {
    const fixture = makeOpencodeFixture(home);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: fixture };

    const json = runCli(['config', 'wizard', '--json'], { cwd, env });
    assert.strictEqual(json.status, 0, json.stderr);
    const body = JSON.parse(json.stdout);
    assert.deepStrictEqual(body.model_required, ['opencode']);
    assert.deepStrictEqual(body.models.opencode, ['opencode/hy4-flash-free', 'opencode/beam-free']);

    const bare = runCli([], { cwd, env, input: '' });
    assert.strictEqual(bare.status, 1);
    assert.ok(bare.stderr.includes('--model'), `expected --model hint in stderr: ${bare.stderr}`);
  });
});

test('wizard --answer default-cli=opencode requires --model and saves provider/model#variant', () => {
  const cwd = mkProject();
  withHome((home, baseEnv) => {
    const fixture = makeOpencodeFixture(home);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: fixture };

    const missing = runCli(['config', 'wizard', '--answer', 'default-cli=opencode'], { cwd, env });
    assert.strictEqual(missing.status, 2);
    assert.ok(missing.stderr.includes('requires a model'), missing.stderr);

    const ok = runCli(
      ['config', 'wizard', '--answer', 'default-cli=opencode', '--model', 'opencode/hy4-flash-free#high'],
      { cwd, env },
    );
    assert.strictEqual(ok.status, 0, ok.stderr);
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    assert.strictEqual(cfg.default_cli, 'opencode');
    assert.deepStrictEqual(cfg.models.opencode, {
      model: 'opencode/hy4-flash-free',
      variant: 'high',
    });
  });
});

test('config model updates model in config.json and rejects unsupported engine', () => {
  const cwd = mkProject();
  withHome((home, baseEnv) => {
    const fixture = makeOpencodeFixture(home);
    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: fixture };

    assert.strictEqual(
      runCli(
        ['config', 'wizard', '--answer', 'default-cli=opencode', '--model', 'opencode/hy4-flash-free'],
        { cwd, env },
      ).status,
      0,
    );

    const updated = runCli(['config', 'model', 'opencode', 'opencode/beam-free', '--variant', 'medium'], {
      cwd,
      env,
    });
    assert.strictEqual(updated.status, 0, updated.stderr);
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    assert.deepStrictEqual(cfg.models.opencode, { model: 'opencode/beam-free', variant: 'medium' });

    const badZcode = runCli(['config', 'model', 'zcode', 'foo/bar'], { cwd, env });
    assert.strictEqual(badZcode.status, 2);
    assert.ok(badZcode.stderr.includes('does not support --model'), badZcode.stderr);
  });
});

test('delegate forwards configured and overridden --model and --variant to opencode relay', () => {
  const cwd = mkProject();
  withHome((home, baseEnv) => {
    const fixture = makeOpencodeFixture(home);
    const relayRoot = path.join(home, 'relay-root');
    const relayDest = path.join(relayRoot, 'skills', 'opencode-delegate', 'scripts', 'relay.mjs');
    fs.mkdirSync(path.dirname(relayDest), { recursive: true });
    fs.copyFileSync(FAKE_ARGV_ECHO, relayDest);

    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: fixture, MAESTRO_RELAY_ROOT: relayRoot };

    assert.strictEqual(
      runCli(
        ['config', 'wizard', '--answer', 'default-cli=opencode', '--model', 'opencode/hy4-flash-free#high'],
        { cwd, env },
      ).status,
      0,
    );

    const contractPath = setupExecutingProject(cwd, env);

    const run1 = runCli(['-d', 'delegate', '--contract', contractPath, '--tier', 'heavy'], { cwd, env });
    assert.strictEqual(run1.status, 0, `${run1.stdout}\n${run1.stderr}`);
    const argv1 = JSON.parse(
      fs.readFileSync(path.join(cwd, '.maestro', 'evidence', '01', 't1', 'run', 'argv.json'), 'utf8'),
    ).argv;
    assert.ok(argv1.includes('--model'), `expected --model in ${JSON.stringify(argv1)}`);
    assert.strictEqual(argv1[argv1.indexOf('--model') + 1], 'opencode/hy4-flash-free');
    assert.ok(argv1.includes('--variant'), `expected --variant in ${JSON.stringify(argv1)}`);
    assert.strictEqual(argv1[argv1.indexOf('--variant') + 1], 'high');

    const dispatch1 = JSON.parse(
      fs.readFileSync(path.join(cwd, '.maestro', 'evidence', '01', 't1', 'run', 'dispatch.json'), 'utf8'),
    );
    assert.strictEqual(dispatch1.model, 'opencode/hy4-flash-free');
    assert.strictEqual(dispatch1.variant, 'high');

    const contract2Path = path.join(cwd, '.maestro', 'session', 't2.json');
    fs.writeFileSync(
      contract2Path,
      JSON.stringify({
        ...JSON.parse(fs.readFileSync(contractPath, 'utf8')),
        task_id: 't2',
      }),
    );
    assert.strictEqual(runCli(['task', 'add', '01', 't2', '--contract', contract2Path], { cwd, env }).status, 0);
    const run2 = runCli(
      ['-d', 'delegate', '--contract', contract2Path, '--tier', 'heavy', '--model', 'opencode/beam-free#low'],
      { cwd, env },
    );
    assert.strictEqual(run2.status, 0, `${run2.stdout}\n${run2.stderr}`);
    const argv2 = JSON.parse(
      fs.readFileSync(path.join(cwd, '.maestro', 'evidence', '01', 't2', 'run', 'argv.json'), 'utf8'),
    ).argv;
    assert.strictEqual(argv2[argv2.indexOf('--model') + 1], 'opencode/beam-free');
    assert.strictEqual(argv2[argv2.indexOf('--variant') + 1], 'low');
  });
});

test('delegate refuses opencode without a configured or explicit model before creating run dir', () => {
  const cwd = mkProject();
  withHome((home, baseEnv) => {
    const fixture = makeOpencodeFixture(home);
    const relayRoot = path.join(home, 'relay-root');
    const relayDest = path.join(relayRoot, 'skills', 'opencode-delegate', 'scripts', 'relay.mjs');
    fs.mkdirSync(path.dirname(relayDest), { recursive: true });
    fs.copyFileSync(FAKE_ARGV_ECHO, relayDest);

    const env = { ...baseEnv, MAESTRO_DISCOVERED_FIXTURE: fixture, MAESTRO_RELAY_ROOT: relayRoot };
    assert.strictEqual(
      runCli(['config', 'wizard', '--answer', 'default-cli=claude'], { cwd, env }).status,
      0,
    );
    const contractPath = setupExecutingProject(cwd, env);
    const res = runCli(['-d', 'delegate', '--contract', contractPath, '--tier', 'heavy', '--cli', 'opencode'], {
      cwd,
      env,
    });
    assert.strictEqual(res.status, 2);
    assert.ok(res.stderr.includes('requires a model'), res.stderr);
    assert.ok(!fs.existsSync(path.join(cwd, '.maestro', 'evidence', '01', 't1', 'run')));
  });
});

test('a #variant is refused for an engine without variants instead of being dropped', () => {
  const { parseModelSpec } = require('../lib/delegation/capabilities.js');
  assert.deepStrictEqual(parseModelSpec('opencode-go/kimi#high', undefined, true), { model: 'opencode-go/kimi', variant: 'high' });
  assert.deepStrictEqual(parseModelSpec('sonnet', undefined, false), { model: 'sonnet', variant: null });
  assert.throws(() => parseModelSpec('sonnet#high', undefined, false), (err) => err.code === 'USAGE');
});
