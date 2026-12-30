'use strict';

// -d routing (owner principle):
//   With -d (session record delegation "cli") every coding task goes to a CLI
//   implementer. Native subagents keep the work around it: planning, review
//   of returned work, web research, evidence gathering, and LIGHT tests
//   written under the main agent's direction. Heavy tests are coding: CLI.
//   Without -d every tier runs on native subagents (unchanged).
//
// Contract:
//   1. `maestro delegate` with -d: a light or specialized contract whose
//      field 4 scope lists any file that is not a test file is refused,
//      exit 3, code CLI_REQUIRED (send it as --tier heavy). A test-only scope
//      stays native. Without -d nothing changes.
//      Test file: a path segment tests/ test/ __tests__/ spec/ specs/, or a
//      basename *.test.* *.spec.* *_test.* *_spec.* test_*.py.
//   2. Guard, subagent tool (Task, Agent) called by the main agent, both
//      modes: its input must name a maestro brief — an existing
//      .maestro/evidence/<NN>/<task>/brief.md, or a .maestro/session/briefs/
//      *.md file — else deny SUBAGENT_WITHOUT_BRIEF. With -d, a brief whose
//      first line says tier heavy is denied CLI_DELEGATION_REQUIRED.
//   3. Guard, with -d: a subagent write to a product file that is not a test
//      file is denied CLI_DELEGATION_REQUIRED; a test file follows the usual
//      plan gate. Without -d the usual plan gate only.
//   4. Guard, with -d: a direct engine or relay launch by the main agent or a
//      subagent is denied CLI_DIRECT_LAUNCH (use maestro delegate).
//   5. Hook event user_prompt_submit: in a project with .maestro/ it adds
//      context naming the mode (claude-code: hookSpecificOutput
//      additionalContext with hookEventName UserPromptSubmit); outside a
//      project it adds nothing.
//   6. `maestro hooks install --host claude-code` registers UserPromptSubmit
//      and a PreToolUse matcher that covers Task and Agent.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');
const guard = require('../hooks/core/guard.js');
const session = require('../lib/commands/session.js');

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship the demo.',
  '## Intent', '- Literal ask: ship the demo.',
  '## End result', 'The demo works.',
  '## Problem', 'The demo does not work yet.',
  '## What exists now', 'A repository with no demo.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');
const PLAN_TEXT = [
  '# PLAN', '', '## Objective', 'Ship the demo.', '', '## Assumptions', '- Node >= 18.', '',
  '## Non-goals', '- None.', '', '## Architecture', '- One module.', '', '## Phases index',
  '- 01: demo phase (PHASE-01.md)', '', '## Risks', '- None.', '', '## Verification strategy',
  '- node --test', '',
].join('\n');
const PHASE_TEXT = [
  '# PHASE-01 — Demo phase', '', '## Objective', 'Demo.', '', '## Scope', '- src/util.js', '- tests/util.test.js', '',
  '## Out of scope', '- everything else', '', '## Owned files', '- src/util.js', '- tests/util.test.js', '',
  '## Acceptance tests', '- acceptance/phase-01.test.js', '', '## Verification commands',
  '- node acceptance/phase-01.test.js', '', '## Atomic tasks', '- t1: code', '- t2: light tests', '',
  '## Evidence', '- .maestro/evidence/01/', '',
].join('\n');
const ACCEPTANCE = "'use strict';\nrequire('node:assert').ok(true);\n";

