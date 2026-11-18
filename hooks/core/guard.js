'use strict';

// P9 — PreToolUse product-code guard (master mission §6.9 layer 2).
//   Main context (no agent_id): a write/edit tool, an mcp__* write verb or a
//   shell write whose target lies outside <root>/.maestro/ is denied
//   (MAIN_AGENT_PRODUCT_WRITE). Inside .maestro/ writes are allowed except the
//   CLI-only files of §6.4 (CLI_ONLY_FILE). `maestro hooks remove` from a
//   session is denied (HOOK_SELF_REMOVE). Unrecognised shell commands pass.
//   The actor is resolved once (resolveActor): subagent:<agent_id> when the
//   payload carries agent_id; else cli:<engine>:<run_id> when
//   MAESTRO_EXECUTOR_TOKEN matches a run in .maestro/session/active-runs.json
//   (a CLI implementer launched by `maestro delegate`); else main (an
//   unmatched token is ignored and logged EXECUTOR_TOKEN_UNKNOWN by the caller).
//   CLI-only files are denied to every actor. Subagents and executors share
//   the product-write rule (productWriteAllowed): lifecycle executing AND a
//   phase in_progress (for an executor, the phase of its run), else
//   PLAN_NOT_APPROVED.
//   Owner escape MAESTRO_ALLOW_MAIN_WRITE=1 lifts MAIN_AGENT_PRODUCT_WRITE only.
// The shell scan is a heuristic (§6.9 honest limits). Every deny and every
// escape is appended to <root>/.maestro/audit/guard.log by the caller.

const path = require('node:path');

const { appendJsonl } = require('../../lib/core/fsx.js');
const paths = require('../../lib/core/paths.js');
const state = require('../../lib/core/state.js');
const { projectRelative, findActiveRun } = require('../../lib/core/audit.js');

const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'applypatch', 'apply_patch', 'patch']);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'local_shell', 'exec_command']);
const MCP_WRITE_VERB =
  /(?:^|[_-])(?:write|edit|create|update|delete|remove|move|rename|patch|insert|replace|append|upload|apply|save)/i;
const PATH_KEYS = ['file_path', 'filePath', 'notebook_path', 'path', 'destination'];

// .maestro/-relative paths only the CLI and the hooks may write (§6.4 *).
const CLI_ONLY_FILES = [
  'project/state.json',
  'project/history.jsonl',
  'project/decisions.jsonl',
  'project/memory.json',
  'session/current.json',
  'session/active-runs.json',
];
const CLI_ONLY_DIRS = ['archive/', 'audit/'];

const SELF_REMOVE = /\bmaestro(?:\.js)?\b[^;&|\n]*\bhooks\s+remove\b/i;
const REDIRECT = /(?:^|[^-=<>])\d*>{1,2}\|?(?![&=])\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)/g;
const REDIRECT_STRIP = /\d*>{1,2}\|?&?\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)?/g;
const NULL_SINKS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', 'nul', '$null']);
const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time']);

// 'write' (file-writing tool or mcp__* write verb), 'shell', or null.
function toolClass(name) {
  if (typeof name !== 'string') return null;
  const lower = name.toLowerCase();
  if (WRITE_TOOLS.has(lower)) return 'write';
  if (SHELL_TOOLS.has(lower)) return 'shell';
  if (lower.startsWith('mcp__')) return MCP_WRITE_VERB.test(name.split('__').pop()) ? 'write' : null;
  return null;
}

