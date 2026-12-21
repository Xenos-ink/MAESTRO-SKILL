'use strict';

// P10 — project-level hook installer (master mission §6.7 "Installer").
// One config file per host, merged idempotently:
//   claude-code  .claude/settings.json   hooks.<Event>[] groups {matcher?, hooks:[{type,command,timeout}]}
//   codex        .codex/hooks.json       hooks.<Event>[] groups {hooks:[{type,command,timeout}]}
//   kimi-code    .kimi-code/local.toml   [[hooks]] blocks of event/matcher/command/timeout only
//   zcode        .zcode/config.json      hooks.enabled=true, hooks.events.<Event>[] type:"process"
//   opencode     .opencode/plugins/maestro.js  generated plugin (experimental)
//   antigravity  .agents/hooks.json      maestro.<Event>[] (PreToolUse/PostToolUse grouped; others flat)
// Ownership: an entry is ours when its command (process entries: args joined
// by spaces) contains `maestro-hook.js` and `--host <id>`; every other entry
// is foreign and is never changed by install or remove.
// Backup: the first install copies the pre-existing config once to
// .maestro/host/backups/<host>.<file>. The record .maestro/host/<host>.json
// keeps the foreign fingerprint (sha256 of the config with our entries
// stripped) taken at that first install, and backup_sha256 (sha256 of the
// backup bytes written — Track S D2); `restore` refuses with BACKUP_TAMPERED
// when the backup no longer has that sha256 (or none was recorded), and with
// FOREIGN_DRIFT when the current foreign fingerprint differs.

const fs = require('node:fs');
const path = require('node:path');

const { sha256, writeAtomic, writeJson } = require('../lib/core/fsx.js');
const { gateError } = require('../lib/core/history.js');
const paths = require('../lib/core/paths.js');

const HOSTS = ['claude-code', 'codex', 'kimi-code', 'zcode', 'opencode', 'antigravity'];
const DEFAULT_HOST = 'claude-code';
const CORE = path.join(__dirname, 'core', 'maestro-hook.js').replace(/\\/g, '/');
const MARKER = 'maestro-hook.js';
const TIMEOUT_S = 60;

const NORMALIZED = {
  SessionStart: 'session_start',
  PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use',
  PostToolUseFailure: 'post_tool_use_failure',
  Stop: 'stop',
  PreCompact: 'pre_compact',
  SessionEnd: 'session_end',
  UserPromptSubmit: 'user_prompt_submit',
  PreInvocation: 'user_prompt_submit',
};

const SPEC = {
  'claude-code': {
    file: ['.claude', 'settings.json'],
    kind: 'json',
    events: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'PreCompact', 'SessionEnd'],
    matchers: { PreToolUse: 'Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|Task|Agent|mcp__.*' },
  },
  codex: {
    file: ['.codex', 'hooks.json'],
    kind: 'json',
    events: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PreCompact', 'Stop', 'SessionEnd'],
    matchers: {},
  },
  'kimi-code': {
    file: ['.kimi-code', 'local.toml'],
    kind: 'toml',
    events: ['SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'PreCompact', 'SessionEnd'],
    matchers: {},
  },
  zcode: {
    file: ['.zcode', 'config.json'],
    kind: 'json',
    events: ['SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'],
    matchers: { PreToolUse: '^(Write|Edit|ApplyPatch|Bash)$' },
  },
  opencode: {
    file: ['.opencode', 'plugins', 'maestro.js'],
    kind: 'plugin',
    events: [],
    matchers: {},
  },
  antigravity: {
    file: ['.agents', 'hooks.json'],
    kind: 'json',
    events: ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'],
    matchers: {
      PreToolUse: 'write_to_file|replace_file_content|multi_replace_file_content|write_file|edit_file|run_command|invoke_subagent|mcp__.*',
      PostToolUse: '*',
    },
  },
};

const CODEX_STEPS = [
  'codex: two manual steps are required before these hooks run:',
  '  1. enable the hooks feature flag features.hooks = true (the [features] table, key hooks, in your Codex config.toml)',
  '  2. in a trusted Codex project, run /hooks and trust the project hooks',
];

