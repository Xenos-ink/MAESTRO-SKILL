'use strict';

// P9/P14g — PreToolUse product-code guard (master mission §6.9 layer 2).
// One decision path: normalize -> resolve actor -> collect targets ->
// classify -> decide.
//   Tools: a native write tool, an mcp__* tool with a write verb, an unknown
//   tool whose name carries a write verb AND whose input names a path (D19),
//   or a shell tool. Anything else is allowed untouched.
//   Targets: every path key at any depth of tool_input (guard-paths.js), the
//   patch headers/envelope of apply_patch text, or the heuristic shell scan
//   (guard-shell.js). Paths are normalized (NTFS streams, trailing dots and
//   spaces, case on win32) before classification.
//   Main context: a target outside <root>/.maestro/ is denied
//   (MAIN_AGENT_PRODUCT_WRITE). Inside .maestro/ writes are allowed except the
//   CLI-only set (CLI_ONLY_FILE, every actor). `maestro hooks remove|restore`
//   and `hooks install --advisory` from a session are denied
//   (HOOK_SELF_REMOVE).
//   The actor is resolved once (resolveActor): subagent:<agent_id> when the
//   payload carries agent_id; else cli:<engine>:<run_id> when
//   sha256(MAESTRO_EXECUTOR_TOKEN) equals the token_sha256 of a run in
//   .maestro/session/active-runs.json (a CLI implementer launched by
//   `maestro delegate`; a raw `token` field never matches); else main (an
//   unmatched token is ignored and logged EXECUTOR_TOKEN_UNKNOWN by the
//   caller). Subagents and executors share the product-write rule
//   (productWriteAllowed): lifecycle executing AND a phase in_progress (for
//   an executor, the phase of its run), else PLAN_NOT_APPROVED.
//   Owner escape MAESTRO_ALLOW_MAIN_WRITE=1 lifts MAIN_AGENT_PRODUCT_WRITE only.
// The shell scan is a heuristic (§6.9 honest limits). Every deny and every
// escape is appended to <root>/.maestro/audit/guard.log by the caller.

const path = require('node:path');

const { appendJsonl, sha256 } = require('../../lib/core/fsx.js');
const paths = require('../../lib/core/paths.js');
const state = require('../../lib/core/state.js');
const { readActiveRuns } = require('../../lib/core/audit.js');
const { classify, inputPaths, patchPaths } = require('./guard-paths.js');
const { scanShell } = require('./guard-shell.js');

const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'applypatch', 'apply_patch', 'patch']);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'local_shell', 'exec_command']);
const MCP_WRITE_VERB =
  /(?:^|[_-])(?:write|edit|create|update|delete|remove|move|rename|patch|insert|replace|append|upload|apply|save)/i;
const WRITE_LIKE_NAME = /(write|edit|patch|replace|create|delete|remove|move|rename|insert|append)/i;
const NULL_SINKS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', 'nul', '$null']);
const PROVIDER_PATH = /^(?:env|variable|function|alias):/i; // PowerShell non-file drives

// 'write', 'shell', or null. Without `input` (callers that only know the
// name) an unknown write-like name is null; with it, such a tool is a write
// when its input names a path (D19).
function toolClass(name, input) {
  if (typeof name !== 'string') return null;
  const lower = name.toLowerCase();
  if (WRITE_TOOLS.has(lower)) return 'write';
  if (SHELL_TOOLS.has(lower)) return 'shell';
  if (lower.startsWith('mcp__')) return MCP_WRITE_VERB.test(name.split('__').pop()) ? 'write' : null;
  if (input === undefined || !WRITE_LIKE_NAME.test(name)) return null;
  return inputPaths(input).length > 0 ? 'write' : null;
}

const isMcp = (name) => name.toLowerCase().startsWith('mcp__');

function inputText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join(' ');
  return null;
}

// Targets of a file-writing tool; throws when a native write tool names none.
function writeTargets(tool, input, cwd) {
  const raw = inputPaths(input);
  for (const key of ['patch', 'input', 'command']) {
    const text = inputText(input[key]);
    if (text) raw.push(...patchPaths(text));
  }
  if (raw.length === 0) {
    if (isMcp(tool)) return [{ abs: null, label: tool }];
    throw new Error(`${tool}: tool_input names no target path`);
  }
  return raw.map((p) => ({ abs: path.resolve(cwd, p), label: p }));
}

// Heuristic write targets of a shell command (guard-shell.js).
function shellTargets(command, cwd) {
  const { selfRemove, targets } = scanShell(command);
  const out = [];
  for (const t of targets) {
    if (typeof t !== 'string') out.push(t);
    else if (t !== '' && !NULL_SINKS.has(t.toLowerCase()) && !PROVIDER_PATH.test(t)) {
      out.push({ abs: path.resolve(cwd, t), label: t });
    }
  }
  return { selfRemove, targets: out };
}

function shellCommand(input) {
  return inputText(input.command) || inputText(input.cmd);
}

// {selfRemove, targets: [{abs|null, label}]}; throws on a malformed payload.
function collectTargets(payload, root) {
  const tool = payload.tool_name;
  const input = payload.tool_input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`${tool}: tool_input is missing or not an object`);
  }
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : root;
  if (toolClass(tool, input) === 'shell') {
    const command = shellCommand(input);
    if (command === null) throw new Error(`${tool}: tool_input has no command`);
    return shellTargets(command, cwd);
  }
  return { selfRemove: false, targets: writeTargets(tool, input, cwd) };
}

