'use strict';

// PHASE-01 p01t2 — acceptance tests for PHASE-03 (the maestro-setup companion
// skill; decisions D-001..D-004). Written test-first: every test fails until
// skills/maestro-setup/ exists and `maestro setup` is implemented.
//
// Fixed contract under test (names, headings, file names and commands from
// PHASE-03 Scope and PLAN decisions D-001..D-004):
//
//   Files        skills/maestro-setup/SKILL.md opens with a `---` fenced block
//                setting `name: maestro-setup` and a non-empty single-line
//                `description:` that covers Arabic requests and names
//                `/maestro-setup`.
//   Doctrine     The skill states No Code Modification (it never edits product
//                code), has `## Invocation` and `## The -d rule` sections, the
//                CLI fallback rule (`maestro --help`, else bin/maestro.js),
//                Greenfield Setup covering all 8 domains, Brownfield Setup
//                with the three-way As-Is Architecture / Discovered Deviations
//                / To-Be Architecture distinction, `file:line` evidence and
//                "never assume current practices are right", the central
//                `.maestro/setup/` folder and Git sharing, the ADR
//                conflict-stop protocol, every `maestro setup` subcommand and
//                the hand-off to `/maestro`.
//   References   skills/maestro-setup/references/greenfield-guide.md,
//                brownfield-guide.md, compliance-protocol.md.
//   Templates    skills/maestro-setup/templates/manifest.json, INDEX.md, the 9
//                numbered architecture docs (covering all 19 architectural
//                topics and Mermaid diagrams), brownfield-analysis.md and
//                ADR.md. A temp project populated from these templates (with
//                placeholder markers replaced by concrete content) passes
//                `maestro setup check` (exit 0) for greenfield and brownfield.
//   Link         `maestro link` links skills/maestro-setup into
//                <temp HOME>/.claude/skills/maestro-setup (same isolated env
//                pattern as p09/p10; skipped with a message when npm cannot
//                run).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const isWindows = process.platform === 'win32';
const SKILL_DIR = path.join(repoRoot, 'skills', 'maestro-setup');
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const REFERENCES = path.join(SKILL_DIR, 'references');
const TEMPLATES = path.join(SKILL_DIR, 'templates');

const NUMBERED_DOCS = [
  '01-system-architecture.md',
  '02-technology-stack.md',
  '03-design-patterns.md',
  '04-project-structure.md',
  '05-layer-architecture.md',
  '06-communication-and-contracts.md',
  '07-engineering-standards.md',
  '08-architectural-constraints.md',
  '09-release-management.md',
];

const DOC_TOPICS = {
  '01': ['System Architecture', 'Architectural Diagrams'],
  '02': ['Technology Stack'],
  '03': ['Design Patterns'],
  '04': ['Project Structure', 'Naming Conventions'],
  '05': ['Layer Responsibilities', 'Dependency Rules'],
  '06': ['Component Communication', 'Integration Contracts', 'Error Handling Strategy'],
  '07': ['Coding Standards', 'Security Guidelines', 'Testing Strategy'],
  '08': ['Architectural Constraints', 'Architecture Decision Records'],
  '09': ['Release Management', 'Documentation Strategy', 'Deployment Strategy'],
};

const ALL_TOPICS = [
  'System Architecture',
  'Architectural Diagrams',
  'Technology Stack',
  'Design Patterns',
  'Project Structure',
  'Naming Conventions',
  'Layer Responsibilities',
  'Dependency Rules',
  'Component Communication',
  'Integration Contracts',
  'Error Handling Strategy',
  'Coding Standards',
  'Security Guidelines',
  'Testing Strategy',
  'Architectural Constraints',
  'Architecture Decision Records',
  'Release Management',
  'Documentation Strategy',
  'Deployment Strategy',
];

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
  'Architecture Decision Records':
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

function readOrFail(file) {
  assert.ok(fs.existsSync(file), `${path.relative(repoRoot, file)} must exist`);
  return fs.readFileSync(file, 'utf8');
}

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  assert.ok(m, 'SKILL.md must open with a `---` fenced frontmatter block');
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return { fields, raw: m[1] };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const hasSection = (text, name) => new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'm').test(text);

// ---------------------------------------------------------------------------
// Skill file and doctrine
// ---------------------------------------------------------------------------

