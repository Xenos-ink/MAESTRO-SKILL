'use strict';

// Acceptance tests for PHASE-02 — terminal-only CLI delegation and
// prompt-hook debouncing (ADR-009, ADR-010; decisions D-001, D-002).
// Written test-first in PHASE-01: fails on the pre-PHASE-02 codebase where
// chat grants, attest.js, and unconditional prompt injection still exist.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const ATTEST_MODULE = path.join(repoRoot, 'lib', 'core', 'attest.js');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });
const grantsPath = (root) => path.join(root, '.maestro', 'session', 'grants.json');
const attestDir = (root) => path.join(root, '.maestro', 'session', 'attestations');
const delegationPath = (root) => path.join(root, '.maestro', 'project', 'delegation.json');
const historyPath = (root) => path.join(root, '.maestro', 'project', 'history.jsonl');

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function inProject(fn) {
  const root = mkProject();
  return withHome((_home, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);
    return fn(root, env);
  });
}

function readHistory(root) {
  if (!fs.existsSync(historyPath(root))) return [];
  return fs
    .readFileSync(historyPath(root), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function runHook(host, event, root, env, payload) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', event], {
    cwd: root,
    env: agentEnv(env),
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `${host} ${event} hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function hookContextText(res) {
  const raw = res.stdout.trim();
  if (!raw) return '';
  const parsed = JSON.parse(raw);
  if (typeof parsed.context === 'string') return parsed.context;
  if (parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput.additionalContext === 'string') {
    return parsed.hookSpecificOutput.additionalContext;
  }
  if (Array.isArray(parsed.injectSteps) && parsed.injectSteps[0] && parsed.injectSteps[0].systemMessage) {
    return String(parsed.injectSteps[0].systemMessage.systemMessage || '');
  }
  return raw;
}

function claudeDenyReason(res, label) {
  assert.notStrictEqual(res.stdout.trim(), '', `${label}: expected deny JSON`);
  const parsed = JSON.parse(res.stdout);
  assert.strictEqual(parsed.decision, 'block', `${label}: expected decision "block", got ${res.stdout}`);
  return String(parsed.reason || '');
}

function readSession(root, env) {
  const res = runCli(['session'], { cwd: root, env: agentEnv(env) });
  assert.strictEqual(res.status, 0, `maestro session must exit 0: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

// --- minimal lifecycle walk to archived (mirrors tests/final-gates.test.js) ---

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify prompt-hook silencing when archived.',
  '## Intent', '- Literal ask: complete and archive a minimal mission.',
  '## End result', 'Mission reaches archived state.',
  '## Problem', 'Archived missions must not emit prompt reminders.',
  '## What exists now', 'An empty project.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Walk one minimal phase to archived.',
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

function put(root, rel, text) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function walkToArchived(root, env) {
  put(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'p20 walk']);
  }
  put(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  put(root, '.maestro/project/QUESTIONS.md', '# QUESTIONS\n\nNo open questions.\n');
  runOk(root, env, ['plan', 'submit']);
  runOk(root, env, ['questions', 'check']);
  runOk(root, env, ['state', 'transition', 'questions_open', '--reason', 'p20 walk']);
  runOk(root, env, ['state', 'transition', 'discussing', '--reason', 'p20 walk']);
  const phaseMd = put(root, '.maestro/notes/PHASE-01.md', PHASE_TEXT);
  put(root, 'acceptance/phase-01.test.js', "'use strict';\nrequire('node:assert').ok(true);\n");
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd]);
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words']);
  runOk(root, env, ['plan', 'freeze']);
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'p20 walk']);
  runHook('claude-code', 'post_tool_use', root, env, {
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
  runOk(root, env, ['phase', 'close', '01']);
  runOk(root, env, ['state', 'transition', 'final_audit', '--reason', 'p20 walk']);
  const finalAudit = put(root, '.maestro/notes/final-audit.md', '# Final Audit\n\nNo critical findings.\n');
  runOk(root, env, ['audit', 'final', '--report', finalAudit, '--reviewer', 'reviewer-z', '--open-critical', '0']);
  runOk(root, env, ['state', 'transition', 'reporting', '--reason', 'p20 walk']);
  put(root, '.maestro/project/FINAL-REPORT.md', '# Final Report\n\nCompleted.\n');
  runOk(root, env, ['archive', '--reason', 'final']);
}

// --- tests -----------------------------------------------------------------

test('lib/core/attest.js is removed', () => {
  assert.strictEqual(fs.existsSync(ATTEST_MODULE), false, 'lib/core/attest.js must not exist');
});

test('user_prompt_submit ignores /maestro -d in chat (claude-code and antigravity)', () => {
  inProject((root, env) => {
    runHook('claude-code', 'session_start', root, env, {
      hook_event_name: 'SessionStart',
      session_id: 'sess-chat',
      source: 'startup',
    });
    for (const prompt of ['/maestro -d', '/maestro -h -d', '/maestro --delegate']) {
      runHook('claude-code', 'user_prompt_submit', root, env, {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'sess-chat',
        prompt,
      });
    }
    runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'conv-chat',
      invocationNum: 0,
      prompt: '/maestro -d',
    });

    assert.strictEqual(fs.existsSync(grantsPath(root)), false, 'grants.json must not be created');
    const granted = readHistory(root).filter((line) => line.type === 'DELEGATION_GRANTED');
    assert.strictEqual(granted.length, 0, 'no DELEGATION_GRANTED event may be recorded');

    assert.strictEqual(readSession(root, env).delegation, 'native', 'effective delegation must stay native');
    const engineDeny = runHook('claude-code', 'pre_tool_use', root, env, {
      hook_event_name: 'PreToolUse',
      session_id: 'sess-chat',
      tool_name: 'Bash',
      tool_input: { command: 'codex exec "task"' },
    });
    assert.match(claudeDenyReason(engineDeny, 'codex launch after chat -d'), /CLI_DELEGATION_DISABLED/);
  });
});

