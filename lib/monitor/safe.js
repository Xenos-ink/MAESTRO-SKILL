'use strict';

// Bounded, sanitized reads for the project monitor (feature 0.9.5).
//
// Every string the monitor shows or serializes passes through here:
//   - control sequences (ANSI/CSI/OSC/BEL) and bidi overrides are stripped,
//   - credentials are masked in place, so the sentence around them survives,
//   - paths are checked for canonical containment inside the project root,
//     symlinks and junctions included,
//   - every read is bounded in bytes and in items.
//
// Node built-ins only; CommonJS; this module never writes anything.

const fs = require('node:fs');
const path = require('node:path');

const MAX_TEXT = 4000; // one displayed line
const MAX_BLOCK = 12000; // a multi-line block (plan text, brief)
const MAX_LIST = 200; // a list (scope, history, activity)
const MAX_FILE_BYTES = 1024 * 1024; // a whole small file
const MAX_TAIL_BYTES = 64 * 1024; // the tail of a growing log

// The statuses of a file of the project.
const FILE_OK = 'ok';
const FILE_MISSING = 'missing';
const FILE_REFUSED = 'refused';
const FILE_NOT_FILE = 'not-a-file';

// The identifiers MAESTRO uses for a phase, a task or a run: letters,
// digits, dot, dash and underscore only, starting with a letter or a digit.
// A name with a separator or a dot-dot in it is not an identifier, and is
// never used to build a path.
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const CSI8_RE = /\u009b[0-?]*[ -/]*[@-~]/g;
const ESC2_RE = /\x1b[@-Z\\-_]/g;
const ESC_RE = /\x1b[ -/]*[0-~]/g;
const BIDI_RE = /[\u202a-\u202e\u2066-\u2069]/g;
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

// The credential shapes a directive or a record may carry. A match is masked
// where it stands; the rest of the sentence is kept.
const SECRET_RES = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, to: '[redacted key]' },
  // A private-key header whose block was cut before its end: the material
  // that follows the header is masked to the end of the text.
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/g, to: '[redacted key]' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}/g, to: '[redacted]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, to: '[redacted]' },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g, to: '[redacted]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, to: '[redacted]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, to: '[redacted]' },
  { re: /\bAIza[0-9A-Za-z_-]{30,}/g, to: '[redacted]' },
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, to: 'Bearer [redacted]' },
  // <keyword>: <value> or <keyword>=<value>: api_key, private_key, secret,
  // password, token and credential, bare or prefixed (client_secret,
  // access_token, db_password). The keyword and its separator survive.
  {
    re: /((?:[A-Za-z0-9]+[_-])?(?:api[_-]?key|private[_-]?key|secret|password|passwd|token|credential)s?)(\s*[:=]\s*)["']?([A-Za-z0-9_\-./+=]{12,})["']?/gi,
    to: '$1$2[redacted]',
  },
];

// The control and bidi characters, whatever produced them.
function stripControl(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(OSC_RE, '')
    .replace(CSI_RE, '')
    .replace(CSI8_RE, '')
    .replace(ESC2_RE, '')
    .replace(ESC_RE, '')
    .replace(BIDI_RE, '')
    .replace(CONTROL_RE, ' ');
}

// The credential patterns masked in place.
function maskSecrets(text) {
  let out = String(text);
  for (const { re, to } of SECRET_RES) out = out.replace(re, to);
  return out;
}

// Cuts a string to `max` without leaving half a surrogate pair behind.
function clamp(text, max) {
  if (typeof text !== 'string') return '';
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

// A single displayed line: control-free, masked, whitespace-collapsed.
function sanitizeText(value, max = MAX_TEXT) {
  if (value === null || value === undefined) return '';
  const text = stripControl(String(value)).replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return clamp(maskSecrets(text), max);
}

// A multi-line block (plan text, brief): control-free, masked, line breaks kept.
function sanitizeBlock(value, max = MAX_BLOCK) {
  if (value === null || value === undefined) return '';
  const text = stripControl(String(value)).replace(/\n{3,}/g, '\n\n').trim();
  return clamp(maskSecrets(text), max);
}

// A short label (a tool name, a status): only characters a terminal may show.
function safeLabel(value, max = 80) {
  const text = String(value === null || value === undefined ? '' : value)
    .replace(/[^A-Za-z0-9_.:-]/g, '')
    .slice(0, max);
  return text || 'unknown';
}

// Every string of a value, recursively: the last safety net before output.
function sanitizeDeep(value) {
  if (typeof value === 'string') return sanitizeBlock(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeDeep(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[sanitizeText(key, 200)] = sanitizeDeep(item);
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value;
}

// The last `maxBytes` of a file as text; null when it cannot be read.
function readBytes(file, maxBytes, fromEnd) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = fromEnd ? Math.max(0, size - maxBytes) : 0;
    const length = Math.min(size - start, maxBytes);
    if (length <= 0) return '';
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, start);
    return buffer.toString('utf8', 0, read);
  } catch {
    return null;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // already closed
    }
  }
}

