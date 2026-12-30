'use strict';

// PHASE-01 t4 — acceptance tests for PHASE-05 (owner-controlled CLI
// delegation, decision D-002, audit A1-07). Written test-first: each test
// fails on the current code and passes once phase 05 lands.
//
// Channels: the CLI is spawned with runCli in a temp project with a temp
// MAESTRO_HOME (tests/helpers.js; withHome hands out an env without the
// session markers, i.e. the owner's terminal). The agent session is that env
// plus CLAUDECODE=1 (a SESSION_MARKERS entry of lib/commands/hooks.js, the
// requireOwnerTerminal rule). SessionStart and UserPromptSubmit go through
// the real hook entry (hooks/core/maestro-hook.js, host claude-code). A
// refusal is exit 3 with the code word on stderr.
//
// Names pinned: OWNER_TERMINAL_REQUIRED, `maestro delegation native`, the
// `maestro session` output naming `cli` and its setter `owner-terminal` or
// `owner-chat` (PHASE-05 scope), the prompts `/maestro -d` and
// `/maestro -h -d`.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const projectDir = (root) => path.join(root, '.maestro', 'project');

// The walk fixtures are the phase-04 shape of tests/acceptance/p03-integrity.test.js
// (GOAL sections, a runnable SC-01, `## Goal criteria` citing it, the phase
// registered before `plan submit`). The phase also owns tests/util.test.js so
// a specialized contract on that file stays native with or without -d.
const GOAL_TEXT = [
  '# GOAL — demo',
  '',
  '## Request',
  'Write the demo util module.',
  '',
  '## Intent',
  '- Literal ask: write src/util.js.',
  '- Underlying need: the phase 01 test passes.',
  '',
  '## End result',
  'src/util.js exists and its test passes.',
  '',
  '## Problem',
  'There is no util module.',
  '',
  '## What exists now',
  'An empty repository.',
  '',
  '## Constraints',
  '- Node >= 18; no new dependencies.',
  '',
  '## Must not be touched',
  '- package.json',
  '',
  '## Success criteria',
  '- SC-01: `node -e "process.exit(0)"` exits 0',
  '',
].join('\n');
const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';
const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the demo.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing.',
  '',
  '## Architecture',
  '- One CLI over lib/ modules.',
  '',
  '## Phases index',
  '- PHASE-01 — Demo phase — SC-01 — depends on none — acceptance/phase-01.test.js',
  '',
  '## Risks',
  '- None known.',
  '',
  '## Verification strategy',
  '- node --test',
  '',
].join('\n');
const ACCEPTANCE_TEST_TEXT = "'use strict';\nrequire('node:assert').ok(true);\n";
const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Demo.',
  '',
  '## Goal criteria',
  '- SC-01',
  '',
  '## Scope',
  '- src/util.js',
  '- tests/util.test.js',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/util.js',
  '- tests/util.test.js',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- t1: light tests',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function expectOwnerTerminal(res, label) {
  assert.strictEqual(res.status, 3, `${label}: must be refused with exit 3 (got ${res.status}); stdout: ${res.stdout}`);
  assert.match(res.stderr, /OWNER_TERMINAL_REQUIRED/, `${label}: refusal must name OWNER_TERMINAL_REQUIRED; stderr: ${res.stderr}`);
}

// The agent's env: the owner env plus a session marker.
const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });

// A temp project with `maestro init` run and the wizard complete (bare
// `maestro` exits 1 while the wizard is incomplete).
function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);
    return fn(root, env);
  });
}

