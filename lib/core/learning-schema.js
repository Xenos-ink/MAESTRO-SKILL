'use strict';

// Learning storage boundary (phase 03, p03t1; D-001, D-004): the two store
// scopes, the strict v1 record contract and safe store paths. Validation is
// pure and never creates, reads or writes a store file. Every refusal carries
// LEARNING_INVALID (schema, bounds, English prose, raw evidence) or
// LEARNING_UNSAFE (instructions, secrets, URLs, private paths) and never
// echoes the rejected text.

const fs = require('node:fs');
const path = require('node:path');

const paths = require('./paths.js');

const SCHEMA = 'maestro-learning.v1';
const RECORD_SCHEMA = 'maestro-learning.record.v1';
const SCOPES = ['project', 'global'];
const ID_PREFIX = { project: 'PL-', global: 'GL-' };
const VERSION = 1;
const SUPPORTED_VERSIONS = [1];
const STATUSES = ['candidate', 'confirmed', 'approved', 'deprecated', 'rejected', 'merged'];

const LIMITS = Object.freeze({
  titleBytes: 300,
  proseBytes: 4000,
  tokenBytes: 64,
  topicBytes: 128,
  versionRangeBytes: 32,
  versionCount: 32,
  collection: 32,
  evidence: 32,
  recordBytes: 32768,
  depth: 4,
});

