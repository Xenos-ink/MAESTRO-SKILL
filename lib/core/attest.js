'use strict';

// D-003 — command-bound, single-use session attestations
// (<root>/.maestro/session/attestations/<id>.json).
//
// The PreToolUse hook knows the host payload's session_id; the CLI it allows
// to run (maestro delegate|session|status, or bare maestro) never sees that
// payload. For an allowed shell call that runs a maestro command with a
// non-empty payload session_id, the hook mints one attestation:
//   {session_id, subcommand, binding, cwd, expires_at}
// `binding` is the sha256 of the contract file's bytes for `delegate`, or the
// sha256 of the JSON argument list for the other subcommands; `cwd` is the
// canonical working directory; `expires_at` is an ISO time at most TTL_MS
// ahead. The CLI claims one matching unexpired attestation atomically
// (fs.renameSync to `.claimed`, then unlink), so a replay finds nothing. No
// match -> null (the session is unproven). More than one unexpired match from
// DIFFERENT session ids -> null (ambiguous, fail closed).
//
// The attestation directory is CLI-only (hooks/core/guard-paths.js).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { sha256, writeJson } = require('./fsx.js');
const paths = require('./paths.js');

const TTL_MS = 30000;
const SUBCOMMANDS = new Set(['delegate', 'session', 'status', 'default']);
const MAESTRO_BIN = /^maestro(?:-skill)?(?:\.js|\.mjs|\.cmd|\.ps1|\.exe)?$/i;
const SKILL_BIN = path.resolve(__dirname, '..', '..', 'bin', 'maestro.js');
const OPERATORS = new Set([';', '\n', '\r', '|', '&', '>', '<', '(', ')']);

const baseName = (p) => String(p).split(/[\\/]/).pop();
const maestroDir = (root) => path.join(paths.maestroDir(root), 'session', 'attestations');

function normalizeArgv(argv) {
  return (Array.isArray(argv) ? argv : []).map(String);
}

// The command a CLI argument list runs: the first non-flag word (a value after
// --cli is skipped); none -> the bare `maestro` default command.
function subcommandOf(argv) {
  const args = normalizeArgv(argv);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--cli') {
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return 'default';
}

// 64-hex digest bound to the invocation: the contract file's bytes for
// delegate, the JSON argument list otherwise; null when it cannot be computed.
function bindingFor(subcommand, argv, cwd) {
  const args = normalizeArgv(argv);
  if (subcommand === 'delegate') {
    const i = args.indexOf('--contract');
    if (i < 0 || i + 1 >= args.length) return null;
    try {
      return sha256(fs.readFileSync(path.resolve(cwd, args[i + 1])));
    } catch {
      return null;
    }
  }
  return sha256(JSON.stringify(args));
}

// Maestro argv after the program word, or null. Accepts `maestro`,
// `maestro.js`, `npx maestro-skill`, and `node <skill>/bin/maestro.js`.
function maestroArgv(words, cwd) {
  if (!words || words.length === 0) return null;
  const first = baseName(words[0]);
  if (MAESTRO_BIN.test(first)) return words.slice(1);
  if (/^npx(?:\.cmd)?$/i.test(first) && words[1] && /^maestro-skill(?:@[^/]*)?$/i.test(words[1])) {
    return words.slice(2);
  }
  if (/^node(?:\.exe)?$/i.test(first) && words[1]) {
    try {
      if (paths.norm(path.resolve(cwd, words[1])) === paths.norm(SKILL_BIN)) return words.slice(2);
    } catch {
      return null;
    }
  }
  return null;
}

// The words of each simple command in a shell line (quotes and escapes
// resolved; operators split commands). Heuristic, like the guard's shell scan.
function segmentsOf(text) {
  const out = [];
  let words = [];
  let word = '';
  let inWord = false;
  let quote = null;
  const pushWord = () => {
    if (inWord) {
      words.push(word);
      word = '';
      inWord = false;
    }
  };
  const pushSegment = () => {
    pushWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === '\\' && (text[i + 1] === '"' || text[i + 1] === '\\')) word += text[++i];
      else word += ch;
      inWord = true;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length && /[\s'"\\;&|<>()]/.test(text[i + 1])) {
      word += text[++i];
      inWord = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
      continue;
    }
    if (/\s/.test(ch)) {
      pushWord();
      continue;
    }
    if (OPERATORS.has(ch)) {
      pushSegment();
      continue;
    }
    word += ch;
    inWord = true;
  }
  pushSegment();
  return out;
}