// Live finding F-4 (2026-11-18): Kimi Code 2.5.3 loads hooks only from the
// user config ~/.kimi-code/config.toml, so the project file is not run.
const KIMI_WARNING =
  'WARNING: Kimi Code 2.5.3 does not load project hooks (.kimi-code/local.toml; live-verified 2026-11-18): only ~/.kimi-code/config.toml is read, and installing user-scope hooks is an owner decision — MAESTRO does not write it.';

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

// --host value, else env MAESTRO_HOST, else claude-code; anything outside the
// five supported hosts is a usage error carrying UNSUPPORTED_ENGINE.
function resolveHost(host) {
  const id = host || process.env.MAESTRO_HOST || DEFAULT_HOST;
  if (!HOSTS.includes(id)) {
    throw usageError(`maestro: UNSUPPORTED_ENGINE: "${id}" is not a supported host (supported: ${HOSTS.join(', ')})`);
  }
  return id;
}

// Writing commands refuse the home directory and a filesystem root (exit 2).
function assertLocation(root) {
  const resolved = path.resolve(root);
  if (path.parse(resolved).root === resolved) {
    throw usageError(`maestro: refusing to install hooks at the filesystem root (${resolved}); run it inside a project`);
  }
  if (paths.isHomeOrRoot(resolved)) {
    throw usageError(`maestro: refusing to install hooks in the home directory (${resolved}); run it inside a project`);
  }
}

const targetFile = (root, host) => path.join(root, ...SPEC[host].file);
const recordFile = (root, host) => path.join(root, '.maestro', 'host', `${host}.json`);
const backupFile = (root, host) => path.join(root, '.maestro', 'host', 'backups', `${host}.${SPEC[host].file.at(-1)}`);
const rel = (root, file) => path.relative(root, file).replace(/\\/g, '/');

function hookArgs(host, event) {
  return [CORE, '--host', host, '--event', NORMALIZED[event]];
}

function hookCommand(host, event) {
  const core = /\s/.test(CORE) ? `"${CORE}"` : CORE;
  return ['node', core, ...hookArgs(host, event).slice(1)].join(' ');
}

function commandOf(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (Array.isArray(entry.args) && entry.args.length > 0) return entry.args.map(String).join(' ');
  return typeof entry.command === 'string' ? entry.command : '';
}

function isOurs(text, host) {
  return text.includes(MARKER) && text.includes(`--host ${host}`);
}

// ---------------------------------------------------------------------------
// JSON hosts (claude-code, codex, zcode)
// ---------------------------------------------------------------------------

function parseJson(text, file) {
  if (text.trim() === '') return {};
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`cannot parse ${file}: ${err.message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${file} is not a JSON object`);
  return doc;
}

function container(doc, host, create) {
  if (host === 'claude-code' || host === 'codex') {
    if (!doc.hooks && create) doc.hooks = {};
    return doc.hooks;
  }
  if (host === 'antigravity') {
    if (!doc.maestro && create) doc.maestro = {};
    return doc.maestro;
  }
  if (!doc.hooks && create) doc.hooks = {};
  if (create) doc.hooks.enabled = true;
  if (doc.hooks && !doc.hooks.events && create) doc.hooks.events = {};
  return doc.hooks && doc.hooks.events;
}

// Grouped items (claude-code) lose only our inner entries; an item left
// without entries is dropped. Flat items are dropped when ours.
function stripList(list, host) {
  const out = [];
  for (const item of list) {
    if (item && Array.isArray(item.hooks)) {
      const kept = item.hooks.filter((h) => !isOurs(commandOf(h), host));
      if (kept.length === item.hooks.length) out.push(item);
      else if (kept.length > 0) out.push({ ...item, hooks: kept });
    } else if (!isOurs(commandOf(item), host)) {
      out.push(item);
    }
  }
  return out;
}