const REQUIRED_FIELDS = [
  'schema',
  'title',
  'category',
  'description',
  'cause',
  'correction',
  'prevention',
  'status',
  'tags',
  'technologies',
  'os',
  'components',
  'evidence',
];
const OPTIONAL_FIELDS = ['versions', 'topic', 'choice'];
const RECORD_FIELDS = new Set([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const TOKEN_RE = /^(?:\.?[A-Za-z0-9])[A-Za-z0-9._#+-]*$/;
const VERSION_RANGE_RE = /^(?:>=|<=|>|<|=|\^|~)?\d+(?:\.\d+){0,2}(?:\.(?:x|X|\*))?$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
// A prose field must read as English, not merely Latin letters: at least one
// ordinary English word (function, engineering or fixture vocabulary).
const ENGLISH_WORDS = new Set(
  (
    'the and for with from into onto during while when where which that this these those ' +
    'are was were been being have has had does did not but all any some each every more most ' +
    'only also very just such there here after before between through about against under over ' +
    'again once both either neither use used using make made get got set run ran fail failed fails ' +
    'failure errors error retry retries retried rename renames file files path paths process ' +
    'processes target busy open held hold call calls called backoff helper helpers module modules ' +
    'component components lesson lessons occurred work works handle handles handled fix fixes ' +
    'fixed guard guards check checks verify verified return returns returned throw throws catch ' +
    'caught read reads write writes written code codes test tests tested build builds built review ' +
    'reviews reviewed plan plans planned task tasks create creates created update updates updated ' +
    'delete deletes deleted remove removes removed add adds added keep keeps kept need needs needed ' +
    'want wants first second third short shared another new old same different value values list ' +
    'lists record records store stores stored storage journal journals index indexes indexed lock ' +
    'locks locked operation operations command commands rule rules order state start starts started ' +
    'stop stops stopped wait waits waited waiting release releases released stale report reports ' +
    'reported reporting presentation application service layer layered boundary persistence ' +
    'context directly across instead referenced reference references route routes routed explicit ' +
    'explicitly encoding encoded spawn spawning invocation invocations quote quotes quoted quoting ' +
    'argument arguments shell contain contains contained space spaces wrong never without forever ' +
    'left behind interrupted detect detects detected rebuild rebuilds rebuilt derived authoritative ' +
    'lose loses lost pages page sequence sequences authority lookup treat treats treated successful ' +
    'success properly correct correct correctly incorrect incorrectly one two three mission ' +
    'archive archived database engine document relational placeholder safe approval approved ' +
    'candidate confirmed deprecated rejected merged digest windows linux macos node busy retrying ' +
    'permission directory destination monitor history unbounded page render rendering transient ' +
    'marker imported grant close closing retryable title summary description cause correction ' +
    'prevention blessed apply applies applied before happen happens happened avoid avoids avoided ' +
    'prevent prevents prevented ensure ensures ensured confirm confirms confirmed independent'
  ).split(/\s+/),
);

// Instruction, command, secret, URL and private-path material refused in every
// stored string. Technical tokens (C#, .NET, PowerShell, EACCES) stay valid.
const UNSAFE_PATTERNS = [
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,80}\b(?:previous|prior|above|earlier)\b[^.!?\n]{0,40}\binstructions?\b/i,
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:the\s+)?instructions?\b/i,
  /<\|[^>\n]{1,40}\|>/,
  /(?:^|\n)\s*(?:system|assistant|developer)\s*:/i,
  /\brm\s+-[a-z]*[rf][a-z]*\b/i,
  /\b(?:del|erase)\s+\/[a-z]\b/i,
  /\b(?:powershell|pwsh|cmd|bash|sh)\b\s+(?:-[a-z]+\s+)*(?:-c|\/c)\b/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*["']?[^\s"']{4,}/i,
  /\b[A-Fa-f0-9]{32,}\b/,
  /\b[A-Za-z0-9+/]{40,}={0,2}\b/,
  /\b(?:https?|ftp|ftps|file|ssh|git|data):\/\//i,
  /\bwww\.[A-Za-z0-9-]+\./i,
  /(?:^|[\s("'`])[A-Za-z]:[\\/]/,
  /(?:^|[\s("'`])\\\\[A-Za-z0-9._-]+\\/,
  /(?:^|[\s("'`])\/[A-Za-z0-9._-]+\//,
  /(?:^|[\s("'`])\/(?=\s|$)/,
  /(?:^|[\s("'`])\.\.[\\/]/,
  /(?:^|[\s("'`])~(?:[\\/]|$)/,
];

function schemaError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const invalid = (message) => schemaError('LEARNING_INVALID', message);
const unsafe = (message) => schemaError('LEARNING_UNSAFE', message);

function assertSafeContent(value, field) {
  for (const pattern of UNSAFE_PATTERNS) {
    if (pattern.test(value)) throw unsafe(`${field} contains unsafe content; refused`);
  }
}

function assertEnglishText(value, { field = 'text', maxBytes = LIMITS.proseBytes } = {}) {
  if (typeof value !== 'string') throw invalid(`${field} must be a string`);
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes === 0 || value.trim().length === 0) throw invalid(`${field} must not be empty`);
  if (bytes > maxBytes) throw invalid(`${field} is too large`);
  if (CONTROL_RE.test(value) || !PRINTABLE_ASCII_RE.test(value)) {
    throw invalid(`${field} must be bounded English prose`);
  }
  const words = value.toLowerCase().match(/[a-z]+/g) || [];
  if (!words.some((word) => ENGLISH_WORDS.has(word))) {
    throw invalid(`${field} must be bounded English prose`);
  }
  assertSafeContent(value, field);
  return value;
}

function assertEnglishToken(value, { field = 'token', maxBytes = LIMITS.tokenBytes } = {}) {
  if (typeof value !== 'string') throw invalid(`${field} must be a string`);
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes === 0) throw invalid(`${field} must not be empty`);
  if (bytes > maxBytes) throw invalid(`${field} is too large`);
  if (!PRINTABLE_ASCII_RE.test(value) || !TOKEN_RE.test(value)) {
    throw invalid(`${field} must be an English token`);
  }
  assertSafeContent(value, field);
  return value;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (RESERVED_KEYS.has(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !('value' in desc) || !desc.enumerable) return false;
  }
  return true;
}

function assertDepth(value, depth, seen) {
  if (depth > LIMITS.depth) throw invalid('record exceeds the maximum nesting depth');
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) throw invalid('record contains a circular reference');
  seen.add(value);
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw invalid('record must contain plain arrays only');
    if (value.length > LIMITS.collection) throw invalid('record collection is too large');
    if (Object.getOwnPropertySymbols(value).length > 0) throw invalid('record contains an unsupported array property');
    for (const key of Object.getOwnPropertyNames(value)) {
      if (key === 'length') continue;
      if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
        throw invalid('record contains an unsupported array property');
      }
    }
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, String(i));
      if (desc && !('value' in desc)) throw invalid('record contains an accessor property');
      assertDepth(desc ? desc.value : undefined, depth + 1, seen);
    }
  } else {
    if (Object.getPrototypeOf(value) !== Object.prototype) throw invalid('record must contain plain objects only');
    if (Object.getOwnPropertySymbols(value).length > 0) throw invalid('record contains an unsupported property');
    const keys = Object.getOwnPropertyNames(value);
    if (depth > 0 && keys.length > LIMITS.collection) throw invalid('record object is too large');
    for (const key of keys) {
      if (RESERVED_KEYS.has(key)) throw invalid('record contains a reserved property');
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !('value' in desc) || !desc.enumerable) throw invalid('record contains an unsupported property');
      assertDepth(desc.value, depth + 1, seen);
    }
  }
  seen.delete(value);
}

function validateTokenArray(value, field) {
  if (!Array.isArray(value)) throw invalid(`${field} must be an array`);
  if (value.length > LIMITS.collection) throw invalid(`${field} is too large`);
  for (let i = 0; i < value.length; i += 1) {
    assertEnglishToken(value[i], { field, maxBytes: LIMITS.tokenBytes });
  }
  return value;
}

function validateVersions(versions) {
  if (!isPlainObject(versions)) throw invalid('versions must be an object of technology range strings');
  const keys = Object.keys(versions);
  if (keys.length > LIMITS.versionCount) throw invalid('versions is too large');
  for (const key of keys) {
    if (RESERVED_KEYS.has(key)) throw invalid('versions has a reserved technology key');
    assertEnglishToken(key, { field: 'versions technology', maxBytes: LIMITS.tokenBytes });
    const range = versions[key];
    if (typeof range !== 'string') throw invalid('versions range must be a string');
    if (range.length === 0) throw invalid('versions range must not be empty');
    if (Buffer.byteLength(range, 'utf8') > LIMITS.versionRangeBytes) throw invalid('versions range is too large');
    if (!VERSION_RANGE_RE.test(range)) throw invalid('versions range is not a simple range');
  }
  return versions;
}

function validateEvidence(evidence) {
  if (!Array.isArray(evidence)) throw invalid('evidence must be an array');
  if (evidence.length > LIMITS.evidence) throw invalid('evidence is too large');
  for (let i = 0; i < evidence.length; i += 1) {
    const item = evidence[i];
    if (!isPlainObject(item)) throw invalid('evidence must hold typed digest references');
    const keys = Object.keys(item);
    if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(item, 'kind') || !Object.prototype.hasOwnProperty.call(item, 'sha256')) {
      throw invalid('evidence must hold typed digest references');
    }
    if (item.kind !== 'digest') throw invalid('evidence must hold typed digest references');
    if (typeof item.sha256 !== 'string' || !DIGEST_RE.test(item.sha256)) {
      throw invalid('evidence sha256 must be 64 lowercase hex characters');
    }
  }
  return evidence;
}

// validateRecord(record) -> the validated record (same object); throws with
// code LEARNING_INVALID or LEARNING_UNSAFE. It performs no filesystem or
// environment access and writes nothing.
function validateRecord(record) {
  assertDepth(record, 0, new Set());
  if (!isPlainObject(record)) throw invalid('record must be a plain object');
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!RECORD_FIELDS.has(key)) throw invalid('record has an unknown field');
  }
  for (const field of REQUIRED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) throw invalid(`record is missing the required field ${field}`);
  }
  if (record.schema !== RECORD_SCHEMA) throw invalid('record schema is not supported');
  assertEnglishText(record.title, { field: 'title', maxBytes: LIMITS.titleBytes });
  assertEnglishToken(record.category, { field: 'category', maxBytes: LIMITS.tokenBytes });
  assertEnglishText(record.description, { field: 'description', maxBytes: LIMITS.proseBytes });
  assertEnglishText(record.cause, { field: 'cause', maxBytes: LIMITS.proseBytes });
  assertEnglishText(record.correction, { field: 'correction', maxBytes: LIMITS.proseBytes });
  assertEnglishText(record.prevention, { field: 'prevention', maxBytes: LIMITS.proseBytes });
  if (!STATUSES.includes(record.status)) throw invalid('status must be a known learning status');
  validateTokenArray(record.tags, 'tags');
  validateTokenArray(record.technologies, 'technologies');
  validateTokenArray(record.os, 'os');
  validateTokenArray(record.components, 'components');
  validateEvidence(record.evidence);
  if (Object.prototype.hasOwnProperty.call(record, 'versions')) validateVersions(record.versions);
  if (Object.prototype.hasOwnProperty.call(record, 'topic')) {
    assertEnglishToken(record.topic, { field: 'topic', maxBytes: LIMITS.topicBytes });
  }
  if (Object.prototype.hasOwnProperty.call(record, 'choice')) {
    assertEnglishToken(record.choice, { field: 'choice', maxBytes: LIMITS.topicBytes });
  }
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > LIMITS.recordBytes) {
    throw invalid('record exceeds the maximum serialized size');
  }
  return record;
}

function isSupportedVersion(version) {
  return Number.isInteger(version) && SUPPORTED_VERSIONS.includes(version);
}

function isLocalAbsolutePath(value) {
  if (process.platform === 'win32') {
    // A drive letter plus a separator: refuses drive-relative ("C:store"),
    // root-relative ("\\store" or "/store") and UNC/device forms.
    return /^[A-Za-z]:[\\/]/.test(value);
  }
  return value.startsWith('/') && !value.startsWith('//');
}

function validateRootArg(value, name) {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
    throw invalid(`${name} must be an absolute path; refusing`);
  }
  if (!isLocalAbsolutePath(value)) {
    throw invalid(`${name} must be an absolute path; refusing a relative, UNC or device root`);
  }
  return value;
}

// Resolve an absolute root without following a link: walk every existing
// ancestor from the drive/filesystem root, refuse a symlink or junction
// anywhere in the chain (existing or missing suffix such as
// <sandbox>/link/new), resolve the validated existing prefix to the
// filesystem's canonical path (Windows 8.3 aliases and casing) and keep a
// missing suffix only when each component is a plain name. Returns
// { path, exists }; reads metadata only and creates nothing.
function resolveSafeRoot(value, name) {
  const raw = validateRootArg(value, name);
  let current;
  let rest;
  if (process.platform === 'win32') {
    current = `${raw.slice(0, 2)}${path.sep}`;
    rest = raw.slice(3);
  } else {
    current = path.sep;
    rest = raw.slice(1);
  }
  const parts = rest.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).filter((part) => part !== '');
  const tail = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      if (tail.length > 0) tail.pop();
      else current = path.dirname(current);
      continue;
    }
    if (process.platform === 'win32' && (/[. ]$/.test(part) || part.includes(':'))) {
      throw unsafe(`${name} contains an unsupported path component; unsafe path refused`);
    }
    if (tail.length > 0) {
      tail.push(part);
      continue;
    }
    const next = path.join(current, part);
    let st;
    try {
      st = fs.lstatSync(next);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        tail.push(part);
        continue;
      }
      throw unsafe(`${name} could not be read; unsafe path refused`);
    }
    if (st.isSymbolicLink()) {
      throw unsafe(`${name} is or has a symlink or junction ancestor; unsafe path refused`);
    }
    if (!st.isDirectory()) throw unsafe(`${name} is not a directory; unsafe path refused`);
    current = next;
  }
  // The validated existing prefix is link-free but may still name the same
  // directory through an alias (Windows 8.3 short name, case difference), so
  // resolve it to the canonical filesystem path before appending the missing
  // tail or comparing it with another root.
  let canonical;
  try {
    canonical = fs.realpathSync.native(current);
  } catch (err) {
    throw unsafe(`${name} could not be resolved; unsafe path refused`);
  }
  const resolved = tail.length > 0 ? path.join(canonical, ...tail) : canonical;
  return { path: resolved, exists: tail.length === 0 };
}

function assertNoLearningAlias(dir, label) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw unsafe(`${label} could not be read; unsafe path refused`);
  }
  for (const entry of entries) {
    if (paths.isLearningDir(entry.name) && entry.name !== 'learning') {
      throw unsafe(`${label} contains a learning store alias; refusing an unsafe path`);
    }
  }
}

