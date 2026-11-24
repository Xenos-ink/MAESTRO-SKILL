'use strict';

// UserPromptSubmit: on every user prompt in a MAESTRO project, a short
// reminder of the delegation mode and its routing, read from the session
// record. Outside a project (no .maestro/project/state.json) it adds
// nothing. Errors fail open (no context).

const fs = require('node:fs');

const paths = require('../../../lib/core/paths.js');
const { delegationEnabled } = require('../../../lib/commands/session.js');

const CLI = [
  'MAESTRO delegation: cli (-d). Coding (features, refactors, bug fixes, heavy tests) goes only to a CLI implementer:',
  'maestro -d delegate --contract <file> --tier heavy. Subagents (with a maestro brief) do planning, review of returned',
  'work, web research, evidence gathering and light tests only. You never write product code; never launch an engine directly.',
].join(' ');
const NATIVE = [
  'MAESTRO delegation: native (no -d). Every task runs on a native subagent launched with the brief maestro delegate',
  'prints; never launch an engine CLI, a relay or another delegation skill. You never write product code.',
].join(' ');

function run(ctx) {
  try {
    const root = ctx.root();
    if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
    return { decision: 'context', event: ctx.event, context: delegationEnabled(root) ? CLI : NATIVE };
  } catch {
    return { decision: 'allow' };
  }
}

module.exports = { run };
