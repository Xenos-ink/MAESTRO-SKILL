'use strict';

// PHASE-01 p01t3 — acceptance tests for PHASE-04 (decision D-004: the
// maestro-setup release-management document 09-release-management.md).
// Written test-first: every test here fails on the current 8-document setup.
//
// Fixed contract under test (PHASE-04 Scope and D-004):
//
//   Scaffold     `maestro setup init --mode greenfield|brownfield` writes
//                09-release-management.md next to 01..08, carrying the topics
//                Release Management, Documentation Strategy and Deployment
//                Strategy, and records 9 docs in the manifest with the `09`
//                entry pointing at that file and the `release` domain.
//   Template    skills/maestro-setup/templates/09-release-management.md has
//                the level-2 headings ## Release Management,
//                ## Documentation Strategy and ## Deployment Strategy, a
//                cross-reference to the Testing Strategy in
//                07-engineering-standards.md (release test gates) and a
//                Mermaid block. 07-engineering-standards.md keeps
//                ## Testing Strategy (D-004).
//   Manifest    skills/maestro-setup/templates/manifest.json lists 9 docs; the
//                09 entry has file 09-release-management.md and domain
//                `release`.
//   Validation  `maestro setup check` refuses a setup whose 09 document is
//                missing with the same SETUP_INVALID gate and message shape it
//                produces for a missing 08 document.
//   Docs        templates/INDEX.md, skills/maestro-setup/SKILL.md,
//                references/greenfield-guide.md, references/brownfield-guide.md,
//                README.md and README.ar.md mention 09-release-management; the
//                English docs say nine documents, not eight.
//   Pointer     `maestro delegate` injects a path-only architecture pointer
//                selecting .maestro/setup/09-release-management.md for a
//                contract whose domain is `release` or whose text concerns
//                release/deployment.
//   Usage       `maestro setup --help` usage text mentions 9 docs.
//
// Every CLI run uses a fresh temp project (mkProject) and a fresh MAESTRO_HOME
// (withHome); session markers are stripped by the helpers.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const SKILL_DIR = path.join(repoRoot, 'skills', 'maestro-setup');
const TEMPLATES = path.join(SKILL_DIR, 'templates');
const REFERENCES = path.join(SKILL_DIR, 'references');

const RELEASE_DOC = '09-release-management.md';
const RELEASE_TOPICS = ['Release Management', 'Documentation Strategy', 'Deployment Strategy'];
const EXPECTED_DOCS = [
  '01-system-architecture.md',
  '02-technology-stack.md',
  '03-design-patterns.md',
  '04-project-structure.md',
  '05-layer-architecture.md',
  '06-communication-and-contracts.md',
  '07-engineering-standards.md',
  '08-architectural-constraints.md',
  RELEASE_DOC,
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const hasSection = (text, name) => new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'm').test(text);

function readOrFail(file) {
  assert.ok(fs.existsSync(file), `${path.relative(repoRoot, file)} must exist`);
  return fs.readFileSync(file, 'utf8');
}

function numberedFiles(dir) {
  return fs.readdirSync(dir).filter((name) => /^0\d-.+\.md$/.test(name)).sort();
}

function manifestEntry(manifest, file) {
  return manifest.docs.find((entry) =>
    typeof entry === 'string' ? entry === file : entry && entry.file === file,
  );
}

// ---------------------------------------------------------------------------
// Scaffold: init writes 09-release-management.md next to 01..08
// ---------------------------------------------------------------------------

for (const mode of ['greenfield', 'brownfield']) {
  test(`maestro setup init --mode ${mode} scaffolds ${RELEASE_DOC} next to 01..08`, () => {
    withHome((home, env) => {
      const cwd = mkProject();
      const res = runCli(['setup', 'init', '--mode', mode], { cwd, env });
      assert.strictEqual(res.status, 0, `setup init --mode ${mode} must exit 0 (stderr: ${res.stderr})`);

      const dir = path.join(cwd, '.maestro', 'setup');
      assert.deepStrictEqual(
        numberedFiles(dir),
        EXPECTED_DOCS,
        `setup init --mode ${mode} must scaffold 09-release-management.md next to 01..08`,
      );

      const releaseFile = path.join(dir, RELEASE_DOC);
      assert.ok(fs.statSync(releaseFile).isFile(), `${RELEASE_DOC} must be a regular file`);
      const release = readOrFail(releaseFile);
      for (const heading of RELEASE_TOPICS) {
        assert.ok(hasSection(release, heading), `scaffolded ${RELEASE_DOC} must carry "## ${heading}"`);
      }

      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      assert.strictEqual(manifest.docs.length, 9, 'scaffolded manifest.json must list 9 docs');
      const entry = manifestEntry(manifest, RELEASE_DOC);
      assert.ok(entry && typeof entry === 'object', `manifest must record the ${RELEASE_DOC} entry`);
      assert.strictEqual(entry.id, '09', 'manifest 09 entry id must be "09"');
      assert.ok(
        Array.isArray(entry.domains) && entry.domains.includes('release'),
        `manifest 09 entry must carry the release domain: ${JSON.stringify(entry)}`,
      );
    });
  });
}