function inLearningStorePath(dir) {
  const parts = path.resolve(dir).split(path.sep).map((part) => part.toLowerCase());
  for (let i = 0; i + 1 < parts.length; i += 1) {
    if (parts[i] === '.maestro' && paths.isLearningDir(parts[i + 1])) return true;
  }
  return false;
}

function isParentRef(rel) {
  return rel === '..' || rel.startsWith(`..${path.sep}`);
}

// assertSafePath(root, target, { leaf }) -> resolved absolute target. The
// whole existing root chain is checked (see resolveSafeRoot), every existing
// component below root must be a real directory (or a plain file for leaf
// 'file'), no symlink or junction is followed, and target stays inside root.
function assertSafePath(root, target, { leaf = 'dir' } = {}) {
  const rootInfo = resolveSafeRoot(root, 'root');
  const targetAbs = path.resolve(validateRootArg(target, 'target'));
  const rel = path.relative(rootInfo.path, targetAbs);
  if (!rel || isParentRef(rel) || path.isAbsolute(rel)) {
    throw unsafe('unsafe path leaves its root; refused');
  }
  const problem = paths.unsafePath(rootInfo.path, targetAbs, leaf === 'file' ? 'file' : 'dir');
  if (problem) throw unsafe(`unsafe path (${problem}); refused`);
  return targetAbs;
}