const isMcp = (name) => name.toLowerCase().startsWith('mcp__');
const unquote = (s) => s.replace(/^(["'])(.*)\1$/, '$2');

function patchPaths(text) {
  const found = [];
  const re = /^(?:\*\*\* (?:Add|Update|Delete) File: |\*\*\* Move to: |\+\+\+ (?:b\/)?)(.+)$/gm;
  let m;
  while ((m = re.exec(text))) {
    const p = m[1].trim();
    if (p !== '/dev/null') found.push(p);
  }
  return found;
}

function inputText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join(' ');
  return null;
}

// Targets of a file-writing tool; throws when a native write tool names none.
function writeTargets(tool, input, cwd) {
  const raw = PATH_KEYS.map((k) => input[k]).filter((v) => typeof v === 'string' && v !== '');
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

function tokens(segment) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

function namedValue(words, names) {
  for (let i = 1; i < words.length - 1; i++) {
    if (names.includes(words[i].toLowerCase())) return words[i + 1];
  }
  return null;
}

// Write targets of one command segment (redirects already stripped).
function segmentTargets(segment) {
  let words = tokens(segment);
  while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || PREFIX_WORDS.has(words[0]))) {
    words = words.slice(1);
  }
  if (words.length === 0) return [];
  const name = path.basename(words[0]).toLowerCase().replace(/\.exe$/, '');
  const args = words.slice(1);
  const positional = args.filter((t) => !t.startsWith('-'));
  const pseudo = (label) => [{ abs: null, label }];
  switch (name) {
    case 'tee':
      return positional;
    case 'sed': {
      if (!args.some((t) => /^-[a-zA-Z]*i/.test(t) || t.startsWith('--in-place'))) return [];
      const files = positional.slice(1);
      return files.length ? files : positional.slice(-1);
    }
    case 'cp':
    case 'mv':
    case 'copy-item':
    case 'move-item': {
      const dest = namedValue(words, ['-destination']);
      return dest ? [dest] : positional.slice(-1);
    }
    case 'rm':
    case 'remove-item': {
      const target = namedValue(words, ['-path', '-literalpath']);
      return target ? [target] : positional;
    }
    case 'set-content':
    case 'out-file':
    case 'add-content': {
      const target = namedValue(words, ['-path', '-filepath', '-literalpath']);
      return target ? [target] : positional.slice(0, 1);
    }
    case 'git': {
      const sub = positional[0];
      if (sub === 'apply' || sub === 'restore') return pseudo(`git ${sub}`);
      if (sub === 'checkout' && args.includes('--')) return pseudo('git checkout --');
      return [];
    }
    default:
      return [];
  }
}

// Heuristic write targets of a shell command.
function shellTargets(command, cwd) {
  const raw = [];
  let m;
  REDIRECT.lastIndex = 0;
  while ((m = REDIRECT.exec(command))) raw.push(unquote(m[1]));
  const stripped = command.replace(REDIRECT_STRIP, ' ');
  for (const segment of stripped.split(/\|\||&&|[;|\n]/)) raw.push(...segmentTargets(segment));
  const out = [];
  for (const t of raw) {
    if (typeof t !== 'string') {
      out.push(t);
    } else if (t !== '' && !NULL_SINKS.has(t.toLowerCase())) {
      out.push({ abs: path.resolve(cwd, t), label: t });
    }
  }
  return out;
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
  if (toolClass(tool) === 'shell') {
    const command = shellCommand(input);
    if (command === null) throw new Error(`${tool}: tool_input has no command`);
    return { selfRemove: SELF_REMOVE.test(command), targets: shellTargets(command, cwd) };
  }
  return { selfRemove: false, targets: writeTargets(tool, input, cwd) };
}

// Absolute target paths of a guarded tool call (for the audit line).
function targetPaths(payload, root) {
  return collectTargets(payload, root)
    .targets.map((t) => t.abs)
    .filter(Boolean);
}

// 'cli_only' | 'maestro' | 'product'.
function classify(root, abs) {
  if (abs === null) return 'product';
  let rel = projectRelative(root, abs);
  if (process.platform === 'win32') rel = rel.toLowerCase();
  if (rel === '.maestro') return 'cli_only';
  if (!rel.startsWith('.maestro/')) return 'product';
  const inner = rel.slice('.maestro/'.length);
  if (CLI_ONLY_FILES.includes(inner) || CLI_ONLY_DIRS.some((dir) => inner.startsWith(dir))) return 'cli_only';
  return 'maestro';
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

// Who made the call:
//   {kind: 'subagent', label: 'subagent:<id>', id}
//   {kind: 'executor', label: 'cli:<engine>:<run_id>', run}
//   {kind: 'main', label: 'main', tokenUnknown?: true}
function resolveActor(payload, root, env = process.env) {
  const agentId = subagentId(payload);
  if (agentId) return { kind: 'subagent', label: `subagent:${agentId}`, id: agentId };
  const token = env.MAESTRO_EXECUTOR_TOKEN;
  if (typeof token !== 'string' || token === '') return { kind: 'main', label: 'main' };
  const run = findActiveRun(root, token);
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
  const tool = payload.tool_name;
  if (toolClass(tool) === null) return { decision: 'allow' };
  const actor = resolveActor(payload, root, env);
  const verdict = judge(payload, root, env, actor);
  return { ...verdict, actor };
}

function judge(payload, root, env, actor) {
  const { selfRemove, targets } = collectTargets(payload, root);
  if (selfRemove) {
    return deny('HOOK_SELF_REMOVE', '`maestro hooks remove` must be run by the owner from their own terminal, not from an agent session.', []);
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