// A whole small file as text; null when it cannot be read.
function readText(file, maxBytes = MAX_FILE_BYTES) {
  return readBytes(file, maxBytes, false);
}

// The tail of a growing log as text; null when it cannot be read.
function readTail(file, maxBytes = MAX_TAIL_BYTES) {
  return readBytes(file, maxBytes, true);
}

// {value, missing, corrupt, truncated}: a JSON file read within its bound.
function readJson(file, maxBytes = MAX_FILE_BYTES) {
  const text = readText(file, maxBytes);
  if (text === null) return { value: null, missing: true, corrupt: false, truncated: false };
  let truncated = false;
  try {
    truncated = fs.statSync(file).size > maxBytes;
  } catch {
    truncated = false;
  }
  try {
    return { value: JSON.parse(text), missing: false, corrupt: false, truncated };
  } catch {
    return { value: null, missing: false, corrupt: true, truncated };
  }
}

// The warning of a JSON file that could not be read whole.
function jsonFileWarning(file, { corrupt, truncated }, what) {
  if (truncated) return `${file} is larger than the read bound (${what} is unknown)`;
  return `${file} is not valid JSON (${what} is unknown)`;
}

// {records, torn, missing, truncated}: a JSONL log read from its tail. A
// line that does not parse (a torn or corrupt append) is counted, never
// fatal; a log longer than the bound is read from its tail only.
function readJsonl(file, { maxBytes = MAX_TAIL_BYTES, maxLines = MAX_LIST } = {}) {
  const text = readTail(file, maxBytes);
  if (text === null) return { records: [], torn: 0, missing: true, truncated: false };
  let truncated = false;
  try {
    truncated = fs.statSync(file).size > maxBytes;
  } catch {
    truncated = false;
  }
  const records = [];
  let torn = 0;
  let first = true;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      // The first line of a log that was cut in the middle is an artifact of
      // the bounded read, not a corrupt line.
      if (!(first && truncated)) torn += 1;
    }
    first = false;
  }
  return { records: records.slice(-maxLines), torn, missing: false, truncated };
}

// The real path of `p`, or the real path of its nearest existing ancestor
// with the remaining tail rejoined (so a path under a short 8.3 spelling or
// a symlinked directory resolves consistently), or `p` itself when nothing
// along it can be resolved.
function realpathOrSelf(p) {
  const resolved = path.resolve(p);
  const tail = [];
  let current = resolved;
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return tail.length === 0 ? real : path.join(real, ...tail.reverse());
    } catch {
      try {
        const real = fs.realpathSync(current);
        return tail.length === 0 ? real : path.join(real, ...tail.reverse());
      } catch {
        const parent = path.dirname(current);
        if (parent === current) return resolved;
        tail.push(path.basename(current));
        current = parent;
      }
    }
  }
}

// The project-relative path (forward slashes) of `p` when it stays inside
// `root`, or null when it does not: traversal and symlinks pointing out of
// the project are refused. An absolute path is accepted only when it
// resolves inside the project; it is published as a relative path.
function safeRelativePath(root, p) {
  if (typeof p !== 'string' || p.trim() === '') return null;
  if (p.includes('\0')) return null;
  const slashed = p.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:/.test(slashed);
  let abs;
  if (drive) {
    // A Windows path on a POSIX host names nothing the monitor can check.
    if (process.platform !== 'win32') return null;
    abs = path.resolve(p);
  } else if (slashed.startsWith('/') || path.isAbsolute(p)) {
    abs = path.resolve(p);
  } else {
    const parts = slashed.split('/').filter((part) => part !== '' && part !== '.');
    if (parts.length === 0) return null;
    if (parts.includes('..')) return null;
    abs = path.resolve(root, ...parts);
  }
  const rel = path.relative(path.resolve(root), abs);
  // Canonical containment: a symlink or junction out of the project is out.
  const realRoot = realpathOrSelf(path.resolve(root));
  const realTarget = realpathOrSelf(abs);
  const realRel = path.relative(realRoot, realTarget);
  if (realRel === '' || realRel.startsWith('..') || path.isAbsolute(realRel)) return null;
  const lexical = rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? realRel : rel;
  return lexical.split(path.sep).join('/');
}