test('terminal maestro -d enables cli across sessions and maestro delegation native disables it', () => {
  inProject((root, env) => {
    runOk(root, env, ['-d']);
    assert.ok(fs.existsSync(delegationPath(root)), 'project/delegation.json must exist');
    const enabledEvents = readHistory(root).filter((line) => line.type === 'DELEGATION_ENABLED');
    assert.strictEqual(enabledEvents.length, 1, 'terminal -d must append DELEGATION_ENABLED');

    // Effective mode is cli for any session_id and without one.
    assert.strictEqual(readSession(root, env).delegation, 'cli');
    for (const sid of ['sess-A', 'sess-B', undefined]) {
      const payload = {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'codex exec "task"' },
      };
      if (sid !== undefined) payload.session_id = sid;
      const res = runHook('claude-code', 'pre_tool_use', root, env, payload);
      assert.match(claudeDenyReason(res, `engine launch with owner -d (${sid || 'none'})`), /CLI_DIRECT_LAUNCH/);
    }

    // Disabling from owner terminal appends DELEGATION_DISABLED and reverts all sessions to native.
    runOk(root, env, ['delegation', 'native']);
    const disabledEvents = readHistory(root).filter((line) => line.type === 'DELEGATION_DISABLED');
    assert.strictEqual(disabledEvents.length, 1, 'maestro delegation native must append DELEGATION_DISABLED');
    assert.strictEqual(readSession(root, env).delegation, 'native');

    const afterDisable = runHook('claude-code', 'pre_tool_use', root, env, {
      hook_event_name: 'PreToolUse',
      session_id: 'sess-A',
      tool_name: 'Bash',
      tool_input: { command: 'codex exec "task"' },
    });
    assert.match(claudeDenyReason(afterDisable, 'engine launch after native'), /CLI_DELEGATION_DISABLED/);
  });
});

test('pre_tool_use creates no .maestro/session/attestations/ files', () => {
  inProject((root, env) => {
    const rel = 'contract-probe.json';
    fs.copyFileSync(VALID_CONTRACT, path.join(root, rel));
    for (const command of [
      'maestro session',
      'maestro status',
      `maestro delegate --contract ${rel} --tier specialized`,
    ]) {
      const res = runHook('claude-code', 'pre_tool_use', root, env, {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-attest-none',
        tool_name: 'Bash',
        tool_input: { command },
      });
      assert.strictEqual(res.stdout.trim(), '', `${command} must be allowed`);
    }
    assert.strictEqual(
      fs.existsSync(attestDir(root)),
      false,
      '.maestro/session/attestations/ must not be created by pre_tool_use',
    );
  });
});

