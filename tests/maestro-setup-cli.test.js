'use strict';

// Acceptance suite for `maestro setup` and the comprehensive `maestro --help`
// / `maestro help` output (SC-02, SC-04, SC-05; PLAN decisions D-001..D-004).
// Written before PHASE-02 implements lib/core/setup.js and lib/commands/setup.js.
//
// Fixture schema pinned by this suite:
//   .maestro/setup/manifest.json
//     { status: 'draft'|'active', version: '1.0.0', mode: 'greenfield'|'brownfield',
//       docs: [...9 entries], adrs: [{ id, title, status, domain, file }],
//       constraints: [{ id, rule, blocking, scope?: string[], domains?: string[] }] }
//   .maestro/setup/policy.json      { policy: 'advisory'|'strict' }
//   .maestro/setup/protection.json  { enabled: true|false }
//   .maestro/setup/INDEX.md
//   .maestro/setup/01-system-architecture.md .. 09-release-management.md
//   .maestro/setup/brownfield-analysis.md (brownfield only)
//   .maestro/setup/adrs/ADR-NNN-<slug>.md
//
// Every CLI run uses a fresh temp project (mkProject) and a fresh MAESTRO_HOME
// (withHome); session markers are stripped by the helpers unless a test sets
// one explicitly.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const SETUP_REL = path.join('.maestro', 'setup');
const setupDir = (cwd) => path.join(cwd, SETUP_REL);
const manifestFile = (cwd) => path.join(setupDir(cwd), 'manifest.json');
const policyFile = (cwd) => path.join(setupDir(cwd), 'policy.json');
const protectionFile = (cwd) => path.join(setupDir(cwd), 'protection.json');

function setupCmd(cwd, env, args) {
  return runCli(['setup', ...args], { cwd, env });
}

