'use strict';

// Acceptance tests for PHASE-04 — owner-terminal `maestro guard pause|resume|status`.
// Written test-first in PHASE-01: fails until PHASE-04 implements guard pause,
// chained events, guard/hook integration, gates, audit continuity, and monitor status.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });
const guardPausePath = (root) => path.join(root, '.maestro', 'project', 'guard-pause.json');
const historyPath = (root) => path.join(root, '.maestro', 'project', 'history.jsonl');
const changesPath = (root) => path.join(root, '.maestro', 'audit', 'changes.jsonl');
const activeRunsPath = (root) => path.join(root, '.maestro', 'session', 'active-runs.json');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function assertGateRefusal(res, code, label) {
  assert.strictEqual(res.status, 3, `${label}: expected exit 3, got ${res.status}; stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes(code), `${label}: stderr must include ${code}; got ${res.stderr}`);
}

function inProject(fn) {
  const root = mkProject();
  return withHome((_home, env) => {
    runOk(root, env, ['init']);
    return fn(root, env);
  });
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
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

function preTool(root, env, toolName, toolInput, extra = {}) {
  return runHook('pre_tool_use', root, env, {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-gp',
    tool_name: toolName,
    tool_input: toolInput,
    ...extra,
  });
}

function expectDeny(res, code, label) {
  assert.notStrictEqual(res.stdout.trim(), '', `${label}: expected deny JSON with ${code}`);
  const out = JSON.parse(res.stdout);
  assert.strictEqual(out.decision, 'block', `${label}: expected decision "block", got ${res.stdout}`);
  assert.ok(String(out.reason || '').includes(code), `${label}: expected reason containing ${code}, got ${out.reason}`);
}

function expectAllow(res, label) {
  const raw = res.stdout.trim();
  if (!raw) return;
  const out = JSON.parse(raw);
  assert.notStrictEqual(out.decision, 'block', `${label}: expected allow, got ${raw}`);
}

function hookContextText(res) {
  const raw = res.stdout.trim();
  if (!raw) return '';
  const parsed = JSON.parse(raw);
  if (typeof parsed.context === 'string') return parsed.context;
  if (parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput.additionalContext === 'string') {
    return parsed.hookSpecificOutput.additionalContext;
  }
  return raw;
}

function put(root, rel, text) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// --- minimal lifecycle walk helpers (mirrors tests/final-gates.test.js) ---

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify guard pause lifecycle gates.',
  '## Intent', '- Literal ask: pause and resume guard cleanly.',
  '## End result', 'Close and archive refuse while paused.',
  '## Problem', 'No pause mechanism exists.',
  '## What exists now', 'An empty project.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Walk one minimal phase for guard pause gate checks.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No external publishing.',
  '',
  '## Architecture',
  '- Minimal fixture.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- None.',
  '',
  '## Verification strategy',
  '- node acceptance/phase-01.test.js',
  '',
].join('\n');

const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Minimal phase.',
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
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- t1: minimal task',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

function walkToBeforePhaseClose(root, env) {
  put(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'p21 walk']);
  }
  put(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  put(root, '.maestro/project/QUESTIONS.md', '# QUESTIONS\n\nNo open questions.\n');
  runOk(root, env, ['plan', 'submit']);
  runOk(root, env, ['questions', 'check']);
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'p21 walk']);
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'p21 walk']);
  const phaseMd = put(root, '.maestro/notes/PHASE-01.md', PHASE_TEXT);
  put(root, 'acceptance/phase-01.test.js', "'use strict';\nrequire('node:assert').ok(true);\n");
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'p21 walk']);
  runHook('post_tool_use', root, env, {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-walk',
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, 'acceptance', 'phase-01.test.js'), content: 'x\n' },
    agent_id: 'impl-01',
  });
  runOk(root, env, ['phase', 'start', '01']);
  const contractFile = put(root, '.maestro/notes/contract-t1.json', fs.readFileSync(VALID_CONTRACT, 'utf8'));
  runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile]);
  runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy']);
  const reportAbs = put(root, '.maestro/evidence/01/t1/report.md', '# Report t1\n\nDone.\n');
  runOk(root, env, ['task', 'returned', 't1', '--report', reportAbs]);
  const reviewReport = put(root, '.maestro/notes/review-t1.md', '# Review t1\n\nClean.\n');
  runOk(root, env, ['review', 'diff', 't1']);
  runOk(root, env, ['review', 'verify', 't1']);
  runOk(root, env, ['review', 'independent', 't1', '--reviewer', 'reviewer-z', '--report', reviewReport]);
  runOk(root, env, ['task', 'accept', 't1']);
  const verifyLog = put(root, '.maestro/notes/verify.log', 'exit 0 node -e "process.exit(0)"\nexit 0\n');
  const phaseReport = put(root, '.maestro/notes/PHASE-REPORT-01.md', '# Phase 01\n\nDone.\n');
  runOk(root, env, ['phase', 'evidence', '01', '--verify-log', verifyLog, '--report', phaseReport]);
}

function walkFromClosedPhaseToReporting(root, env) {
  runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 'p21 walk']);
  const finalAudit = put(root, '.maestro/notes/final-audit.md', '# Final Audit\n\nNo critical findings.\n');
  runOk(root, env, ['audit', 'final', '--report', finalAudit, '--reviewer', 'reviewer-z', '--open-critical', '0']);
  runOk(root, env, ['state', 'transition', 'reporting', '--reason', 'p21 walk']);
  put(root, '.maestro/project/FINAL-REPORT.md', '# Final Report\n\nCompleted.\n');
}

// --- tests -----------------------------------------------------------------

test('guard pause and resume refuse OWNER_TERMINAL_REQUIRED inside an agent session and in guard OWNER_ONLY (including quoted forms)', () => {
  inProject((root, env) => {
    // CLI refusal inside an agent session.
    const cliPause = runCli(['guard', 'pause', '--note', 'quick typo fix'], { cwd: root, env: agentEnv(env) });
    assertGateRefusal(cliPause, 'OWNER_TERMINAL_REQUIRED', 'CLI guard pause in agent session');
    assert.strictEqual(fs.existsSync(guardPausePath(root)), false, 'refused pause must not write guard-pause.json');

    runOk(root, env, ['guard', 'pause', '--note', 'owner pause']);
    const cliResume = runCli(['guard', 'resume'], { cwd: root, env: agentEnv(env) });
    assertGateRefusal(cliResume, 'OWNER_TERMINAL_REQUIRED', 'CLI guard resume in agent session');

    // Hook OWNER_ONLY refusal including quoted subcommand forms.
    for (const command of [
      'maestro guard pause --note "fix"',
      'maestro guard resume',
      'maestro "guard" "pause" --note "fix"',
      "maestro guard 'resume'",
      'maestro "guard" \'pause\'',
    ]) {
      const res = preTool(root, env, 'Bash', { command });
      expectDeny(res, 'OWNER_TERMINAL_REQUIRED', `guard OWNER_ONLY for: ${command}`);
    }

    // Read-only status check stays allowed.
    expectAllow(preTool(root, env, 'Bash', { command: 'maestro guard status' }), 'maestro guard status allowed');
  });
});

test('owner-terminal guard pause writes chained GUARD_PAUSED event with sha256; forged file without event is ignored', () => {
  inProject((root, env) => {
    // Forged guard-pause.json without a matching chained event must do nothing.
    put(
      root,
      '.maestro/project/guard-pause.json',
      `${JSON.stringify({ paused: true, note: 'forged', ts: new Date().toISOString() }, null, 2)}\n`,
    );
    expectDeny(
      preTool(root, env, 'Write', { file_path: path.join(root, 'src', 'forged.js'), content: 'x' }),
      'MAIN_AGENT_PRODUCT_WRITE',
      'forged guard-pause.json must be ignored by guard',
    );
    const forgedStatus = runOk(root, env, ['guard', 'status']);
    assert.doesNotMatch(forgedStatus.stdout, /\bguard:\s*paused\b/i, 'forged guard-pause.json must not report active pause');

    // Real owner-terminal pause writes guard-pause.json backed by chained GUARD_PAUSED event with matching sha256.
    runOk(root, env, ['guard', 'pause', '--note', 'quick README tweak']);
    assert.ok(fs.existsSync(guardPausePath(root)), 'owner pause must write .maestro/project/guard-pause.json');
    const fileSha = sha256Hex(fs.readFileSync(guardPausePath(root)));
    const pausedEvents = readJsonl(historyPath(root)).filter((line) => line.type === 'GUARD_PAUSED');
    assert.strictEqual(pausedEvents.length, 1, 'owner pause must append one GUARD_PAUSED history event');
    const eventValues = Object.values(pausedEvents[0].data || {});
    assert.ok(eventValues.includes(fileSha), `GUARD_PAUSED event data must include sha256 ${fileSha}`);
  });
});

test('owner-terminal guard pause refuses RUN_IN_FLIGHT while a live run is active', () => {
  inProject((root, env) => {
    put(
      root,
      '.maestro/session/active-runs.json',
      `${JSON.stringify(
        [
          {
            token_sha256: sha256Hex('live-token'),
            run_id: 'run-live',
            engine: 'codex',
            task_id: 't1',
            phase: '01',
            pid: process.pid,
            started_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600000).toISOString(),
          },
        ],
        null,
        2,
      )}\n`,
    );

    const res = runCli(['guard', 'pause', '--note', 'blocked by live run'], { cwd: root, env });
    assertGateRefusal(res, 'RUN_IN_FLIGHT', 'guard pause with live run');
    assert.strictEqual(fs.existsSync(guardPausePath(root)), false, 'refused pause must not write guard-pause.json');
  });
});

test('while paused: product writes and unbriefed subagents are allowed, while security boundaries stay denied', () => {
  inProject((root, env) => {
    // Prepare a hardlink inside .maestro/ referencing a product file.
    const realFile = put(root, 'src/real.js', 'module.exports = 1;\n');
    const hardlinkPath = path.join(root, '.maestro', 'notes', 'linked.md');
    fs.mkdirSync(path.dirname(hardlinkPath), { recursive: true });
    fs.linkSync(realFile, hardlinkPath);

    runOk(root, env, ['guard', 'pause', '--note', 'small edit window']);

    // Allowed while paused.
    expectAllow(
      preTool(root, env, 'Write', { file_path: path.join(root, 'src', 'small.js'), content: 'export const x = 1;\n' }),
      'main Write product file allowed while paused',
    );
    expectAllow(
      preTool(root, env, 'Bash', { command: 'echo ok > src/small.txt' }),
      'main shell redirect product write allowed while paused',
    );
    expectAllow(
      preTool(root, env, 'Task', { description: 'quick lookup', prompt: 'Inspect src/' }),
      'subagent launch without brief allowed while paused',
    );

    // Still strictly denied while paused.
    expectDeny(
      preTool(root, env, 'Write', { file_path: guardPausePath(root), content: '{}' }),
      'CLI_ONLY_FILE',
      'guard-pause.json stays CLI_ONLY_FILE while paused',
    );
    expectDeny(
      preTool(root, env, 'Write', { file_path: path.join(root, '.maestro', 'project', 'state.json'), content: '{}' }),
      'CLI_ONLY_FILE',
      'state.json stays CLI_ONLY_FILE while paused',
    );
    expectDeny(
      preTool(
        root,
        env,
        'Write',
        { file_path: path.join(root, '.maestro', 'setup', 'INDEX.md'), content: 'tamper' },
        { agent_id: 'sub-1' },
      ),
      'SETUP_PROTECTED',
      'subagent write to .maestro/setup/ stays SETUP_PROTECTED while paused',
    );
    expectDeny(
      preTool(root, env, 'Bash', { command: 'maestro mission shelve demo' }),
      'OWNER_TERMINAL_REQUIRED',
      'owner-only command stays denied while paused',
    );
    expectDeny(
      preTool(root, env, 'Bash', { command: 'MAESTRO_OWNER_TERMINAL=1 maestro status' }),
      'OWNER_ESCAPE',
      'OWNER_ESCAPE stays denied while paused',
    );
    expectDeny(
      preTool(root, env, 'Bash', { command: 'maestro hooks remove' }),
      'HOOK_SELF_REMOVE',
      'HOOK_SELF_REMOVE stays denied while paused',
    );
    expectDeny(
      preTool(root, env, 'Bash', { command: `node ${HOOK_ENTRY} --host claude-code --event pre_tool_use` }),
      'HOOK_ENTRY_INVOKED',
      'HOOK_ENTRY_INVOKED stays denied while paused',
    );
    expectDeny(
      preTool(root, env, 'Bash', { command: 'git config core.hooksPath /tmp/evil' }),
      'GIT_TAMPER',
      'GIT_TAMPER stays denied while paused',
    );
    expectDeny(
      preTool(root, env, 'Write', { file_path: hardlinkPath, content: 'overwrite' }),
      'HARDLINK_TARGET',
      'HARDLINK_TARGET stays denied while paused',
    );
  });
});

test('while paused: post_tool_use logs owner-bypass, hooks show paused notice, and status/monitor report paused', () => {
  inProject((root, env) => {
    runOk(root, env, ['guard', 'pause', '--note', 'quick tweak']);

    const edited = path.join(root, 'src', 'tweak.js');
    put(root, 'src/tweak.js', 'module.exports = 2;\n');
    runHook('post_tool_use', root, env, {
      hook_event_name: 'PostToolUse',
      session_id: 'sess-gp',
      tool_name: 'Write',
      tool_input: { file_path: edited, content: 'module.exports = 2;\n' },
    });
    const changes = readJsonl(changesPath(root));
    assert.ok(changes.length >= 1, 'post_tool_use must append a change line');
    assert.strictEqual(changes[changes.length - 1].actor, 'owner-bypass', 'actor while paused must be owner-bypass');

    const startRes = runHook('session_start', root, env, {
      hook_event_name: 'SessionStart',
      session_id: 'sess-gp-start',
      source: 'startup',
    });
    assert.match(hookContextText(startRes), /paused/i, 'session_start must show paused notice');

    const promptRes = runHook('user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-gp-start',
      prompt: 'continue',
    });
    assert.match(hookContextText(promptRes), /paused/i, 'user_prompt_submit must show paused notice');

    const st = runOk(root, env, ['status']);
    assert.match(st.stdout, /paused/i, 'maestro status must report guard paused');

    const gs = runOk(root, env, ['guard', 'status']);
    assert.match(gs.stdout, /paused/i, 'maestro guard status must report guard paused');

    const mon = runOk(root, env, ['monitor', '--json']);
    const snapText = JSON.stringify(JSON.parse(mon.stdout));
    assert.match(snapText, /guard.*paused|paused.*guard/i, 'maestro monitor --json must report guard paused');
  });
});

test('phase close and archive --reason final refuse GUARD_PAUSED while paused', () => {
  inProject((root, env) => {
    walkToBeforePhaseClose(root, env);

    runOk(root, env, ['guard', 'pause', '--note', 'pause before phase close']);
    const closeRefused = runCli(['phase', 'close', '01'], { cwd: root, env });
    assertGateRefusal(closeRefused, 'GUARD_PAUSED', 'phase close while paused');

    runOk(root, env, ['guard', 'resume']);
    runOk(root, env, ['phase', 'close', '01']);

    walkFromClosedPhaseToReporting(root, env);
    runOk(root, env, ['guard', 'pause', '--note', 'pause before final archive']);
    const archiveRefused = runCli(['archive', '--reason', 'final'], { cwd: root, env });
    assertGateRefusal(archiveRefused, 'GUARD_PAUSED', 'archive --reason final while paused');
  });
});

test('guard resume attributes pause-window edits to owner so audit verify passes and restores enforcement', () => {
  inProject((root, env) => {
    runOk(root, env, ['guard', 'pause', '--note', 'owner direct edit']);

    // Direct owner edit without any post_tool_use hook firing.
    put(root, 'src/owner-direct.js', 'module.exports = "owner";\n');

    runOk(root, env, ['guard', 'resume']);

    const resumedEvents = readJsonl(historyPath(root)).filter((line) => line.type === 'GUARD_RESUMED');
    assert.strictEqual(resumedEvents.length, 1, 'guard resume must append GUARD_RESUMED event');

    const ownerLines = readJsonl(changesPath(root)).filter(
      (line) => line.actor === 'owner' && Array.isArray(line.paths) && line.paths.includes('src/owner-direct.js'),
    );
    assert.ok(ownerLines.length >= 1, 'guard resume must append owner attribution for pause-window changes');

    const verify = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(verify.status, 0, `audit verify must pass after resume; stdout: ${verify.stdout}`);

    // Normal enforcement is restored.
    expectDeny(
      preTool(root, env, 'Write', { file_path: path.join(root, 'src', 'after.js'), content: 'x' }),
      'MAIN_AGENT_PRODUCT_WRITE',
      'main Write denied again after resume',
    );
    expectDeny(
      preTool(root, env, 'Task', { description: 'lookup', prompt: 'Inspect src/' }),
      'SUBAGENT_WITHOUT_BRIEF',
      'unbriefed subagent denied again after resume',
    );
  });
});