// ---------------------------------------------------------------------------
// Templates: 09 doc content, Testing Strategy ownership, manifest
// ---------------------------------------------------------------------------

test(`${RELEASE_DOC} template carries the three level-2 topics, the Testing Strategy cross-reference and a Mermaid block`, () => {
  const text = readOrFail(path.join(TEMPLATES, RELEASE_DOC));
  for (const heading of RELEASE_TOPICS) {
    assert.ok(hasSection(text, heading), `templates/${RELEASE_DOC} must carry "## ${heading}"`);
  }
  assert.ok(/```mermaid\b/.test(text), `templates/${RELEASE_DOC} must include a Mermaid block`);

  const blocks = text.split(/\r?\n\s*\r?\n/);
  const crossRef = blocks.find(
    (block) => /07-engineering-standards\.md/.test(block) && /Testing Strategy/i.test(block),
  );
  assert.ok(
    crossRef,
    `templates/${RELEASE_DOC} must cross-reference the Testing Strategy in 07-engineering-standards.md`,
  );
  assert.ok(
    /release/i.test(crossRef),
    `the Testing Strategy cross-reference must describe release test gates: ${crossRef}`,
  );
});

test('07-engineering-standards.md keeps Testing Strategy while 09-release-management.md cross-references it', () => {
  const standards = readOrFail(path.join(TEMPLATES, '07-engineering-standards.md'));
  const release = readOrFail(path.join(TEMPLATES, RELEASE_DOC));
  assert.ok(
    hasSection(standards, 'Testing Strategy'),
    'templates/07-engineering-standards.md must keep "## Testing Strategy" (D-004)',
  );
  assert.ok(
    !hasSection(release, 'Testing Strategy'),
    `templates/${RELEASE_DOC} must reference Testing Strategy, not own "## Testing Strategy"`,
  );
  assert.ok(
    /07-engineering-standards\.md/.test(release),
    `templates/${RELEASE_DOC} must name 07-engineering-standards.md`,
  );
});

test('templates/manifest.json lists 9 docs with the 09 entry file 09-release-management.md and domain release', () => {
  const text = readOrFail(path.join(TEMPLATES, 'manifest.json'));
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (err) {
    assert.fail(`templates/manifest.json must be valid JSON (${err.message})`);
  }
  assert.ok(Array.isArray(manifest.docs), 'templates/manifest.json must carry a docs array');
  assert.strictEqual(manifest.docs.length, 9, 'templates/manifest.json must list 9 docs');

  const files = manifest.docs.map((entry) => (typeof entry === 'string' ? entry : entry && entry.file));
  assert.deepStrictEqual(files, EXPECTED_DOCS, 'templates/manifest.json docs must name 01..09 in order');

  const entry = manifestEntry(manifest, RELEASE_DOC);
  assert.ok(entry && typeof entry === 'object', 'templates/manifest.json must record the 09 entry');
  assert.strictEqual(entry.id, '09', 'manifest 09 entry id must be "09"');
  assert.strictEqual(entry.file, RELEASE_DOC, `manifest 09 entry file must be ${RELEASE_DOC}`);
  assert.ok(
    Array.isArray(entry.domains) && entry.domains.includes('release'),
    `manifest 09 entry must carry the release domain: ${JSON.stringify(entry)}`,
  );
  for (const topic of RELEASE_TOPICS) {
    assert.ok(
      Array.isArray(entry.topics) && entry.topics.includes(topic),
      `manifest 09 entry topics must include "${topic}": ${JSON.stringify(entry.topics)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Validation: missing 09 is refused like any missing numbered document
// ---------------------------------------------------------------------------

function fillValidSetupDocs(root) {
  const dir = path.join(root, '.maestro', 'setup');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  for (const entry of manifest.docs) {
    const file = typeof entry === 'string' ? entry : entry.file;
    const id = typeof entry === 'object' && entry.id ? entry.id : file.slice(0, 2);
    const title =
      typeof entry === 'object' && entry.title
        ? entry.title
        : file.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ');
    const topics = typeof entry === 'object' && Array.isArray(entry.topics) ? [...entry.topics] : [];
    if (id === '09') {
      for (const topic of RELEASE_TOPICS) if (!topics.includes(topic)) topics.push(topic);
    }
    const lines = [`# ${title}`, ''];
    for (const topic of topics) {
      lines.push(
        `## ${topic}`,
        '',
        `Concrete guidance for ${topic} in this project: the team applies this decision consistently across every component and layer.`,
        '',
      );
    }
    lines.push('```mermaid', 'flowchart TD', '  Client[Client] --> API[HTTP Transport]', '```', '');
    fs.writeFileSync(path.join(dir, file), lines.join('\n'), 'utf8');
  }
}

function assertMissingDocRefusal(res, file, label) {
  assert.strictEqual(
    res.status,
    3,
    `${label}: setup check must exit 3 (stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
  assert.ok(res.stderr.includes('SETUP_INVALID'), `${label}: stderr must carry SETUP_INVALID: ${res.stderr}`);
  assert.ok(
    res.stderr.includes(`${file}: missing numbered document`),
    `${label}: stderr must name ${file} as a missing numbered document: ${res.stderr}`,
  );
}

test('setup check refuses a setup whose 09 document is missing with the same SETUP_INVALID refusal as a missing 08', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    const init = runCli(['setup', 'init', '--mode', 'greenfield'], { cwd, env });
    assert.strictEqual(init.status, 0, `setup init must exit 0 (stderr: ${init.stderr})`);

    const dir = path.join(cwd, '.maestro', 'setup');
    assert.deepStrictEqual(
      numberedFiles(dir),
      EXPECTED_DOCS,
      'setup init must scaffold 09-release-management.md before the check is exercised',
    );
    fillValidSetupDocs(cwd);

    const good = runCli(['setup', 'check'], { cwd, env });
    assert.strictEqual(good.status, 0, `valid 9-doc setup must pass check (stderr: ${good.stderr})`);

    const doc08 = '08-architectural-constraints.md';
    fs.unlinkSync(path.join(dir, RELEASE_DOC));
    const missing09 = runCli(['setup', 'check'], { cwd, env });
    assertMissingDocRefusal(missing09, RELEASE_DOC, 'missing 09');

    fillValidSetupDocs(cwd);
    fs.unlinkSync(path.join(dir, doc08));
    const missing08 = runCli(['setup', 'check'], { cwd, env });
    assertMissingDocRefusal(missing08, doc08, 'missing 08');

    assert.strictEqual(
      missing09.stderr.trim(),
      missing08.stderr.trim().replace(doc08, RELEASE_DOC),
      'a missing 09 document must produce exactly the refusal shape a missing 08 produces',
    );
  });
});

// ---------------------------------------------------------------------------
// Docs: INDEX, skill, guides and both READMEs mention the 9th document
// ---------------------------------------------------------------------------

test('INDEX, SKILL, guides and both READMEs mention 09-release-management; English docs say nine documents', () => {
  const english = [
    path.join(TEMPLATES, 'INDEX.md'),
    path.join(SKILL_DIR, 'SKILL.md'),
    path.join(REFERENCES, 'greenfield-guide.md'),
    path.join(REFERENCES, 'brownfield-guide.md'),
    path.join(repoRoot, 'README.md'),
  ];
  const arabic = path.join(repoRoot, 'README.ar.md');

  for (const file of [...english, arabic]) {
    const text = readOrFail(file);
    assert.ok(
      text.includes('09-release-management'),
      `${path.relative(repoRoot, file)} must mention 09-release-management`,
    );
  }

  for (const file of english) {
    const text = readOrFail(file);
    const rel = path.relative(repoRoot, file);
    assert.ok(
      /\b(?:nine|9)\b(?:\s+\w+){0,3}\s+documents?\b/i.test(text),
      `${rel} must say the setup has nine documents`,
    );
    assert.ok(
      !/\b(?:eight|8)\b(?:\s+\w+){0,3}\s+documents?\b/i.test(text),
      `${rel} must not still say eight documents`,
    );
  }
});

// ---------------------------------------------------------------------------
// Usage: `maestro setup --help` mentions 9 docs
// ---------------------------------------------------------------------------

test('maestro setup --help usage text mentions 9 docs', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    const res = runCli(['setup', '--help'], { cwd, env });
    assert.strictEqual(res.status, 0, `setup --help must exit 0 (stderr: ${res.stderr})`);
    assert.ok(
      /\b(?:9|nine)\b(?:\s+\w+){0,3}\s+docs?\b/i.test(res.stdout),
      `setup usage text must mention 9 docs: ${res.stdout}`,
    );
    assert.ok(!/\b8\s+docs?\b/i.test(res.stdout), `setup usage text must not still say 8 docs: ${res.stdout}`);
  });
});

// ---------------------------------------------------------------------------
// Delegated brief architecture pointer selects the release doc
// ---------------------------------------------------------------------------

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship the demo.',
  '## Intent', '- Literal ask: ship the demo.',
  '## End result', 'The demo works.',
  '## Problem', 'The demo does not work yet.',
  '## What exists now', 'A repository with no demo.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the demo.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing.',
  '',
  '## Architecture',
  '- One CLI over lib/ modules.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- None known.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Demo.',
  '',
  '## Scope',
  '- src/util.js',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/util.js',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- t1: make the acceptance test pass',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

function writeFile(root, rel, text) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
}

function runOk(root, env, args, label) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(
    res.status,
    0,
    `${label || `maestro ${args.join(' ')}`} must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
  return res;
}

function walkToExecuting(root, env) {
  runOk(root, env, ['init'], 'maestro init');
  runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
  fillValidSetupDocs(root);

  writeFile(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'walk'], `transition ${to}`);
  }
  writeFile(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  writeFile(root, '.maestro/project/QUESTIONS.md', QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'plan submit');
  runOk(root, env, ['questions', 'check'], 'questions check');
  for (const to of ['questions_open', 'discussing']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'walk'], `transition ${to}`);
  }
  const phaseMd = writeFile(root, '.maestro/notes/PHASE-01.md', PHASE_TEXT);
  writeFile(root, 'acceptance/phase-01.test.js', "'use strict';\nrequire('node:assert').ok(true);\n");
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'phase new');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'transition executing');
}