function ok(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')}: ${res.stderr}`);
  return res;
}

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function walkToExecuting(root, env) {
  const project = path.join(root, '.maestro', 'project');
  ok(root, env, ['init']);
  put(path.join(project, 'GOAL.md'), GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) ok(root, env, ['state', 'transition', to, '--reason', 'walk']);
  put(path.join(project, 'PLAN.md'), PLAN_TEXT);
  put(path.join(project, 'QUESTIONS.md'), '# QUESTIONS\n\nNo open questions.\n');
  ok(root, env, ['plan', 'submit']);
  ok(root, env, ['questions', 'check']);
  ok(root, env, ['state', 'transition', 'questions_open', '--reason', 'walk']);
  ok(root, env, ['state', 'transition', 'discussing', '--reason', 'walk']);
  put(path.join(root, 'PHASE-01.md'), PHASE_TEXT);
  put(path.join(root, 'acceptance', 'phase-01.test.js'), ACCEPTANCE);
  ok(root, env, ['phase', 'new', '01', '--file', 'PHASE-01.md']);
  ok(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  ok(root, env, ['plan', 'freeze']);
  ok(root, env, ['state', 'transition', 'executing', '--reason', 'walk']);
  ok(root, env, ['phase', 'start', '01']);
}

// The record `maestro -d` writes in conversation sess-d-routing (0.8.1: the
// mode carries the conversation that set it).
const CONVERSATION = 'sess-d-routing';
function setMode(root, delegation) {
  // D-002/PHASE-03: these routing tests set the project-wide mode the way the
  // owner's terminal does; a chat grant now needs a proven session (attested
  // CLI), which the routing tests do not exercise.
  if (delegation === 'cli') session.enableOwner(root);
  else session.disableOwner(root);
}

function contractFile(root, id, scope) {
  const doc = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));
  Object.assign(doc, { task_id: id, scope });
  const file = path.join(root, `${id}.json`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

const payload = (root, tool, input, agentId) => ({
  hook_event_name: 'PreToolUse',
  session_id: 'sess-d-routing',
  cwd: root,
  tool_name: tool,
  tool_input: input,
  ...(agentId ? { agent_id: agentId } : {}),
});

let shared = null;
function project() {
  if (shared) return shared;
  withHome((home, env) => {
    const root = mkProject();
    walkToExecuting(root, env);
    shared = { root, env };
  });
  return shared;
}

test('1. with -d a non-test scope on a light or specialized contract is refused CLI_REQUIRED', () => {
  withHome((home, homeEnv) => {
    const env = homeEnv;
    const root = mkProject();
    walkToExecuting(root, env);
    const code = contractFile(root, 't1', ['src/util.js']);
    const tests = contractFile(root, 't2', ['tests/util.test.js']);
    ok(root, env, ['task', 'add', '01', 't1', '--contract', code]);
    ok(root, env, ['task', 'add', '01', 't2', '--contract', tests]);
    const audit = require('../lib/core/audit.js');
    audit.addActiveRun(root, 'test-token', { task_id: 't2', engine: 'kimi', started_at: '2026-01-01' });
    const status = ok(root, env, ['status']).stdout;
    assert.ok(status.indexOf('task: t2') < status.indexOf('task: t1'));
    assert.ok(status.includes('active record: kimi'));
    assert.ok(status.includes('.maestro/evidence/01/t2/'));
    assert.ok(!status.includes('test-token'));
    audit.removeActiveRun(root, 'test-token');

    setMode(root, 'cli');
    const refused = runCli(['delegate', '--contract', code, '--tier', 'specialized'], { cwd: root, env });
    assert.strictEqual(refused.status, 3, `specialized code scope with -d: ${refused.stdout}${refused.stderr}`);
    assert.match(refused.stderr, /CLI_REQUIRED/);
    assert.match(refused.stderr, /--tier heavy/);

    const light = runCli(['delegate', '--contract', tests, '--tier', 'specialized'], { cwd: root, env });
    assert.strictEqual(light.status, 0, `test-only scope stays native with -d: ${light.stderr}`);
    assert.match(light.stdout, /native subagent/);

    setMode(root, 'native');
    const native = runCli(['delegate', '--contract', code, '--tier', 'specialized'], { cwd: root, env });
    assert.strictEqual(native.status, 0, `without -d nothing changes: ${native.stderr}`);
  });
});

test('2. a subagent launch needs a maestro brief; with -d a heavy brief is refused', () => {
  const { root } = project();
  const native = path.join(root, '.maestro', 'evidence', '01', 't5', 'brief.md');
  put(native, '# Brief — task t5 (tier specialized, mode write)\n');
  const heavy = path.join(root, '.maestro', 'evidence', '01', 't6', 'brief.md');
  put(heavy, '# Brief — task t6 (tier heavy, mode write)\n');
  const research = path.join(root, '.maestro', 'session', 'briefs', 'research.md');
  put(research, '# Research brief\n');
  const say = (p) => `Read ${p} and follow it exactly.`;

  for (const mode of ['native', 'cli']) {
    setMode(root, mode);
    for (const tool of ['Task', 'Agent', 'spawn_agent', 'collaboration.spawn_agent']) {
      const bare = guard.evaluate(payload(root, tool, { description: 'x', prompt: 'Fix the bug in src/util.js' }), root, {});
      assert.strictEqual(bare.code, 'SUBAGENT_WITHOUT_BRIEF', `${mode}/${tool}: no brief`);
      const missing = guard.evaluate(payload(root, tool, { prompt: say('.maestro/evidence/01/t9/brief.md') }), root, {});
      assert.strictEqual(missing.code, 'SUBAGENT_WITHOUT_BRIEF', `${mode}/${tool}: a brief that does not exist`);
      for (const p of ['.maestro/evidence/01/t5/brief.md', native, '.maestro/session/briefs/research.md']) {
        const v = guard.evaluate(payload(root, tool, { prompt: say(p) }), root, {});
        assert.strictEqual(v.decision, 'allow', `${mode}/${tool}: ${p} (${v.reason || ''})`);
      }
    }
    const h = guard.evaluate(payload(root, 'Task', { prompt: say('.maestro/evidence/01/t6/brief.md') }), root, {});
    if (mode === 'cli') assert.strictEqual(h.code, 'CLI_DELEGATION_REQUIRED', 'heavy brief with -d');
    else assert.strictEqual(h.decision, 'allow', `heavy brief without -d (${h.reason || ''})`);
  }
});

test('3. with -d a subagent may write test files only', () => {
  const { root } = project();
  const write = (rel, agent) =>
    guard.evaluate(payload(root, 'Write', { file_path: path.join(root, ...rel.split('/')), content: 'x\n' }, agent), root, {});
  setMode(root, 'cli');
  assert.strictEqual(write('src/util.js', 'a1').code, 'CLI_DELEGATION_REQUIRED');
  for (const rel of ['tests/util.test.js', 'src/util.test.js', 'src/__tests__/a.js', 'test/x.js', 'pkg/util_test.go', 'test_util.py']) {
    const v = write(rel, 'a1');
    assert.strictEqual(v.decision, 'allow', `${rel} (${v.reason || ''})`);
  }
  const shellWrite = guard.evaluate(payload(root, 'Bash', { command: 'echo x > src/util.js' }, 'a1'), root, {});
  assert.strictEqual(shellWrite.code, 'CLI_DELEGATION_REQUIRED', 'a shell write by a subagent too');
  setMode(root, 'native');
  assert.strictEqual(write('src/util.js', 'a1').decision, 'allow', 'without -d the plan gate only');
});

test('4. with -d a direct engine or relay launch is refused CLI_DIRECT_LAUNCH', () => {
  const { root } = project();
  setMode(root, 'cli');
  for (const command of ['codex exec "task"', 'node delegates/skills/kimi-delegate/scripts/relay.mjs --brief b.md']) {
    for (const agent of [undefined, 'a1']) {
      const v = guard.evaluate(payload(root, 'Bash', { command }, agent), root, {});
      assert.strictEqual(v.code, 'CLI_DIRECT_LAUNCH', `${command} (${agent || 'main'})`);
      assert.match(v.reason, /maestro delegate --contract <file> --tier heavy/);
    }
  }
});

function runHook(event, cwd, env, input, host = 'claude-code') {
  return spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', event], {
    cwd,
    env: { ...process.env, ...env },
    input: JSON.stringify(input),
    encoding: 'utf8',
  });
}

