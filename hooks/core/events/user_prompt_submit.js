'use strict';

// UserPromptSubmit: on every user prompt in a MAESTRO project, a short
// reminder of the delegation mode and its routing, read from the session
// record for THIS conversation (payload.session_id; a mode another
// conversation set does not count). Outside a project (no
// .maestro/project/state.json) it adds nothing. Errors fail open (no context).
//
// A prompt that starts with the /maestro invocation sets the mode at once
// from the user's own words: "/maestro -d ..." records cli for this
// conversation, "/maestro" without -d records native. The record never lags
// behind what the user just typed (before 0.8.1 it changed only when the
// agent ran `maestro`, so the reminder could show an older conversation's -d).

const fs = require('node:fs');

const paths = require('../../../lib/core/paths.js');
const { delegationEnabled, recordMode } = require('../../../lib/commands/session.js');

const CLI = [
  'MAESTRO delegation: cli (-d). Coding (features, refactors, bug fixes, heavy tests) goes only to a CLI implementer:',
  'maestro -d delegate --contract <file> --tier heavy. Subagents (with a maestro brief) do planning, review of returned',
  'work, web research, evidence gathering and light tests only. You never write product code; never launch an engine directly.',
].join(' ');
const NATIVE = [
  'MAESTRO delegation: native (no -d). Every task runs on a native subagent launched with the brief maestro delegate',
  'prints; never launch an engine CLI, a relay or another delegation skill. You never write product code.',
].join(' ');

// The /maestro invocation at the very start of the prompt (also the
// plugin-qualified "/<plugin>:maestro"), with its flags up to the first word
// that is not a flag: {delegate: boolean} or null when the prompt does not
// start with it.
const INVOCATION = /^\s*\/(?:[\w.-]+:)?maestro(?=\s|$)((?:\s+-[A-Za-z]+)*)/;
function invocation(prompt) {
  const m = INVOCATION.exec(typeof prompt === 'string' ? prompt : '');
  if (!m) return null;
  const flags = m[1].trim().split(/\s+/).filter(Boolean);
  return { delegate: flags.some((f) => /^-[A-Za-z]*d/.test(f)) };
}

function run(ctx) {
  try {
    const root = ctx.root();
    if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
    const payload = ctx.payload || {};
    const sessionId = typeof payload.session_id === 'string' && payload.session_id !== '' ? payload.session_id : null;
    const invoked = invocation(payload.prompt);
    if (invoked) recordMode(root, { delegation: invoked.delegate ? 'cli' : 'native', sessionId });
    return { decision: 'context', event: ctx.event, context: delegationEnabled(root, sessionId) ? CLI : NATIVE };
  } catch {
    return { decision: 'allow' };
  }
}

module.exports = { run, invocation };