test('skills/maestro-setup/SKILL.md has frontmatter name maestro-setup and a single-line Arabic-aware description naming /maestro-setup', () => {
  const { fields, raw } = frontmatter(readOrFail(SKILL_MD));
  assert.strictEqual(fields.name, 'maestro-setup', 'frontmatter name must be maestro-setup');
  const lines = raw.split(/\r?\n/);
  const index = lines.findIndex((line) => /^description:\s*/.test(line));
  assert.ok(index >= 0, 'frontmatter must carry a description field');
  const value = lines[index].replace(/^description:\s*/, '').trim();
  assert.ok(value.length > 0, 'frontmatter description must be non-empty');
  assert.ok(!/^[>|]/.test(value), 'description must be one line, not folded YAML');
  if (index + 1 < lines.length) {
    assert.ok(!/^\s+\S/.test(lines[index + 1]), 'description must stay on a single line');
  }
  assert.ok(value.includes('/maestro-setup'), `description must name /maestro-setup: ${value}`);
  assert.ok(/[\u0600-\u06FF]/.test(value), `description must include Arabic trigger words: ${value}`);
});

test('maestro-setup doctrine has No Code Modification, Invocation, the -d rule and the CLI fallback rule', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(hasSection(text, 'Invocation'), 'doctrine must have a ## Invocation section');
  assert.ok(hasSection(text, 'The -d rule'), 'doctrine must have a ## The -d rule section');
  assert.ok(/no code modification/i.test(text), 'doctrine must state the No Code Modification rule');
  assert.ok(/product code/i.test(text), 'doctrine must say it never edits product code');
  assert.ok(/maestro --help/.test(text), 'doctrine must state the CLI fallback (maestro --help)');
  assert.ok(/bin[\\/]maestro\.js/.test(text), 'doctrine must name bin/maestro.js as the fallback');
  assert.ok(/(^|[\s`(])-d\b/m.test(text), 'doctrine must state the -d rule');
});

test('maestro-setup Greenfield doctrine covers all 8 domains', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/greenfield/i.test(text), 'doctrine must cover Greenfield Setup');
  const domains = {
    'System Architecture': /System Architecture/i,
    'Technology Stack': /Technology Stack/i,
    'Design Patterns': /Design Patterns/i,
    'Project Structure': /Project Structure/i,
    'Layer Architecture': /Layer (Architecture|Responsibilities)/i,
    'Communication & Integration': /Communication\s*(?:&|and)\s*Integration/i,
    'Engineering Standards': /Engineering Standards/i,
    'Architectural Constraints': /Architectural Constraints/i,
  };
  for (const [name, re] of Object.entries(domains)) {
    assert.ok(re.test(text), `Greenfield doctrine must name the domain "${name}" (${re})`);
  }
});

test('maestro-setup Brownfield doctrine pins the three-way distinction, file:line evidence and never assuming current practices are right', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/brownfield/i.test(text), 'doctrine must cover Brownfield Setup');
  assert.ok(/As-Is/i.test(text), 'doctrine must name As-Is Architecture');
  assert.ok(/Discovered Deviations/i.test(text), 'doctrine must name Discovered Deviations');
  assert.ok(/To-Be/i.test(text), 'doctrine must name To-Be Architecture');
  assert.ok(/file:line/i.test(text), 'doctrine must require file:line evidence');
  assert.ok(/(never|not)\s+assume/i.test(text), 'doctrine must say never assume current practices are right');
});

test('maestro-setup doctrine names the central .maestro/setup/ folder and Git sharing', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(text.includes('.maestro/setup/'), 'doctrine must name the central .maestro/setup/ folder');
  assert.ok(/git/i.test(text), 'doctrine must explain Git sharing');
  assert.ok(/shar/i.test(text), 'doctrine must explain that .maestro/setup/ is shareable');
});

test('maestro-setup doctrine states the ADR conflict-stop protocol', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/ADR|Architecture Decision Record/i.test(text), 'doctrine must cover ADR governance');
  assert.ok(/conflict/i.test(text), 'doctrine must cover architectural conflicts');
  assert.ok(/stop/i.test(text), 'doctrine must say a conflicting decision stops and reports');
});

test('maestro-setup doctrine names every maestro setup CLI subcommand and hands off to /maestro', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/maestro setup/i.test(text), 'doctrine must name the maestro setup CLI');
  for (const sub of ['init', 'check', 'discover', 'verify', 'adr', 'policy', 'protection']) {
    assert.ok(
      new RegExp(`maestro\\s+setup\\s+${sub}\\b`, 'i').test(text),
      `doctrine must name \`maestro setup ${sub}\``,
    );
  }
  assert.ok(/(^|[\s`(])\/maestro(?![-\w./])/m.test(text), 'the hand-off must tell the user to run /maestro');
});

// ---------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------

test('maestro-setup references exist and carry their guide content', () => {
  const greenfield = readOrFail(path.join(REFERENCES, 'greenfield-guide.md'));
  const brownfield = readOrFail(path.join(REFERENCES, 'brownfield-guide.md'));
  const compliance = readOrFail(path.join(REFERENCES, 'compliance-protocol.md'));
  assert.ok(greenfield.trim().length > 0 && /greenfield/i.test(greenfield), 'greenfield-guide.md must explain Greenfield Setup');
  assert.ok(/brownfield/i.test(brownfield), 'brownfield-guide.md must explain Brownfield Setup');
  for (const term of ['As-Is', 'Discovered Deviations', 'To-Be', 'file:line']) {
    assert.ok(brownfield.includes(term), `brownfield-guide.md must name ${term}`);
  }
  assert.ok(/advisory/i.test(compliance) && /strict/i.test(compliance), 'compliance-protocol.md must cover advisory and strict policy');
});

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

test('maestro-setup templates include manifest.json, INDEX.md, 9 numbered docs, brownfield-analysis.md and ADR.md', () => {
  const manifestText = readOrFail(path.join(TEMPLATES, 'manifest.json'));
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch (err) {
    assert.fail(`templates/manifest.json must be valid JSON (${err.message})`);
  }
  assert.ok(manifest && typeof manifest === 'object', 'templates/manifest.json must be a JSON object');
  for (const key of ['status', 'version', 'mode', 'docs', 'adrs', 'constraints']) {
    assert.ok(Object.prototype.hasOwnProperty.call(manifest, key), `templates/manifest.json must carry "${key}"`);
  }
  assert.ok(readOrFail(path.join(TEMPLATES, 'INDEX.md')).trim().length > 0, 'templates/INDEX.md must not be empty');
  for (const name of NUMBERED_DOCS) {
    assert.ok(readOrFail(path.join(TEMPLATES, name)).trim().length > 0, `templates/${name} must not be empty`);
  }
  for (const name of ['brownfield-analysis.md', 'ADR.md']) {
    assert.ok(readOrFail(path.join(TEMPLATES, name)).trim().length > 0, `templates/${name} must not be empty`);
  }
});

test('maestro-setup templates cover all 19 architectural topics and include Mermaid diagrams', () => {
  const texts = NUMBERED_DOCS.map((name) => readOrFail(path.join(TEMPLATES, name)));
  const all = texts.join('\n');
  for (const topic of ALL_TOPICS) {
    assert.ok(new RegExp(escapeRe(topic), 'i').test(all), `numbered templates must cover the topic "${topic}"`);
  }
  assert.ok(/```mermaid/.test(all), 'numbered templates must include at least one Mermaid diagram');
});

test('brownfield-analysis and ADR templates carry the required headings and fields', () => {
  const brownfield = readOrFail(path.join(TEMPLATES, 'brownfield-analysis.md'));
  for (const heading of ['As-Is Architecture', 'Discovered Deviations', 'To-Be Architecture']) {
    assert.ok(hasSection(brownfield, heading), `templates/brownfield-analysis.md must have the heading "## ${heading}"`);
  }
  const adr = readOrFail(path.join(TEMPLATES, 'ADR.md'));
  assert.ok(/ADR/.test(adr), 'templates/ADR.md must name ADR');
  assert.ok(/status/i.test(adr), 'templates/ADR.md must carry a status field');
  assert.ok(/proposed|accepted/i.test(adr), 'templates/ADR.md must mention proposed/accepted status');
});

// ---------------------------------------------------------------------------
// Populate a temp project from the templates; `maestro setup check` exits 0
// ---------------------------------------------------------------------------

function sanitizeTemplate(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\{\{[^}]*\}\}/g, 'Concrete value')
    .replace(/<[^<>\n]{1,120}>/g, 'Concrete value')
    .replace(/\b(?:TODO|TBD|FIXME|PLACEHOLDER|XXX?)\b/gi, 'Concrete')
    .replace(/\b(?:fill\s+(?:in|me)|to be (?:filled|completed|defined))\b/gi, 'Concrete');
}

