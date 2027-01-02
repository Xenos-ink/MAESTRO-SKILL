'use strict';

// P9/P14g — PreToolUse product-code guard (master mission §6.9 layer 2).
// One decision path: normalize -> resolve actor -> collect targets ->
// classify -> decide.
//   Tools: a native write tool, an mcp__* tool whose name contains a write
//   verb anywhere (substring), an unknown tool whose name carries a write
//   verb AND whose input names a path (D19), or a shell tool. Anything else
//   is allowed untouched.
//   Targets: every path key at any depth of tool_input (guard-paths.js), the
//   patch headers/envelope of apply_patch text, or the heuristic shell scan
//   (guard-shell.js; for the main agent it adds the raw-text pass, and a
//   command array is scanned as a shell-quoted join). Paths are normalized
//   (NTFS streams, trailing dots and spaces, case on win32) before
//   classification.
//   Main context: a target outside <root>/.maestro/ is denied
//   (MAIN_AGENT_PRODUCT_WRITE). Inside .maestro/ writes are allowed except the
//   CLI-only set (CLI_ONLY_FILE, every actor). A write-tool target, or a
//   shell write target under .maestro/, that is an existing file with more
//   than one hard link is denied (HARDLINK_TARGET, every actor). Hook
//   management other than `maestro hooks status|install` (without
//   --advisory) is denied in a session (HOOK_SELF_REMOVE).
//   Round 3, main agent only: a command naming hooks/core/maestro-hook.js
//   (HOOK_ENTRY_INVOKED), a maestro invocation with a dynamic argument
//   (HOOK_SELF_REMOVE), and git replace / git config that sets a key / index
//   hiding flags / core.fsmonitor / core.hooksPath (GIT_TAMPER) are denied;
//   one static maestro invocation is allowed with its quoted text as data.
//   The actor is resolved once (resolveActor): subagent:<agent_id> when the
//   payload carries an agent_id that names a subagent (an agent_id that names
//   the main agent — `main`, `main-agent` — is the main agent, not a subagent);
//   else cli:<engine>:<run_id> when
//   sha256(MAESTRO_EXECUTOR_TOKEN) equals the token_sha256 of a run in
//   .maestro/session/active-runs.json (a CLI implementer launched by
//   `maestro delegate`; a raw `token` field never matches); else main (an
//   unmatched token is ignored and logged EXECUTOR_TOKEN_UNKNOWN by the
//   caller). Subagents and executors share the product-write rule
//   (productWriteAllowed): lifecycle executing AND a phase in_progress (for
//   an executor, the phase of its run), else PLAN_NOT_APPROVED.
//   While the session record has no -d (delegation is not "cli"), a shell
//   command of the main agent or a subagent that launches an engine CLI
//   (claude, codex, kimi, opencode, zcode, directly or through a package
//   runner or Start-Process) or a delegate relay script is denied
//   (CLI_DELEGATION_DISABLED).
//   Owner escape MAESTRO_ALLOW_MAIN_WRITE=1 lifts MAIN_AGENT_PRODUCT_WRITE only.
//   D-002: a shell command in a session that sets MAESTRO_OWNER_TERMINAL, or
//   that runs the real maestro with an owner-only switch (-d, --delegate,
//   delegation native) other than as one lone static invocation, is denied
//   OWNER_ESCAPE: it would let the CLI record an agent as the owner's terminal.
//   A lone static invocation of the real CLI is allowed here and refused by
//   the CLI itself, because the child process inherits the host's session
//   markers. On a host whose markers the CLI does not know, or whose markers
//   are not verified (antigravity, codex, zcode) the guard refuses the
//   owner-only switches itself, except a redundant `-d` while the owner
//   setting is already on (it writes nothing).
// The gate also reads the common evaluator wrappers and PowerShell
// -EncodedCommand payloads, and denies a computed word plus a recognized
// marker-clearing form; what it cannot read is a documented limit.
// The shell scan is a heuristic (§6.9 honest limits). Every deny and every
// escape is appended to <root>/.maestro/audit/guard.log by the caller when
// <root>/.maestro/ exists (never created by the hook).

