'use strict';

// PHASE-01 p01t2 — acceptance tests for PHASE-03 (the maestro-setup skill
// update path, the decision files and the migration of this project's setup
// folder to 1.1.0).
// Written test-first: the repository setup still has eight documents and no
// SETUP-VERSION, the skill documents no version check or update path, there is
// no templates/DECISION.md, and the CLI docs name none of the setup version
// gates — every test below fails for one of those reasons until PHASE-03 lands.
//
// Fixed contract under test (PHASE-03 Scope; GOAL.md SC-02, SC-06):
//
//   Project      .maestro/setup/SETUP-VERSION = 1.1.0;
//                09-release-management.md carries ## Release Management,
//                ## Documentation Strategy and ## Deployment Strategy, has no
//                placeholder marker, a Mermaid block and the Testing Strategy
//                reference into 07-engineering-standards.md;
//                INDEX.md says nine documents, names 09-release-management.md
//                and carries the Setup version 1.1.0 line;
//                `maestro setup check` in the repo root exits 0 and
//                `discover --json` reports current / not outdated;
//                manifest.json keeps ADR-001..ADR-007 accepted,
//                brownfield-analysis.md and documents 01..08 stay.
//   Skill        skills/maestro-setup/SKILL.md documents the version check
//                (SETUP-VERSION / setup_version), the update path
//                (SETUP_OUTDATED / outdated, missing_docs, add only the
//                missing documents, update INDEX.md and SETUP-VERSION, never
//                --force, point at /maestro-setup) and one decision file per
//                decision at .maestro/setup/decisions/DECISION-NNN-<slug>.md
//                from the DECISION.md template (detailed explanation, three
//                options, the owner may change or explain) created and shown
//                to the owner before adrs/ADR-*.md and the numbered documents.
//   Template     skills/maestro-setup/templates/DECISION.md carries
//                ## Decision, ### A / ### B / ### C with Pros: / Cons:,
//                **Custom:**, **Owner choice:**, **Owner explanation:** and
//                **Status:**.
//   Templates    templates/INDEX.md carries a variable Setup version line;
//                references/cli.md documents SETUP_OUTDATED,
//                SETUP_VERSION_NEWER, ARCHITECTURE_OUTDATED and SETUP-VERSION.
//   Docs         root SKILL.md, README.md and README.ar.md mention the setup
//                update through /maestro-setup.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const PROJECT_SETUP = path.join(repoRoot, '.maestro', 'setup');
const SKILL_DIR = path.join(repoRoot, 'skills', 'maestro-setup');
const TEMPLATES = path.join(SKILL_DIR, 'templates');

const RELEASE_DOC = '09-release-management.md';
const RELEASE_TOPICS = ['Release Management', 'Documentation Strategy', 'Deployment Strategy'];
const EXISTING_DOCS = [
  '01-system-architecture.md',
  '02-technology-stack.md',
  '03-design-patterns.md',
  '04-project-structure.md',
  '05-layer-architecture.md',
  '06-communication-and-contracts.md',
  '07-engineering-standards.md',
  '08-architectural-constraints.md',
];

// The placeholder markers a setup document must not carry (same set as the
// product validator: TODO/TBD/FIXME/PLACEHOLDER/XXX, {{...}}, <!--, fill in,
// to be filled|completed|defined).
const PLACEHOLDER_RE =
  /\b(?:TODO|TBD|FIXME|PLACEHOLDER|XXX)\b|\{\{[^}]*\}\}|<!--|fill\s+(?:in|me)\b|to be (?:filled|completed|defined)/i;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const hasSection = (text, name) => new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'm').test(text);

// Blank-line separated paragraphs, so a requirement can be pinned to one
// passage without depending on the exact sentence.
function hasBlock(text, patterns) {
  return text.split(/\r?\n\s*\r?\n/).some((block) => patterns.every((re) => re.test(block)));
}

function readOrFail(file) {
  assert.ok(fs.existsSync(file), `${path.relative(repoRoot, file)} must exist`);
  return fs.readFileSync(file, 'utf8');
}

// ---------------------------------------------------------------------------
// The project setup folder migrated to 1.1.0
// ---------------------------------------------------------------------------

test('the project setup folder carries SETUP-VERSION 1.1.0', () => {
  const text = readOrFail(path.join(PROJECT_SETUP, 'SETUP-VERSION'));
  assert.strictEqual(text.trim(), '1.1.0', 'the migrated .maestro/setup/SETUP-VERSION must be 1.1.0');
});