function stripJson(doc, host) {
  // Legacy Codex installs wrote flat root entries. Remove only our own
  // commands, leaving foreign data intact for backup and drift detection.
  if (host === 'codex') stripEvents(doc, host);
  const c = container(doc, host, false);
  if (!c || typeof c !== 'object') return doc;
  stripEvents(c, host);
  if (host === 'antigravity' && Object.keys(c).length === 0) delete doc.maestro;
  if (host === 'codex' && !Array.isArray(c) && Object.keys(c).length === 0) delete doc.hooks;
  return doc;
}

function stripEvents(c, host) {
  for (const event of Object.keys(c)) {
    if (!Array.isArray(c[event])) continue;
    const kept = stripList(c[event], host);
    if (kept.length === c[event].length) continue;
    if (kept.length === 0) delete c[event];
    else c[event] = kept;
  }
}

// A flat config cannot be loaded by Codex. Never silently relocate foreign hooks.
function checkCodex(doc, file) {
  const extra = Object.keys(doc).find((key) => key !== 'hooks' && key !== 'description');
  if (extra) throw new Error(`${file}: unexpected root field "${extra}", expected hooks.<event>[].hooks[]`);
  if (doc.hooks === undefined) return;
  if (!doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
    throw new Error(`${file}: hooks must be an object`);
  }
  for (const [event, groups] of Object.entries(doc.hooks)) {
    if (!Array.isArray(groups) || groups.some((group) => !Array.isArray(group?.hooks))) {
      throw new Error(`${file}: expected hooks.${event}[].hooks[]`);
    }
    for (const group of groups) {
      for (const entry of group.hooks) {
        if (!entry || entry.type !== 'command' || typeof entry.command !== 'string') {
          throw new Error(`${file}: invalid Codex command in ${event}`);
        }
        if (isOurs(entry.command, 'codex') && entry.command.match(/--event ([a-z_]+)/)?.[1] !== NORMALIZED[event]) {
          throw new Error(`${file}: wrong MAESTRO event in ${event}`);
        }
      }
    }
  }
}

function ourJsonItem(host, event) {
  const matcher = SPEC[host].matchers[event];
  if (host === 'claude-code' || host === 'codex') {
    const timeout = host === 'codex' && event === 'SessionEnd' ? 3 : TIMEOUT_S;
    const group = matcher ? { matcher } : {};
    group.hooks = [{ type: 'command', command: hookCommand(host, event), timeout }];
    return group;
  }
  if (host === 'antigravity') {
    if (event === 'PreToolUse' || event === 'PostToolUse') {
      return {
        matcher: matcher || '*',
        hooks: [{ type: 'command', command: hookCommand(host, event), timeout: TIMEOUT_S }],
      };
    }
    return { type: 'command', command: hookCommand(host, event), timeout: TIMEOUT_S };
  }
  const entry = { type: 'process', command: 'node', args: hookArgs(host, event), timeoutMs: TIMEOUT_S * 1000 };
  if (matcher) entry.matcher = matcher;
  return entry;
}

