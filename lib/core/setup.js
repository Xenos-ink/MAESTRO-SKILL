'use strict';

// D-001..D-004 — the architecture governance engine behind `maestro setup`.
// Stateless validation (lib/core/findings.js style), atomic writes through
// lib/core/fsx.js and gate refusals through lib/core/history.js gateError.
//
// Layout under <root>/.maestro/setup/:
//   manifest.json  { status: draft|active, version, mode: greenfield|brownfield,
//                    docs: [...], adrs: [...], constraints: [...] }
//   policy.json      { policy: advisory|strict }      (advisory default)
//   protection.json  { enabled: true|false }          (enabled default)
//   SETUP-VERSION    the document-set version (semver, ADR-008); absent = 1.0.0
//   INDEX.md, 01-system-architecture.md .. 09-release-management.md,
//   brownfield-analysis.md (brownfield only), adrs/ADR-NNN-<slug>.md,
//   decisions/DECISION-NNN-<slug>.md
//
// Public API:
//   initSetup(root, { mode, force })            scaffold + ensureSetupGitShare
//   ensureSetupGitShare(root) / inspectGitShare(root)
//   setupVersionState(root) / setupVersionNote(info)
//                                               setup document-set version state
//   checkSetup(root, { dir, finalize })         throws SETUP_MANIFEST_INVALID,
//                                               SETUP_INVALID, SETUP_ADR_INVALID,
//                                               SETUP_OUTDATED, SETUP_VERSION_NEWER
//   discoverSetup(root, { task })               read-only, never throws
//   verifySetup(root, { scope, task })          advisory: report; strict: exit 3
//   adrNew(root, { title, status, domain })     (title may also be positional)
//   adrApprove(root, id, { by, note })          bumps the manifest patch version
//   adrList(root)
//   getPolicy(root) / setPolicy(root, value)    returns the policy string
//   getProtection(root) / readProtection(root) / setProtection(root, on|off)
//   isProtectedSetupActive(root)                guard integration (PHASE-04)
//   readManifest(root)                          parsed manifest or null

const fs = require('node:fs');
const path = require('node:path');

const { writeAtomic, writeJson } = require('./fsx.js');
const { gateError } = require('./history.js');
const { requireOwnerTerminal } = require('./owner.js');
const paths = require('./paths.js');

// ADR-008 — the setup folder carries its own document-set version, separate
// from manifest.version (the content/ADR revision bumped by adrApprove). A
// legacy setup with no SETUP-VERSION marker is the 1.0.0 baseline; this skill
// publishes 1.1.0 (adds 09-release-management.md).
const MANIFEST_VERSION = '1.0.0';
const BASELINE_SETUP_VERSION = '1.0.0';
const SETUP_VERSION = '1.1.0';
const SETUP_VERSION_RE = /^\d+\.\d+\.\d+$/;
const MODES = ['greenfield', 'brownfield'];
const POLICIES = ['advisory', 'strict'];
const ADR_STATUSES = ['proposed', 'accepted'];
const SETUP_EXCEPTIONS = ['!.maestro/setup/', '!.maestro/setup/**'];
const BROWNFIELD_SECTIONS = ['As-Is Architecture', 'Discovered Deviations', 'To-Be Architecture'];

// The 9 modular documents and the 19 architectural topics (D-004). `domains`
// maps a `--task <domain>` request to the minimal set of required documents;
// `since` is the setup version that introduced the document (ADR-008).
const DOCS = [
  {
    id: '01',
    since: '1.0.0',
    file: '01-system-architecture.md',
    title: 'System Architecture',
    topics: ['System Architecture', 'Architectural Diagrams'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'review'],
  },
  {
    id: '02',
    since: '1.0.0',
    file: '02-technology-stack.md',
    title: 'Technology Stack',
    topics: ['Technology Stack'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'security', 'review'],
  },
  {
    id: '03',
    since: '1.0.0',
    file: '03-design-patterns.md',
    title: 'Design Patterns',
    topics: ['Design Patterns'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'review'],
  },
  {
    id: '04',
    since: '1.0.0',
    file: '04-project-structure.md',
    title: 'Project Structure',
    topics: ['Project Structure', 'Naming Conventions'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'testing', 'security', 'review'],
  },
  {
    id: '05',
    since: '1.0.0',
    file: '05-layer-architecture.md',
    title: 'Layer Architecture',
    topics: ['Layer Responsibilities', 'Dependency Rules'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'testing', 'security', 'review'],
  },
  {
    id: '06',
    since: '1.0.0',
    file: '06-communication-and-contracts.md',
    title: 'Communication and Contracts',
    topics: ['Component Communication', 'Integration Contracts', 'Error Handling Strategy'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'security', 'review'],
  },
  {
    id: '07',
    since: '1.0.0',
    file: '07-engineering-standards.md',
    title: 'Engineering Standards',
    topics: ['Coding Standards', 'Security Guidelines', 'Testing Strategy'],
    domains: ['architecture', 'backend', 'frontend', 'testing', 'security', 'review'],
  },
  {
    id: '08',
    since: '1.0.0',
    file: '08-architectural-constraints.md',
    title: 'Architectural Constraints',
    topics: ['Architectural Constraints', 'Architecture Decision Records (ADRs)'],
    domains: ['architecture', 'backend', 'frontend', 'database', 'testing', 'security', 'review'],
  },
  {
    id: '09',
    since: '1.1.0',
    file: '09-release-management.md',
    title: 'Release Management',
    topics: ['Release Management', 'Documentation Strategy', 'Deployment Strategy'],
    domains: ['release'],
  },
];

const ALL_DOMAINS = new Set(DOCS.flatMap((spec) => spec.domains));

const TEMPLATES_DIR = path.resolve(__dirname, '..', '..', 'skills', 'maestro-setup', 'templates');

const MERMAID_FALLBACK = [
  '```mermaid',
  'flowchart TD',
  '  Client[Client] --> App[Application]',
  '```',
];

// Placeholder markers that mean a document is still a scaffold. The check
// reports only the file and the category — never the matching line.
const PLACEHOLDER_RE = /\b(?:TODO|TBD|FIXME|PLACEHOLDER|XXX)\b|\{\{[^}]*\}\}|<!--|fill\s+(?:in|me)\b|to be (?:filled|completed|defined)/i;

const FILE_LINE_RE = /([^\s:]+):(\d+)/g;

function usageError(message) {
  const err = new Error(`maestro: ${message}`);
  err.code = 'USAGE';
  return err;
}

function pathExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function isRegularFile(p) {
  try {
    return fs.lstatSync(p).isFile();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Git share (.git/info/exclude)
// ---------------------------------------------------------------------------

function excludeLines(text) {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const EXCLUDE_IGNORE_RULES = ['.maestro/', '.maestro', '.maestro/*', '.maestro/setup/', '.maestro/setup'];

// Rewrites a bare `.maestro/` rule to `.maestro/*` and puts the setup
// exceptions after the last `.maestro` ignore rule when the setup path is
// ignored by `.maestro/`, `.maestro/*` or `.maestro/setup/`. Everything else
// is preserved verbatim.
function planExcludeRewrite(lines) {
  const trigger = lines.some((line) => EXCLUDE_IGNORE_RULES.includes(line.trim()));
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '.maestro/' || trimmed === '.maestro') {
      out.push('.maestro/*');
      continue;
    }
    if (trigger && SETUP_EXCEPTIONS.includes(trimmed)) continue;
    out.push(line);
  }
  if (trigger) out.push(...SETUP_EXCEPTIONS);
  const changed = out.length !== lines.length || out.some((line, i) => line !== lines[i]);
  return { lines: out, changed };
}

function inspectGitShare(root) {
  const file = paths.gitExcludePath(root);
  if (!file) {
    return {
      shared: false,
      exclude: null,
      exceptions: [...SETUP_EXCEPTIONS],
      reason: 'not a git repository',
    };
  }
  let text = '';
  let exists = true;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    exists = false;
  }
  const trimmed = excludeLines(text).map((line) => line.trim());
  const hasDir = trimmed.includes('!.maestro/setup/');
  const hasGlob = trimmed.includes('!.maestro/setup/**');
  const bareIgnored = trimmed.includes('.maestro/') || trimmed.includes('.maestro');
  let lastIgnore = -1;
  for (const rule of EXCLUDE_IGNORE_RULES) lastIgnore = Math.max(lastIgnore, trimmed.lastIndexOf(rule));
  const hasIgnoreRules = lastIgnore !== -1;
  const ordered = !hasIgnoreRules || (trimmed.lastIndexOf('!.maestro/setup/') > lastIgnore && trimmed.lastIndexOf('!.maestro/setup/**') > lastIgnore);
  const shared = exists && !bareIgnored && (!hasIgnoreRules || (hasDir && hasGlob && ordered));
  let reason;
  if (!exists) reason = 'git exclude file does not exist';
  else if (bareIgnored) reason = 'bare .maestro/ rule still ignores the setup directory';
  else if (shared) reason = hasIgnoreRules ? '.maestro/setup/ is shareable in Git' : '.maestro/setup/ is shareable in Git (no exclude rule covers .maestro/setup/)';
  else if (!hasDir || !hasGlob) reason = 'setup exceptions are missing from the git exclude file';
  else reason = 'setup exceptions must appear after the last .maestro ignore rule';
  return { shared, exclude: file, exceptions: [...SETUP_EXCEPTIONS], reason };
}

function ensureSetupGitShare(root) {
  const file = paths.gitExcludePath(root);
  if (file && fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    const plan = planExcludeRewrite(excludeLines(text));
    if (plan.changed) {
      writeAtomic(file, plan.lines.length ? `${plan.lines.join('\n')}\n` : '');
    }
  }
  return inspectGitShare(root);
}

// ---------------------------------------------------------------------------
// Manifest, policy and protection
// ---------------------------------------------------------------------------

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['manifest.json must be a JSON object'];
  }
  const problems = [];
  if (!['draft', 'active'].includes(manifest.status)) {
    problems.push('manifest.status must be "draft" or "active"');
  }
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    problems.push('manifest.version must be a non-empty version string');
  }
  if (!MODES.includes(manifest.mode)) {
    problems.push('manifest.mode must be "greenfield" or "brownfield"');
  }
  if (!Array.isArray(manifest.docs)) {
    problems.push('manifest.docs must be an array');
  } else {
    for (const entry of manifest.docs) {
      const file = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? entry.file : null;
      if (typeof file !== 'string' || file.trim() === '') {
        problems.push('manifest.docs entries must name a document file');
        break;
      }
    }
  }
  if (!Array.isArray(manifest.adrs)) {
    problems.push('manifest.adrs must be an array');
  } else {
    for (const adr of manifest.adrs) {
      if (!adr || typeof adr !== 'object' || Array.isArray(adr)) {
        problems.push('manifest.adrs entries must be objects');
        break;
      }
      if (typeof adr.id !== 'string' || adr.id.trim() === '') {
        problems.push('manifest.adrs entries must carry an id');
        break;
      }
      if (typeof adr.title !== 'string' || adr.title.trim() === '') {
        problems.push(`${adr.id}: adr title is missing`);
        break;
      }
      if (!ADR_STATUSES.includes(String(adr.status || '').toLowerCase())) {
        problems.push(`${adr.id}: adr status must be "proposed" or "accepted"`);
        break;
      }
    }
  }
  if (!Array.isArray(manifest.constraints)) {
    problems.push('manifest.constraints must be an array');
  } else {
    for (const constraint of manifest.constraints) {
      if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint)) {
        problems.push('manifest.constraints entries must be objects');
        break;
      }
      if (
        typeof constraint.id !== 'string' ||
        constraint.id.trim() === '' ||
        typeof constraint.rule !== 'string' ||
        constraint.rule.trim() === '' ||
        typeof constraint.blocking !== 'boolean'
      ) {
        problems.push('manifest.constraints entries must carry id, rule and boolean blocking');
        break;
      }
      if (constraint.scope !== undefined && !(Array.isArray(constraint.scope) && constraint.scope.every((s) => typeof s === 'string'))) {
        problems.push(`${constraint.id}: constraint scope must be an array of strings`);
        break;
      }
      if (constraint.domains !== undefined && !(Array.isArray(constraint.domains) && constraint.domains.every((d) => typeof d === 'string'))) {
        problems.push(`${constraint.id}: constraint domains must be an array of strings`);
        break;
      }
    }
  }
  return problems;
}

function readManifestFile(manifestPath) {
  let stat;
  try {
    stat = fs.lstatSync(manifestPath);
  } catch {
    throw gateError('SETUP_MANIFEST_INVALID', 'manifest.json is missing');
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw gateError('SETUP_MANIFEST_INVALID', 'manifest.json is not a regular file');
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    throw gateError('SETUP_MANIFEST_INVALID', 'manifest.json is not valid JSON');
  }
  const problems = validateManifest(manifest);
  if (problems.length) throw gateError('SETUP_MANIFEST_INVALID', problems.join('; '));
  return manifest;
}

