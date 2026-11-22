#!/usr/bin/env node
'use strict';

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
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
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
    return require('./guard.js').toolClass(payload.tool_name) !== null;
  } catch {
    return true;
  }
}

function main(argv, env) {
  const host = argValue(argv, '--host');
  const event = argValue(argv, '--event');
  let payload = null;
  try {
    payload = parsePayload(readStdin());
    if (env.MAESTRO_HOOK_DISABLE === '1') {
      logGuard(payload, { host, event, decision: 'allow', code: 'MAESTRO_HOOK_DISABLE', reason: 'owner kill switch' });
      return SILENT;
    }
    const handler = loadHandler(event);
    if (!handler) return SILENT;
    let root;
    const ctx = { host, event, payload, env, root: () => (root === undefined ? (root = rootOf(payload)) : root) };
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