const normalizeHeading = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function bodyForHeading(heading) {
  const hk = normalizeHeading(heading);
  for (const [topic, body] of Object.entries(TOPIC_TEXT)) {
    const tk = normalizeHeading(topic);
    if (hk === tk || hk.includes(tk) || tk.includes(hk)) return body;
  }
  return `Concrete architecture content for ${heading}: the project applies this decision consistently across every component and layer.`;
}

function headingsOf(template) {
  const out = [];
  for (const line of template.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) out.push(h[1].trim());
  }
  return out;
}

function fillDoc(name, template) {
  const prefix = name.slice(0, 2);
  const topics = DOC_TOPICS[prefix] || [];
  const templateHeadings = headingsOf(template);
  const out = [`# ${name.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ')}`, ''];
  const seen = new Set();
  const pushSection = (heading) => {
    const key = normalizeHeading(heading);
    if (seen.has(key)) return;
    seen.add(key);
    let body = bodyForHeading(heading);
    if (/diagram/i.test(heading)) body = `${body}\n\n${MERMAID_LINES.join('\n')}`;
    out.push(`## ${heading}`, '', body, '');
  };
  for (const heading of templateHeadings) pushSection(heading);
  for (const topic of topics) {
    const covered = [...seen].some((hk) => hk.includes(normalizeHeading(topic)) || normalizeHeading(topic).includes(hk));
    if (!covered) pushSection(topic);
  }
  let text = `${out.join('\n')}\n`;
  if (!text.includes('```mermaid')) text += `\n${MERMAID_LINES.join('\n')}\n`;
  return text;
}

