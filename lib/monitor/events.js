'use strict';

// The live side of the monitor: what the engines are doing right now.
//
//   .maestro/evidence/<phase>/<task>/run/events.jsonl — the engine's own
//     event log (Kimi tool_calls, Codex items and other structured shapes)
//   .maestro/evidence/<phase>/<task>/run/dispatch.json — the run record
//   .maestro/evidence/<phase>/<task>/run/result.json — the relay's result
//   .maestro/session/monitor-events.jsonl — native tool events recorded by
//     the hooks ({ts, host, actor, stage, tool, paths, ok})
//
// Only allowlisted metadata is taken from them: a tool NAME and the file
// paths it names. A message, a tool argument, a command line, a token or a
// transcript is never read into the snapshot.
//
// Every read goes through the containment gate of safe.js: a file of the
// project is only opened when it is a regular file that stays inside the
// project after canonical resolution.

const path = require('node:path');

const reader = require('./reader.js');
const safe = require('./safe.js');

// The keys a tool call may name its target under.
const PATH_KEYS = ['file_path', 'filePath', 'filepath', 'path'];

// The file paths a tool call names, from its arguments. The arguments are
// parsed, never shown.
function pathsFromArguments(args) {
  let value = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      const match = /"file_path"\s*:\s*"([^"]+)"/.exec(args);
      return match ? [match[1]] : [];
    }
  }
  if (!value || typeof value !== 'object') return [];
  const out = [];
  for (const key of PATH_KEYS) {
    if (typeof value[key] === 'string' && value[key] !== '') out.push(value[key]);
  }
  if (Array.isArray(value.changes)) {
    for (const change of value.changes) {
      if (change && typeof change.path === 'string' && change.path !== '') out.push(change.path);
    }
  }
  return out;
}

// The tool calls of a Kimi-style assistant turn. The id of the call is
// kept: two calls of the same tool on the same file are two calls.
function callsFromAssistant(entry) {
  const calls = [];
  const list = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
  for (const call of list) {
    const fn = call && call.function;
    if (!fn || typeof fn.name !== 'string') continue;
    calls.push({
      tool: safe.safeLabel(fn.name),
      paths: pathsFromArguments(fn.arguments),
      key: typeof call.id === 'string' && call.id !== '' ? call.id : null,
      entryType: null,
    });
  }
  if (Array.isArray(entry.content)) {
    for (const block of entry.content) {
      if (!block || block.type !== 'tool_use' || typeof block.name !== 'string') continue;
      calls.push({
        tool: safe.safeLabel(block.name),
        paths: pathsFromArguments(block.input),
        key: typeof block.id === 'string' && block.id !== '' ? block.id : null,
        entryType: null,
      });
    }
  }
  return calls;
}

// The tool calls of a Codex-style item ({type: 'item.completed', item: {...}}).
function callsFromItem(entry) {
  const calls = [];
  const item = entry && entry.item;
  if (!item || typeof item !== 'object') return calls;
  const type = typeof item.type === 'string' ? item.type : '';
  const key = typeof item.id === 'string' && item.id !== '' ? item.id : null;
  const entryType = typeof entry.type === 'string' ? entry.type : null;
  if (type === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const paths = changes
      .map((change) => (change && typeof change.path === 'string' ? change.path : null))
      .filter((p) => p !== null);
    calls.push({ tool: 'file_change', paths, key, entryType });
    return calls;
  }
  if (type === '') return calls;
  // Any other structured item (a command, an MCP call, a search) is named
  // but never opened: its payload may hold a command line or a result.
  calls.push({ tool: safe.safeLabel(type), paths: [], key, entryType });
  return calls;
}

// The tool calls of any supported shape.
function callsFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return [];
  if (entry.role === 'assistant') return callsFromAssistant(entry);
  if (entry.item && typeof entry.item === 'object') return callsFromItem(entry);
  const tool = typeof entry.tool === 'string' ? entry.tool : typeof entry.name === 'string' ? entry.name : null;
  if (!tool) return [];
  return [
    {
      tool: safe.safeLabel(tool),
      paths: pathsFromArguments(entry.arguments || entry.input || entry.args),
      key: typeof entry.id === 'string' && entry.id !== '' ? entry.id : null,
      entryType: null,
    },
  ];
}