function invocations(command, cwd) {
  const found = [];
  if (Array.isArray(command)) {
    const argv = maestroArgv(normalizeArgv(command), cwd);
    if (argv) found.push(argv);
    return found;
  }
  if (typeof command !== 'string' || command.trim() === '') return found;
  for (const words of segmentsOf(command)) {
    const argv = maestroArgv(words, cwd);
    if (argv) found.push(argv);
  }
  return found;
}

function mint(root, { sessionId, argv, cwd }) {
  if (typeof sessionId !== 'string' || sessionId === '') return null;
  if (!fs.existsSync(paths.maestroDir(root))) return null; // the hook never creates .maestro
  const subcommand = subcommandOf(argv);
  if (!SUBCOMMANDS.has(subcommand)) return null;
  const dir = cwd || process.cwd();
  const binding = bindingFor(subcommand, argv, dir);
  if (!binding) return null;
  const data = {
    session_id: sessionId,
    subcommand,
    binding,
    cwd: paths.norm(dir),
    expires_at: new Date(Date.now() + TTL_MS).toISOString(),
  };
  const file = path.join(maestroDir(root), `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.json`);
  writeJson(file, data);
  return data;
}

// Mint one attestation per maestro invocation in a shell command (or an argv
// array) that the guard allowed. `null`/an empty session id mints nothing.
function mintForCommand(root, { sessionId, command, cwd }) {
  if (typeof sessionId !== 'string' || sessionId === '') return 0;
  const dir = cwd || process.cwd();
  let count = 0;
  for (const argv of invocations(command, dir)) {
    if (mint(root, { sessionId, argv, cwd: dir })) count += 1;
  }
  return count;
}

// Claim one matching unexpired attestation, atomically. Returns its
// session_id, or null when none matches or the match is ambiguous.
function claim(root, { subcommand, argv, cwd }) {
  const dir = cwd || process.cwd();
  const binding = bindingFor(subcommand, argv, dir);
  if (!binding) return null;
  const attestDir = maestroDir(root);
  let names;
  try {
    names = fs.readdirSync(attestDir);
  } catch {
    return null;
  }
  const now = Date.now();
  const cwdKey = paths.norm(dir);
  const matches = [];
  for (const name of names) {
    const file = path.join(attestDir, name);
    if (name.endsWith('.claimed')) {
      try {
        fs.unlinkSync(file);
      } catch {
        // best-effort cleanup
      }
      continue;
    }
    if (!name.endsWith('.json')) continue;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const expires = Date.parse(data.expires_at);
    if (!Number.isFinite(expires) || expires <= now) {
      try {
        fs.unlinkSync(file);
      } catch {
        // best-effort cleanup
      }
      continue;
    }
    if (typeof data.session_id !== 'string' || data.session_id === '') continue;
    if (data.subcommand !== subcommand) continue;
    if (typeof data.binding !== 'string' || data.binding.toLowerCase() !== binding.toLowerCase()) continue;
    if (typeof data.cwd !== 'string' || paths.norm(data.cwd) !== cwdKey) continue;
    matches.push({ file, session_id: data.session_id });
  }
  if (matches.length === 0) return null;
  if (new Set(matches.map((m) => m.session_id)).size > 1) return null; // ambiguous: fail closed
  for (const match of matches) {
    const claimed = `${match.file}.claimed`;
    try {
      fs.renameSync(match.file, claimed);
    } catch {
      continue; // lost a race for this file
    }
    try {
      fs.unlinkSync(claimed);
    } catch {
      // best-effort cleanup
    }
    return match.session_id;
  }
  return null;
}

// The session the CLI process was invoked from: claim for `subcommand` with
// the process argv and cwd. Undefined when no attestation matches.
function claimForCli(root, subcommand) {
  return claim(root, { subcommand, argv: process.argv.slice(2), cwd: process.cwd() }) || undefined;
}

module.exports = {
  TTL_MS,
  maestroDir,
  subcommandOf,
  bindingFor,
  invocations,
  mint,
  mintForCommand,
  claim,
  claimForCli,
};