function makeContract(overrides) {
  return {
    task_id: 't1',
    objective: 'Write src/util.js so the phase 01 acceptance test passes.',
    context: 'Phase 01 of the demo project; scope and verification live in .maestro/project/phases/PHASE-01.md.',
    scope: ['src/util.js'],
    constraints: 'Karpathy: simplest code that passes the tests; surgical changes only; no new npm dependencies.',
    assumptions: 'none — the acceptance test file already exists on disk',
    verification: ['node -e "process.exit(0)"'],
    expected_output: 'A HANDOFF block naming the changed file and the commands that were run.',
    completion_criteria: [
      'node -e "process.exit(0)" exits 0',
      'the phase acceptance test reports 1 passing test',
    ],
    implementer: 'kimi',
    ...overrides,
  };
}

const POINTER_CASES = [
  {
    label: 'a contract whose domain is release',
    overrides: {
      domain: 'release',
    },
  },
  {
    label: 'a contract whose text concerns release and deployment',
    overrides: {
      objective: 'Prepare the release pipeline and deployment runbook for the project.',
      context: 'Release versioning, changelog, documentation and deployment gates for phase 01.',
    },
  },
];

for (const pointerCase of POINTER_CASES) {
  test(`maestro delegate brief architecture pointer selects ${RELEASE_DOC} for ${pointerCase.label}`, () => {
    withHome((home, env) => {
      const root = mkProject();
      walkToExecuting(root, env);
      runOk(root, env, ['phase', 'start', '01'], 'phase start');

      const contractFile = writeFile(
        root,
        'release-contract.json',
        `${JSON.stringify(makeContract(pointerCase.overrides), null, 2)}\n`,
      );
      runOk(root, env, ['task', 'add', '01', 't1', '--contract', contractFile], 'task add');
      runOk(root, env, ['delegate', '--contract', contractFile, '--tier', 'heavy'], 'delegate');

      const briefFile = path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md');
      assert.ok(fs.existsSync(briefFile), 'delegate must write brief.md');
      const brief = fs.readFileSync(briefFile, 'utf8');
      assert.ok(
        brief.includes(`.maestro/setup/${RELEASE_DOC}`),
        `brief architecture pointer must select .maestro/setup/${RELEASE_DOC}: ${brief}`,
      );
    });
  });
}