test('5. user_prompt_submit names the mode in a project and is silent outside one', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    for (const [mode, expected] of [['cli', /delegation: cli/], ['native', /delegation: native/]]) {
      setMode(root, mode);
      const res = runHook('user_prompt_submit', root, env, { hook_event_name: 'UserPromptSubmit', cwd: root, prompt: 'hi' });
      assert.strictEqual(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
      assert.match(out.hookSpecificOutput.additionalContext, expected);
    }
    const bare = mkProject();
    const res = runHook('user_prompt_submit', bare, env, { hook_event_name: 'UserPromptSubmit', cwd: bare, prompt: 'hi' });
    assert.strictEqual(res.status, 0);
    assert.strictEqual(res.stdout.trim(), '');
  });
});

test('6. claude-code install registers UserPromptSubmit and guards Task and Agent', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['hooks', 'install', '--host', 'claude-code']);
    const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'));
    assert.ok(Array.isArray(settings.hooks.UserPromptSubmit) && settings.hooks.UserPromptSubmit.length, 'UserPromptSubmit entry');
    const matchers = settings.hooks.PreToolUse.map((e) => e.matcher || '');
    for (const tool of ['Task', 'Agent']) {
      assert.ok(matchers.some((m) => new RegExp(`^(?:${m})$`).test(tool)), `PreToolUse matcher covers ${tool}: ${matchers}`);
    }
  });
});

