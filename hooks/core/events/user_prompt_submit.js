'use strict';

// UserPromptSubmit: on every user prompt in a MAESTRO project, a short
// reminder of the delegation mode and its routing, read from the session
// record. Outside a project (no .maestro/project/state.json) it adds nothing.
// D-002: a prompt that invokes `/maestro` with -d (`/maestro -d`,
// `/maestro -h -d`) is the owner's chat grant: it records delegation "cli",
// set_by "owner-chat", for that session only (grants are stored per session,
// so concurrent conversations hold their own). The grant comes from the host's
// prompt payload, never from anything the agent can write; the reminder is
// computed for the payload session_id and names GRANT_OTHER_SESSION /
// GRANT_SESSION_UNVERIFIED when a valid grant belongs to another session or
// the session is unproven. Errors fail open (no context).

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
    const sessionId = typeof payload.session_id === 'string' && payload.session_id !== '' ? payload.session_id : null;
    let unverifiedGrant = false;
    // The grant is bound to the conversation that received it and comes only
    // from the host's prompt payload; it is stored per session, so concurrent
    // conversations hold their own grants. A prompt without a session_id
    // grants nothing. session.grantChat writes the per-session grant and
    // appends the chained DELEGATION_GRANTED event it is trusted by. A host
    // whose payload does not carry the user's own words (a follow-up model
    // call) never grants: maestro-hook.js sets ctx.grant false.
    if (ctx.grant !== false && grants(payload.prompt)) {
      if (sessionId) session.grantChat(root, sessionId);
      else unverifiedGrant = true;
    }
    const mode = session.effective(root, sessionId || undefined);
    const cli = mode.delegation === 'cli';
    const lines = [cli ? CLI : NATIVE];
    if (ctx.host === 'codex') {
      lines[0] = cli
        ? 'MAESTRO delegation: cli. Coding only via maestro delegate --tier heavy with a contract. Never add -d or run engines directly.'
        : 'MAESTRO delegation: native. No engine CLI or -d.';
      lines.push('No product edits by the lead. Use maestro status for progress. Brief only, fork_turns="none" when supported. Wait for completion without polling logs.');
    }
    const reason =
      mode.ignored === 'GRANT_OTHER_SESSION' || mode.ignored === 'GRANT_SESSION_UNVERIFIED' ? mode.ignored : null;
    if (unverifiedGrant) {
      lines.push(
        'MAESTRO: this /maestro -d prompt came without a session id, so no conversation grant was recorded (GRANT_SESSION_UNVERIFIED). Start a new conversation or ask the owner to run `maestro -d` in their own terminal.',
      );
    } else if (reason) {
      lines.push(
        `MAESTRO: delegation is native for this session (${reason}); a chat grant applies only to the proven session that received it.`,
      );
    }
    return { decision: 'context', event: ctx.event, context: lines.join('\n') };
  } catch {
    return { decision: 'allow' };
  }
}

module.exports = { run, grants };