function readManifest(root) {
  try {
    if (!fs.lstatSync(paths.setupManifestPath(root)).isFile()) return null;
    return JSON.parse(fs.readFileSync(paths.setupManifestPath(root), 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Setup document-set version (ADR-008)
// ---------------------------------------------------------------------------

function parseSetupVersion(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  return SETUP_VERSION_RE.test(value) ? value : null;
}

function compareSetupVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

// SETUP-VERSION is one semver line. A missing file is the 1.0.0 baseline; a
// file that is present but not a regular semver marker is invalid.
function readSetupVersion(dir) {
  const file = path.join(dir, 'SETUP-VERSION');
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return { version: BASELINE_SETUP_VERSION, valid: true };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return { version: null, valid: false };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { version: null, valid: false };
  }
  const version = parseSetupVersion(text);
  return version ? { version, valid: true } : { version: null, valid: false };
}

function missingSetupDocs(dir) {
  return DOCS.filter((spec) => !isRegularFile(path.join(dir, spec.file))).map((spec) => spec.file);
}

function emptySetupVersionState() {
  return {
    setup_version: null,
    current_setup_version: SETUP_VERSION,
    setup_state: null,
    outdated: false,
    newer: false,
    missing_docs: [],
    update_hint: null,
  };
}

// Reads SETUP-VERSION and the current documents on disk and classifies the
// setup: current | outdated | newer | invalid (ADR-008).
function setupVersionInfo(dir) {
  const missing = missingSetupDocs(dir);
  const marker = readSetupVersion(dir);
  let state;
  if (!marker.valid) state = 'invalid';
  else if (compareSetupVersions(marker.version, SETUP_VERSION) < 0) state = 'outdated';
  else if (compareSetupVersions(marker.version, SETUP_VERSION) > 0) state = 'newer';
  else state = 'current';
  const info = {
    setup_version: marker.version,
    current_setup_version: SETUP_VERSION,
    setup_state: state,
    outdated: state === 'outdated',
    newer: state === 'newer',
    missing_docs: missing,
  };
  if (state === 'outdated') {
    const files = missing.length ? `; missing ${missing.join(', ')}` : '';
    info.update_hint = `setup ${marker.version} is outdated (current ${SETUP_VERSION})${files} — run /maestro-setup to update it in place`;
  } else if (state === 'newer') {
    info.update_hint = `setup ${marker.version} is newer than this skill (${SETUP_VERSION}) — update MAESTRO; /maestro-setup only updates an older setup`;
  } else if (state === 'invalid') {
    info.update_hint = 'SETUP-VERSION must hold one MAJOR.MINOR.PATCH version line — run /maestro-setup to repair it';
  } else {
    info.update_hint = null;
  }
  return info;
}

function setupVersionState(root) {
  const dir = paths.setupDir(root);
  if (!pathExists(dir)) return emptySetupVersionState();
  return setupVersionInfo(dir);
}

// The architecture-summary suffix for the version state (status, doctor,
// SessionStart): the outdated/newer/invalid facts and the /maestro-setup
// hint, empty while the setup is current.
function setupVersionNote(info) {
  if (!info || !info.setup_state) return '';
  const missing = Array.isArray(info.missing_docs) && info.missing_docs.length
    ? `; missing ${info.missing_docs.join(', ')}`
    : '';
  if (info.setup_state === 'outdated') {
    return ` — setup outdated: ${info.setup_version} (skill ${info.current_setup_version})${missing}; run /maestro-setup`;
  }
  if (info.setup_state === 'newer') {
    return ` — setup newer than this skill: ${info.setup_version} (skill ${info.current_setup_version}); update MAESTRO`;
  }
  if (info.setup_state === 'invalid') {
    return ' — SETUP-VERSION is invalid; run /maestro-setup';
  }
  return '';
}

function getPolicy(root) {
  try {
    const file = paths.setupPolicyPath(root);
    if (!fs.lstatSync(file).isFile()) return 'advisory';
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && POLICIES.includes(data.policy) ? data.policy : 'advisory';
  } catch {
    return 'advisory';
  }
}

function setPolicy(root, value) {
  const policy = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!POLICIES.includes(policy)) {
    throw usageError(`setup policy: unknown policy "${value}" (expected advisory or strict)`);
  }
  writeJson(paths.setupPolicyPath(root), { policy });
  return policy;
}

function readProtection(root) {
  try {
    const file = paths.setupProtectionPath(root);
    if (!fs.lstatSync(file).isFile()) return { enabled: true };
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { enabled: !(data && data.enabled === false) };
  } catch {
    return { enabled: true };
  }
}

function getProtection(root) {
  return readProtection(root).enabled;
}

function normalizeProtection(value) {
  if (typeof value === 'boolean') return value;
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['on', 'enable', 'enabled', 'true'].includes(text)) return true;
  if (['off', 'disable', 'disabled', 'false'].includes(text)) return false;
  throw usageError(`setup protection: expected on or off (got "${value}")`);
}

function setProtection(root, value, env = process.env) {
  const enabled = normalizeProtection(value);
  requireOwnerTerminal('maestro setup protection', env);
  writeJson(paths.setupProtectionPath(root), { enabled });
  return enabled;
}

function isProtectedSetupActive(root) {
  return getProtection(root);
}

// ---------------------------------------------------------------------------
// Scaffolding (init)
// ---------------------------------------------------------------------------

function buildManifest(mode) {
  return {
    status: 'draft',
    version: MANIFEST_VERSION,
    mode,
    docs: DOCS.map((spec) => ({
      id: spec.id,
      file: spec.file,
      title: spec.title,
      topics: [...spec.topics],
      domains: [...spec.domains],
    })),
    adrs: [],
    constraints: [],
  };
}

function substituteVars(text, vars) {
  let out = text;
  for (const [key, value] of Object.entries(vars)) {
    out = out.split(`{{${key}}}`).join(value);
  }
  return out;
}

function readTemplateOr(name, fallback, vars) {
  const file = path.join(TEMPLATES_DIR, name);
  try {
    if (fs.lstatSync(file).isFile()) {
      return substituteVars(fs.readFileSync(file, 'utf8'), vars);
    }
  } catch {
    // Template absent: use the built-in scaffold.
  }
  return substituteVars(fallback, vars);
}

function builtinDoc(spec, mode) {
  const lines = [`# ${spec.title}`, ''];
  for (const topic of spec.topics) {
    lines.push(`## ${topic}`, '');
    if (topic === 'Architectural Diagrams') {
      lines.push(`TODO: replace this diagram with the ${mode} architecture of this project.`, '');
      lines.push(...MERMAID_FALLBACK, '');
    } else {
      lines.push(`TODO: document ${topic.toLowerCase()} for this project.`, '');
    }
  }
  return lines.join('\n');
}

function builtinRelease() {
  return [
    '# Release Management',
    '',
    'TODO: describe how this project is versioned, documented and deployed.',
    '',
    '## Release Management',
    '',
    'TODO: document the release cadence, semantic versioning scheme, changelog entries and Git tags for this project.',
    '',
    '## Documentation Strategy',
    '',
    'TODO: list the documentation that ships with each release, who owns it and where it lives.',
    '',
    '## Deployment Strategy',
    '',
    'TODO: describe the deployment environments, rollout and rollback steps for this project.',
    '',
    'Release test gates are owned by the Testing Strategy in `07-engineering-standards.md`: a release ships only after those gates pass.',
    '',
    ...MERMAID_FALLBACK,
    '',
  ].join('\n');
}

function builtinBrownfield() {
  return [
    '# Brownfield Analysis',
    '',
    '## As-Is Architecture',
    '',
    'TODO: describe the architecture as it exists today with file:line evidence.',
    '',
    ...MERMAID_FALLBACK,
    '',
    '## Discovered Deviations',
    '',
    '- TODO: list each deviation with file:line evidence.',
    '',
    '## To-Be Architecture',
    '',
    'TODO: describe the target architecture.',
    '',
  ].join('\n');
}

function builtinIndex(mode) {
  const rows = DOCS.map((spec) => `| ${spec.file} | ${spec.topics.join(', ')} |`);
  return [
    '# MAESTRO Setup Index',
    '',
    'Central Architectural Source of Truth for this project.',
    '',
    `Mode: ${mode}`,
    '',
    '| Document | Topics |',
    '|---|---|',
    ...rows,
    '',
  ].join('\n');
}

function initSetup(root, options = {}) {
  const opts = typeof options === 'string' ? { mode: options } : options || {};
  const mode = typeof opts.mode === 'string' ? opts.mode.trim().toLowerCase() : '';
  if (!MODES.includes(mode)) {
    throw usageError('setup init: --mode must be greenfield or brownfield');
  }
  const dir = paths.setupDir(root);
  const adrsDir = paths.setupAdrsDir(root);
  const decisionsDir = paths.setupDecisionsDir(root);
  for (const candidate of [dir, adrsDir, decisionsDir]) {
    let stat = null;
    try {
      stat = fs.lstatSync(candidate);
    } catch {
      stat = null;
    }
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
      throw gateError('SETUP_INVALID', `${candidate} is not a regular directory`);
    }
  }
  if (pathExists(dir) && !opts.force) {
    throw gateError('SETUP_EXISTS', `${dir} already exists; re-run with --force to reinitialize`);
  }
  fs.mkdirSync(adrsDir, { recursive: true });
  fs.mkdirSync(decisionsDir, { recursive: true });

  const vars = {
    MODE: mode,
    VERSION: MANIFEST_VERSION,
    SETUP_VERSION,
    DATE: new Date().toISOString().slice(0, 10),
    PROJECT: path.basename(path.resolve(root)),
  };

  const manifest = buildManifest(mode);
  writeJson(path.join(dir, 'manifest.json'), manifest);
  if (!pathExists(path.join(dir, 'policy.json'))) {
    writeJson(path.join(dir, 'policy.json'), { policy: 'advisory' });
  }
  if (!pathExists(path.join(dir, 'protection.json'))) {
    writeJson(path.join(dir, 'protection.json'), { enabled: true });
  }
  writeAtomic(paths.setupVersionPath(root), `${SETUP_VERSION}\n`);
  writeAtomic(path.join(dir, 'INDEX.md'), readTemplateOr('INDEX.md', builtinIndex(mode), vars));
  for (const spec of DOCS) {
    const fallback = spec.id === '09' ? builtinRelease() : builtinDoc(spec, mode);
    writeAtomic(
      path.join(dir, spec.file),
      readTemplateOr(spec.file, fallback, vars),
    );
  }
  if (mode === 'brownfield') {
    writeAtomic(
      path.join(dir, 'brownfield-analysis.md'),
      readTemplateOr('brownfield-analysis.md', builtinBrownfield(), vars),
    );
  }

  const git_share = ensureSetupGitShare(root);
  return {
    ok: true,
    mode,
    dir,
    status: manifest.status,
    version: manifest.version,
    setup_version: SETUP_VERSION,
    docs: DOCS.map((spec) => spec.file),
    manifest,
    policy: getPolicy(root),
    protection: getProtection(root),
    git_share,
  };
}