function installJson(text, host, file) {
  const doc = stripJson(parseJson(text, file), host);
  if (host === 'codex') checkCodex(doc, file);
  const c = container(doc, host, true);
  for (const event of SPEC[host].events) {
    if (c[event] !== undefined && !Array.isArray(c[event])) throw new Error(`${file}: "${event}" is not a list`);
    c[event] = [...(c[event] || []), ourJsonItem(host, event)];
  }
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function removeJson(text, host, file) {
  return `${JSON.stringify(stripJson(parseJson(text, file), host), null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// kimi-code TOML ([[hooks]] array of tables, text-level)
// ---------------------------------------------------------------------------

// Removes our [[hooks]] blocks (header up to the next table header) and
// normalizes trailing blank lines, so strip(install(x)) === strip(x).
function stripToml(text, host) {
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*\[\[hooks\]\]/.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && !/^\s*\[/.test(lines[j])) j += 1;
      const block = lines.slice(i, j);
      if (!isOurs(block.join('\n'), host)) out.push(...block);
      i = j;
    } else {
      out.push(lines[i]);
      i += 1;
    }
  }
  const joined = out.join('\n').replace(/\n+$/, '');
  return joined === '' ? '' : `${joined}\n`;
}

function tomlBlock(host, event) {
  const lines = ['[[hooks]]', `event = ${JSON.stringify(event)}`];
  const matcher = SPEC[host].matchers[event];
  if (matcher) lines.push(`matcher = ${JSON.stringify(matcher)}`);
  lines.push(`command = ${JSON.stringify(hookCommand(host, event))}`, `timeout = ${TIMEOUT_S}`);
  return `${lines.join('\n')}\n`;
}

function installToml(text, host) {
  const base = stripToml(text, host);
  const blocks = SPEC[host].events.map((event) => tomlBlock(host, event)).join('\n');
  return base === '' ? blocks : `${base}\n${blocks}`;
}

// ---------------------------------------------------------------------------
// opencode generated plugin (experimental)
// ---------------------------------------------------------------------------

function pluginSource() {
  const host = 'opencode';
  return [
    '// MAESTRO hook plugin for OpenCode — EXPERIMENTAL (generated by `maestro hooks install --host opencode`).',
    `// Calls: node ${CORE} --host ${host} --event pre_tool_use|post_tool_use`,
    '// Wires tool.execute.before (product-code guard; a deny throws to block the tool)',
    '// and tool.execute.after (audit). OpenCode has no compaction hook: restore is manual (`maestro restore`).',
    '// Remove with `maestro hooks remove --host opencode`; do not edit by hand.',
    "import { spawnSync } from 'node:child_process';",
    '',
    `const CORE = ${JSON.stringify(CORE)};`,
    '',
    'function runHook(event, directory, input, output) {',
    '  const payload = {',
    "    hook_event_name: event === 'pre_tool_use' ? 'PreToolUse' : 'PostToolUse',",
    '    session_id: input && input.sessionID,',
    '    cwd: directory,',
    '    tool_name: input && input.tool,',
    '    tool_input: output && output.args,',
    '  };',
    `  return spawnSync('node', [CORE, '--host', '${host}', '--event', event], {`,
    '    input: JSON.stringify(payload),',
    "    encoding: 'utf8',",
    '  });',
    '}',
    '',
    'export const MaestroPlugin = async ({ directory }) => ({',
    "  'tool.execute.before': async (input, output) => {",
    "    const res = runHook('pre_tool_use', directory, input, output);",
    '    if (res.status === 2) throw new Error((res.stderr || \'maestro: denied\').trim());',
    '  },',
    "  'tool.execute.after': async (input, output) => {",
    "    runHook('post_tool_use', directory, input, output);",
    '  },',
    '});',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// shared per-host operations on config text ('' when the file is absent)
// ---------------------------------------------------------------------------

function render(host, text, file) {
  const kind = SPEC[host].kind;
  if (kind === 'json') return installJson(text, host, file);
  if (kind === 'toml') return installToml(text, host);
  return pluginSource();
}

// Config text without our entries; null means "delete the file" (opencode).
function strip(host, text, file) {
  const kind = SPEC[host].kind;
  if (kind === 'json') return removeJson(text, host, file);
  if (kind === 'toml') return stripToml(text, host);
  return isOurs(text, host) ? null : text;
}

// Events whose installed matcher differs from the one install writes.
function matcherMismatches(host, text, file) {
  const expected = SPEC[host].matchers || {};
  const events = Object.keys(expected);
  if (events.length === 0 || SPEC[host].kind !== 'json') return [];
  let doc;
  try {
    doc = parseJson(text, file);
  } catch {
    return [];
  }
  const c = container(doc, host, false);
  if (!c || typeof c !== 'object') return [];
  const out = [];
  for (const event of events) {
    const list = c[event];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const entries = item && Array.isArray(item.hooks) ? item.hooks : [item];
      if (!entries.some((e) => isOurs(commandOf(e), host))) continue;
      if (!item || item.matcher !== expected[event]) out.push(event);
    }
  }
  return out;
}

// sha256 of the foreign part of a config (our entries stripped).
function foreignFingerprint(host, text, file) {
  const kind = SPEC[host].kind;
  if (kind === 'json') {
    try {
      const doc = stripJson(parseJson(text, file), host);
      // zcode hooks.enabled is toggled by install and restored by remove;
      // leave it out of the foreign fingerprint so both states compare equal.
      if (host === 'zcode' && doc.hooks && typeof doc.hooks === 'object') delete doc.hooks.enabled;
      return sha256(JSON.stringify(doc));
    } catch {
      return sha256(text);
    }
  }
  if (kind === 'toml') return sha256(stripToml(text, host));
  return sha256(isOurs(text, host) ? '' : text);
}

// zcode records written before zcode_enabled_before existed hashed the
// foreign part with hooks.enabled left in.
function legacyForeignFingerprint(host, text, file) {
  try {
    return sha256(JSON.stringify(stripJson(parseJson(text, file), host)));
  } catch {
    return sha256(text);
  }
}

// True when the config's foreign part still matches the record taken at
// install. An old zcode record (no zcode_enabled_before) verified the form
// that included hooks.enabled.
function foreignMatches(host, text, file, record) {
  if (!record) return false;
  if (foreignFingerprint(host, text, file) === record.foreign_sha256) return true;
  if (host === 'zcode' && record.zcode_enabled_before === undefined) {
    return legacyForeignFingerprint(host, text, file) === record.foreign_sha256;
  }
  return false;
}

// Normalized events our entries cover in a config text, and their commands.
function ourEntries(host, text, file) {
  const kind = SPEC[host].kind;
  const out = [];
  const add = (command) => {
    const m = command.match(/--event ([a-z_]+)/);
    out.push({ event: m ? m[1] : null, command });
  };
  if (kind === 'plugin') {
    if (isOurs(text, host)) ['pre_tool_use', 'post_tool_use'].forEach((e) => out.push({ event: e, command: text }));
    return out;
  }
  if (kind === 'toml') {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (!/^\s*\[\[hooks\]\]/.test(lines[i])) continue;
      let j = i + 1;
      while (j < lines.length && !/^\s*\[/.test(lines[j])) j += 1;
      const block = lines.slice(i, j).join('\n');
      const m = block.match(/^\s*command\s*=\s*(".*"|'.*')\s*$/m);
      const command = m ? (m[1].startsWith('"') ? JSON.parse(m[1]) : m[1].slice(1, -1)) : '';
      if (isOurs(command, host)) add(command);
    }
    return out;
  }
  const doc = parseJson(text, file);
  if (host === 'codex') checkCodex(doc, file);
  const c = container(doc, host, false);
  if (!c || typeof c !== 'object') return out;
  for (const list of Object.values(c)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const entries = item && Array.isArray(item.hooks) ? item.hooks : [item];
      for (const e of entries) if (isOurs(commandOf(e), host)) add(commandOf(e));
    }
  }
  return out;
}