test(`the project ${RELEASE_DOC} covers the release topics with no placeholder, a Mermaid block and the Testing Strategy reference`, () => {
  const text = readOrFail(path.join(PROJECT_SETUP, RELEASE_DOC));
  for (const heading of RELEASE_TOPICS) {
    assert.ok(hasSection(text, heading), `.maestro/setup/${RELEASE_DOC} must carry "## ${heading}"`);
  }
  assert.ok(!PLACEHOLDER_RE.test(text), `.maestro/setup/${RELEASE_DOC} must carry no placeholder marker`);
  assert.ok(/```mermaid\b/.test(text), `.maestro/setup/${RELEASE_DOC} must include a Mermaid block`);
  assert.ok(
    hasBlock(text, [/07-engineering-standards\.md/, /Testing Strategy/i]),
    `.maestro/setup/${RELEASE_DOC} must reference the Testing Strategy in 07-engineering-standards.md`,
  );
});

test('the project setup INDEX.md names nine documents, 09-release-management.md and a Setup version 1.1.0 line', () => {
  const text = readOrFail(path.join(PROJECT_SETUP, 'INDEX.md'));
  assert.ok(text.includes(RELEASE_DOC), '.maestro/setup/INDEX.md must name 09-release-management.md');
  assert.ok(
    /\b(?:nine|9)\b(?:\s+\w+){0,3}\s+documents?\b/i.test(text),
    '.maestro/setup/INDEX.md must say the setup has nine documents',
  );
  assert.ok(
    !/\b(?:eight|8)\b(?:\s+\w+){0,3}\s+documents?\b/i.test(text),
    '.maestro/setup/INDEX.md must not still say eight documents',
  );
  assert.ok(
    /setup\s+version[^\n]*1\.1\.0/i.test(text),
    '.maestro/setup/INDEX.md must carry the Setup version 1.1.0 line',
  );
});

test('maestro setup check in the repository root exits 0 and discover --json reports a current setup', () => {
  withHome((home, env) => {
    const check = runCli(['setup', 'check'], { cwd: repoRoot, env });
    assert.strictEqual(
      check.status,
      0,
      `maestro setup check must exit 0 on the repository setup (stdout: ${check.stdout} stderr: ${check.stderr})`,
    );

    const discover = runCli(['setup', 'discover', '--json'], { cwd: repoRoot, env });
    assert.strictEqual(discover.status, 0, `maestro setup discover --json must exit 0 (stderr: ${discover.stderr})`);
    let data;
    try {
      data = JSON.parse(discover.stdout);
    } catch {
      assert.fail(`setup discover --json: stdout is not JSON: ${JSON.stringify(discover.stdout)}`);
    }
    assert.strictEqual(data.setup_version, '1.1.0', `discover setup_version must be 1.1.0: ${JSON.stringify(data.setup_version)}`);
    assert.strictEqual(data.setup_state, 'current', `discover setup_state must be "current": ${JSON.stringify(data.setup_state)}`);
    assert.strictEqual(data.outdated, false, `discover outdated must be false: ${JSON.stringify(data.outdated)}`);
    assert.deepStrictEqual(data.missing_docs, [], 'a current setup has no missing documents');
  });
});

test('the project manifest keeps ADR-001..ADR-007 accepted, brownfield-analysis.md and the documents 01..08', () => {
  const manifest = JSON.parse(readOrFail(path.join(PROJECT_SETUP, 'manifest.json')));
  const adrs = Array.isArray(manifest.adrs) ? manifest.adrs : [];
  for (let n = 1; n <= 7; n += 1) {
    const id = `ADR-${String(n).padStart(3, '0')}`;
    const entry = adrs.find((adr) => adr && adr.id === id);
    assert.ok(entry, `manifest.adrs must keep ${id}`);
    assert.strictEqual(String(entry.status).toLowerCase(), 'accepted', `${id} must stay accepted`);
  }
  assert.ok(
    fs.existsSync(path.join(PROJECT_SETUP, 'brownfield-analysis.md')),
    '.maestro/setup/brownfield-analysis.md must stay',
  );
  for (const doc of EXISTING_DOCS) {
    const file = path.join(PROJECT_SETUP, doc);
    assert.ok(fs.existsSync(file) && fs.statSync(file).isFile(), `.maestro/setup/${doc} must stay`);
  }
});

// ---------------------------------------------------------------------------
// The maestro-setup skill: version check, update path and decision files
// ---------------------------------------------------------------------------

test('skills/maestro-setup/SKILL.md documents the setup version check and the non-destructive update path', () => {
  const skill = readOrFail(path.join(SKILL_DIR, 'SKILL.md'));

  for (const marker of [
    'SETUP-VERSION',
    'setup_version',
    'SETUP_OUTDATED',
    'missing_docs',
    'SETUP_VERSION_NEWER',
    'SETUP_INVALID',
    'INDEX.md',
    '--force',
  ]) {
    assert.ok(skill.includes(marker), `skills/maestro-setup/SKILL.md must document ${marker}`);
  }
  assert.ok(/outdated/i.test(skill), 'skills/maestro-setup/SKILL.md must document the outdated state');
  assert.ok(
    hasBlock(skill, [/outdated/i, /\/maestro-setup/]),
    'skills/maestro-setup/SKILL.md must point an outdated setup at /maestro-setup',
  );
  assert.ok(
    hasBlock(skill, [/\bmissing\b/i, /\bonly\b/i, /document|file/i]),
    'skills/maestro-setup/SKILL.md must say the update adds the missing documents only',
  );
  assert.ok(
    hasBlock(skill, [/INDEX\.md/, /SETUP-VERSION/]),
    'skills/maestro-setup/SKILL.md must say the update refreshes INDEX.md and SETUP-VERSION',
  );
  assert.ok(
    hasBlock(skill, [/--force/, /\b(?:no|not|never|without|don'?t|do not)\b/i]),
    'skills/maestro-setup/SKILL.md must forbid --force / recreation during an update',
  );
});

test('skills/maestro-setup/SKILL.md documents the per-decision file path and the decision-before-ADRs order', () => {
  const skill = readOrFail(path.join(SKILL_DIR, 'SKILL.md'));
  assert.ok(skill.includes('.maestro/setup/decisions/'), 'SKILL.md must name .maestro/setup/decisions/');
  assert.ok(skill.includes('DECISION-NNN-'), 'SKILL.md must name DECISION-NNN-<slug>.md');
  assert.ok(skill.includes('DECISION.md'), 'SKILL.md must name the DECISION.md template');
  assert.ok(/Custom/.test(skill), 'SKILL.md must mention the Custom option');
  assert.ok(
    /(A\s*\/\s*B\s*\/\s*C|\bA,?\s+B,?\s+(?:and\s+)?C\b|\b(?:three|3)\b\s+(?:options?|choices?)\b)/i.test(skill),
    'SKILL.md must say each decision offers three options (A/B/C)',
  );
  assert.ok(
    hasBlock(skill, [/decisions\b|DECISION/, /\bbefore\b/i, /ADR/]),
    'SKILL.md must record that decision files come before adrs/ADR-*.md',
  );
});

test('skills/maestro-setup/templates/DECISION.md carries the decision fields and three options', () => {
  const text = readOrFail(path.join(TEMPLATES, 'DECISION.md'));
  assert.ok(hasSection(text, 'Decision'), 'templates/DECISION.md must carry "## Decision"');
  for (const letter of ['A', 'B', 'C']) {
    assert.ok(
      new RegExp(`^###\\s+${letter}\\b`, 'm').test(text),
      `templates/DECISION.md must carry the option heading "### ${letter}"`,
    );
  }
  assert.ok((text.match(/\bPros:/g) || []).length >= 3, 'templates/DECISION.md must carry Pros: for each of the three options');
  assert.ok((text.match(/\bCons:/g) || []).length >= 3, 'templates/DECISION.md must carry Cons: for each of the three options');
  for (const field of ['**Custom:**', '**Owner choice:**', '**Owner explanation:**', '**Status:**']) {
    assert.ok(text.includes(field), `templates/DECISION.md must carry ${field}`);
  }
});