function fillIndex(template) {
  const head = sanitizeTemplate(template).trim();
  const rows = NUMBERED_DOCS.map((name, i) => {
    const prefix = String(i + 1).padStart(2, '0');
    return `| ${name} | ${(DOC_TOPICS[prefix] || []).join(', ')} |`;
  });
  return [
    head || '# MAESTRO Setup Index',
    '',
    '| Document | Topics |',
    '|---|---|',
    ...rows,
    '',
  ].join('\n');
}

function fillBrownfield(template) {
  const templateHeadings = headingsOf(template);
  const required = ['As-Is Architecture', 'Discovered Deviations', 'To-Be Architecture'];
  const headings = [...templateHeadings];
  for (const req of required) {
    if (!headings.some((h) => normalizeHeading(h) === normalizeHeading(req))) headings.push(req);
  }
  const out = ['# Brownfield Analysis', ''];
  for (const heading of headings) {
    let body;
    if (/as-is/i.test(heading)) {
      body = `The current service is an Express HTTP layer that talks directly to PostgreSQL through ad hoc SQL. Evidence: src/server.js:12, src/routes/users.js:20.\n\n${MERMAID_LINES.join('\n')}`;
    } else if (/discovered deviations/i.test(heading)) {
      body = '- Route handlers query the database directly (evidence: src/routes/users.js:34).\n- Migration scripts live beside HTTP handlers (evidence: src/routes/users.js:51).';
    } else if (/to-be/i.test(heading)) {
      body = 'Move persistence behind repository interfaces under src/repositories, keep routes as transport adapters, and cover repositories with integration tests.';
    } else {
      body = bodyForHeading(heading);
    }
    out.push(`## ${heading}`, '', body, '');
  }
  let text = `${out.join('\n')}\n`;
  if (!text.includes('```mermaid')) text += `\n${MERMAID_LINES.join('\n')}\n`;
  return text;
}

