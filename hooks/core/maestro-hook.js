#!/usr/bin/env node
'use strict';

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';

// P9 — the single hook entry point (master mission §6.7):
//   node hooks/core/maestro-hook.js --host <id> --event <normalized>
// reads the JSON payload on stdin, runs hooks/core/events/<event>.js when it
// exists (an event without a handler exits 0 silently) and renders the
// handler's verdict in the host's contract through emit.js.
// Never throws to the host. Errors fail open (exit 0, nothing printed) except
// pre_tool_use on a write or shell tool — or a payload too broken to tell the
// tool — which fails closed (deny, logged to guard.log).
// Kill switch: MAESTRO_HOOK_DISABLE=1 — allow everything, logged to guard.log.

const fs = require('node:fs');
const path = require('node:path');

const emit = require('./emit.js');

const SILENT = { code: 0, stdout: '', stderr: '' };

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parsePayload(raw) {
  try {
    const value = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Antigravity sends camelCase protojson payloads (toolCall.{name,args},
// conversationId, continuationActive) rather than snake_case tool_name/tool_input.
function normalizePayload(host, event, payload) {
  if (host !== 'antigravity' || !payload) return payload;
  const out = { ...payload };
  if (out.session_id === undefined && typeof out.conversationId === 'string') out.session_id = out.conversationId;
  if (out.toolCall && typeof out.toolCall === 'object' && !Array.isArray(out.toolCall)) {
    if (out.tool_name === undefined && typeof out.toolCall.name === 'string') out.tool_name = out.toolCall.name;
    if (out.tool_input === undefined && out.toolCall.args && typeof out.toolCall.args === 'object') {
      out.tool_input = out.toolCall.args;
    }
  }
  if (event === 'session_start' && out.source === undefined) out.source = 'startup';
  if (event === 'stop' && out.stop_hook_active === undefined && typeof out.continuationActive === 'boolean') {
    out.stop_hook_active = out.continuationActive;
  }
  return out;
}

function rootOf(payload) {
  const paths = require('../../lib/core/paths.js');
  const cwd = payload && typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  return paths.hookProjectRoot(cwd); // the CLI's root rule (audit2 F1)
}

function loadHandler(event) {
  if (typeof event !== 'string' || !/^[a-z_]+$/.test(event)) return null;
  const file = path.join(__dirname, 'events', `${event}.js`);
  return fs.existsSync(file) ? require(file) : null;
}

function logGuard(payload, entry) {
  try {
    require('./guard.js').logGuard(rootOf(payload), entry);
  } catch {
    // logging must never change the verdict
  }
}

// True unless the tool is known to be neither a write nor a shell tool.
function isGuardedTool(payload) {
  if (!payload) return true;
  try {
    return require('./guard.js').toolClass(payload.tool_name, payload.tool_input) !== null;
  } catch {
    return true;
  }
}

function main(argv, env) {
  const host = argValue(argv, '--host');
  const event = argValue(argv, '--event');
  let payload = null;
  try {
    payload = normalizePayload(host, event, parsePayload(readStdin()));
    if (env.MAESTRO_HOOK_DISABLE === '1') {
      logGuard(payload, { host, event, decision: 'allow', code: 'MAESTRO_HOOK_DISABLE', reason: 'owner kill switch' });
      return SILENT;
    }
    if (host === 'antigravity' && event === 'user_prompt_submit' && payload && typeof payload.invocationNum === 'number' && payload.invocationNum > 0) {
      return SILENT;
    }
    const handler = loadHandler(event);
    if (!handler) return SILENT;
    let root;
    // Antigravity fires PreInvocation before every model call. The chat grant
    // is the owner's words on the first call only: a later or missing
    // invocationNum carries model-influenced text, so it never grants.
    const firstInvocation =
      host !== 'antigravity' || (payload && (payload.invocationNum === 0 || payload.invocationNum === '0'));
    const ctx = {
      host,
      event,
      payload,
      env,
      grant: firstInvocation,
      root: () => (root === undefined ? (root = rootOf(payload)) : root),
    };
    return emit.render(host, handler.run(ctx));
  } catch (err) {
    if (event !== 'pre_tool_use' || !isGuardedTool(payload)) return SILENT;
    const reason = `GUARD_ERROR: the guard could not evaluate this tool call, so it is denied (fail-closed): ${err.message}`;
    logGuard(payload, { host, event, decision: 'deny', code: 'GUARD_ERROR', reason });
    return emit.render(host, { decision: 'deny', reason });
  }
}

// A host that closes its end of the pipe early must not crash the hook with an
// unhandled EPIPE (which would replace the verdict's exit code with 1): stop
// writing and keep out.code. Any other stream error is rethrown.
function onStreamError(err) {
  if (err && err.code === 'EPIPE') return;
  throw err;
}
process.stdout.on('error', onStreamError);
process.stderr.on('error', onStreamError);

let out;
try {
  out = main(process.argv.slice(2), process.env);
} catch {
  out = SILENT;
}
if (out.stdout) process.stdout.write(out.stdout);
if (out.stderr) process.stderr.write(out.stderr);
process.exitCode = out.code;