// Absolute target paths of a guarded tool call (for the audit line).
function targetPaths(payload, root) {
  return collectTargets(payload, root)
    .targets.map((t) => t.abs)
    .filter(Boolean);
}

// Plan gate for subagent and executor product writes (§6.3 Planning row,
// §6.9). The lifecycle must be `executing` AND a phase must be `in_progress`
// (P4 status file .maestro/project/phases.json): any phase for a subagent,
// phase `phaseId` for an executor.
function productWriteAllowed(root, phaseId) {
  try {
    const phases = require('../../lib/core/phases.js');
    if (state.load(root).state.state !== 'executing') return false;
    if (phaseId === undefined) return phases.anyInProgress(root);
    const phase = phases.load(root).phases[phaseId];
    return Boolean(phase) && phase.status === 'in_progress';
  } catch {
    return false; // no project, unreadable or tampered state: fail closed
  }
}

function subagentId(payload) {
  return typeof payload.agent_id === 'string' && payload.agent_id !== '' ? payload.agent_id : null;
}

// The active run whose token_sha256 is sha256(token), or null. The file holds
// only the digest (shared contract with `maestro delegate`).
function runForToken(root, token) {
  const digest = sha256(token);
  return (
    readActiveRuns(root).find(
      (run) => run && typeof run.token_sha256 === 'string' && run.token_sha256.toLowerCase() === digest,
    ) || null
  );
}

// Who made the call:
//   {kind: 'subagent', label: 'subagent:<id>', id}
//   {kind: 'executor', label: 'cli:<engine>:<run_id>', run}
//   {kind: 'main', label: 'main', tokenUnknown?: true}
function resolveActor(payload, root, env = process.env) {
  const agentId = subagentId(payload);
  if (agentId) return { kind: 'subagent', label: `subagent:${agentId}`, id: agentId };
  const token = env.MAESTRO_EXECUTOR_TOKEN;
  if (typeof token !== 'string' || token === '') return { kind: 'main', label: 'main' };
  const run = runForToken(root, token);
  if (run) return { kind: 'executor', label: `cli:${run.engine}:${run.run_id}`, run };
  return { kind: 'main', label: 'main', tokenUnknown: true };
}

function deny(code, message, labels) {
  return { decision: 'deny', code, reason: `${code}: ${message}`, targets: labels };
}

// The guard verdict for a PreToolUse payload:
//   {decision: 'allow' | 'deny', code?, reason?, escape?, targets?, actor?}
// actor (resolveActor) is set for every write or shell tool call.
// Throws on a malformed payload (the caller fails closed).
function evaluate(payload, root, env = process.env) {
  if (toolClass(payload.tool_name, payload.tool_input) === null) return { decision: 'allow' };
  const actor = resolveActor(payload, root, env);
  const verdict = judge(payload, root, env, actor);
  return { ...verdict, actor };
}

function judge(payload, root, env, actor) {
  const { selfRemove, targets } = collectTargets(payload, root);
  if (selfRemove) {
    return deny(
      'HOOK_SELF_REMOVE',
      '`maestro hooks remove`, `hooks restore` and `hooks install --advisory` must be run by the owner from their own terminal, not from an agent session.',
      [],
    );
  }
  const kinds = targets.map((t) => ({ ...t, kind: classify(root, t.abs) }));
  const cliOnly = kinds.filter((t) => t.kind === 'cli_only').map((t) => t.label);
  if (cliOnly.length) {
    return deny('CLI_ONLY_FILE', `${cliOnly.join(', ')} is written only by the maestro CLI and hooks; use the matching maestro command.`, cliOnly);
  }
  const product = kinds.filter((t) => t.kind === 'product').map((t) => t.label);
  if (product.length === 0) return { decision: 'allow' };

  if (actor.kind === 'subagent' || actor.kind === 'executor') {
    const phaseId = actor.kind === 'executor' ? String(actor.run.phase) : undefined;
    if (productWriteAllowed(root, phaseId)) return { decision: 'allow' };
    const when = phaseId === undefined ? 'a phase is in_progress' : `phase ${phaseId} is in_progress`;
    return deny(
      'PLAN_NOT_APPROVED',
      `${actor.label} may write product files (${product.join(', ')}) only while the lifecycle state is executing and ${when}; see \`maestro status\`.`,
      product,
    );
  }
  const verdict = deny(
    'MAIN_AGENT_PRODUCT_WRITE',
    `the main agent must not write product files (${product.join(', ')}); delegate the change through \`maestro delegate\` or write under .maestro/.`,
    product,
  );
  if (env.MAESTRO_ALLOW_MAIN_WRITE === '1') {
    return { decision: 'allow', escape: 'MAESTRO_ALLOW_MAIN_WRITE', code: verdict.code, targets: product };
  }
  return verdict;
}

function guardLogPath(root) {
  return path.join(paths.maestroDir(root), 'audit', 'guard.log');
}

// One JSON line per guard event (deny, escape, kill switch, fail-closed).
function logGuard(root, entry) {
  appendJsonl(guardLogPath(root), { ts: new Date().toISOString(), ...entry });
}

module.exports = {
  toolClass,
  collectTargets,
  targetPaths,
  classify,
  productWriteAllowed,
  resolveActor,
  evaluate,
  guardLogPath,
  logGuard,
};