// ---------------------------------------------------------------------------
// Validation (check)
// ---------------------------------------------------------------------------

function headingList(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

// Headings compare case-insensitively with parentheticals and punctuation
// dropped, so "Architecture Decision Records (ADRs)" matches its shorter form.
function normalizeLabel(value) {
  return String(value).toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function hasTopic(text, topic) {
  const target = normalizeLabel(topic);
  return headingList(text).some((heading) => normalizeLabel(heading).includes(target));
}

function hasSection(text, name) {
  const target = normalizeLabel(name);
  return headingList(text).some((heading) => normalizeLabel(heading) === target);
}

function hasFileLineEvidence(text) {
  for (const match of text.matchAll(FILE_LINE_RE)) {
    if (!/^\d+$/.test(match[1])) return true;
  }
  return false;
}

function validateBrownfield(dir, problems) {
  const name = 'brownfield-analysis.md';
  const file = path.join(dir, name);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    problems.push(`${name}: missing brownfield analysis`);
    return;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    problems.push(`${name}: not a regular file (symlink or directory)`);
    return;
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    problems.push(`${name}: cannot be read`);
    return;
  }
  if (PLACEHOLDER_RE.test(text)) problems.push(`${name}: contains placeholder content`);
  for (const section of BROWNFIELD_SECTIONS) {
    if (!hasSection(text, section)) problems.push(`${name}: missing section "## ${section}"`);
  }
  if (!hasFileLineEvidence(text)) problems.push(`${name}: missing file:line evidence`);
}

function adrFileNameValid(name) {
  return /^ADR-\d{3,}-[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name);
}

// Resolves a manifest ADR file reference strictly inside adrsDir. Absolute
// paths and `..` segments are rejected outright (no fallback bypass). A
// reference relative to the setup dir ("adrs/<file>.md") and a bare file name
// relative to adrsDir are both accepted when they stay inside adrsDir.
function resolveAdrRef(dir, adrsDir, ref) {
  const raw = String(ref).trim();
  if (!raw) return { missing: true };
  const normalized = raw.replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
    return { invalid: 'ADR file reference must stay inside adrs/' };
  }
  const candidates = [path.resolve(dir, normalized)];
  if (!normalized.startsWith('adrs/')) candidates.push(path.resolve(adrsDir, normalized));
  for (const candidate of candidates) {
    const rel = path.relative(adrsDir, candidate);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return { path: candidate };
  }
  return { invalid: 'ADR file reference must stay inside adrs/' };
}