const fs = require('node:fs');
const path = require('node:path');

const { appendJsonl, sha256 } = require('../../lib/core/fsx.js');
const guardPause = require('../../lib/core/guard-pause.js');
const paths = require('../../lib/core/paths.js');
const state = require('../../lib/core/state.js');
const os = require('node:os');
const { readActiveRuns, canonical, projectRelative } = require('../../lib/core/audit.js');
const { classify, pathForms, inputPaths, patchPaths, learningTarget } = require('./guard-paths.js');
const { scanShell, ownerModeMaestro, ownerModeInvocation, invocationWords, learningOwnerCommand, changesDirectory } = require('./guard-shell.js');
const { delegationEnabled, effective, settingEnabled } = require('../../lib/commands/session.js');
const { isTestPath } = require('../../lib/core/testpaths.js');
const { GLOBAL_FLAGS } = require('../../lib/cli/args.js');

const WRITE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'applypatch',
  'apply_patch',
  'patch',
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'local_shell', 'exec_command', 'run_command']);
// MCP servers of the host itself (Claude desktop app task list, sessions and
// panes; widgets; the built-in and Chrome browsers; scheduled tasks; the
// connector registry). Their write-like verbs (update_plan, set_setting)
// never touch project files.
const HOST_UI_MCP = /^mcp__(?:ccd_[a-z_]*|visualize|claude_browser|claude-in-chrome|scheduled-tasks|mcp-registry)__/;
// Native subagent launchers (Claude Code Task/Agent, Codex spawn_agent, OpenCode task, Antigravity invoke_subagent).
const SUBAGENT_TOOLS = new Set(['task', 'agent', 'invoke_subagent', 'spawn_agent', 'collaboration.spawn_agent']);
// The agent ids a host uses for its own main agent: kimi-code marks the main
// agent with agent_id "main" (ADR-005, deviation 41). Such a payload is the
// main agent, never a subagent.
const MAIN_AGENT_IDS = new Set(['main', 'main-agent']);
// Hosts whose session markers the CLI knows (lib/core/owner.js SESSION_MARKERS)
// AND whose markers were verified: claude-code (CLAUDECODE,
// CLAUDE_CODE_ENTRYPOINT, live-verified), kimi-code (KIMI_CODE_SESSION_ID,
// KIMI_CODE_WORKSPACE_ID, verified statically in the spawn code of Kimi Code
// 2.10.0; a live env check is still pending) and opencode
// (OPENCODE, verified in the installed @opencode/cli binary). On every other
// host (antigravity, and codex and zcode whose markers are not verified) a
// lone static `maestro -d` would not be refused by the CLI, so the guard
// refuses it itself.
const MARKER_HOSTS = new Set(['claude-code', 'kimi-code', 'opencode']);
// A case-insensitive substring, wherever the verb sits in the name
// (fileWrite, overwrite_file, writeFile, edit.file).
const MCP_WRITE_VERB = /write|edit|create|update|delete|remove|move|rename|patch|insert|replace|append|upload|apply|save|generate/i;
const WRITE_LIKE_NAME = /(write|edit|patch|replace|create|delete|remove|move|rename|insert|append)/i;
const NULL_SINKS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', 'nul', '$null']);
const PROVIDER_PATH = /^(?:env|variable|function|alias):/i; // PowerShell non-file drives