test('Codex prompt ignores chat -d and launch handlers enforce research brief rules', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    ok(cwd, env, ['init']);
    const ctx = { cwd, session_id: 'codex-test' };
    const prompt = runHook('user_prompt_submit', cwd, env, { ...ctx, prompt: '/maestro -d' }, 'codex');
    assert.match(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext, /delegation: native/);
    assert.strictEqual(JSON.parse(runCli(['session'], { cwd, env }).stdout).delegation, 'native');
    assert.ok(!fs.existsSync(path.join(cwd, '.maestro', 'project', 'delegation.json')));
    assert.ok(!fs.existsSync(path.join(cwd, '.maestro', 'session', 'grants.json')));
    // Mode change from terminal -d re-emits cli on the next Codex prompt.
    session.enableOwner(cwd);
    const afterOwner = runHook('user_prompt_submit', cwd, env, { ...ctx, prompt: 'continue' }, 'codex');
    assert.match(JSON.parse(afterOwner.stdout).hookSpecificOutput.additionalContext, /delegation: cli/);
    // Repeated prompt with unchanged mode is debounced.
    const repeat = runHook('user_prompt_submit', cwd, env, { ...ctx, prompt: 'still going' }, 'codex');
    assert.strictEqual(repeat.stdout, '');
    const brief = '.maestro/session/briefs/research.md';
    put(path.join(cwd, brief), '# Read README only');
    for (const tool_name of ['Agent', 'spawn_agent', 'collaboration.spawn_agent']) {
      const launch = (message, opts = {}) => runHook('pre_tool_use', cwd, env, {
        ...ctx, tool_name, tool_input: { task_name: 'research', message, ...opts },
      }, 'codex');
      const denied = JSON.parse(launch('Read README').stdout).hookSpecificOutput;
      assert.strictEqual(denied.permissionDecision, 'deny');
      assert.match(denied.permissionDecisionReason, /SUBAGENT_WITHOUT_BRIEF/);
      for (const opts of [{}, { fork_turns: 'all' }]) {
        const out = JSON.parse(launch('Read ' + brief, opts).stdout).hookSpecificOutput;
        assert.strictEqual(out.permissionDecision, 'deny');
        assert.match(out.permissionDecisionReason, /SUBAGENT_CONTEXT/);
      }
      const allowed = launch('Read ' + brief, { fork_turns: 'none' });
      assert.strictEqual(allowed.status, 0);
      assert.strictEqual(allowed.stdout, '');
    }
  });
});
