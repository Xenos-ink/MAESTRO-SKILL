'use strict';

// P14g — path side of the product-code guard (hooks/core/guard.js):
//   - the CLI-only set of master mission §6.4 (*) plus the red-team additions
//     (project/phases.json, host/**, evidence/**/run*/**), and the ancestor
//     directories whose write would reach them (project, session, evidence/...);
//   - normalization of Windows path forms before classification (NTFS
//     alternate data streams "::$DATA" / ":stream", trailing dots and spaces
//     on every segment, case-insensitive on win32);
//   - target collection from structured tool input (nested path keys) and
//     from patch text (unified-diff headers and the Codex patch envelope).

const { projectRelative } = require('../../lib/core/audit.js');
const { canonical } = require('../../lib/core/audit.js');
const path = require('node:path');
const os = require('node:os');

// .maestro/-relative files and directories only the CLI and the hooks write.
const CLI_ONLY_FILES = [
  'project/state.json',
  'project/history.jsonl',
  'project/decisions.jsonl',
  'project/memory.json',
  'project/phases.json',
  'project/delegation.json', // D-002: the owner's terminal setting only
  'project/effort.json', // ADR-012: owner-terminal effort level only
  'project/guard-pause.json', // ADR-010: owner-terminal guard pause state only
  'project/audit-ignore', // round 3: what the content snapshot skips is the owner's call
  'session/current.json',
  'session/active-runs.json',
  'setup/manifest.json', // D-003: architecture control files are CLI-only
  'setup/policy.json',
  'setup/protection.json',
];
// Setup control files match case-insensitively on every platform so
// `.maestro/setup/MANIFEST.json` is protected as well as `manifest.json`.
const SETUP_CONTROL_FILES = new Set(['setup/manifest.json', 'setup/policy.json', 'setup/protection.json']);
const CLI_ONLY_DIRS = ['archive', 'audit', 'host', 'shelves'];
// Raw relay output: a run* directory at any depth under evidence/ (run/, and
// the renamed earlier output run-<id>-previous/).
const RUN_DIR = /^evidence\/(?:[^/]+\/)*run[^/]*(?:\/|$)/;
// Ancestor directories of a CLI-only file or directory: a write to one of
// them (delete, move, extract into) reaches the CLI-only paths below.
//   project, session         parent of the CLI_ONLY_FILES entries
//   evidence/<NN>/<task>     an evidence directory holding run* dirs
const EVIDENCE_ANCESTOR = /^evidence(?:\/[^/]+){0,2}$/;

// Keys whose string values (at any depth of tool_input) name a target path;
// `files` may also hold an array of path strings.
const PATH_KEYS = new Set(['file_path', 'filePath', 'notebook_path', 'path', 'Path', 'TargetFile', 'source', 'destination', 'target', 'files']);

const DRIVE = /^[A-Za-z]:$/;

// Protect the store and its ancestors against rename, removal and replacement.
// Check both spellings so links into or out of a store cannot hide its path.
function learningTarget(root, abs, env = process.env) {
  if (!abs) return false;
  const home = env.MAESTRO_HOME ? path.resolve(env.MAESTRO_HOME) : path.join(os.homedir(), '.maestro');
  const stores = [path.join(root, '.maestro', 'learning'), path.join(home, 'learning')];
  const fold = (p) => p.replace(/\\/g, '/').toLowerCase().replace(/\/$/, '');
  const variants = (p) => pathForms(path.resolve(p)).flatMap((f) => [fold(f), fold(canonical(f))]);
  const targets = variants(abs);
  return stores.some((store) => variants(store).some((s) => targets.some((t) =>
    t === s || t.startsWith(`${s}/`) || s.startsWith(`${t}/`))));
}

// One spelling of `p` with every segment stripped of an NTFS stream suffix
// (from the first ':') and of trailing dots and spaces ('.' and '..' kept).
function normalizePathForm(p) {
  return p
    .split(/[\\/]/)
    .map((seg) => {
      if (seg === '.' || seg === '..' || DRIVE.test(seg)) return seg;
      const colon = seg.indexOf(':');
      return (colon >= 0 ? seg.slice(0, colon) : seg).replace(/[. ]+$/, '');
    })
    .join('/');
}