// The file name of a refused path, so a warning can name it without leaking
// the directory it pointed at.
function basenameOf(p) {
  const parts = String(p).replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

// True when `value` is an identifier MAESTRO may use in a path.
function validId(value) {
  if (typeof value !== 'string' || value === '') return false;
  if (!ID_RE.test(value)) return false;
  return !value.includes('..');
}

// The file `abs` when it is a regular file that stays inside `root` after
// canonical resolution (symlinks and junctions included); the status says
// why it was refused otherwise. A directory, a socket or a pipe is never
// read: only a regular file is.
function projectFile(root, abs) {
  const resolved = path.resolve(abs);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { status: FILE_MISSING, path: resolved };
  }
  if (!stat.isFile()) return { status: FILE_NOT_FILE, path: resolved };
  const realRoot = realpathOrSelf(path.resolve(root));
  const realTarget = realpathOrSelf(resolved);
  const rel = path.relative(realRoot, realTarget);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { status: FILE_REFUSED, path: resolved };
  }
  return { status: FILE_OK, path: resolved };
}

// A text file of the project: {text, missing, refused}.
function readProjectText(root, abs, maxBytes = MAX_FILE_BYTES) {
  const gate = projectFile(root, abs);
  if (gate.status !== FILE_OK) {
    return {
      text: null,
      missing: gate.status === FILE_MISSING,
      refused: gate.status !== FILE_MISSING,
    };
  }
  return { text: readText(gate.path, maxBytes), missing: false, refused: false };
}

// A JSON file of the project: {value, missing, corrupt, truncated, refused}.
function readProjectJson(root, abs, maxBytes = MAX_FILE_BYTES) {
  const gate = projectFile(root, abs);
  if (gate.status !== FILE_OK) {
    return {
      value: null,
      missing: gate.status === FILE_MISSING,
      corrupt: false,
      truncated: false,
      refused: gate.status !== FILE_MISSING,
    };
  }
  return { ...readJson(gate.path, maxBytes), refused: false };
}

// A JSONL log of the project: {records, torn, missing, truncated, refused}.
function readProjectJsonl(root, abs, options = {}) {
  const gate = projectFile(root, abs);
  if (gate.status !== FILE_OK) {
    return {
      records: [],
      torn: 0,
      missing: gate.status === FILE_MISSING,
      truncated: false,
      refused: gate.status !== FILE_MISSING,
    };
  }
  return { ...readJsonl(gate.path, options), refused: false };
}

// The policies a setup manifest may declare.
const SETUP_POLICIES = ['advisory', 'strict'];

// The architecture setup files of the project (manifest.json, policy.json,
// protection.json), read within the monitor's bounds through the same
// containment gate as every other read: a file outside the project, larger
// than the read bound, missing or corrupt reads as absent. {manifest, policy,
// protection}, with the defaults of an unconfigured setup.
function readSetup(root) {
  const dir = path.join(path.resolve(root), '.maestro', 'setup');
  const read = (name) => readProjectJson(root, path.join(dir, name)).value;
  const manifestValue = read('manifest.json');
  const configured = !!manifestValue && typeof manifestValue === 'object' && !Array.isArray(manifestValue);
  const policyValue = read('policy.json');
  const protectionValue = read('protection.json');
  return {
    manifest: configured ? manifestValue : null,
    policy: policyValue && SETUP_POLICIES.includes(policyValue.policy) ? policyValue.policy : 'advisory',
    protection: !(protectionValue && protectionValue.enabled === false),
  };
}

// A list of texts: a single string becomes a one-item list, and an item
// that is not a string is dropped.
function stringList(value, max = MAX_LIST, maxLen = MAX_TEXT) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const text = sanitizeText(item, maxLen);
    if (text !== '') out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

module.exports = {
  MAX_TEXT,
  MAX_BLOCK,
  MAX_LIST,
  MAX_FILE_BYTES,
  MAX_TAIL_BYTES,
  FILE_OK,
  FILE_MISSING,
  FILE_REFUSED,
  FILE_NOT_FILE,
  stripControl,
  maskSecrets,
  clamp,
  sanitizeText,
  sanitizeBlock,
  safeLabel,
  sanitizeDeep,
  readText,
  readTail,
  readJson,
  readJsonl,
  jsonFileWarning,
  realpathOrSelf,
  safeRelativePath,
  basenameOf,
  validId,
  projectFile,
  readProjectText,
  readProjectJson,
  readProjectJsonl,
  readSetup,
  stringList,
};
