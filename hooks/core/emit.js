'use strict';

// P9 — per-host output rendering (master mission §6.7). A handler returns a
// verdict; render() turns it into {code, stdout, stderr} in the host's hook
// contract (tests/guard.test.js header):
//   deny  claude-code  exit 0 + stdout {"decision":"block","reason":...}
//         codex        exit 0 + stdout {"hookSpecificOutput":{"hookEventName":
//                        "PreToolUse","permissionDecision":"deny",
//                        "permissionDecisionReason":...}}
//         zcode, kimi-code, opencode (and any unknown host)
//                      exit 2 + the reason on stderr
//   allow every host: exit 0, nothing printed
//   context (later events, e.g. session_start)
//         claude-code, codex  {"hookSpecificOutput":{hookEventName, additionalContext}}
//         zcode               {"additionalContext": ...} (only that key)
//         kimi-code, opencode the text on stdout

const HOOK_EVENT_NAMES = {
  session_start: 'SessionStart',
  pre_tool_use: 'PreToolUse',
  post_tool_use: 'PostToolUse',
  post_tool_use_failure: 'PostToolUseFailure',
  pre_compact: 'PreCompact',
  stop: 'Stop',
  session_end: 'SessionEnd',
  user_prompt_submit: 'UserPromptSubmit',
};

const ALLOW = Object.freeze({ code: 0, stdout: '', stderr: '' });

const json = (obj) => `${JSON.stringify(obj)}\n`;

function deny(host, reason) {
  if (host === 'claude-code') {
    return { code: 0, stdout: json({ decision: 'block', reason }), stderr: '' };
  }
  if (host === 'antigravity') {
    return { code: 0, stdout: json({ decision: 'deny', reason }), stderr: '' };
  }
  if (host === 'codex') {
    return {
      code: 0,
      stdout: json({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      }),
      stderr: '',
    };
  }
  return { code: 2, stdout: '', stderr: `${reason}\n` };
}

function context(host, event, text) {
  if (host === 'claude-code' || host === 'codex') {
    const hookEventName = HOOK_EVENT_NAMES[event] || event;
    return { code: 0, stdout: json({ hookSpecificOutput: { hookEventName, additionalContext: text } }), stderr: '' };
  }
  if (host === 'antigravity') {
    return { code: 0, stdout: json({ injectSteps: [{ systemMessage: { systemMessage: text } }] }), stderr: '' };
  }
  if (host === 'zcode') return { code: 0, stdout: json({ additionalContext: text }), stderr: '' };
  return { code: 0, stdout: `${text}\n`, stderr: '' };
}

// verdict: {decision: 'allow'} | {decision: 'deny', reason} |
//          {decision: 'context', event, context} |
//          {decision: 'fail', reason}  every host: exit 1 + the reason on
//            stderr (pre_compact archive failure, §6.7 — never a deny/block)
function render(host, verdict) {
  if (verdict && verdict.decision === 'deny') return deny(host, verdict.reason);
  if (verdict && verdict.decision === 'fail') return { code: 1, stdout: '', stderr: `${verdict.reason}\n` };
  if (verdict && verdict.decision === 'context') return context(host, verdict.event, verdict.context);
  return ALLOW;
}

module.exports = { render, HOOK_EVENT_NAMES };