function classifyOne(root, abs) {
  let rel = projectRelative(root, abs);
  if (process.platform === 'win32') rel = rel.toLowerCase();
  if (rel === '.maestro') return 'cli_only';
  if (!rel.startsWith('.maestro/')) return 'product';
  const inner = rel.slice('.maestro/'.length);
  const folded = inner.toLowerCase();
  if (CLI_ONLY_FILES.includes(inner) || SETUP_CONTROL_FILES.has(folded)) return 'cli_only';
  if (CLI_ONLY_FILES.some((file) => file.startsWith(`${inner}/`))) return 'cli_only';
  if (folded === 'setup') return 'cli_only';
  if (CLI_ONLY_DIRS.some((dir) => inner === dir || inner.startsWith(`${dir}/`))) return 'cli_only';
  if (EVIDENCE_ANCESTOR.test(inner)) return 'cli_only';
  return RUN_DIR.test(inner) ? 'cli_only' : 'maestro';
}

const RANK = { maestro: 0, product: 1, cli_only: 2 };

// A1-06: a Windows admin-share spelling (\\<host>\X$\..., \\?\UNC\<host>\X$\...,
// either slash); any host counts (fail-closed), its drive form is X:\...
const ADMIN_SHARE = /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?[^\\/]+[\\/]([A-Za-z])\$(?=[\\/]|$)/i;

// 'cli_only' | 'maestro' | 'product'. A null target (a write whose path the
// guard cannot name) is 'product'. The raw spelling and the normalized one
// (and on win32 the drive form of an admin-share spelling) are all
// classified and the stricter verdict wins, so neither a Windows
// alias of a CLI-only file nor a POSIX name that merely looks like one
// (".maestro:x/a.js") gets through.
// Every spelling of `abs` the guard checks: the raw path, its normalized form
// (NTFS streams, trailing dots and spaces stripped), and on win32 the drive
// form of an admin-share spelling.
function pathForms(abs) {
  if (abs === null) return [];
  const forms = [abs, normalizePathForm(abs)];
  const share = process.platform === 'win32' && ADMIN_SHARE.exec(abs);
  if (share) forms.push(normalizePathForm(`${share[1]}:${abs.slice(share[0].length)}`));
  return forms;
}

function classify(root, abs) {
  if (abs === null) return 'product';
  return pathForms(abs).map((f) => classifyOne(root, f)).reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

// Every path string under a PATH_KEYS key, at any depth of `value`.
function inputPaths(value, out = [], depth = 0) {
  if (depth > 32 || value === null || typeof value !== 'object') return out;
  for (const [key, v] of Object.entries(value)) {
    if (PATH_KEYS.has(key) && typeof v === 'string' && v !== '') out.push(v);
    else if (PATH_KEYS.has(key) && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'string' && item !== '') out.push(item);
        else inputPaths(item, out, depth + 1);
      }
    } else inputPaths(v, out, depth + 1);
  }
  return out;
}

const DIFF_SIDE = (p) => p.split('\t')[0].trim().replace(/^[ab]\//, '');

// Target paths named by patch text: the Codex envelope (`*** Add|Update|
// Delete File: x`, `*** Move to: x`), `diff --git a/x b/y`, and each
// `--- x` / `+++ y` header pair. /dev/null is not a target.
function patchPaths(text) {
  const found = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/.exec(line);
    if (m) found.push(m[1].trim());
    else if ((m = /^diff --git (\S+) (\S+)\s*$/.exec(line))) found.push(DIFF_SIDE(m[1]), DIFF_SIDE(m[2]));
    else if (line.startsWith('--- ') && (lines[i + 1] || '').startsWith('+++ ')) {
      found.push(DIFF_SIDE(line.slice(4)), DIFF_SIDE(lines[i + 1].slice(4)));
      i++;
    }
  }
  return found.filter((p) => p !== '' && p !== '/dev/null');
}

module.exports = { normalizePathForm, pathForms, classify, inputPaths, patchPaths, learningTarget };