// 'write', 'shell', 'subagent', or null. Without `input` (callers that only
// know the name) an unknown write-like name is null; with it, such a tool is
// a write when its input names a path (D19).
function toolClass(name, input) {
  if (typeof name !== 'string') return null;
  const lower = name.toLowerCase();
  if (WRITE_TOOLS.has(lower)) return 'write';
  if (SHELL_TOOLS.has(lower)) return 'shell';
  if (SUBAGENT_TOOLS.has(lower)) return 'subagent';
  if (lower.startsWith('mcp__')) {
    if (HOST_UI_MCP.test(lower)) return null; // the host's own UI and session tools write no project file
    return MCP_WRITE_VERB.test(name.split('__').pop()) ? 'write' : null;
  }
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

// Literal shell assignments NAME=value that a command line makes exactly once,
// before any use, and never names otherwise (no +=, for, read, export, a
// second assignment): {NAME: value}. The value is one plain word (no quote,
// $, backtick, space or operator), so it is known without running anything.
function literalAssignments(command) {
  const found = {};
  const re = /(?:^|[;&|\n(]\s*)([A-Za-z_]\w*)=([^\s;&|'"`$()<>]+)(?=[\s;&|)]|$)/g;
  for (const m of command.matchAll(re)) found[m[1]] = m[1] in found ? null : { value: m[2], at: m.index };
  const out = {};
  for (const [name, rec] of Object.entries(found)) {
    if (rec === null) continue;
    const bare = command.match(new RegExp(`(?<![\\w$]|\\$\\{)${name}(?!\\w)`, 'g')) || [];
    const firstUse = command.search(new RegExp(`\\$(?:\\{${name}\\}|${name}(?!\\w))`));
    if (bare.length === 1 && (firstUse === -1 || firstUse > rec.at)) out[name] = rec.value;
  }
  return out;
}

// $NAME / ${NAME} replaced from literalAssignments; anything else unchanged.
function expandVars(t, vars) {
  return t.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (m, a, b) => {
    const name = a || b;
    return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : m;
  });
}

// Recognizable spellings of the configured global learning store variable in
// a shell target: $MAESTRO_HOME, ${MAESTRO_HOME}, $env:MAESTRO_HOME,
// ${env:MAESTRO_HOME}, and the cmd %MAESTRO_HOME%.
const MAESTRO_HOME_VAR = /\$(?:\{(?:env:)?MAESTRO_HOME\}|(?:env:)?MAESTRO_HOME(?!\w))|%MAESTRO_HOME%/gi;

// A shell target's MAESTRO_HOME reference resolves to the configured global
// learning store base (the default home when MAESTRO_HOME is unset), so the
// store path is classified as such instead of as a project-relative product
// write. A relative MAESTRO_HOME is left unresolved: judge() refuses the call
// as AMBIGUOUS_LEARNING_HOME before classification (fail closed).
function expandMaestroHome(t, env) {
  const home = env.MAESTRO_HOME ? env.MAESTRO_HOME : path.join(os.homedir(), '.maestro');
  return path.isAbsolute(home) ? t.replace(MAESTRO_HOME_VAR, () => home) : t;
}

// Git Bash / MSYS spelling of a drive path (/c/Users/x) as a Windows path.
function msysPath(p) {
  if (process.platform !== 'win32') return p;
  const m = /^\/([A-Za-z])(\/.*)?$/.exec(p);
  return m ? `${m[1]}:${m[2] || '/'}` : p;
}

// True when abs lies inside the system temp directory and outside the
// project: scratch output, not product code.
function scratchPath(root, abs) {
  if (abs === null) return false;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const target = fold(canonical(abs));
  const inside = (dir) => {
    const rel = path.relative(fold(canonical(dir)), target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return inside(os.tmpdir()) && !inside(root);
}

// Heuristic write targets of a shell command (guard-shell.js); `raw` adds
// the raw-text pass (main agent). A $NAME from a literal assignment in the
// same command line is expanded, and a MAESTRO_HOME variable spelling resolves
// to the configured global learning store base; any other variable stays as
// written.
function shellTargets(command, cwd, raw, env = process.env) {
  const { selfRemove, hookEntry, gitTamper, engineRun, targets } = scanShell(command, { raw, cwd });
  const vars = literalAssignments(command);
  const out = [];
  const seen = new Set(); // both passes and dual rules report a target more than once
  for (const t of targets) {
    const label = typeof t === 'string' ? t : t.label;
    if (seen.has(label)) continue;
    seen.add(label);
    if (typeof t !== 'string') out.push(t);
    else if (t !== '' && !NULL_SINKS.has(t.toLowerCase()) && !PROVIDER_PATH.test(t)) {
      const expanded = expandMaestroHome(expandVars(t, vars), env);
      out.push({ abs: path.resolve(cwd, msysPath(expanded)), label: t });
    }
  }
  return { selfRemove, hookEntry, gitTamper, engineRun, targets: out };
}

// A command array (Codex argv) as one shell line: an element holding
// whitespace or a shell metacharacter is double-quoted (\ " $ ` escaped), so
// an apostrophe in a file name cannot open a quote that hides the rest.
const SHELL_META = /[\s'"`$;&|<>(){}*?#~!^%]/;
function shellJoin(argv) {
  return argv
    .filter((v) => typeof v === 'string')
    .map((v) => (v === '' ? '""' : SHELL_META.test(v) ? `"${v.replace(/["\\$`]/g, '\\$&')}"` : v))
    .join(' ');
}

function shellCommand(input) {
  for (const value of [input.command, input.cmd, input.CommandLine]) {
    const text = Array.isArray(value) ? shellJoin(value) : value;
    if (typeof text === 'string' && text !== '') return text;
  }
  return null;
}

// {selfRemove, targets: [{abs|null, label}]}; throws on a malformed payload.
// `raw` (main agent) adds the raw-text pass of the shell scan.
function collectTargets(payload, root, { raw = false, env = process.env } = {}) {
  const tool = payload.tool_name;
  const input = payload.tool_input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`${tool}: tool_input is missing or not an object`);
  }
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : root;
  if (toolClass(tool, input) === 'shell') {
    const command = shellCommand(input);
    if (command === null) throw new Error(`${tool}: tool_input has no command`);
    return { shell: true, ...shellTargets(command, cwd, raw, env) };
  }
  return { shell: false, selfRemove: false, hookEntry: false, gitTamper: null, engineRun: null, targets: writeTargets(tool, input, cwd) };
}

// True when `abs` (resolved with fs.realpathSync.native) is an existing file
// with more than one hard link: a write through it may change another file.
function hardLinked(abs) {
  try {
    const st = fs.statSync(fs.realpathSync.native(abs));
    return st.isFile() && st.nlink > 1;
  } catch {
    return false; // absent: no link to follow
  }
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

// The id of the acting subagent, or null when the payload carries no agent_id
// or an agent_id that names the main agent (MAIN_AGENT_IDS): such a payload is
// the main agent, so it is resolved like a payload without an agent_id.
function subagentId(payload) {
  if (typeof payload.agent_id !== 'string' || payload.agent_id === '') return null;
  return MAIN_AGENT_IDS.has(payload.agent_id) ? null : payload.agent_id;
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
// An agent_id that names the main agent (MAIN_AGENT_IDS) is not a subagent: the
// call is resolved like a call without an agent_id, so a CLI implementer keeps
// its executor identity and every other call is the main agent.
function resolveActor(payload, root, env = process.env) {
  const agentId = subagentId(payload);
  if (agentId) return { kind: 'subagent', label: `subagent:${agentId}`, id: agentId };
  const token = env.MAESTRO_EXECUTOR_TOKEN;
  if (typeof token !== 'string' || token === '') return { kind: 'main', label: 'main' };
  const run = runForToken(root, token);
  if (run) return { kind: 'executor', label: `cli:${run.engine}:${run.run_id}`, run };
  return { kind: 'main', label: 'main', tokenUnknown: true };
}

// Brief references in a subagent launch, searched in every string value of
// tool_input: .maestro/evidence/.../brief.md or .maestro/session/briefs/*.md.
const BRIEF_REF = /\.maestro[\\/]+(?:evidence[\\/]+[^\s"'`<>|]+?[\\/]+brief\.md|session[\\/]+briefs[\\/]+[^\s"'`<>|]+?\.md)/gi;

function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsOf(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}

// The existing maestro briefs a subagent launch names: [{rel, heavy}]. The
// first line of a delegate brief reads `# Brief — task <id> (tier <t>, ...)`.
function namedBriefs(root, input) {
  const found = [];
  for (const text of stringsOf(input)) {
    for (const m of text.matchAll(BRIEF_REF)) {
      const rel = m[0].replace(/[\\/]+/g, '/');
      let first;
      try {
        first = fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8').split(/\r?\n/, 1)[0];
      } catch {
        continue; // a brief that does not exist is no brief
      }
      found.push({ rel, heavy: /\btier heavy\b/i.test(first) });
    }
  }
  return found;
}

// A subagent launch (both modes) needs a maestro brief; with -d a heavy
// (coding) brief belongs to a CLI implementer, never to a subagent.
function judgeSubagentLaunch(payload, root, host) {
  const paused = guardPause.isPaused(root);
  const briefs = namedBriefs(root, payload.tool_input);
  if (briefs.length === 0 && !paused) {
    return deny(
      'SUBAGENT_WITHOUT_BRIEF',
      'launch a subagent only with a maestro brief: run `maestro delegate --contract <file> --tier light|specialized|heavy` and pass the brief path it prints (.maestro/evidence/<NN>/<task>/brief.md), or for pre-plan research write a short brief under .maestro/session/briefs/ and pass that path.',
      [],
    );
  }
  const heavy = briefs.filter((b) => b.heavy).map((b) => b.rel);
  if (!paused && heavy.length && delegationEnabled(root)) {
    return deny(
      'CLI_DELEGATION_REQUIRED',
      `${heavy.join(', ')} is a heavy (coding) task and CLI delegation is on (-d): it runs on a CLI implementer through \`maestro delegate --contract <file> --tier heavy\` (never add -d yourself; the owner has turned CLI delegation on), not on a subagent.`,
      [],
    );
  }
  // Codex Desktop's task_name/message launcher defaults to copying the
  // conversation. A MAESTRO brief is the handoff. Other host schemas, e.g.
  // Claude's Task/Agent and Codex tools without this option, stay unchanged.
  const input = payload.tool_input;
  if (host === 'codex' && ('fork_turns' in input || ('task_name' in input && 'message' in input)) &&
      input.fork_turns !== 'none') {
    return deny('SUBAGENT_CONTEXT', 'Use fork_turns="none" with the existing brief path. Keep the parent conversation out of the worker.', []);
  }
  return { decision: 'allow' };
}

function deny(code, message, labels) {
  return { decision: 'deny', code, reason: `${code}: ${message}`, targets: labels };
}

// The guard verdict for a PreToolUse payload:
//   {decision: 'allow' | 'deny', code?, reason?, escape?, targets?, actor?}
// actor (resolveActor) is set for every write or shell tool call.
// Throws on a malformed payload (the caller fails closed).
function evaluate(payload, root, env = process.env, opts = {}) {
  const cls = toolClass(payload.tool_name, payload.tool_input);
  if (cls === null) return { decision: 'allow' };
  const actor = resolveActor(payload, root, env);
  if (cls === 'subagent') {
    const input = payload.tool_input;
    if (!input || typeof input !== 'object') throw new Error(`${payload.tool_name}: tool_input is missing or not an object`);
    return { ...judgeSubagentLaunch(payload, root, opts.host), actor };
  }
  const verdict = judge(payload, root, env, actor, opts);
  return { ...verdict, actor };
}

// A maestro invocation (maestro, maestro.js, any global flag the parser
// accepts first) of an owner-only subcommand. The global `--cli` sets the
// owner's default implementer, so it is owner-only too; `delegate --cli` is
// task-local and stays out of this pattern.
//
// The other owner-only actions are enforced elsewhere: `-d` and `delegation native`
// by ownerModeMaestro, and `hooks remove|restore|install --advisory` by
// HOOK_SELF_REMOVE, not by OWNER_ONLY.
const GLOBAL_FLAG_GROUP = GLOBAL_FLAGS.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const OWNER_ONLY = new RegExp(
  `(?:^|[\\s;&|("'/\\\\])(?:maestro(?:-skill)?(?:\\.js|\\.cmd|\\.ps1|\\.exe)?)(?:\\s+(?:${GLOBAL_FLAG_GROUP}))*\\s+(?:--cli|update|uninstall|link|unlink|mission\\s+(?:shelve|resume)|guard\\s+(?:pause|resume)|setup\\s+protection\\s+(?:on|off)|effort(?:\\s+--json)*\\s+(?:--global\\b|--note\\b|(?:low|medium|high|max|set)\\b))\\b`,
  'i',
);
// The command line read the way a shell reads it: the words of the command,
// so a quoted word is the word it spells (`maestro mission "shelve" x` is
// `maestro mission shelve x`) and a quoted text stays one word (data, not a
// command). The spaces inside a word are folded away, so no word inside a
// quoted text passes for a command word. Commands are joined with ` ; ` so
// arguments of one command never match the subcommand of the preceding one.
function ownerOnlyCommand(command) {
  return invocationWords(command)
    .commands.map((cmd) => cmd.words.map((w) => w.value.replace(/\s+/g, '_')).join(' '))
    .join(' ; ');
}

// True when abs lies under <root>/.maestro/setup/ (the Architectural Source of
// Truth); path comparison is case-insensitive so an uppercase spelling on a
// POSIX host cannot slip past the guard. Every spelling classify() checks
// (raw, normalized, win32 admin-share drive form) is tested.
function inSetupDir(root, abs) {
  if (abs === null) return false;
  return pathForms(abs).some((form) => {
    const rel = projectRelative(root, form).replace(/\\/g, '/').toLowerCase();
    return rel === '.maestro/setup' || rel.startsWith('.maestro/setup/');
  });
}

// SETUP_PROTECTED (D-003): when protection is on (the default), subagents and
// executors may not write under .maestro/setup/, and the main agent may edit
// there only while manifest.status is not active.
function setupProtectionVerdict(root, actor, labels) {
  let setup;
  try {
    setup = require('../../lib/core/setup.js');
  } catch {
    return null;
  }
  if (!setup.getProtection(root)) return null;
  if (actor.kind === 'subagent' || actor.kind === 'executor') {
    return deny(
      'SETUP_PROTECTED',
      `${actor.label} may not write under .maestro/setup/ (the Architectural Source of Truth): ${labels.join(', ')}. Ask the owner or use the maestro setup CLI.`,
      labels,
    );
  }
  const manifest = setup.readManifest(root);
  if (manifest && typeof manifest === 'object' && manifest.status === 'active') {
    return deny(
      'SETUP_PROTECTED',
      `.maestro/setup/ is active and protected: ${labels.join(', ')}. Edit setup documents through the maestro setup CLI, or ask the owner to run \`maestro setup protection off\` from their own terminal.`,
      labels,
    );
  }
  return null;
}

function judge(payload, root, env, actor, opts = {}) {
  const main = actor.kind === 'main';
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : root;
  const { shell, selfRemove, hookEntry, gitTamper, engineRun, targets } = collectTargets(payload, root, { raw: main, env });
  // A self-removal denial takes precedence over an ambiguous directory diagnostic.
  if (!selfRemove && shell && targets.length && changesDirectory(shellCommand(payload.tool_input) || '')) {
    return deny('AMBIGUOUS_SHELL_DIRECTORY', 'Shell directory changes make write targets ambiguous. Use a separate tool call with the intended working directory.', []);
  }
  if (targets.length && env.MAESTRO_HOME && !path.isAbsolute(env.MAESTRO_HOME)) {
    return deny('AMBIGUOUS_LEARNING_HOME', 'MAESTRO_HOME must be an absolute path before writing.', []);
  }
  // MAESTRO_OWNER_TERMINAL=1 is the owner's escape from the owner-terminal
  // rule (hooks remove|restore, update, uninstall, mission shelve|resume). A
  // shell command in a session that names it at all would let an agent claim
  // to be the owner, whatever the spelling (VAR=1, export, $env:, set).
  if (shell && /MAESTRO_OWNER_TERMINAL/i.test(JSON.stringify(payload.tool_input || {}))) {
    return deny(
      'OWNER_ESCAPE',
      'MAESTRO_OWNER_TERMINAL is the owner\'s escape and is set only by the owner in their own terminal; ask the owner to run the command themselves.',
      [],
    );
  }
  // D-002: a shell command that runs maestro with -d / --delegate /
  // `delegation native` anywhere other than as one lone static invocation is
  // an attempt to turn CLI delegation on (or off) from a session, however the
  // command clears the markers first. A lone static invocation is left to the
  // CLI, which refuses it for the markers it inherits.
  if (shell) {
    const command = shellCommand(payload.tool_input) || '';
    if (ownerModeMaestro(command, cwd)) {
      return deny(
        'OWNER_ESCAPE',
        'CLI delegation is the owner\'s: run `maestro -d` and `maestro delegation native` only as one plain command from the owner\'s terminal (the CLI refuses them inside a session). Do not clear a session marker or wrap the invocation in another command. A script or an interpreter the agent starts is a documented limit (prevention-layers.md).',
        [],
      );
    }
    // On a host whose session markers the CLI does not know (antigravity) a
    // lone static `maestro -d` is not refused by the CLI either, so the guard
    // refuses it here. A redundant enable while the owner setting is already
    // on writes nothing and is allowed.
    if (opts.host && !MARKER_HOSTS.has(opts.host)) {
      const kind = ownerModeInvocation(command);
      if (kind === 'disable' || (kind === 'enable' && !settingEnabled(root))) {
        return deny(
          'OWNER_ESCAPE',
          'On this host the CLI has no verified session marker to refuse `maestro -d` / `maestro delegation native` itself: CLI delegation is the owner\'s, so ask the owner to run it from their own terminal. You never turn -d on or off yourself.',
          [],
        );
      }
    }
  }
  // The CLI refuses the owner-only commands by the host's session markers in
  // the environment; a host whose markers are unknown (Antigravity) would not
  // be caught there. In a session the guard refuses them by name as well.
  if (shell && OWNER_ONLY.test(ownerOnlyCommand(String(shellCommand(payload.tool_input || {}) || '')))) {
    return deny(
      'OWNER_TERMINAL_REQUIRED',
      '`maestro --cli`, `maestro update`, `maestro uninstall`, `maestro link`, `maestro unlink`, `maestro mission shelve|resume`, `maestro guard pause|resume`, `maestro setup protection on|off` and `maestro effort <level>` are the owner\'s commands: tell the owner the exact command to run from their own terminal.',
      [],
    );
  }
  if (shell && learningOwnerCommand(shellCommand(payload.tool_input) || '')) {
    return deny('OWNER_TERMINAL_REQUIRED', 'Learning review, publication, transfer and destructive operations require the owner to run the command from their own terminal.', []);
  }
  if (selfRemove) {
    return deny(
      'HOOK_SELF_REMOVE',
      'only `maestro hooks status` and `maestro hooks install` (without --advisory) may run in a session; any other hook management (remove, restore, --advisory, escaped or indirect forms) and any maestro invocation with a dynamic argument (glob, $, backticks, $( ), concatenation, piped input, xargs) is run by the owner from their own terminal.',
      [],
    );
  }
  if (main && hookEntry) {
    return deny(
      'HOOK_ENTRY_INVOKED',
      'the main agent must not run hooks/core/maestro-hook.js itself; the host runs the hook entry (a hand-fed payload would forge an audit attribution).',
      [],
    );
  }
  if (main && gitTamper) {
    return deny(
      'GIT_TAMPER',
      `${gitTamper} changes how git reports the working tree (replace refs, config, index flags, fsmonitor, hooks path); the owner runs it from their own terminal.`,
      [],
    );
  }
  const paused = guardPause.isPaused(root);
  const cliMode = delegationEnabled(root);
  if (!paused && engineRun && actor.kind !== 'executor' && cliMode) {
    return deny(
      'CLI_DIRECT_LAUNCH',
      `${engineRun} launches an engine CLI directly; with -d a CLI implementer runs only through \`maestro delegate --contract <file> --tier heavy\` (never add -d yourself), which renders the contract, runs the vendored relay and records the evidence.`,
      [],
    );
  }
  if (!paused && engineRun && actor.kind !== 'executor' && !cliMode) {
    return deny(
      'CLI_DELEGATION_DISABLED',
      `${engineRun} launches an external engine CLI, but CLI delegation is off in this session (no -d). Run the task through a native subagent (\`maestro delegate\` without -d). Only the owner turns CLI delegation on with \`maestro -d\` in their own terminal (the project setting); a saved preference such as coding_cli does not.`,
      [],
    );
  }
  const learning = targets.filter((t) => learningTarget(root, t.abs, env)).map((t) => t.label);
  if (learning.length) {
    return deny('LEARNING_PROTECTED', `${learning.join(', ')} belongs to a learning store. Use the maestro learning CLI for validated writes.`, learning);
  }
  const kinds = targets.map((t) => {
    const kind = classify(root, t.abs);
    return { ...t, kind: kind === 'product' && scratchPath(root, t.abs) ? 'scratch' : kind };
  });
  const cliOnly = kinds.filter((t) => t.kind === 'cli_only').map((t) => t.label);
  if (cliOnly.length) {
    return deny('CLI_ONLY_FILE', `${cliOnly.join(', ')} is written only by the maestro CLI and hooks; use the matching maestro command.`, cliOnly);
  }
  const setupTargets = kinds.filter((t) => inSetupDir(root, t.abs)).map((t) => t.label);
  if (setupTargets.length) {
    const verdict = setupProtectionVerdict(root, actor, setupTargets);
    if (verdict) return verdict;
  }
  // A write-tool target, or a shell write target under .maestro/, that is an
  // existing file with more than one hard link (R6: a shell write through a
  // .maestro-side name of a product file's link).
  const linked = kinds
    .filter((t) => t.abs !== null && (!shell || t.kind === 'maestro' || t.kind === 'scratch') && hardLinked(t.abs))
    .map((t) => t.label);
  if (linked.length) {
    return deny(
      'HARDLINK_TARGET',
      `${linked.join(', ')} has more than one hard link, so a write through it can change another file (product code); remove the link or delegate the change.`,
      linked,
    );
  }
  const product = kinds.filter((t) => t.kind === 'product').map((t) => t.label);
  if (product.length === 0) return { decision: 'allow' };
  if (paused) return { decision: 'allow' };

  if (actor.kind === 'subagent' && cliMode) {
    const code = kinds
      .filter((t) => t.kind === 'product' && !(t.abs && isTestPath(path.relative(root, t.abs))))
      .map((t) => t.label);
    if (code.length) {
      return deny(
        'CLI_DELEGATION_REQUIRED',
        `CLI delegation is on (-d): a subagent writes test files only, and ${code.join(', ')} is code. Send the coding to a CLI implementer through \`maestro delegate --contract <file> --tier heavy\` (never add -d yourself).`,
        code,
      );
    }
  }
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

// One JSON line per guard event (deny, escape, kill switch, fail-closed),
// written only under an existing <root>/.maestro/ (audit2 F4): the hook never
// creates a .maestro directory, which would make a project root out of a
// directory that had none.
function logGuard(root, entry) {
  if (!fs.existsSync(paths.maestroDir(root))) return;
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