function validateAdrs(dir, manifest) {
  const problems = [];
  const adrDir = path.join(dir, 'adrs');
  let stat;
  try {
    stat = fs.lstatSync(adrDir);
  } catch {
    problems.push('adrs/: directory is missing');
    return problems;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    problems.push('adrs/: not a regular directory');
    return problems;
  }
  let names = [];
  try {
    names = fs.readdirSync(adrDir).filter((name) => /\.md$/i.test(name)).sort();
  } catch {
    problems.push('adrs/: cannot be read');
    return problems;
  }
  for (const name of names) {
    if (!/^ADR-/i.test(name)) continue;
    const match = /^ADR-(\d+)-/.exec(name);
    if (!match || !adrFileNameValid(name)) {
      problems.push(`${name}: ADR file name must look like ADR-NNN-<slug>.md`);
      continue;
    }
    const id = `ADR-${String(match[1]).padStart(3, '0')}`;
    const file = path.join(adrDir, name);
    let fileStat;
    try {
      fileStat = fs.lstatSync(file);
    } catch {
      problems.push(`${name}: cannot be read`);
      continue;
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      problems.push(`${name}: not a regular file`);
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      problems.push(`${name}: cannot be read`);
      continue;
    }
    const titleMatch = /^#\s+(.+?)\s*$/m.exec(text);
    if (!titleMatch || !new RegExp(`^${id}(?:\\b|:)`, 'i').test(titleMatch[1].trim())) {
      problems.push(`${name}: missing "# ${id}: <title>" heading`);
    }
    const statusMatch = /status[^A-Za-z0-9\n]*(proposed|accepted|superseded|rejected|deprecated)\b/i.exec(text);
    if (!statusMatch) {
      problems.push(`${name}: missing status (proposed or accepted)`);
    } else if (!ADR_STATUSES.includes(statusMatch[1].toLowerCase())) {
      problems.push(`${name}: status must be proposed or accepted`);
    }
  }
  if (manifest && Array.isArray(manifest.adrs)) {
    for (const entry of manifest.adrs) {
      if (!entry || typeof entry !== 'object') continue;
      const ref = typeof entry.file === 'string' && entry.file.trim() !== '' ? entry.file : '';
      if (!ref) {
        problems.push(`${entry.id || 'ADR'}: manifest entry has no file`);
        continue;
      }
      const resolved = resolveAdrRef(dir, adrDir, ref);
      if (resolved.invalid) {
        problems.push(`${entry.id || 'ADR'}: ${resolved.invalid}`);
        continue;
      }
      if (resolved.missing || !isRegularFile(resolved.path)) {
        problems.push(`${entry.id || path.basename(ref)}: ADR file is missing`);
      }
    }
  }
  return problems;
}