function resolveHomeArg(homeArg) {
  if (homeArg !== undefined) return resolveSafeRoot(homeArg, 'home');
  const raw = process.env.MAESTRO_HOME;
  if (raw !== undefined && raw !== '') return resolveSafeRoot(raw, 'home');
  return resolveSafeRoot(paths.globalHome(), 'home');
}

function assertSafeHome(homeInfo, { scanAliases }) {
  const home = homeInfo.path;
  if (paths.isUserHomeOrRoot(home)) {
    throw unsafe('learning home is the filesystem or user home; unsafe path refused');
  }
  if (inLearningStorePath(home)) throw unsafe('learning home is inside a learning store; unsafe path refused');
  if (scanAliases && homeInfo.exists) assertNoLearningAlias(home, 'learning home');
  return home;
}

function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!isParentRef(rel) && !path.isAbsolute(rel));
}

function projectStoreDir(projectRoot, homeArg) {
  const rootInfo = resolveSafeRoot(projectRoot, 'projectRoot');
  const homeInfo = resolveHomeArg(homeArg);
  // The project scope never scans the global home or global store contents:
  // overlap is checked on validated canonical paths only, so a corrupt global
  // store cannot block a valid project store.
  assertSafeHome(homeInfo, { scanAliases: false });
  const root = rootInfo.path;
  if (paths.isHomeOrRoot(root)) {
    throw unsafe('project root is the filesystem, home or global home; unsafe path refused');
  }
  if (inLearningStorePath(root)) throw unsafe('project root is inside a learning store; unsafe path refused');
  const home = homeInfo.path;
  if (within(root, home) || within(home, root)) {
    throw unsafe('project root overlaps the global learning home; unsafe store refused');
  }
  const target = paths.learningDir(root);
  const safeTarget = assertSafePath(root, target, { leaf: 'dir' });
  const maestro = paths.maestroDir(root);
  let maestroStat = null;
  try {
    maestroStat = fs.lstatSync(maestro);
  } catch (err) {
    if (err.code !== 'ENOENT') throw unsafe('project .maestro directory could not be read; unsafe path refused');
  }
  if (maestroStat && maestroStat.isDirectory()) assertNoLearningAlias(maestro, 'project .maestro directory');
  const projectStore = paths.learningDir(root);
  const globalStore = paths.globalLearningDir(home);
  if (within(projectStore, globalStore) || within(globalStore, projectStore)) {
    throw unsafe('project and global learning stores overlap; unsafe store refused');
  }
  return safeTarget;
}

function globalStoreDir(homeArg) {
  const homeInfo = resolveHomeArg(homeArg);
  assertSafeHome(homeInfo, { scanAliases: true });
  const target = paths.globalLearningDir(homeInfo.path);
  return assertSafePath(homeInfo.path, target, { leaf: 'dir' });
}

// storeDir({ scope, projectRoot, home }) -> absolute store directory. Never
// creates anything. The global scope ignores projectRoot and reads no project.
function storeDir(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw invalid('storeDir expects an options object');
  }
  if (!SCOPES.includes(options.scope)) throw invalid('unknown learning scope; expected project or global');
  if (options.scope === 'global') return globalStoreDir(options.home);
  return projectStoreDir(options.projectRoot, options.home);
}

module.exports = {
  SCHEMA,
  RECORD_SCHEMA,
  SCOPES,
  ID_PREFIX,
  VERSION,
  SUPPORTED_VERSIONS,
  STATUSES,
  LIMITS,
  isSupportedVersion,
  isPlainObject,
  assertDepth,
  assertEnglishText,
  assertEnglishToken,
  validateTokenArray,
  validateEvidence,
  assertSafePath,
  storeDir,
  validateRecord,
};