test('skills/maestro-setup/templates/INDEX.md carries a variable Setup version line', () => {
  const text = readOrFail(path.join(TEMPLATES, 'INDEX.md'));
  assert.ok(text.includes('{{SETUP_VERSION}}'), 'templates/INDEX.md must carry the {{SETUP_VERSION}} variable');
  assert.ok(
    /^.*setup\s+version.*\{\{SETUP_VERSION\}\}.*$/im.test(text),
    'templates/INDEX.md must carry a Setup version line with {{SETUP_VERSION}}',
  );
});

// ---------------------------------------------------------------------------
// CLI docs and the root docs
// ---------------------------------------------------------------------------

test('references/cli.md documents SETUP-VERSION and the three setup version gates', () => {
  const text = readOrFail(path.join(repoRoot, 'references', 'cli.md'));
  for (const marker of ['SETUP-VERSION', 'SETUP_OUTDATED', 'SETUP_VERSION_NEWER', 'ARCHITECTURE_OUTDATED']) {
    assert.ok(text.includes(marker), `references/cli.md must document ${marker}`);
  }
});

test('root SKILL.md, README.md and README.ar.md mention the setup update through /maestro-setup', () => {
  for (const rel of ['SKILL.md', 'README.md', 'README.ar.md']) {
    const text = readOrFail(path.join(repoRoot, ...rel.split('/')));
    assert.ok(text.includes('/maestro-setup'), `${rel} must mention /maestro-setup`);
    assert.ok(
      hasBlock(text, [/outdated/i, /\/maestro-setup/]),
      `${rel} must mention the outdated setup update through /maestro-setup`,
    );
  }
});