function validateSetupDir(dir) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch {
    throw gateError('SETUP_INVALID', 'setup directory is missing');
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw gateError('SETUP_INVALID', 'setup directory is not a regular directory');
  }
  const manifest = readManifestFile(path.join(dir, 'manifest.json'));
  const version = setupVersionInfo(dir);
  if (version.setup_state === 'invalid') {
    throw gateError('SETUP_INVALID', 'SETUP-VERSION must hold one MAJOR.MINOR.PATCH version line');
  }
  if (version.newer) {
    throw gateError(
      'SETUP_VERSION_NEWER',
      `setup ${version.setup_version} is newer than this skill (${version.current_setup_version}); update MAESTRO — /maestro-setup only updates an older setup`,
    );
  }
  // An outdated setup may miss only the documents introduced after its
  // version (a version gap, updated in place by /maestro-setup). A document
  // the installed version already required stays the SETUP_INVALID fault.
  if (version.outdated && version.missing_docs.length > 0) {
    const realMissing = version.missing_docs.filter((file) => {
      const spec = DOCS.find((entry) => entry.file === file);
      return compareSetupVersions(spec.since, version.setup_version) <= 0;
    });
    if (realMissing.length === 0) {
      throw gateError(
        'SETUP_OUTDATED',
        `setup ${version.setup_version} is outdated (this skill publishes ${version.current_setup_version}); missing ${version.missing_docs.join(', ')} — run /maestro-setup to update it in place`,
      );
    }
  }
  const problems = [];
  let hasMermaid = false;
  const docs = [];

  for (const spec of DOCS) {
    const file = path.join(dir, spec.file);
    let docStat;
    try {
      docStat = fs.lstatSync(file);
    } catch {
      problems.push(`${spec.file}: missing numbered document`);
      continue;
    }
    if (docStat.isSymbolicLink() || !docStat.isFile()) {
      problems.push(`${spec.file}: not a regular file (symlink or directory)`);
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      problems.push(`${spec.file}: cannot be read`);
      continue;
    }
    docs.push(spec.file);
    if (PLACEHOLDER_RE.test(text)) problems.push(`${spec.file}: contains placeholder content`);
    for (const topic of spec.topics) {
      if (!hasTopic(text, topic)) problems.push(`${spec.file}: missing required topic "${topic}"`);
    }
    if (/```mermaid\b/i.test(text)) hasMermaid = true;
  }
  if (!hasMermaid) problems.push('no Mermaid diagram found in the numbered setup docs');

  const indexPath = path.join(dir, 'INDEX.md');
  let indexStat;
  try {
    indexStat = fs.lstatSync(indexPath);
  } catch {
    problems.push('INDEX.md: missing');
  }
  if (indexStat && (indexStat.isSymbolicLink() || !indexStat.isFile())) {
    problems.push('INDEX.md: not a regular file');
  }

  if (manifest.mode === 'brownfield') validateBrownfield(dir, problems);

  const adrProblems = validateAdrs(dir, manifest);
  if (problems.length) throw gateError('SETUP_INVALID', problems.join('; '));
  if (adrProblems.length) throw gateError('SETUP_ADR_INVALID', adrProblems.join('; '));
  return { manifest, docs, setup: version };
}

function resolveSetupDir(root, options) {
  const opts = typeof options === 'string' ? { dir: options } : options || {};
  if (opts.dir) return path.resolve(root, opts.dir);
  const resolved = path.resolve(root);
  if (path.basename(resolved) === 'setup' && path.basename(path.dirname(resolved)) === '.maestro') {
    return resolved;
  }
  return paths.setupDir(root);
}

function checkSetup(root, options = {}) {
  const opts = typeof options === 'string' ? { dir: options } : options || {};
  const dir = resolveSetupDir(root, opts);
  const { manifest, docs, setup: version } = validateSetupDir(dir);
  let finalized = false;
  if (opts.finalize) {
    writeJson(path.join(dir, 'manifest.json'), { ...manifest, status: 'active' });
    finalized = true;
  }
  return {
    ok: true,
    dir,
    status: opts.finalize ? 'active' : manifest.status,
    version: manifest.version,
    mode: manifest.mode,
    manifest,
    docs,
    finalized,
    setup_version: version.setup_version,
    current_setup_version: version.current_setup_version,
    setup_state: version.setup_state,
    outdated: version.outdated,
    missing_docs: version.missing_docs,
  };
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

function docSpecFor(entry) {
  if (typeof entry === 'string') {
    return DOCS.find((spec) => spec.file === entry) || null;
  }
  if (entry && typeof entry === 'object') {
    const byFile = entry.file ? DOCS.find((spec) => spec.file === entry.file) : null;
    const byId = entry.id ? DOCS.find((spec) => spec.id === String(entry.id).padStart(2, '0')) : null;
    const base = byFile || byId || null;
    if (!entry.file && !base) return null;
    return {
      id: entry.id || (base && base.id) || '',
      file: entry.file || (base && base.file) || '',
      title: entry.title || (base && base.title) || entry.file || '',
      topics: Array.isArray(entry.topics) ? entry.topics : base ? [...base.topics] : [],
      domains: Array.isArray(entry.domains) ? entry.domains : base ? [...base.domains] : [],
    };
  }
  return null;
}

function domainDocs(manifest) {
  if (manifest && Array.isArray(manifest.docs) && manifest.docs.length > 0) {
    const mapped = manifest.docs.map(docSpecFor).filter(Boolean);
    if (mapped.length === DOCS.length) return mapped;
  }
  return DOCS.map((spec) => ({
    id: spec.id,
    file: spec.file,
    title: spec.title,
    topics: [...spec.topics],
    domains: [...spec.domains],
  }));
}

function selectRequiredDocs(specs, task) {
  const all = specs.map((spec) => ({
    id: spec.id,
    file: spec.file,
    path: path.posix.join('.maestro', 'setup', spec.file),
    title: spec.title,
    topics: [...spec.topics],
    domains: [...spec.domains],
  }));
  const raw = typeof task === 'string' ? task.trim().toLowerCase() : '';
  if (!raw || raw === 'all') return all;
  let selected = [];
  if (ALL_DOMAINS.has(raw)) {
    selected = all.filter((doc) => doc.domains.includes(raw));
  } else {
    selected = all.filter((doc) => {
      const haystack = [doc.id, doc.file, doc.title, ...doc.topics, ...doc.domains].join(' ').toLowerCase();
      return haystack.includes(raw);
    });
  }
  return selected.length > 0 ? selected : all;
}

function discoverSetup(root, options = {}) {
  const opts = typeof options === 'string' ? { task: options } : options || {};
  const dir = paths.setupDir(root);
  const manifest = readManifest(root);
  const configured = !!(manifest && typeof manifest === 'object' && !Array.isArray(manifest));
  const policy = getPolicy(root);
  const protection = getProtection(root);
  const git_share = inspectGitShare(root);
  const specs = domainDocs(configured ? manifest : null);
  const required_docs = selectRequiredDocs(specs, opts.task);

  const pending_adrs = configured && Array.isArray(manifest.adrs)
    ? manifest.adrs
        .filter((entry) => entry && typeof entry === 'object' && String(entry.status || '').toLowerCase() === 'proposed')
        .map((entry) => ({
          id: entry.id,
          title: entry.title,
          status: entry.status,
          domain: entry.domain,
          file: entry.file,
        }))
    : [];

  let blocking_constraints = configured && Array.isArray(manifest.constraints)
    ? manifest.constraints
        .filter((entry) => entry && typeof entry === 'object' && entry.blocking === true)
        .map((entry) => ({ ...entry }))
    : [];
  const task = typeof opts.task === 'string' ? opts.task.trim().toLowerCase() : '';
  if (task && task !== 'all' && ALL_DOMAINS.has(task)) {
    blocking_constraints = blocking_constraints.filter(
      (constraint) =>
        !Array.isArray(constraint.domains) ||
        constraint.domains.length === 0 ||
        constraint.domains.some((domain) => String(domain).toLowerCase() === task),
    );
  }
  const setupVersion = configured ? setupVersionInfo(dir) : emptySetupVersionState();

  return {
    configured,
    path: dir,
    version: configured && typeof manifest.version === 'string' ? manifest.version : null,
    mode: configured && typeof manifest.mode === 'string' ? manifest.mode : null,
    status: configured && typeof manifest.status === 'string' ? manifest.status : null,
    policy,
    protection,
    git_share,
    required_docs,
    pending_adrs,
    blocking_constraints,
    setup_version: setupVersion.setup_version,
    current_setup_version: setupVersion.current_setup_version,
    setup_state: setupVersion.setup_state,
    outdated: setupVersion.outdated,
    newer: setupVersion.newer,
    missing_docs: setupVersion.missing_docs,
    update_hint: setupVersion.update_hint,
  };
}

// ---------------------------------------------------------------------------
// Compliance verification
// ---------------------------------------------------------------------------

function normalizeScopePath(value) {
  let out = String(value).replace(/\\/g, '/').trim();
  if (!out) return '';
  out = path.posix.normalize(out);
  if (out === '.' || out === './') return '';
  return out.replace(/\/+$/, '');
}

function globMatch(pattern, value) {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*';
        i++;
        if (pattern[i + 1] === '/') i++;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`).test(value);
}

function scopeEntryMatches(entry, value) {
  const pattern = normalizeScopePath(entry);
  if (!pattern) return false;
  if (globMatch(pattern, value)) return true;
  if (!/[*?]/.test(pattern)) {
    if (value.startsWith(`${pattern}/`) || pattern.startsWith(`${value}/`)) return true;
  }
  return false;
}