function expectedEvents(host) {
  return SPEC[host].kind === 'plugin' ? ['pre_tool_use', 'post_tool_use'] : SPEC[host].events.map((e) => NORMALIZED[e]);
}

function readBuffer(file) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function readRecord(root, host) {
  const buf = readBuffer(recordFile(root, host));
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

function install(root, host, { dryRun = false, advisory = false } = {}) {
  assertLocation(root);
  const target = targetFile(root, host);
  const beforeBuf = readBuffer(target);
  const before = beforeBuf ? beforeBuf.toString('utf8') : '';
  const next = render(host, before, rel(root, target));
  const record = readRecord(root, host);
  const backup = backupFile(root, host);
  const willBackup = !record && beforeBuf !== null && !fs.existsSync(backup);
  const priorEnabled = host === 'zcode' ? zcodeEnabledBefore(before) : undefined;
  const result = {
    host,
    config: rel(root, target),
    changed: beforeBuf === null || next !== before,
    backup: willBackup || (record && record.backup) ? rel(root, backup) : null,
    backedUp: willBackup,
    content: next,
  };
  if (dryRun) return result;
  if (willBackup) {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, beforeBuf);
  }
  if (result.changed) writeAtomic(target, next);
  const outRecord = {
    host,
    config: result.config,
    backup: result.backup,
    advisory: Boolean(advisory),
    foreign_sha256: record ? record.foreign_sha256 : foreignFingerprint(host, next, result.config),
    backup_sha256: willBackup ? sha256(beforeBuf) : (record && record.backup_sha256) || null,
  };
  if (host === 'zcode') {
    const live = ourEntries(host, before, result.config).length > 0;
    if (!live) {
      outRecord.zcode_enabled_before = priorEnabled;
    } else if (record && record.zcode_enabled_before !== undefined) {
      outRecord.zcode_enabled_before = record.zcode_enabled_before;
    }
    // A legacy record hashed the form with hooks.enabled included; refresh it
    // to the current form so later checks do not depend on the old hash.
    if (
      record &&
      record.zcode_enabled_before === undefined &&
      legacyForeignFingerprint(host, before, result.config) === record.foreign_sha256
    ) {
      outRecord.foreign_sha256 = foreignFingerprint(host, next, result.config);
    }
  }
  writeJson(recordFile(root, host), outRecord);
  return result;
}

