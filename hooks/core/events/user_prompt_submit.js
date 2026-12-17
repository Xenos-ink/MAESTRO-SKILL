'use strict';

// UserPromptSubmit: on every user prompt in a MAESTRO project, a short
// reminder of the delegation mode and its routing, read from the session
// record. Outside a project (no .maestro/project/state.json) it adds nothing.
// D-002: a prompt that invokes `/maestro` with -d (`/maestro -d`,
// `/maestro -h -d`) is the owner's chat grant: it records delegation "cli",
// set_by "owner-chat", for that conversation only. The grant comes from the
// host's prompt payload, never from anything the agent can write; a new
// conversation resets it, and a resume keeps it only for the same session_id.
// Errors fail open (no context).

const fs = require('node:fs');

const paths = require('../../../lib/core/paths.js');
const session = require('../../../lib/commands/session.js');

const CLI = [
  'MAESTRO delegation: cli (-d). Coding (features, refactors, bug fixes, heavy tests) goes only to a CLI implementer:',
  'maestro delegate --contract <file> --tier heavy (never add -d yourself). Subagents (with a maestro brief) do planning,',
  'review of returned work, web research, evidence gathering and light tests only. You never write product code; never launch an engine directly.',
].join(' ');
const NATIVE = [
  'MAESTRO delegation: native (no -d). Every task runs on a native subagent launched with the brief maestro delegate',
  'prints; never launch an engine CLI, a relay or another delegation skill. You never write product code.',
].join(' ');

// `/maestro` at the start of the prompt, with -d or --delegate in the leading
// flag run (the words before the first non-flag argument or `--`). A `-d`
// mentioned later in the text (`/maestro what does -d do?`, `/maestro do not
// use -d`) is prose, not an invocation, and grants nothing.
const MAESTRO_CALL = /^\s*\/maestro(?:\s+([\s\S]*))?$/;

function grants(prompt) {
  if (typeof prompt !== 'string') return false;
  const m = MAESTRO_CALL.exec(prompt);
  if (!m) return false;
  const flags = [];
  for (const arg of (m[1] || '').split(/\s+/).filter(Boolean)) {
    if (arg === '--' || !arg.startsWith('-')) break;
    flags.push(arg);
  }
  return flags.some((arg) => arg === '-d' || arg === '--delegate');
}

function run(ctx) {
  try {
    const root = ctx.root();
    if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
    const payload = ctx.payload || {};
    const record = session.read(root);
    const sessionId = typeof payload.session_id === 'string' && payload.session_id !== '' ? payload.session_id : null;
    let ignored = false;
    // The grant is bound to the conversation that received it and comes only
    // from the host's prompt payload; a prompt without a session_id, or from
    // a conversation other than the open record, never overwrites the record.
    // session.grantChat writes the record and appends the chained
    // DELEGATION_GRANTED event the record is trusted by. A host whose payload
    // does not carry the user's own words (a follow-up model call) never
    // grants: maestro-hook.js sets ctx.grant false.
    if (ctx.grant !== false && grants(payload.prompt) && sessionId) {
      const sameConversation = !record.session_id || record.session_id === sessionId;
      if (sameConversation) session.grantChat(root, sessionId);
      else ignored = true;
    }
    const cli = session.delegationEnabled(root, sessionId);
    const lines = [cli ? CLI : NATIVE];
    if (ctx.host === 'codex') {
      lines[0] = cli
        ? 'MAESTRO delegation: cli. Coding only via maestro delegate --tier heavy with a contract. Never add -d or run engines directly.'
        : 'MAESTRO delegation: native. No engine CLI or -d.';
      lines.push('No product edits by the lead. Use maestro status for progress. Brief only, fork_turns="none" when supported. Wait for completion without polling logs.');
    }
    if (ignored) {
      lines.push(
        `MAESTRO: this /maestro -d was not granted to conversation ${sessionId}; the open session record belongs to another conversation. Start a new conversation or ask the owner to run \`maestro -d\` in their own terminal.`,
      );
    }
    return { decision: 'context', event: ctx.event, context: lines.join('\n') };
  } catch {
    return { decision: 'allow' };
  }
}

module.exports = { run, grants };