function constraintMatches(constraint, options) {
  const scope = typeof options.scope === 'string' ? normalizeScopePath(options.scope.trim()) : '';
  const task = typeof options.task === 'string' ? options.task.trim().toLowerCase() : '';
  if (scope && Array.isArray(constraint.scope)) {
    if (constraint.scope.some((entry) => typeof entry === 'string' && scopeEntryMatches(entry, scope))) {
      return true;
    }
  }
  if (task && task !== 'all' && Array.isArray(constraint.domains)) {
    if (constraint.domains.some((domain) => typeof domain === 'string' && domain.toLowerCase() === task)) {
      return true;
    }
  }
  return false;
}

function verifySetup(root, options = {}) {
  const opts = typeof options === 'string' ? { task: options } : options || {};
  const policy = getPolicy(root);
  const strict = policy === 'strict';

  const manifestPath = paths.setupManifestPath(root);
  const hasManifest = pathExists(manifestPath);

  let invalidReason = null;
  let outdatedReason = null;
  if (hasManifest) {
    try {
      checkSetup(root);
    } catch (err) {
      if (err && err.code === 'GATE' && err.gate === 'SETUP_OUTDATED') outdatedReason = err.message;
      else if (err && err.code === 'GATE') invalidReason = `${err.gate || 'SETUP_INVALID'}: ${err.message}`;
      else throw err;
    }
  }

  const manifest = readManifest(root);
  const pendingAdrs = manifest && Array.isArray(manifest.adrs)
    ? manifest.adrs.filter((entry) => entry && String(entry.status || '').toLowerCase() === 'proposed')
    : [];
  const matchedConstraints = manifest && Array.isArray(manifest.constraints)
    ? manifest.constraints.filter((constraint) => constraint && constraint.blocking === true && constraintMatches(constraint, opts))
    : [];

  const warnings = [];
  if (!hasManifest) {
    warnings.push('architecture setup is missing (not configured); run "maestro setup init --mode greenfield|brownfield"');
  } else if (outdatedReason) {
    warnings.push(`architecture setup is outdated: ${outdatedReason}`);
  } else if (invalidReason) {
    warnings.push(`architecture setup is invalid: ${invalidReason}`);
  }
  if (pendingAdrs.length > 0) {
    warnings.push(`pending ADR${pendingAdrs.length > 1 ? 's' : ''}: ${pendingAdrs.map((entry) => entry.id || entry.file).join(', ')}`);
  }
  if (matchedConstraints.length > 0) {
    warnings.push(
      `blocking constraint${matchedConstraints.length > 1 ? 's' : ''}: ${matchedConstraints
        .map((constraint) => `${constraint.id} ${constraint.rule}`)
        .join('; ')}`,
    );
  }

  if (strict) {
    if (!hasManifest) {
      throw gateError(
        'ARCHITECTURE_MISSING',
        'architecture setup is missing; run "maestro setup init --mode greenfield|brownfield"',
      );
    }
    if (invalidReason) {
      throw gateError('ARCHITECTURE_INVALID', `architecture setup is invalid: ${invalidReason}`);
    }
    if (outdatedReason) {
      throw gateError('ARCHITECTURE_OUTDATED', `architecture setup is outdated: ${outdatedReason}`);
    }
    if (pendingAdrs.length > 0) {
      throw gateError(
        'ARCHITECTURE_PENDING_ADR',
        `pending proposed ADR(s): ${pendingAdrs.map((entry) => entry.id || entry.file).join(', ')}`,
      );
    }
    if (matchedConstraints.length > 0) {
      throw gateError(
        'ARCHITECTURE_CONSTRAINT_BLOCKED',
        `blocking constraint(s) matched: ${matchedConstraints
          .map((constraint) => `${constraint.id} ${constraint.rule}`)
          .join('; ')}`,
      );
    }
  } else {
    for (let i = 0; i < warnings.length; i++) {
      warnings[i] = `${warnings[i]} (advisory policy: report only)`;
    }
  }

  const setupVersion = hasManifest ? setupVersionState(root) : emptySetupVersionState();
  return {
    policy,
    strict,
    blocked: false,
    ok: hasManifest && !invalidReason && !outdatedReason && pendingAdrs.length === 0 && matchedConstraints.length === 0,
    configured: hasManifest,
    valid: hasManifest && !invalidReason && !outdatedReason,
    status: manifest && typeof manifest.status === 'string' ? manifest.status : null,
    version: manifest && typeof manifest.version === 'string' ? manifest.version : null,
    mode: manifest && typeof manifest.mode === 'string' ? manifest.mode : null,
    pending_adrs: pendingAdrs,
    blocking_constraints: matchedConstraints,
    warnings,
    setup_version: setupVersion.setup_version,
    current_setup_version: setupVersion.current_setup_version,
    setup_state: setupVersion.setup_state,
    outdated: setupVersion.outdated,
    newer: setupVersion.newer,
    missing_docs: setupVersion.missing_docs,
    update_hint: setupVersion.update_hint,
  };
}

// ---------------------------------------------------------------------------
// ADR governance
// ---------------------------------------------------------------------------

function slugify(title) {
  const slug = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'decision';
}

function normalizeAdrId(raw) {
  const text = String(raw || '').trim().toUpperCase();
  const digits = /^(?:ADR-)?0*(\d+)$/.exec(text);
  if (!digits) return text;
  return `ADR-${String(Number(digits[1])).padStart(3, '0')}`;
}

function bumpPatch(version) {
  const parts = String(version).split('.');
  const last = Number(parts[parts.length - 1]);
  parts[parts.length - 1] = String(Number.isFinite(last) ? last + 1 : 1);
  return parts.join('.');
}

function renderAdr({ id, title, status, domain }) {
  return [
    `# ${id}: ${title}`,
    '',
    `- **Status:** ${status}`,
    `- **Domain:** ${domain}`,
    `- **Date:** ${new Date().toISOString().slice(0, 10)}`,
    '',
    '## Context',
    '',
    `Architectural decision record "${title}" for the ${domain} domain.`,
    '',
    '## Decision',
    '',
    title,
    '',
    '## Consequences',
    '',
    'This decision is recorded in the project Architectural Source of Truth (.maestro/setup/). Update the affected architecture documents when this ADR changes.',
    '',
  ].join('\n');
}