test('user_prompt_submit and Antigravity PreInvocation debounce per session and re-emit on mode change or compact', () => {
  inProject((root, env) => {
    // Claude Code: first prompt emits, repeated prompt with unchanged mode is silent.
    const first = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-deb-1',
      prompt: 'hello',
    });
    assert.match(hookContextText(first), /MAESTRO delegation:\s*native/);

    const second = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-deb-1',
      prompt: 'second turn',
    });
    assert.strictEqual(second.stdout.trim(), '', 'repeated prompt with unchanged mode must emit empty output');

    // A different session_id still receives its own first prompt injection.
    const otherSession = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-deb-2',
      prompt: 'hi from B',
    });
    assert.match(hookContextText(otherSession), /MAESTRO delegation:\s*native/);

    // Delegation mode change causes re-emission for sess-deb-1, then debounces again.
    runOk(root, env, ['-d']);
    const afterEnable = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-deb-1',
      prompt: 'after -d',
    });
    assert.match(hookContextText(afterEnable), /MAESTRO delegation:\s*cli/);

    const afterEnableRepeat = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-deb-1',
      prompt: 'still -d',
    });
    assert.strictEqual(afterEnableRepeat.stdout.trim(), '', 'repeat after mode change must debounce again');

    // Compaction / restore clears debounce so the next prompt re-emits.
    runOk(root, env, ['archive', '--reason', 'compact']);
    runHook('claude-code', 'session_start', root, env, {
      hook_event_name: 'SessionStart',
      session_id: 'sess-deb-1',
      source: 'compact',
    });
    const afterCompact = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-deb-1',
      prompt: 'post compact',
    });
    assert.match(hookContextText(afterCompact), /MAESTRO delegation:\s*cli/, 'prompt after compact must re-emit');

    // Antigravity PreInvocation: first invocationNum 0 emits, second invocationNum 0 with same mode is silent.
    const ag1 = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'conv-deb-ag',
      invocationNum: 0,
      prompt: 'first prompt',
    });
    assert.match(hookContextText(ag1), /MAESTRO delegation:\s*cli/);

    const ag2 = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'conv-deb-ag',
      invocationNum: 0,
      prompt: 'second prompt same mode',
    });
    assert.strictEqual(ag2.stdout.trim(), '', 'repeated Antigravity PreInvocation with unchanged mode must be silent');

    // Switching back to native triggers re-emission on Antigravity too.
    runOk(root, env, ['delegation', 'native']);
    const ag3 = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'conv-deb-ag',
      invocationNum: 0,
      prompt: 'after native',
    });
    assert.match(hookContextText(ag3), /MAESTRO delegation:\s*native/);
  });
});

test('user_prompt_submit and Antigravity PreInvocation stay silent when mission state is archived', () => {
  inProject((root, env) => {
    walkToArchived(root, env);

    const cc = runHook('claude-code', 'user_prompt_submit', root, env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-after-archive',
      prompt: 'follow-up question',
    });
    assert.strictEqual(cc.stdout.trim(), '', 'claude-code prompt hook must stay silent when archived');

    const ag = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'conv-after-archive',
      invocationNum: 0,
      prompt: 'follow-up question',
    });
    assert.strictEqual(ag.stdout.trim(), '', 'antigravity PreInvocation must stay silent when archived');
  });
});

test('SessionStart keeps injecting status and compact restore on every session across agents', () => {
  inProject((root, env) => {
    for (const [host, payloadA, payloadB] of [
      [
        'claude-code',
        { hook_event_name: 'SessionStart', session_id: 'cc-1', source: 'startup' },
        { hook_event_name: 'SessionStart', session_id: 'cc-2', source: 'startup' },
      ],
      [
        'codex',
        { hook_event_name: 'SessionStart', session_id: 'cx-1', source: 'startup' },
        { hook_event_name: 'SessionStart', session_id: 'cx-2', source: 'startup' },
      ],
      [
        'antigravity',
        { conversationId: 'ag-1' },
        { conversationId: 'ag-2' },
      ],
    ]) {
      const first = runHook(host, 'session_start', root, env, payloadA);
      assert.match(hookContextText(first), /MAESTRO/, `${host} first SessionStart must inject status`);

      const second = runHook(host, 'session_start', root, env, payloadB);
      assert.match(hookContextText(second), /MAESTRO/, `${host} second SessionStart must inject status`);
    }

    runOk(root, env, ['archive', '--reason', 'compact']);
    const restored = runHook('claude-code', 'session_start', root, env, {
      hook_event_name: 'SessionStart',
      session_id: 'cc-restore',
      source: 'compact',
    });
    assert.match(hookContextText(restored), /restored after compaction/i, 'SessionStart compact must inject restore summary');
  });
});