function populateFromTemplates(cwd, mode) {
  const dir = path.join(cwd, '.maestro', 'setup');
  for (const name of NUMBERED_DOCS) {
    fs.writeFileSync(path.join(dir, name), fillDoc(name, readOrFail(path.join(TEMPLATES, name))));
  }
  fs.writeFileSync(path.join(dir, 'INDEX.md'), fillIndex(readOrFail(path.join(TEMPLATES, 'INDEX.md'))));
  if (mode === 'brownfield') {
    fs.writeFileSync(
      path.join(dir, 'brownfield-analysis.md'),
      fillBrownfield(readOrFail(path.join(TEMPLATES, 'brownfield-analysis.md'))),
    );
  }
}

function setupCheckMode(mode) {
  return withHome((home, env) => {
    const cwd = mkProject();
    const init = runCli(['setup', 'init', '--mode', mode], { cwd, env });
    assert.strictEqual(init.status, 0, `setup init --mode ${mode} must exit 0 (stderr: ${init.stderr})`);
    populateFromTemplates(cwd, mode);
    return runCli(['setup', 'check'], { cwd, env });
  });
}

for (const mode of ['greenfield', 'brownfield']) {
  test(`a temp project populated from the maestro-setup templates passes setup check (${mode})`, () => {
    const res = setupCheckMode(mode);
    assert.strictEqual(
      res.status,
      0,
      `setup check must exit 0 for a ${mode} setup populated from the templates (stdout: ${res.stdout} stderr: ${res.stderr})`,
    );
  });
}

// ---------------------------------------------------------------------------
// maestro link links skills/maestro-setup next to maestro (D-004)
// ---------------------------------------------------------------------------

// Host config locations a link implementation may honour; never the real ones.
const HOST_CONFIG_VARS = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME']);

function hostAndNpmFree(baseEnv) {
  const out = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase();
    if (HOST_CONFIG_VARS.has(upper) || /^npm_config_/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

function dedupeProcessPath() {
  if (!isWindows) return;
  const raw = process.env.PATH;
  if (!raw) return;
  const seen = new Set();
  const kept = [];
  for (const entry of raw.split(path.delimiter)) {
    const key = entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  process.env.PATH = kept.join(path.delimiter);
}

function npmAvailable() {
  dedupeProcessPath();
  const probe = spawnSync(isWindows ? 'cmd.exe' : 'npm', isWindows ? ['/d', '/c', 'npm --version'] : ['--version'], {
    encoding: 'utf8',
    timeout: 30_000,
    ...(isWindows ? { windowsVerbatimArguments: true } : {}),
  });
  return !probe.error && probe.status === 0;
}

function copySkill(dest) {
  const skip = new Set(['.git', '.maestro', 'node_modules', 'tests']);
  fs.cpSync(repoRoot, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(repoRoot, src);
      return rel === '' || !skip.has(rel.split(path.sep)[0]);
    },
  });
}

test('maestro link links skills/maestro-setup into the host skills folder next to maestro', { timeout: 240_000 }, (t) => {
  if (!npmAvailable()) {
    t.skip('npm is not available; cannot exercise maestro link');
    return;
  }
  withHome((maestroHome, baseEnv) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-p11-link-'));
    try {
      const home = path.join(tmp, 'home');
      const skill = path.join(home, '.agents', 'skills', 'maestro');
      copySkill(skill);
      const skillsDir = path.join(home, '.claude', 'skills');
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.symlinkSync(skill, path.join(skillsDir, 'maestro'), isWindows ? 'junction' : 'dir');
      const prefix = path.join(tmp, 'prefix');
      const env = {
        ...hostAndNpmFree(baseEnv),
        MAESTRO_HOME: maestroHome,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        npm_config_prefix: prefix,
        npm_config_cache: path.join(tmp, 'npm-cache'),
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
      };
      const res = spawnSync(process.execPath, [path.join(skill, 'bin', 'maestro.js'), 'link'], {
        cwd: tmp,
        env,
        input: '',
        encoding: 'utf8',
        timeout: 180_000,
      });
      assert.strictEqual(res.status, 0, `maestro link must exit 0: ${res.stderr} ${res.stdout}`);
      const linked = path.join(skillsDir, 'maestro-setup', 'SKILL.md');
      assert.ok(fs.existsSync(linked), `maestro link must make ${linked} available next to maestro`);
      assert.strictEqual(frontmatter(fs.readFileSync(linked, 'utf8')).fields.name, 'maestro-setup');
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // A locked temp dir must not fail the test.
      }
    }
  });
});
