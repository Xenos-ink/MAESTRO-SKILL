'use strict';

// UserPromptSubmit / PreInvocation: in a MAESTRO project, emit a short
// reminder of the terminal-only delegation mode and its routing once per
// conversation, on mode change, or after compaction/archive restore.
// Silent outside a project (no .maestro/project/state.json) or when the
// mission state is archived. Chat `/maestro -d` prompts are ignored: CLI
// delegation is controlled solely from the owner's terminal (ADR-009).
// Errors fail open (no context).

const fs = require('node:fs');
const path = require('node:path');

const effort = require('../../../lib/core/effort.js');
const { writeJson } = require('../../../lib/core/fsx.js');
const guardPause = require('../../../lib/core/guard-pause.js');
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

const promptStatePath = (root) => path.join(paths.maestroDir(root), 'session', 'prompt-state.json');

function readObject(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function readMissionState(root) {
  return readObject(paths.statePath(root)).state || null;
}

function restoredMarker(record, sessionKey, prevMarker) {
  const rf = record && record.restored_from;
  if (!rf || typeof rf !== 'object' || Array.isArray(rf)) return null;
  // A restore recorded by another session's SessionStart (e.g. a subagent or
  // parallel conversation) belongs to that session, not this one. Keep this
  // session's previous marker so unrelated restores do not break debouncing.
  if (typeof rf.session_id === 'string' && rf.session_id !== '' && rf.session_id !== sessionKey) {
    return prevMarker;
  }
  return `${rf.path || ''}|${rf.ts || ''}`;
}

function run(ctx) {
  try {
    const root = ctx.root();
    if (!fs.existsSync(paths.statePath(root))) return { decision: 'allow' };
    if (readMissionState(root) === 'archived') return { decision: 'allow' };

    const payload = ctx.payload || {};
    const sessionKey = typeof payload.session_id === 'string' && payload.session_id !== '' ? payload.session_id : '_default';
    const mode = session.effective(root);
    const delegation = mode.delegation;
    const eff = effort.status(root);
    const effortLevel = eff.effort;
    const gp = guardPause.status(root);
    const paused = Boolean(gp.paused);

    const stateFile = promptStatePath(root);
    const promptState = readObject(stateFile);
    const prev = Object.prototype.hasOwnProperty.call(promptState, sessionKey) ? promptState[sessionKey] : null;
    const prevMarker = prev ? (prev.restored_from ?? null) : null;
    const restoredFrom = restoredMarker(session.read(root), sessionKey, prevMarker);
    if (
      prev &&
      prev.delegation === delegation &&
      prevMarker === restoredFrom &&
      Boolean(prev.paused) === paused &&
      prev.effort === effortLevel
    ) {
      return { decision: 'allow' };
    }

    promptState[sessionKey] = { delegation, restored_from: restoredFrom, paused, effort: effortLevel };
    writeJson(stateFile, promptState);

    const effortLine = `MAESTRO effort: ${effortLevel} (${eff.source})${eff.ignored ? ` — ${eff.ignored}` : ''}.`;
    if (paused) {
      const note = gp.note ? ` (${gp.note})` : '';
      const at = gp.ts ? ` at ${gp.ts}` : '';
      return {
        decision: 'context',
        event: ctx.event,
        context: `MAESTRO guard: PAUSED by owner${at}${note}. Product-write and delegation guards are lifted; CLI-only, setup, and owner protections stay enforced. Ask the owner to run \`maestro guard resume\` when done.\n${effortLine}`,
      };
    }

    const cli = delegation === 'cli';
    const lines = [cli ? CLI : NATIVE, effortLine];
    if (ctx.host === 'codex') {
      lines[0] = cli
        ? 'MAESTRO delegation: cli. Coding only via maestro delegate --tier heavy with a contract. Never add -d or run engines directly.'
        : 'MAESTRO delegation: native. No engine CLI or -d.';
      lines.push('No product edits by the lead. Use maestro status for progress. Brief only, fork_turns="none" when supported. Wait for completion without polling logs.');
    }
    return { decision: 'context', event: ctx.event, context: lines.join('\n') };
  } catch {
    return { decision: 'allow' };
  }
}

module.exports = { run };