function zcodeEnabledBefore(text) {
  let doc;
  try {
    doc = parseJson(text, '');
  } catch {
    return { present: false, value: null };
  }
  const hooks = doc.hooks;
  const present = Boolean(
    hooks && typeof hooks === 'object' && !Array.isArray(hooks) && Object.prototype.hasOwnProperty.call(hooks, 'enabled'),
  );
  return { present, value: present ? hooks.enabled : null };
}

function restoreZcodeEnabled(text, record) {
  if (!record || !record.zcode_enabled_before) return text;
  const doc = JSON.parse(text);
  const hooks = doc.hooks;
  if (hooks && typeof hooks === 'object' && !Array.isArray(hooks)) {
    const prior = record.zcode_enabled_before;
    if (prior.present) hooks.enabled = prior.value;
    else delete hooks.enabled;
  }
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function remove(root, host) {
  assertLocation(root);
  const target = targetFile(root, host);
  const buf = readBuffer(target);
  if (!buf) return { host, config: rel(root, target), changed: false };
  const text = buf.toString('utf8');
  let next = strip(host, text, rel(root, target));
  if (host === 'zcode' && next !== null) {
    const record = readRecord(root, host);
    next = restoreZcodeEnabled(next, record);
    if (record && record.zcode_enabled_before !== undefined) {
      delete record.zcode_enabled_before;
      writeJson(recordFile(root, host), record);
    }
  }
  if (next === null) fs.rmSync(target);
  else if (next !== text) writeAtomic(target, next);
  return { host, config: rel(root, target), changed: next !== text };
}

function restore(root, host) {
  assertLocation(root);
  const record = readRecord(root, host);
  const backup = backupFile(root, host);
  const original = readBuffer(backup);
  if (!record || !original) {
    throw new Error(`no backup to restore for ${host} (expected ${rel(root, backup)})`);
  }
  if (typeof record.backup_sha256 !== 'string' || sha256(original) !== record.backup_sha256) {
    throw gateError(
      'BACKUP_TAMPERED',
      `${rel(root, backup)} is not the backup "maestro hooks install" wrote (sha256 differs from ${rel(root, recordFile(root, host))}); restore refused, config untouched`,
    );
  }
  const target = targetFile(root, host);
  const current = readBuffer(target);
  const fp = foreignMatches(host, current ? current.toString('utf8') : '', rel(root, target), record);
  if (!fp) {
    throw gateError(
      'FOREIGN_DRIFT',
      `${rel(root, target)} was changed by another hand since the backup; restore refused (backup kept at ${rel(root, backup)})`,
    );
  }
  writeAtomic(target, original);
  fs.rmSync(backup);
  fs.rmSync(recordFile(root, host));
  return { host, config: rel(root, target), backup: rel(root, backup) };
}

module.exports = {
  HOSTS,
  CORE,
  CODEX_STEPS,
  KIMI_WARNING,
  resolveHost,
  assertLocation,
  targetFile,
  recordFile,
  backupFile,
  rel,
  readBuffer,
  readRecord,
  foreignFingerprint,
  foreignMatches,
  matcherMismatches,
  ourEntries,
  expectedEvents,
  install,
  remove,
  restore,
};