function inProject(fn) {
  return withHome((home, env) => fn(mkProject(), env, home));
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function jsonOf(res, label) {
  try {
    return JSON.parse(res.stdout);
  } catch {
    assert.fail(`${label || 'command'}: stdout is not JSON: ${JSON.stringify(res.stdout)} (stderr: ${res.stderr})`);
  }
}

function assertGate(res, code, extra) {
  assert.strictEqual(res.status, 3, `exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr must carry ${code}: ${res.stderr}`);
  if (extra) {
    const matched = extra instanceof RegExp ? extra.test(res.stderr) : res.stderr.includes(extra);
    assert.ok(matched, `stderr must include ${extra}: ${res.stderr}`);
  }
}

function assertUsage(res, hint) {
  assert.strictEqual(res.status, 2, `exit 2 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(
    !/maestro: unknown command/.test(res.stderr),
    `the setup command must be wired, not reported as unknown: ${res.stderr}`,
  );
  if (hint) {
    const matched = hint instanceof RegExp ? hint.test(res.stderr) : res.stderr.includes(hint);
    assert.ok(matched, `usage error must mention ${hint}: ${res.stderr}`);
  }
}

function idOf(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') return entry.id || entry.adr || entry.name || entry.file || '';
  return String(entry);
}

function listFrom(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.adrs)) return payload.adrs;
  assert.fail(`expected an array or { adrs: [...] }, got ${JSON.stringify(payload)}`);
}

function policyValue(payload) {
  if (typeof payload === 'string') return payload;
  if (payload && typeof payload.policy === 'string') return payload.policy;
  if (payload && typeof payload.mode === 'string') return payload.mode;
  assert.fail(`cannot read policy from ${JSON.stringify(payload)}`);
}

function protectionEnabled(payload) {
  if (typeof payload === 'boolean') return payload;
  if (payload && typeof payload.enabled === 'boolean') return payload.enabled;
  if (payload && typeof payload.protection === 'boolean') return payload.protection;
  if (payload && (payload.protection === 'on' || payload.protection === 'off')) return payload.protection === 'on';
  if (payload && (payload.status === 'on' || payload.status === 'off')) return payload.status === 'on';
  assert.fail(`cannot read protection state from ${JSON.stringify(payload)}`);
}

function bumpPatch(version) {
  const parts = String(version).split('.');
  const last = Number(parts[parts.length - 1]);
  parts[parts.length - 1] = String(last + 1);
  return parts.join('.');
}

function initSetup(cwd, env, mode = 'greenfield', extra = []) {
  const res = setupCmd(cwd, env, ['init', '--mode', mode, ...extra]);
  assert.strictEqual(res.status, 0, `setup init --mode ${mode} must exit 0 (stderr: ${res.stderr})`);
  return res;
}

function numberedDocs(dir) {
  return fs.readdirSync(dir).filter((name) => /^0[1-9]-.+\.md$/.test(name)).sort();
}

const DOC_TOPICS = {
  '01': ['System Architecture', 'Architectural Diagrams'],
  '02': ['Technology Stack'],
  '03': ['Design Patterns'],
  '04': ['Project Structure', 'Naming Conventions'],
  '05': ['Layer Responsibilities', 'Dependency Rules'],
  '06': ['Component Communication', 'Integration Contracts', 'Error Handling Strategy'],
  '07': ['Coding Standards', 'Security Guidelines', 'Testing Strategy'],
  '08': ['Architectural Constraints', 'Architecture Decision Records (ADRs)'],
  '09': ['Release Management', 'Documentation Strategy', 'Deployment Strategy'],
};

const TOPIC_TEXT = {
  'System Architecture':
    'The application is a layered Node.js service. The HTTP transport accepts requests, delegates business rules to domain services, and persistence runs through repository interfaces.',
  'Architectural Diagrams':
    'The diagrams below show the component dependency direction and the request flow through the layers.',
  'Technology Stack':
    'Runtime: Node.js 18 LTS. Language: JavaScript in CommonJS modules. Persistence: PostgreSQL 15. Testing: node:test and node:assert. No external runtime dependencies are permitted.',
  'Design Patterns':
    'The repository pattern isolates persistence behind interfaces. A service layer owns business rules, and the strategy pattern selects payment providers at composition time.',
  'Project Structure':
    'src/ holds runtime code, src/transport/ holds HTTP handlers, src/domain/ holds business rules, src/repositories/ holds persistence adapters, tests/ holds automated tests, and scripts/ holds maintenance commands.',
  'Naming Conventions':
    'Files use kebab-case. JavaScript modules export named functions. Database tables use snake_case plural nouns, and domain identifiers use the glossary vocabulary.',
  'Layer Responsibilities':
    'Transport validates input and maps status codes. Domain owns business rules and transactions. Repositories translate domain objects to SQL. Persistence stores rows.',
  'Dependency Rules':
    'Transport may call domain. Domain may call repository interfaces. Domain must not import transport or concrete SQL adapters. Repositories must not import transport.',
  'Component Communication':
    'Layers exchange plain data objects. Services return result objects and throw typed domain errors. External integrations use versioned HTTP clients with explicit timeouts.',
  'Integration Contracts':
    'The public API is documented in OpenAPI. Each external call has a contract test covering status codes and payload shape. Contract changes require a new ADR.',
  'Error Handling Strategy':
    'Domain errors carry a stable code and are mapped once in the transport layer. Unexpected errors are logged with correlation identifiers and never expose internal details to clients.',
  'Coding Standards':
    'Use strict mode, small functions with a single responsibility, explicit error handling, and pure functions in the domain layer. Avoid shared mutable state.',
  'Security Guidelines':
    'Validate every external input. Store secrets in environment variables only. Hash passwords with a memory-hard algorithm. Enforce authorization at the transport boundary.',
  'Testing Strategy':
    'Automated tests use node:test and run in temporary directories. Every domain rule has a unit test, every adapter has an integration test, and every public route has an end-to-end test.',
  'Architectural Constraints':
    'Dependencies only point inward toward the domain layer. Direct SQL from transport or domain code is forbidden. Schema changes and new runtime dependencies require an approved ADR.',
  'Architecture Decision Records (ADRs)':
    'Significant decisions are recorded in adrs/ADR-NNN-<slug>.md with status proposed or accepted. Proposed decisions remain pending until approved by the owner, and an accepted ADR supersedes conflicting earlier decisions.',
  'Release Management':
    'Releases use semantic versioning, are tagged in Git and recorded in CHANGELOG.md. A release is cut from a green main branch with a dated changelog entry.',
  'Documentation Strategy':
    'README.md covers setup, run and test commands. User-facing changes update the documentation in the same task, and release notes link to the changelog entry.',
  'Deployment Strategy':
    'Development, staging and production deployments are scripted from a clean checkout using environment variables for configuration, with rollback to the previous release tag on failed health checks.',
};

const MERMAID_LINES = [
  '```mermaid',
  'flowchart TD',
  '  Client[Client] --> API[HTTP Transport]',
  '  API --> Domain[Domain Services]',
  '  Domain --> Store[(Persistence)]',
  '```',
];

function renderDoc(name, { omit = [], mermaid = true, extra = '' } = {}) {
  const prefix = name.slice(0, 2);
  const title = name.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ');
  const parts = [`# ${title}`, ''];
  for (const topic of DOC_TOPICS[prefix] || []) {
    if (omit.includes(topic)) continue;
    parts.push(`## ${topic}`, '', TOPIC_TEXT[topic], '');
  }
  if (extra) parts.push(extra);
  if (mermaid) parts.push(...MERMAID_LINES, '');
  return parts.join('\n');
}

function brownfieldBody({ includeDeviations = true, includeEvidence = true } = {}) {
  const evidence = includeEvidence ? ' Evidence: src/server.js:12, src/routes/users.js:20.' : ' The service handles requests directly.';
  const deviation = includeEvidence
    ? '- Route handlers query the database directly (evidence: src/routes/users.js:34).'
    : '- Route handlers query the database directly.';
  const lines = [
    '# Brownfield Analysis',
    '',
    '## As-Is Architecture',
    '',
    `The current service is an Express HTTP layer that talks directly to PostgreSQL through ad hoc SQL.${evidence}`,
    '',
    ...MERMAID_LINES,
    '',
  ];
  if (includeDeviations) {
    lines.push('## Discovered Deviations', '', deviation, '');
  }
  lines.push(
    '## To-Be Architecture',
    '',
    'Move persistence behind repository interfaces under src/repositories, keep routes as transport adapters, and cover repositories with integration tests. The target dependency direction matches the architectural constraints document.',
    '',
  );
  return lines.join('\n');
}

function writeValidDocs(cwd, { brownfield = false, perDoc } = {}) {
  const dir = setupDir(cwd);
  const docs = numberedDocs(dir);
  assert.strictEqual(docs.length, 9, `expected 9 numbered setup docs, found: ${docs.join(', ') || '(none)'}`);
  for (const name of docs) {
    const opts = perDoc ? perDoc(name) || {} : {};
    fs.writeFileSync(path.join(dir, name), renderDoc(name, opts));
  }
  const rows = docs.map((name) => `| ${name} | ${(DOC_TOPICS[name.slice(0, 2)] || []).join(', ')} |`);
  fs.writeFileSync(
    path.join(dir, 'INDEX.md'),
    [
      '# MAESTRO Setup Index',
      '',
      'Central Architectural Source of Truth for this project.',
      '',
      '| Document | Topics |',
      '|---|---|',
      ...rows,
      '',
    ].join('\n'),
  );
  if (brownfield) fs.writeFileSync(path.join(dir, 'brownfield-analysis.md'), brownfieldBody());
}

function writePolicy(cwd, value) {
  const dir = setupDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(policyFile(cwd), `${JSON.stringify({ policy: value }, null, 2)}\n`);
}

function addBlockingConstraint(cwd) {
  const manifest = readJson(manifestFile(cwd));
  manifest.constraints.push({
    id: 'C-001',
    rule: 'Direct database writes are forbidden outside src/db/migration.js',
    blocking: true,
    scope: ['src/db/migration.js'],
    domains: ['database'],
  });
  fs.writeFileSync(manifestFile(cwd), `${JSON.stringify(manifest, null, 2)}\n`);
}

function setStrict(cwd, env) {
  const res = setupCmd(cwd, env, ['policy', 'strict', '--json']);
  assert.strictEqual(res.status, 0, `setup policy strict must exit 0 (stderr: ${res.stderr})`);
}

function adrFiles(cwd) {
  const dir = path.join(setupDir(cwd), 'adrs');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.md')).sort();
}

// ---------------------------------------------------------------------------
// Help: `maestro setup --help` and comprehensive `maestro --help`/`help`
// ---------------------------------------------------------------------------

const SETUP_SUBCOMMANDS = ['init', 'check', 'discover', 'verify', 'adr', 'policy', 'protection'];
const CORE_COMMANDS = [
  'init', 'status', 'goal', 'state', 'plan', 'questions', 'phase', 'contract', 'task',
  'delegate', 'delegation', 'evidence', 'review', 'audit', 'archive', 'restore', 'memory',
  'mission', 'findings', 'testplan', 'setup', 'hooks', 'doctor', 'config', 'monitor',
  'link', 'unlink', 'update', 'uninstall', 'version',
];

function assertMentions(text, names, label) {
  const missing = names.filter((name) => {
    const re = new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`);
    return !re.test(text);
  });
  assert.deepStrictEqual(missing, [], `${label} must mention: ${missing.join(', ')}\n---\n${text}`);
}

test('maestro setup --help exits 0 and lists every setup subcommand', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['--help']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    assert.match(res.stdout, /usage/i, 'setup --help shows usage');
    assertMentions(res.stdout, SETUP_SUBCOMMANDS, 'maestro setup --help');
  });
});

test('maestro --help and maestro help exit 0, match, and list all core commands and setup subcommands', () => {
  inProject((cwd, env) => {
    const flag = runCli(['--help'], { cwd, env });
    const command = runCli(['help'], { cwd, env });
    assert.strictEqual(flag.status, 0, `maestro --help exit 0 expected (stderr: ${flag.stderr})`);
    assert.strictEqual(command.status, 0, `maestro help exit 0 expected (stderr: ${command.stderr})`);
    assert.strictEqual(command.stdout, flag.stdout, 'maestro help and maestro --help print the same text');
    assertMentions(flag.stdout, CORE_COMMANDS, 'maestro --help');
    assertMentions(flag.stdout, SETUP_SUBCOMMANDS, 'maestro --help setup subcommands');
  });
});

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

test('setup init --mode greenfield scaffolds manifest, policy, protection, INDEX and 9 numbered docs', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const dir = setupDir(cwd);
    assert.ok(fs.existsSync(dir), '.maestro/setup exists');

    const manifest = readJson(manifestFile(cwd));
    assert.strictEqual(manifest.status, 'draft');
    assert.strictEqual(manifest.version, '1.0.0');
    assert.strictEqual(manifest.mode, 'greenfield');
    assert.ok(Array.isArray(manifest.docs), 'manifest.docs is an array');
    assert.strictEqual(manifest.docs.length, 9, 'manifest.docs lists 9 documents');
    assert.ok(Array.isArray(manifest.adrs), 'manifest.adrs is an array');
    assert.ok(Array.isArray(manifest.constraints), 'manifest.constraints is an array');

    assert.strictEqual(readJson(policyFile(cwd)).policy, 'advisory');
    assert.strictEqual(readJson(protectionFile(cwd)).enabled, true);
    assert.ok(fs.existsSync(path.join(dir, 'INDEX.md')), 'INDEX.md exists');

    const docs = numberedDocs(dir);
    assert.strictEqual(docs.length, 9, `9 numbered docs expected, found: ${docs.join(', ')}`);
    assert.ok(docs.includes('01-system-architecture.md'), '01-system-architecture.md exists');
    assert.ok(docs.includes('08-architectural-constraints.md'), '08-architectural-constraints.md exists');
    assert.ok(docs.includes('09-release-management.md'), '09-release-management.md exists');
    assert.ok(fs.statSync(path.join(dir, 'adrs')).isDirectory(), 'adrs/ directory exists');
    assert.ok(!fs.existsSync(path.join(dir, 'brownfield-analysis.md')), 'greenfield init does not create brownfield-analysis.md');
  });
});

test('setup init --mode brownfield creates brownfield-analysis.md and sets manifest.mode', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env, 'brownfield');
    const manifest = readJson(manifestFile(cwd));
    assert.strictEqual(manifest.mode, 'brownfield');
    assert.strictEqual(manifest.status, 'draft');
    assert.ok(fs.existsSync(path.join(setupDir(cwd), 'brownfield-analysis.md')), 'brownfield-analysis.md exists');
    assert.strictEqual(numberedDocs(setupDir(cwd)).length, 9);
  });
});

test('setup init refuses a second init without --force (exit 3 SETUP_EXISTS) and accepts --force', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const again = setupCmd(cwd, env, ['init', '--mode', 'greenfield']);
    assertGate(again, 'SETUP_EXISTS');

    const forced = setupCmd(cwd, env, ['init', '--mode', 'greenfield', '--force']);
    assert.strictEqual(forced.status, 0, `--force init must exit 0 (stderr: ${forced.stderr})`);
    assert.strictEqual(readJson(manifestFile(cwd)).status, 'draft');
  });
});

test('setup init without --mode or with an invalid --mode exits 2 (usage)', () => {
  inProject((cwd, env) => {
    const missing = setupCmd(cwd, env, ['init']);
    assertUsage(missing, /--mode/);

    const invalid = setupCmd(cwd, env, ['init', '--mode', 'sideways']);
    assertUsage(invalid, /--mode/);
    assert.ok(!fs.existsSync(setupDir(cwd)), 'a refused init must not scaffold .maestro/setup');
  });
});

test('setup init --json prints parseable JSON', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['init', '--mode', 'greenfield', '--json']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    const payload = jsonOf(res, 'setup init --json');
    assert.strictEqual(typeof payload, 'object');
    assert.ok(payload !== null);
  });
});

test('setup init rewrites .maestro/ to .maestro/* and adds the .maestro/setup/ Git exceptions, preserving other lines', () => {
  inProject((cwd, env) => {
    const exclude = path.join(cwd, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.writeFileSync(exclude, ['# custom exclude', '.maestro/', 'dist/', ''].join('\n'));
    const gitignore = path.join(cwd, '.gitignore');
    fs.writeFileSync(gitignore, 'node_modules/\n.maestro/\n');

    initSetup(cwd, env);

    const lines = fs
      .readFileSync(exclude, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '');
    assert.ok(lines.includes('.maestro/*'), `exclude must contain .maestro/*: ${lines.join(' | ')}`);
    assert.ok(!lines.includes('.maestro/'), `the bare .maestro/ rule must be rewritten: ${lines.join(' | ')}`);
    assert.ok(lines.includes('!.maestro/setup/'), `exclude must contain !.maestro/setup/: ${lines.join(' | ')}`);
    assert.ok(lines.includes('!.maestro/setup/**'), `exclude must contain !.maestro/setup/**: ${lines.join(' | ')}`);
    assert.ok(lines.includes('# custom exclude'), 'existing comments are preserved');
    assert.ok(lines.includes('dist/'), 'existing rules are preserved');
    assert.strictEqual(lines.filter((line) => line === '!.maestro/setup/').length, 1, 'no duplicate exception line');
    assert.strictEqual(lines.filter((line) => line === '!.maestro/setup/**').length, 1, 'no duplicate exception line');
    assert.strictEqual(fs.readFileSync(gitignore, 'utf8'), 'node_modules/\n.maestro/\n', '.gitignore is untouched');
  });
});

test('setup init adds the .maestro/setup/ exceptions when .maestro/* is already excluded', () => {
  inProject((cwd, env) => {
    const exclude = path.join(cwd, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.writeFileSync(exclude, '.maestro/*\ndist/\n');

    initSetup(cwd, env);

    const lines = fs
      .readFileSync(exclude, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());
    assert.ok(lines.includes('.maestro/*'), 'the existing .maestro/* rule is kept');
    assert.ok(lines.includes('!.maestro/setup/'), 'exception directory line added');
    assert.ok(lines.includes('!.maestro/setup/**'), 'exception glob line added');
    assert.ok(lines.includes('dist/'), 'existing rules are preserved');
  });
});

// ---------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------

test('setup check accepts a valid filled greenfield setup', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const res = setupCmd(cwd, env, ['check']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  });
});

test('setup check [dir] accepts an explicit setup directory', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const res = setupCmd(cwd, env, ['check', path.join('.maestro', 'setup')]);
    assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  });
});

test('setup check --finalize marks manifest status active only on a passing check', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);

    const plain = setupCmd(cwd, env, ['check']);
    assert.strictEqual(plain.status, 0, `exit 0 expected (stderr: ${plain.stderr})`);
    assert.strictEqual(readJson(manifestFile(cwd)).status, 'draft', 'plain check leaves the manifest draft');

    const final = setupCmd(cwd, env, ['check', '--finalize']);
    assert.strictEqual(final.status, 0, `finalize exit 0 expected (stderr: ${final.stderr})`);
    assert.strictEqual(readJson(manifestFile(cwd)).status, 'active', '--finalize sets status active');
  });
});

test('setup check --json prints parseable JSON on success', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const res = setupCmd(cwd, env, ['check', '--json']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    const payload = jsonOf(res, 'setup check --json');
    assert.strictEqual(typeof payload, 'object');
    assert.ok(payload !== null);
  });
});

test('setup check refuses a missing numbered document (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    fs.unlinkSync(path.join(setupDir(cwd), '08-architectural-constraints.md'));
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /08-architectural-constraints|missing/i);
  });
});

test('setup check refuses a doc set that does not cover all 19 architectural topics (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd, {
      perDoc: (name) => (name.startsWith('07-') ? { omit: ['Testing Strategy'] } : {}),
    });
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /Testing Strategy/i);
  });
});

test('setup check refuses setup docs without a Mermaid diagram (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd, { perDoc: () => ({ mermaid: false }) });
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /mermaid|diagram/i);
  });
});

test('setup check refuses placeholder content (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd, {
      perDoc: (name) => (name.startsWith('02-') ? { extra: 'TODO: PLACEHOLDER content to fill in.\n' } : {}),
    });
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID');
  });
});

test('setup check accepts a valid filled brownfield setup with the 3-way sections and file:line evidence', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env, 'brownfield');
    writeValidDocs(cwd, { brownfield: true });
    const res = setupCmd(cwd, env, ['check']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  });
});

test('setup check refuses a brownfield setup missing brownfield-analysis.md (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env, 'brownfield');
    writeValidDocs(cwd, { brownfield: true });
    fs.unlinkSync(path.join(setupDir(cwd), 'brownfield-analysis.md'));
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /brownfield-analysis/i);
  });
});

test('setup check refuses a brownfield analysis missing a 3-way section (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env, 'brownfield');
    writeValidDocs(cwd, { brownfield: true });
    fs.writeFileSync(
      path.join(setupDir(cwd), 'brownfield-analysis.md'),
      brownfieldBody({ includeDeviations: false }),
    );
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /Discovered Deviations/i);
  });
});

test('setup check refuses a brownfield analysis without file:line evidence (SETUP_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env, 'brownfield');
    writeValidDocs(cwd, { brownfield: true });
    fs.writeFileSync(
      path.join(setupDir(cwd), 'brownfield-analysis.md'),
      brownfieldBody({ includeEvidence: false }),
    );
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /file:line|evidence/i);
  });
});

test('setup check refuses a malformed manifest.json (SETUP_MANIFEST_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    fs.writeFileSync(manifestFile(cwd), '{ this is not valid json');
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_MANIFEST_INVALID');
  });
});

test('setup check refuses a manifest missing required fields (SETUP_MANIFEST_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    fs.writeFileSync(manifestFile(cwd), '{}\n');
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_MANIFEST_INVALID');
  });
});

test('setup check refuses an invalid ADR file (SETUP_ADR_INVALID)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const created = setupCmd(cwd, env, ['adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database']);
    assert.strictEqual(created.status, 0, `adr new must exit 0 (stderr: ${created.stderr})`);
    const files = adrFiles(cwd).filter((name) => /^ADR-001-/.test(name));
    assert.strictEqual(files.length, 1, `ADR-001 file expected, found: ${adrFiles(cwd).join(', ')}`);
    fs.writeFileSync(path.join(setupDir(cwd), 'adrs', files[0]), 'not an ADR\n');
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_ADR_INVALID');
  });
});

test('setup check refuses a symlinked setup document instead of following it (SETUP_INVALID)', (t) => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const dir = setupDir(cwd);
    const doc = numberedDocs(dir)[0];
    const outside = path.join(cwd, 'outside-architecture.md');
    fs.writeFileSync(outside, renderDoc(doc));
    fs.unlinkSync(path.join(dir, doc));
    try {
      fs.symlinkSync(outside, path.join(dir, doc), 'file');
    } catch (err) {
      t.skip(`cannot create a file symlink here: ${err.code || err.message}`);
      return;
    }
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID', /not a regular file|symlink/i);
  });
});

test('setup check never echoes secret values from setup docs to stderr', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const secret = 'sk_live_SECRET_VALUE_1234567890';
    writeValidDocs(cwd, {
      perDoc: (name) =>
        name.startsWith('01-')
          ? {
              extra: [
                'TODO: PLACEHOLDER fill in the details.',
                `api_key = "${secret}"`,
                '',
              ].join('\n'),
            }
          : {},
    });
    const res = setupCmd(cwd, env, ['check']);
    assertGate(res, 'SETUP_INVALID');
    assert.ok(!res.stderr.includes(secret), `stderr must not echo secret values: ${res.stderr}`);
    assert.ok(!res.stderr.includes('SECRET_VALUE_1234567890'), `stderr must not echo secret fragments: ${res.stderr}`);
  });
});

// ---------------------------------------------------------------------------
// discover
// ---------------------------------------------------------------------------

const DISCOVER_KEYS = [
  'configured',
  'path',
  'version',
  'mode',
  'status',
  'policy',
  'protection',
  'git_share',
  'required_docs',
  'pending_adrs',
  'blocking_constraints',
];

test('setup discover --json always exits 0 on an unconfigured project and writes nothing', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['discover', '--json']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    const data = jsonOf(res, 'setup discover --json');
    for (const key of DISCOVER_KEYS) {
      assert.ok(Object.prototype.hasOwnProperty.call(data, key), `discover JSON must include "${key}"`);
    }
    assert.strictEqual(data.configured, false);
    assert.ok(!fs.existsSync(path.join(cwd, '.maestro')), 'discover must not write files');
  });
});

test('setup discover --json reports the configured setup and all 9 required docs', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const res = setupCmd(cwd, env, ['discover', '--json']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    const data = jsonOf(res, 'setup discover --json');
    for (const key of DISCOVER_KEYS) {
      assert.ok(Object.prototype.hasOwnProperty.call(data, key), `discover JSON must include "${key}"`);
    }
    assert.strictEqual(data.configured, true);
    assert.ok(typeof data.path === 'string' && data.path.includes('.maestro'), `path names .maestro: ${data.path}`);
    assert.strictEqual(data.version, '1.0.0');
    assert.strictEqual(data.mode, 'greenfield');
    assert.strictEqual(data.status, 'draft');
    assert.strictEqual(policyValue(data.policy), 'advisory');
    assert.ok(data.protection, 'protection reports the default on state');
    assert.ok(Array.isArray(data.required_docs), 'required_docs is an array');
    assert.strictEqual(data.required_docs.length, 9, 'all 9 docs are required without --task');
    assert.ok(Array.isArray(data.pending_adrs));
    assert.strictEqual(data.pending_adrs.length, 0);
    assert.ok(Array.isArray(data.blocking_constraints));
    assert.strictEqual(data.blocking_constraints.length, 0);
  });
});

test('setup discover --task testing returns a non-empty testing subset rather than all 9 docs', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const all = jsonOf(setupCmd(cwd, env, ['discover', '--json']), 'discover');
    const filteredRes = setupCmd(cwd, env, ['discover', '--task', 'testing', '--json']);
    assert.strictEqual(filteredRes.status, 0, `exit 0 expected (stderr: ${filteredRes.stderr})`);
    const filtered = jsonOf(filteredRes, 'discover --task testing');
    assert.ok(Array.isArray(filtered.required_docs), 'required_docs is an array');
    assert.ok(filtered.required_docs.length > 0, 'testing requires at least one doc');
    assert.ok(
      filtered.required_docs.length < all.required_docs.length,
      `testing subset must be smaller than all 9 docs (got ${filtered.required_docs.length})`,
    );
    assert.match(
      JSON.stringify(filtered.required_docs),
      /testing|07|standard/i,
      'the testing subset names a testing-relevant document',
    );

    const allTask = jsonOf(setupCmd(cwd, env, ['discover', '--task', 'all', '--json']), 'discover --task all');
    assert.strictEqual(allTask.required_docs.length, 9, '--task all requires all 9 docs');
  });
});

test('setup discover --json lists pending proposed ADRs and blocking constraints', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const created = setupCmd(cwd, env, ['adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database']);
    assert.strictEqual(created.status, 0, `adr new must exit 0 (stderr: ${created.stderr})`);
    addBlockingConstraint(cwd);

    const data = jsonOf(setupCmd(cwd, env, ['discover', '--json']), 'discover');
    assert.ok(
      data.pending_adrs.some((entry) => idOf(entry).includes('ADR-001')),
      `pending_adrs must name ADR-001: ${JSON.stringify(data.pending_adrs)}`,
    );
    assert.match(
      JSON.stringify(data.blocking_constraints),
      /C-001|Direct database writes/,
      'blocking_constraints names the blocking constraint',
    );
  });
});

test('setup discover always exits 0 even when the setup is invalid', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    fs.writeFileSync(manifestFile(cwd), '{ broken manifest');
    const res = setupCmd(cwd, env, ['discover', '--json']);
    assert.strictEqual(res.status, 0, `discover must always exit 0 (stderr: ${res.stderr})`);
    const data = jsonOf(res, 'discover on invalid setup');
    assert.strictEqual(typeof data, 'object');
  });
});

// ---------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------

test('setup verify under the default advisory policy exits 0 on an unconfigured project with warnings', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['verify']);
    assert.strictEqual(res.status, 0, `advisory verify must exit 0 (stderr: ${res.stderr})`);
    const output = `${res.stdout}\n${res.stderr}`;
    assert.match(output, /architecture|missing|not configured|warning|advisory/i, `verify must warn: ${output}`);
  });
});

test('setup verify --json under advisory exits 0 and prints parseable JSON when unconfigured', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['verify', '--json']);
    assert.strictEqual(res.status, 0, `advisory verify --json must exit 0 (stderr: ${res.stderr})`);
    const payload = jsonOf(res, 'setup verify --json');
    assert.strictEqual(typeof payload, 'object');
    assert.ok(payload !== null);
  });
});

test('setup verify under advisory exits 0 with warnings for an invalid setup', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd, {
      perDoc: (name) => (name.startsWith('02-') ? { extra: 'TODO: PLACEHOLDER content.\n' } : {}),
    });
    const res = setupCmd(cwd, env, ['verify']);
    assert.strictEqual(res.status, 0, `advisory verify must exit 0 on invalid setup (stderr: ${res.stderr})`);
    const output = `${res.stdout}\n${res.stderr}`;
    assert.match(output, /architecture|invalid|warning|advisory/i, `verify must warn: ${output}`);
  });
});

test('setup verify under advisory exits 0 with warnings when a proposed ADR is pending', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    const created = setupCmd(cwd, env, ['adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database']);
    assert.strictEqual(created.status, 0, `adr new must exit 0 (stderr: ${created.stderr})`);

    const res = setupCmd(cwd, env, ['verify']);
    assert.strictEqual(res.status, 0, `advisory verify must exit 0 with a pending ADR (stderr: ${res.stderr})`);
    const output = `${res.stdout}\n${res.stderr}`;
    assert.match(output, /ADR-001|pending/i, `verify must mention the pending ADR: ${output}`);
  });
});

test('setup verify under advisory exits 0 with warnings when a blocking constraint matches the scope', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    addBlockingConstraint(cwd);

    const res = setupCmd(cwd, env, ['verify', '--scope', 'src/db/migration.js']);
    assert.strictEqual(res.status, 0, `advisory verify must exit 0 on a blocking constraint (stderr: ${res.stderr})`);
    const output = `${res.stdout}\n${res.stderr}`;
    assert.match(output, /C-001|constraint|block/i, `verify must mention the constraint: ${output}`);
  });
});

test('setup verify under strict exits 3 ARCHITECTURE_MISSING on an unconfigured project', () => {
  inProject((cwd, env) => {
    writePolicy(cwd, 'strict');
    const res = setupCmd(cwd, env, ['verify']);
    assertGate(res, 'ARCHITECTURE_MISSING');
  });
});

test('setup verify under strict exits 3 ARCHITECTURE_INVALID on an invalid setup', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd, {
      perDoc: (name) => (name.startsWith('02-') ? { extra: 'TODO: PLACEHOLDER content.\n' } : {}),
    });
    setStrict(cwd, env);
    const res = setupCmd(cwd, env, ['verify']);
    assertGate(res, 'ARCHITECTURE_INVALID');
  });
});

test('setup verify under strict exits 0 on a valid setup with no pending ADR or blocking constraint', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    setStrict(cwd, env);
    const res = setupCmd(cwd, env, ['verify']);
    assert.strictEqual(res.status, 0, `strict verify on a valid setup must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`);
  });
});

test('setup verify under strict exits 3 ARCHITECTURE_PENDING_ADR when a proposed ADR exists', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    setStrict(cwd, env);
    const created = setupCmd(cwd, env, ['adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database']);
    assert.strictEqual(created.status, 0, `adr new must exit 0 (stderr: ${created.stderr})`);

    const res = setupCmd(cwd, env, ['verify']);
    assertGate(res, 'ARCHITECTURE_PENDING_ADR');
  });
});

test('setup verify under strict exits 3 ARCHITECTURE_CONSTRAINT_BLOCKED when a blocking constraint matches --scope', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    setStrict(cwd, env);
    addBlockingConstraint(cwd);

    const blocked = setupCmd(cwd, env, ['verify', '--scope', 'src/db/migration.js']);
    assertGate(blocked, 'ARCHITECTURE_CONSTRAINT_BLOCKED');

    const unrelated = setupCmd(cwd, env, ['verify', '--scope', 'src/ui/button.js']);
    assert.strictEqual(
      unrelated.status,
      0,
      `an unrelated scope must pass (stdout: ${unrelated.stdout} stderr: ${unrelated.stderr})`,
    );
  });
});

test('setup verify under strict exits 3 ARCHITECTURE_CONSTRAINT_BLOCKED when a blocking constraint matches --task', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    writeValidDocs(cwd);
    setStrict(cwd, env);
    addBlockingConstraint(cwd);

    const res = setupCmd(cwd, env, ['verify', '--task', 'database']);
    assertGate(res, 'ARCHITECTURE_CONSTRAINT_BLOCKED');
  });
});

// ---------------------------------------------------------------------------
// adr
// ---------------------------------------------------------------------------

test('setup adr new creates ADR-001 with a slug file, status and domain, and records it in manifest', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const res = setupCmd(cwd, env, [
      'adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database', '--json',
    ]);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    const payload = jsonOf(res, 'setup adr new');
    assert.ok(payload !== null);

    const files = adrFiles(cwd).filter((name) => /^ADR-001-.*\.md$/.test(name));
    assert.strictEqual(files.length, 1, `ADR-001-<slug>.md expected, found: ${adrFiles(cwd).join(', ') || '(none)'}`);
    const text = fs.readFileSync(path.join(setupDir(cwd), 'adrs', files[0]), 'utf8');
    assert.match(text, /Use PostgreSQL/, 'the ADR names its title');
    assert.match(text, /proposed/i, 'the ADR records status proposed');

    const manifest = readJson(manifestFile(cwd));
    const entry = listFrom(manifest.adrs).find((item) => idOf(item) === 'ADR-001');
    assert.ok(entry, `manifest.adrs must list ADR-001: ${JSON.stringify(manifest.adrs)}`);
    assert.strictEqual(entry.status, 'proposed');
  });
});

test('setup adr new defaults to proposed and numbers ADRs sequentially', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const first = setupCmd(cwd, env, ['adr', 'new', 'Adopt Event Sourcing', '--domain', 'backend', '--json']);
    assert.strictEqual(first.status, 0, `first adr new must exit 0 (stderr: ${first.stderr})`);
    const second = setupCmd(cwd, env, ['adr', 'new', 'Use Read Models', '--status', 'accepted', '--domain', 'backend', '--json']);
    assert.strictEqual(second.status, 0, `second adr new must exit 0 (stderr: ${second.stderr})`);

    const files = adrFiles(cwd);
    assert.ok(files.some((name) => /^ADR-001-/.test(name)), `ADR-001 expected: ${files.join(', ')}`);
    assert.ok(files.some((name) => /^ADR-002-/.test(name)), `ADR-002 expected: ${files.join(', ')}`);

    const firstFile = files.find((name) => /^ADR-001-/.test(name));
    assert.match(
      fs.readFileSync(path.join(setupDir(cwd), 'adrs', firstFile), 'utf8'),
      /proposed/i,
      'default status is proposed',
    );
    const secondFile = files.find((name) => /^ADR-002-/.test(name));
    assert.match(
      fs.readFileSync(path.join(setupDir(cwd), 'adrs', secondFile), 'utf8'),
      /accepted/i,
      '--status accepted is recorded',
    );
  });
});

test('setup adr list prints the ADRs in text and --json', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    setupCmd(cwd, env, ['adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database', '--json']);
    setupCmd(cwd, env, ['adr', 'new', 'Adopt Event Sourcing', '--status', 'accepted', '--domain', 'backend', '--json']);

    const jsonRes = setupCmd(cwd, env, ['adr', 'list', '--json']);
    assert.strictEqual(jsonRes.status, 0, `adr list --json exit 0 expected (stderr: ${jsonRes.stderr})`);
    const list = listFrom(jsonOf(jsonRes, 'setup adr list --json'));
    assert.strictEqual(list.length, 2, `two ADRs expected: ${JSON.stringify(list)}`);
    const ids = list.map(idOf);
    assert.ok(ids.includes('ADR-001'), `ADR-001 missing: ${ids.join(', ')}`);
    assert.ok(ids.includes('ADR-002'), `ADR-002 missing: ${ids.join(', ')}`);

    const textRes = setupCmd(cwd, env, ['adr', 'list']);
    assert.strictEqual(textRes.status, 0, `adr list exit 0 expected (stderr: ${textRes.stderr})`);
    assert.match(textRes.stdout, /ADR-001/);
    assert.match(textRes.stdout, /ADR-002/);
  });
});

test('setup adr approve sets status accepted and bumps the manifest patch version', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const created = setupCmd(cwd, env, [
      'adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database', '--json',
    ]);
    assert.strictEqual(created.status, 0, `adr new must exit 0 (stderr: ${created.stderr})`);
    const before = readJson(manifestFile(cwd)).version;

    const approved = setupCmd(cwd, env, [
      'adr', 'approve', 'ADR-001', '--by', 'owner', '--note', 'Reviewed and accepted in design review', '--json',
    ]);
    assert.strictEqual(approved.status, 0, `adr approve exit 0 expected (stderr: ${approved.stderr})`);
    const payload = jsonOf(approved, 'setup adr approve');
    assert.ok(payload !== null);

    const manifest = readJson(manifestFile(cwd));
    assert.strictEqual(manifest.version, bumpPatch(before), 'approve bumps the patch version');
    const entry = listFrom(manifest.adrs).find((item) => idOf(item) === 'ADR-001');
    assert.ok(entry, `manifest.adrs must list ADR-001: ${JSON.stringify(manifest.adrs)}`);
    assert.strictEqual(entry.status, 'accepted');

    const files = adrFiles(cwd).filter((name) => /^ADR-001-/.test(name));
    assert.strictEqual(files.length, 1);
    assert.match(
      fs.readFileSync(path.join(setupDir(cwd), 'adrs', files[0]), 'utf8'),
      /accepted/i,
      'the ADR file records status accepted',
    );

    const listed = listFrom(jsonOf(setupCmd(cwd, env, ['adr', 'list', '--json']), 'adr list'));
    const listedEntry = listed.find((item) => idOf(item) === 'ADR-001');
    assert.ok(listedEntry, 'adr list includes ADR-001');
    assert.ok(
      typeof listedEntry === 'string' ? /accepted/i.test(listedEntry) : listedEntry.status === 'accepted',
      `adr list shows accepted: ${JSON.stringify(listedEntry)}`,
    );
  });
});

test('setup adr new without a title exits 2 (usage)', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const res = setupCmd(cwd, env, ['adr', 'new']);
    assertUsage(res, /title|adr/i);
  });
});

// ---------------------------------------------------------------------------
// policy
// ---------------------------------------------------------------------------

test('setup policy show defaults to advisory on a fresh project', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['policy', 'show', '--json']);
    assert.strictEqual(res.status, 0, `exit 0 expected (stderr: ${res.stderr})`);
    assert.strictEqual(policyValue(jsonOf(res, 'setup policy show --json')), 'advisory');

    const bare = setupCmd(cwd, env, ['policy', '--json']);
    assert.strictEqual(bare.status, 0, `bare policy exit 0 expected (stderr: ${bare.stderr})`);
    assert.strictEqual(policyValue(jsonOf(bare, 'setup policy --json')), 'advisory');
  });
});

test('setup policy strict|advisory persists policy.json and show reads it back', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    assert.strictEqual(readJson(policyFile(cwd)).policy, 'advisory', 'init writes advisory policy');

    const strict = setupCmd(cwd, env, ['policy', 'strict', '--json']);
    assert.strictEqual(strict.status, 0, `policy strict exit 0 expected (stderr: ${strict.stderr})`);
    assert.strictEqual(readJson(policyFile(cwd)).policy, 'strict');
    assert.strictEqual(
      policyValue(jsonOf(setupCmd(cwd, env, ['policy', 'show', '--json']), 'policy show')),
      'strict',
    );

    const advisory = setupCmd(cwd, env, ['policy', 'advisory', '--json']);
    assert.strictEqual(advisory.status, 0, `policy advisory exit 0 expected (stderr: ${advisory.stderr})`);
    assert.strictEqual(readJson(policyFile(cwd)).policy, 'advisory');
    assert.strictEqual(
      policyValue(jsonOf(setupCmd(cwd, env, ['policy', 'show', '--json']), 'policy show')),
      'advisory',
    );
  });
});

test('setup policy with an unknown value exits 2 (usage)', () => {
  inProject((cwd, env) => {
    const res = setupCmd(cwd, env, ['policy', 'lenient']);
    assertUsage(res, /policy/i);
  });
});

// ---------------------------------------------------------------------------
// protection
// ---------------------------------------------------------------------------

test('setup protection defaults to enabled/on and reports it via status', () => {
  inProject((cwd, env) => {
    const statusRes = setupCmd(cwd, env, ['protection', 'status', '--json']);
    assert.strictEqual(statusRes.status, 0, `status exit 0 expected (stderr: ${statusRes.stderr})`);
    assert.strictEqual(protectionEnabled(jsonOf(statusRes, 'protection status --json')), true);

    const textRes = setupCmd(cwd, env, ['protection', 'status']);
    assert.strictEqual(textRes.status, 0, `status text exit 0 expected (stderr: ${textRes.stderr})`);
    assert.match(textRes.stdout, /on|enabled|true/i, `status text shows enabled: ${textRes.stdout}`);

    initSetup(cwd, env);
    assert.strictEqual(readJson(protectionFile(cwd)).enabled, true, 'init writes protection enabled true');
  });
});

test('setup protection on|off exit 3 OWNER_TERMINAL_REQUIRED inside an agent session', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const agent = { ...env, CLAUDECODE: '1', MAESTRO_OWNER_TERMINAL: '' };
    for (const sub of ['off', 'on']) {
      const res = setupCmd(cwd, agent, ['protection', sub]);
      assert.strictEqual(res.status, 3, `protection ${sub}: exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
      assert.ok(
        res.stderr.includes('OWNER_TERMINAL_REQUIRED'),
        `protection ${sub}: stderr must carry OWNER_TERMINAL_REQUIRED: ${res.stderr}`,
      );
      assert.strictEqual(
        readJson(protectionFile(cwd)).enabled,
        true,
        `protection ${sub} refused in an agent session must not change protection.json`,
      );
    }
  });
});

test('setup protection off|on succeed in the owner terminal and persist protection.json', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);

    const off = setupCmd(cwd, env, ['protection', 'off', '--json']);
    assert.strictEqual(off.status, 0, `owner protection off must exit 0 (stderr: ${off.stderr})`);
    assert.strictEqual(readJson(protectionFile(cwd)).enabled, false);
    const offStatus = jsonOf(setupCmd(cwd, env, ['protection', 'status', '--json']), 'protection status');
    assert.strictEqual(protectionEnabled(offStatus), false);

    const on = setupCmd(cwd, env, ['protection', 'on', '--json']);
    assert.strictEqual(on.status, 0, `owner protection on must exit 0 (stderr: ${on.stderr})`);
    assert.strictEqual(readJson(protectionFile(cwd)).enabled, true);
    const onStatus = jsonOf(setupCmd(cwd, env, ['protection', 'status', '--json']), 'protection status');
    assert.strictEqual(protectionEnabled(onStatus), true);
  });
});

test('setup protection on|off accept the owner escape MAESTRO_OWNER_TERMINAL=1 inside an agent session', () => {
  inProject((cwd, env) => {
    initSetup(cwd, env);
    const escaped = { ...env, CLAUDECODE: '1', MAESTRO_OWNER_TERMINAL: '1' };
    const res = setupCmd(cwd, escaped, ['protection', 'off', '--json']);
    assert.strictEqual(res.status, 0, `owner escape must be allowed (stderr: ${res.stderr})`);
    assert.strictEqual(readJson(protectionFile(cwd)).enabled, false);
  });
});