test('other sessions or subagents restoring an archive do not break prompt debouncing on antigravity, claude-code, or codex', () => {
  inProject((root, env) => {
    // --- Antigravity: subagent SessionStart restores a Stop checkpoint ---
    runOk(root, env, ['-d']);
    runHook('antigravity', 'session_start', root, env, { conversationId: 'ag-main' });
    const agMainFirst = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'ag-main',
      invocationNum: 0,
      prompt: 'start task',
    });
    assert.match(hookContextText(agMainFirst), /MAESTRO delegation:\s*cli/);

    // Subagent finishes (Stop writes checkpoint) and another subagent starts (SessionStart restores it).
    runHook('antigravity', 'stop', root, env, { conversationId: 'ag-sub-1', continuationActive: false });
    runHook('antigravity', 'session_start', root, env, { conversationId: 'ag-sub-2' });

    // Main conversation's next PreInvocation must stay debounced (silent).
    const agMainAfterSub = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'ag-main',
      invocationNum: 0,
      prompt: 'continue after subagent',
    });
    assert.strictEqual(
      agMainAfterSub.stdout.trim(),
      '',
      'antigravity main conversation must stay debounced after a subagent SessionStart restore',
    );

    // Manual CLI `maestro restore` (no session_id) still invalidates and re-emits once.
    runOk(root, env, ['restore']);
    const agMainAfterManualRestore = runHook('antigravity', 'user_prompt_submit', root, env, {
      conversationId: 'ag-main',
      invocationNum: 0,
      prompt: 'after manual restore',
    });
    assert.match(
      hookContextText(agMainAfterManualRestore),
      /MAESTRO delegation:\s*cli/,
      'manual maestro restore must still trigger one re-emission',
    );

    // --- Claude Code & Codex: parallel session B compacting does not break session A debounce ---
    for (const host of ['claude-code', 'codex']) {
      const sA = `${host}-sess-A`;
      const sB = `${host}-sess-B`;
      const a1 = runHook(host, 'user_prompt_submit', root, env, {
        hook_event_name: 'UserPromptSubmit',
        session_id: sA,
        prompt: 'first A',
      });
      assert.match(hookContextText(a1), /MAESTRO delegation:\s*cli/, `${host} A first prompt emits`);

      const b1 = runHook(host, 'user_prompt_submit', root, env, {
        hook_event_name: 'UserPromptSubmit',
        session_id: sB,
        prompt: 'first B',
      });
      assert.match(hookContextText(b1), /MAESTRO delegation:\s*cli/, `${host} B first prompt emits`);

      // Session B compacts and restores.
      runOk(root, env, ['archive', '--reason', 'compact']);
      runHook(host, 'session_start', root, env, {
        hook_event_name: 'SessionStart',
        session_id: sB,
        source: 'compact',
      });

      // Session A did NOT compact: must remain silent.
      const a2 = runHook(host, 'user_prompt_submit', root, env, {
        hook_event_name: 'UserPromptSubmit',
        session_id: sA,
        prompt: 'second A while B compacted',
      });
      assert.strictEqual(a2.stdout.trim(), '', `${host} session A must stay debounced when session B compacts`);

      // Session B DID compact: must re-emit once.
      const b2 = runHook(host, 'user_prompt_submit', root, env, {
        hook_event_name: 'UserPromptSubmit',
        session_id: sB,
        prompt: 'B after compact',
      });
      assert.match(hookContextText(b2), /MAESTRO delegation:\s*cli/, `${host} session B must re-emit after its own compact`);

      // When Session A itself compacts, Session A MUST re-emit once.
      runHook(host, 'session_start', root, env, {
        hook_event_name: 'SessionStart',
        session_id: sA,
        source: 'compact',
      });
      const a3 = runHook(host, 'user_prompt_submit', root, env, {
        hook_event_name: 'UserPromptSubmit',
        session_id: sA,
        prompt: 'A after its own compact',
      });
      assert.match(hookContextText(a3), /MAESTRO delegation:\s*cli/, `${host} session A must re-emit after its own compact`);
    }
  });
});