// The same set of paths, in the same order.
function samePaths(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// Two calls are the same call only when they carry the same identity: the
// same call id, or a Codex item that was started and completed. Two calls
// of the same tool on the same file are two calls and are never merged.
function sameCall(a, b) {
  if (a.key !== null && b.key !== null) return a.key === b.key;
  if (a.entryType === 'item.started' && b.entryType === 'item.completed') {
    return a.tool === b.tool && samePaths(a.paths, b.paths);
  }
  return false;
}

// The tool calls of one run's events.jsonl, in order.
function readRunEvents(root, runDir, warnings) {
  const file = path.join(runDir, 'events.jsonl');
  const { records, torn, missing, truncated, refused } = safe.readProjectJsonl(root, file, {
    maxLines: safe.MAX_LIST,
  });
  const name = `${path.basename(runDir)}/events.jsonl`;
  if (refused) {
    warnings.push(`${name} is not a file of this project (it was not read)`);
    return [];
  }
  if (truncated) warnings.push(`${name} is longer than the read bound (only its tail is shown)`);
  if (torn > 0) warnings.push(`${name} has ${torn} unreadable line(s) (the rest is shown)`);
  if (missing) return [];
  const calls = [];
  for (const entry of records) {
    for (const call of callsFromEntry(entry)) {
      const last = calls[calls.length - 1];
      // A Codex item is written twice (started and completed): one call.
      if (last && sameCall(last, call)) continue;
      calls.push(call);
    }
  }
  return calls;
}

// The name of a run file for a warning: project-relative when it can be made
// one, and <run dir>/<file> otherwise (the events.jsonl style).
function runFileName(root, runDir, file) {
  const rel = path.relative(path.resolve(root), path.join(runDir, file)).split(path.sep).join('/');
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return `${path.basename(runDir)}/${file}`;
  return rel;
}

// The dispatch record of one run: the actor, the engine, the model and how
// the run ended. A record that is there but cannot be read is a warning; a
// missing one is silent (the directory may be of a run still alive).
function readDispatch(root, runDir, warnings) {
  const file = path.join(runDir, 'dispatch.json');
  const { value, missing, corrupt, truncated, refused } = safe.readProjectJson(root, file);
  if (missing) return null;
  const name = runFileName(root, runDir, 'dispatch.json');
  if (refused) {
    warnings.push(`${name} is not a file of this project (the dispatch record is unknown)`);
    return null;
  }
  if (corrupt || truncated) {
    warnings.push(safe.jsonFileWarning(name, { corrupt, truncated }, 'the dispatch record'));
    return null;
  }
  if (!value || typeof value !== 'object') {
    warnings.push(`${name} is not a JSON object (the dispatch record is unknown)`);
    return null;
  }
  return value;
}

// The result of one run: when it started and ended, the model it used, how
// it exited. The relay's own metadata (the session id, the workdir, the
// paths) is never published.
function readResult(root, runDir, warnings) {
  const file = path.join(runDir, 'result.json');
  const { value, missing, corrupt, truncated, refused } = safe.readProjectJson(root, file);
  if (missing) return null;
  const name = runFileName(root, runDir, 'result.json');
  if (refused) {
    warnings.push(`${name} is not a file of this project (the run result is unknown)`);
    return null;
  }
  if (corrupt || truncated) {
    warnings.push(safe.jsonFileWarning(name, { corrupt, truncated }, 'the run result'));
    return null;
  }
  if (!value || typeof value !== 'object') {
    warnings.push(`${name} is not a JSON object (the run result is unknown)`);
    return null;
  }
  const text = (field, max = 60) =>
    typeof value[field] === 'string' && value[field] !== '' ? safe.sanitizeText(value[field], max) : null;
  const number = (field) =>
    typeof value[field] === 'number' && Number.isFinite(value[field]) ? value[field] : null;
  return {
    status: text('status', 40),
    tool: text('tool', 40),
    model: text('model', 60),
    signal: text('signal', 40),
    exitCode: number('exitCode'),
    startedAt: text('startedAt', 40),
    finishedAt: text('finishedAt', 40),
  };
}

// .maestro/session/monitor-events.jsonl — the native tool events.
function readMonitorEvents(root, warnings) {
  const { records, torn, missing, truncated, refused } = safe.readProjectJsonl(
    root,
    reader.monitorEventsPath(root),
    { maxLines: safe.MAX_LIST },
  );
  if (refused) {
    warnings.push('.maestro/session/monitor-events.jsonl is not a file of this project (no native event is shown)');
    return [];
  }
  if (truncated) {
    warnings.push('.maestro/session/monitor-events.jsonl is longer than the read bound (only its tail is shown)');
  }
  if (torn > 0) {
    warnings.push(`.maestro/session/monitor-events.jsonl has ${torn} unreadable line(s) (the rest is shown)`);
  }
  if (missing) return [];
  return records.filter((event) => event && typeof event === 'object');
}

module.exports = {
  pathsFromArguments,
  callsFromEntry,
  sameCall,
  readRunEvents,
  readDispatch,
  readResult,
  readMonitorEvents,
};