function adrNew(root, titleOrOptions, maybeOptions = {}) {
  const opts = typeof titleOrOptions === 'string' ? { ...maybeOptions, title: titleOrOptions } : titleOrOptions || {};
  const title = typeof opts.title === 'string' ? opts.title.trim().replace(/\s+/g, ' ') : '';
  if (!title) {
    throw usageError('setup adr new: a title is required (usage: maestro setup adr new <title> [--status proposed|accepted] [--domain <domain>])');
  }
  const rawStatus = typeof opts.status === 'string' ? opts.status.trim().toLowerCase() : 'proposed';
  if (!ADR_STATUSES.includes(rawStatus)) {
    throw usageError(`setup adr new: --status must be proposed or accepted (got "${opts.status}")`);
  }
  const domain = typeof opts.domain === 'string' && opts.domain.trim() !== '' ? opts.domain.trim() : 'general';

  const dir = paths.setupDir(root);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = readManifestFile(manifestPath);
  const adrsDir = paths.setupAdrsDir(root);
  fs.mkdirSync(adrsDir, { recursive: true });

  const numbers = [];
  for (const entry of manifest.adrs) {
    const match = entry && typeof entry.id === 'string' ? /^ADR-(\d+)$/i.exec(entry.id) : null;
    if (match) numbers.push(Number(match[1]));
  }
  try {
    for (const name of fs.readdirSync(adrsDir)) {
      const match = /^ADR-(\d+)-/i.exec(name);
      if (match) numbers.push(Number(match[1]));
    }
  } catch {
    // A missing directory was just created above.
  }
  const next = numbers.length > 0 ? Math.max(...numbers) + 1 : 1;
  const id = `ADR-${String(next).padStart(3, '0')}`;
  const file = `${id}-${slugify(title)}.md`;
  const abs = path.join(adrsDir, file);

  writeAtomic(abs, renderAdr({ id, title, status: rawStatus, domain }));
  const entry = { id, title, status: rawStatus, domain, file: `adrs/${file}` };
  manifest.adrs.push(entry);
  writeJson(manifestPath, manifest);

  return { id, title, status: rawStatus, domain, file: `adrs/${file}`, path: abs, manifest };
}

function markAdrAccepted(text, { by, note } = {}) {
  let out = text;
  const statusRe = /(status[^A-Za-z0-9\n]*)(proposed|accepted|superseded|rejected|deprecated)\b/i;
  if (statusRe.test(out)) out = out.replace(statusRe, (match, prefix) => `${prefix}accepted`);
  else out = `${out.trimEnd()}\n\n- **Status:** accepted\n`;

  const meta = [];
  if (typeof by === 'string' && by.trim() !== '') meta.push(`- **Approved by:** ${by.trim()}`);
  if (typeof note === 'string' && note.trim() !== '') meta.push(`- **Approval note:** ${note.trim().replace(/\s+/g, ' ')}`);
  if (meta.length > 0) {
    if (!out.endsWith('\n')) out += '\n';
    out += `\n## Approval\n\n${meta.join('\n')}\n`;
  }
  return out;
}

function adrApprove(root, idOrOptions, maybeOptions = {}) {
  let id = idOrOptions;
  let opts = maybeOptions || {};
  if (idOrOptions && typeof idOrOptions === 'object') {
    opts = idOrOptions;
    id = idOrOptions.id;
  }
  if (typeof id !== 'string' || id.trim() === '') {
    throw usageError('setup adr approve: an ADR id is required (usage: maestro setup adr approve ADR-NNN [--by owner] [--note "<words>"])');
  }
  const adrId = normalizeAdrId(id);

  const dir = paths.setupDir(root);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = readManifestFile(manifestPath);
  const entry = manifest.adrs.find((item) => item && typeof item === 'object' && normalizeAdrId(item.id) === adrId);
  if (!entry) throw gateError('SETUP_ADR_INVALID', `${adrId} is not recorded in manifest.json`);

  const adrsDir = paths.setupAdrsDir(root);
  let fileAbs = null;
  const ref = typeof entry.file === 'string' && entry.file.trim() !== '' ? entry.file : '';
  if (ref) {
    const resolved = resolveAdrRef(dir, adrsDir, ref);
    if (resolved.invalid) throw gateError('SETUP_ADR_INVALID', `${adrId}: ${resolved.invalid}`);
    if (resolved.path && isRegularFile(resolved.path)) fileAbs = resolved.path;
  }
  if (!fileAbs) {
    let names = [];
    try {
      names = fs.readdirSync(adrsDir);
    } catch {
      names = [];
    }
    const prefix = `${adrId.toLowerCase()}-`;
    const match = names
      .filter((name) => isRegularFile(path.join(adrsDir, name)))
      .filter((name) => name.toLowerCase().startsWith(prefix))
      .sort()[0];
    if (match) fileAbs = path.join(adrsDir, match);
  }
  if (!fileAbs) throw gateError('SETUP_ADR_INVALID', `${adrId} file is missing`);
  if (!isRegularFile(fileAbs)) throw gateError('SETUP_ADR_INVALID', `${adrId} file is not a regular file`);

  const updated = markAdrAccepted(fs.readFileSync(fileAbs, 'utf8'), { by: opts.by, note: opts.note });
  writeAtomic(fileAbs, updated);
  entry.status = 'accepted';
  manifest.version = bumpPatch(manifest.version);
  writeJson(manifestPath, manifest);

  return {
    id: entry.id || adrId,
    status: 'accepted',
    version: manifest.version,
    by: typeof opts.by === 'string' ? opts.by : null,
    note: typeof opts.note === 'string' ? opts.note : null,
    file: entry.file || path.relative(dir, fileAbs).replace(/\\/g, '/'),
    manifest,
  };
}

function adrList(root) {
  const manifest = readManifest(root);
  if (!manifest || !Array.isArray(manifest.adrs)) return [];
  return manifest.adrs
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      status: entry.status,
      domain: entry.domain,
      file: entry.file,
    }))
    .sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
}

module.exports = {
  MODES,
  POLICIES,
  ADR_STATUSES,
  SETUP_VERSION,
  BASELINE_SETUP_VERSION,
  DOCS,
  SETUP_EXCEPTIONS,
  initSetup,
  ensureSetupGitShare,
  inspectGitShare,
  setupVersionState,
  setupVersionNote,
  checkSetup,
  discoverSetup,
  verifySetup,
  adrNew,
  adrApprove,
  adrList,
  getPolicy,
  setPolicy,
  getProtection,
  setProtection,
  readProtection,
  isProtectedSetupActive,
  readManifest,
};