function runHook(event, root, env, payload) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', event], {
    cwd: root,
    env: agentEnv(env),
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `${event} hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

const newConversation = (root, env, sessionId) =>
  runHook('session_start', root, env, { hook_event_name: 'SessionStart', session_id: sessionId, source: 'startup' });
const ownerPrompt = (root, env, sessionId, prompt) =>
  runHook('user_prompt_submit', root, env, { hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt });

// PHASE-03: the agent's CLI proves its session with the PreToolUse
// attestation the hook mints for an allowed maestro shell call.
function mint(root, env, sessionId, command) {
  const res = runHook('pre_tool_use', root, env, {
    hook_event_name: 'PreToolUse',
    session_id: sessionId,
    tool_name: 'Bash',
    tool_input: { command },
  });
  assert.strictEqual(res.stdout.trim(), '', `PreToolUse must allow "${command}"; got ${res.stdout}`);
  return res;
}

function expectSessionShows(root, env, setter, label) {
  const res = runOk(root, env, ['session']);
  assert.match(res.stdout, /\bcli\b/, `${label}: maestro session must show delegation cli; stdout: ${res.stdout}`);
  assert.ok(res.stdout.includes(setter), `${label}: maestro session must show it was set by ${setter}; stdout: ${res.stdout}`);
}

test('D-002: maestro -d from the owner terminal records a cli setting by owner-terminal that survives a new conversation', () => {
  inProject((root, env) => {
    runOk(root, env, ['-d']);
    expectSessionShows(root, env, 'owner-terminal', 'after owner maestro -d');

    newConversation(root, env, 'conv-p05-next');
    expectSessionShows(root, env, 'owner-terminal', 'after SessionStart startup');
    runOk(root, agentEnv(env), ['-d']);
  });
});

test("D-002: the agent's bare maestro does not reset the owner's cli setting", () => {
  inProject((root, env) => {
    runOk(root, env, ['-d']);
    runOk(root, agentEnv(env), []);
    expectSessionShows(root, env, 'owner-terminal', "after the agent's bare maestro");
    runOk(root, agentEnv(env), ['-d']);
  });
});

test('D-002: inside a session with no owner setting or grant, maestro -d and maestro -d delegate refuse OWNER_TERMINAL_REQUIRED', () => {
  inProject((root, env) => {
    writeFile(path.join(projectDir(root), 'GOAL.md'), GOAL_TEXT);
    for (const to of ['goal_defined', 'analyzing', 'planning']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
    writeFile(path.join(projectDir(root), 'PLAN.md'), PLAN_TEXT);
    writeFile(path.join(projectDir(root), 'QUESTIONS.md'), QUESTIONS_TEXT);
    const phaseMd = path.join(root, '.maestro', 'notes', 'PHASE-01.md');
    writeFile(phaseMd, PHASE_TEXT);
    writeFile(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE_TEST_TEXT);
    runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
    runOk(root, env, ['plan', 'submit']);
    for (const to of ['questions_open', 'discussing']) runOk(root, env, ['state', 'transition', to, '--reason', 'walk']);
    runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
    runOk(root, env, ['plan', 'freeze']);
    runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
    runOk(root, env, ['phase', 'start', '01']);
    const contractFile = path.join(root, '.maestro', 'notes', 'contract-t1.json');
    const doc = { ...JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')), task_id: 't1', scope: ['tests/util.test.js'] };
    writeFile(contractFile, `${JSON.stringify(doc, null, 2)}\n`);
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile]);

    newConversation(root, env, 'conv-p05-agent');
    const agent = agentEnv(env);
    expectOwnerTerminal(runCli(['-d'], { cwd: root, env: agent }), 'agent maestro -d');
    const delegateArgs = ['delegate', '--contract', contractFile, '--tier', 'specialized'];
    expectOwnerTerminal(runCli(['-d', ...delegateArgs], { cwd: root, env: agent }), 'agent maestro -d delegate');
    const brief = path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md');
    assert.ok(!fs.existsSync(brief), 'the refused maestro -d delegate must not write the brief');

    // Control: the same delegation without -d is the agent's to run.
    runOk(root, agent, delegateArgs);
  });
});

for (const prompt of ['/maestro -d', '/maestro -h -d']) {
  test(`D-002 (ADR-009): the prompt "${prompt}" grants nothing and agent maestro -d stays refused OWNER_TERMINAL_REQUIRED`, () => {
    inProject((root, env) => {
      const agent = agentEnv(env);
      newConversation(root, env, 'conv-p05-a');
      ownerPrompt(root, env, 'conv-p05-a', '/maestro -h');
      expectOwnerTerminal(runCli(['-d'], { cwd: root, env: agent }), 'agent maestro -d after a prompt without -d');

      ownerPrompt(root, env, 'conv-p05-a', prompt);
      expectOwnerTerminal(runCli(['-d'], { cwd: root, env: agent }), `agent maestro -d after chat prompt ${prompt}`);
      assert.strictEqual(JSON.parse(runOk(root, agent, ['session']).stdout).delegation, 'native');
      assert.strictEqual(fs.existsSync(path.join(root, '.maestro', 'session', 'grants.json')), false, 'no grants.json written');
      assert.strictEqual(fs.existsSync(path.join(projectDir(root), 'delegation.json')), false, 'no delegation.json written');

      newConversation(root, env, 'conv-p05-b');
      expectOwnerTerminal(runCli(['-d'], { cwd: root, env: agent }), 'agent maestro -d in the next conversation');
    });
  });
}

test('D-002: maestro delegation native turns the owner setting off from the owner terminal and is refused inside a session', () => {
  inProject((root, env) => {
    const agent = agentEnv(env);
    runOk(root, env, ['-d']);

    expectOwnerTerminal(runCli(['delegation', 'native'], { cwd: root, env: agent }), 'agent maestro delegation native');
    runOk(root, agent, ['-d']);

    runOk(root, env, ['delegation', 'native']);
    expectOwnerTerminal(runCli(['-d'], { cwd: root, env: agent }), 'agent maestro -d after the owner turned it off');
  });
});
