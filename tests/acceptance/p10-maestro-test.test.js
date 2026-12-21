'use strict';

// PHASE-07 p7t2 — acceptance tests for PHASE-10 (the maestro-test skill;
// decisions D-004, D-005, D-006, D-007). Written test-first: every test fails
// on the current code (no skills/maestro-test/, no `maestro testplan`) and
// passes once phase 10 lands.
//
// Fixed contract under test (names, codes, headings and file names from
// PHASE-10 Scope; prose wording is not pinned):
//
//   Files       skills/maestro-test/SKILL.md opens with a `---` fenced block
//               setting `name: maestro-test` and a non-empty single-line
//               `description:` that covers Arabic requests (the word "Arabic"
//               or Arabic script). Templates skills/maestro-test/templates/
//               TEST-PLAN.md, SCENARIO.md, MANUAL.md, REPORT.md.
//   Doctrine    The skill SKILL.md names the three categories Automated, UI,
//               Manual; scenario ids S-NNN; the gated lifecycle with
//               delegated, independently reviewed tasks for writing tests;
//               the -d rule (CLI implementer with -d, native subagents
//               otherwise); UI tool detection (a browser driver such as
//               Playwright) with fallback to Manual; `.maestro/test/`,
//               TEST-PLAN.md, AUTOMATED.md, UI.md, MANUAL.md, REPORT.md.
//   SCENARIO.md template is in the Fixture format below: a `## S-NNN <title>`
//               heading and a `**<Field>:**` line for each of ID, Category,
//               Path / entry point, Preconditions, Test data, Steps, Expected
//               result (the label may read `Expected result (exact)`),
//               Evidence, Status.
//   Templates   a TEST-PLAN.md filled from them (TEST-PLAN.md up to its first
//               `## S-` heading, then three scenarios filled from SCENARIO.md:
//               label lines get values, the template's Steps list lines are
//               replaced) passes `testplan check`; MANUAL.md and REPORT.md
//               exist and are non-empty.
//   Validator   `maestro testplan check <file>` is stateless (no .maestro/
//               project needed, like `contract check`). Exit 0 on a good plan;
//               exit 3 with TESTPLAN_INVALID on stderr for a scenario missing
//               a field (stderr names it), an unknown category, or a
//               non-specific expected result (empty, "works", "ok").
//   Fixture     the plan shape this file fixes (ASSUMPTION A1): one block per
//               scenario headed `## S-NNN <title>`, each field on its own
//               `**<Field>:** <value>` line with the SCENARIO.md field names
//               (the hand-written fixtures use `Expected result`; a template
//               may use `Expected result (exact)`, so the validator accepts
//               both labels), Steps as a numbered list under
//               `**Steps:**`; Category one of Automated, UI, Manual.
//   Root refs   references/cli.md names `maestro testplan check`.
//   Link        `maestro link` (D-004) links skills/maestro-test into the host
//               skills folder next to `maestro`. Observable chosen
//               (ASSUMPTION A2): the owner's layout — the skill copy is the
//               real folder <temp HOME>/.agents/skills/maestro and the host
//               folder <temp HOME>/.claude/skills/maestro is a junction
//               (symlink on POSIX) to it. `node <copy>/bin/maestro.js link`
//               runs with a temp npm prefix and cache, and afterwards
//               <temp HOME>/.claude/skills/maestro-test/SKILL.md exists with
//               `name: maestro-test`. A link into the copy's own parent
//               (.agents/skills) does not satisfy it; a symlink, a junction or
//               a copy in the host folder all do.
//
// Isolation (tests/fixtures/README.md rules): temp dirs, temp MAESTRO_HOME,
// temp HOME/USERPROFILE, temp npm prefix and cache, every inherited
// npm_config_* key and session marker stripped, CLAUDE_CONFIG_DIR and
// CODEX_HOME removed and XDG_CONFIG_HOME set under the temp home; no network
// (npm link of a local folder is offline). The link test skips with a message when npm
// cannot run, as tests/link-paths.test.js does.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const isWindows = process.platform === 'win32';
const SKILL_DIR = path.join(repoRoot, 'skills', 'maestro-test');
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const TEMPLATES = path.join(SKILL_DIR, 'templates');

const SCENARIO_FIELDS = [
  'ID',
  'Category',
  'Path / entry point',
  'Preconditions',
  'Test data',
  'Steps',
  'Expected result',
  'Evidence',
  'Status',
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
  return fields;
}

// ---------------------------------------------------------------------------
// Skill file and doctrine
// ---------------------------------------------------------------------------

test('skills/maestro-test/SKILL.md has frontmatter name maestro-test and a description covering Arabic', () => {
  const fm = frontmatter(readOrFail(SKILL_MD));
  assert.strictEqual(fm.name, 'maestro-test', 'frontmatter name must be maestro-test');
  assert.ok(fm.description && fm.description.length > 0, 'frontmatter description must be non-empty');
  assert.ok(/arabic|[؀-ۿ]/i.test(fm.description), `description must trigger on Arabic requests too: ${fm.description}`);
});

test('maestro-test doctrine names the three categories and the S-NNN scenario ids', () => {
  const text = readOrFail(SKILL_MD);
  for (const cat of ['Automated', 'UI', 'Manual']) {
    assert.ok(new RegExp(`\\b${cat}\\b`).test(text), `doctrine must name the category ${cat}`);
  }
  assert.ok(text.includes('S-NNN'), 'doctrine must name the scenario ids S-NNN');
});

test('maestro-test doctrine: gated lifecycle, delegated independently reviewed test writing, the -d rule', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/gated lifecycle/i.test(text), 'doctrine must run the gated lifecycle for writing tests');
  assert.ok(/delegat/i.test(text), 'doctrine must delegate the test-writing tasks');
  assert.ok(/independent/i.test(text) && /review/i.test(text), 'doctrine must have each task independently reviewed');
  assert.ok(/(^|[\s`(])-d\b/m.test(text), 'doctrine must state the -d rule');
  assert.ok(/CLI implementer/i.test(text), 'with -d the coding goes to the CLI implementer');
  assert.ok(/native/i.test(text), 'without -d native subagents write the tests');
});

test('maestro-test doctrine: UI tool detection with fallback to Manual', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/detect/i.test(text), 'doctrine must detect the available UI tools');
  assert.ok(/Playwright|browser/i.test(text), 'doctrine must name a browser driver for web UIs');
  assert.ok(/Manual/.test(text), 'a scenario it cannot drive moves to Manual');
});

test('maestro-test doctrine names the output folder and its files', () => {
  const text = readOrFail(SKILL_MD);
  for (const name of ['.maestro/test/', 'TEST-PLAN.md', 'AUTOMATED.md', 'UI.md', 'MANUAL.md', 'REPORT.md']) {
    assert.ok(text.includes(name), `doctrine must name ${name}`);
  }
});

test('references/cli.md names maestro testplan check', () => {
  const cli = readOrFail(path.join(repoRoot, 'references', 'cli.md'));
  assert.ok(cli.includes('maestro testplan check'), 'references/cli.md must name `maestro testplan check`');
});

// ---------------------------------------------------------------------------
// maestro testplan check <file>
// ---------------------------------------------------------------------------

const SCENARIOS = [
  {
    ID: 'S-001',
    title: 'Login with a valid password',
    Category: 'Automated',
    'Path / entry point': '`src/auth.js` login()',
    Preconditions: 'A user alice exists with password correct-horse.',
    'Test data': 'user alice, password correct-horse',
    Steps: ['Call login("alice", "correct-horse").'],
    'Expected result': 'Returns { ok: true, user: "alice" } and writes no line to errors.log.',
    Evidence: 'Output of `node --test tests/auth.test.js`.',
    Status: 'pending',
  },
  {
    ID: 'S-002',
    title: 'Login form shows the wrong-password message',
    Category: 'UI',
    'Path / entry point': '/login page',
    Preconditions: 'The dev server runs on http://localhost:3000.',
    'Test data': 'user alice, password wrong',
    Steps: ['Open /login.', 'Type alice and wrong.', 'Press Sign in.'],
    'Expected result': 'The red banner reads "Wrong user name or password." and the URL stays /login.',
    Evidence: 'Screenshot evidence/S-002.png.',
    Status: 'pending',
  },
  {
    ID: 'S-003',
    title: 'Password reset mail arrives',
    Category: 'Manual',
    'Path / entry point': '/reset page',
    Preconditions: 'A real mailbox for alice.',
    'Test data': 'alice@example.com',
    Steps: ['Open /reset.', 'Submit alice@example.com.', 'Open the mailbox.'],
    'Expected result': 'Within 2 minutes one mail titled "Reset your password" with a link to /reset/<token> arrives.',
    Evidence: 'The user pastes the mail subject into REPORT.md.',
    Status: 'pending',
  },
];

function scenarioText(s, { omit, overrides = {} } = {}) {
  const v = { ...s, ...overrides };
  const lines = [`## ${v.ID} ${v.title}`, ''];
  for (const field of SCENARIO_FIELDS) {
    if (field === omit) continue;
    if (field === 'Steps') {
      lines.push('**Steps:**');
      v.Steps.forEach((step, i) => lines.push(`${i + 1}. ${step}`));
    } else {
      lines.push(`**${field}:** ${v[field]}`.trimEnd());
    }
  }
  lines.push('');
  return lines.join('\n');
}

// TEST-PLAN.md text written at .maestro/test/20261129-1200/ in a fresh temp
// project and checked.
function checkPlanText(text) {
  const cwd = mkProject();
  const dir = path.join(cwd, '.maestro', 'test', '20261129-1200');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'TEST-PLAN.md');
  fs.writeFileSync(file, text);
  return withHome((home, env) => runCli(['testplan', 'check', file], { cwd, env }));
}

// change(index) returns options for scenarioText of that scenario.
function testplanCheck(change = () => ({})) {
  const blocks = SCENARIOS.map((s, i) => scenarioText(s, change(i)));
  return checkPlanText(`# Test plan\n\n${blocks.join('\n')}`);
}

function assertInvalid(res, extra) {
  assert.strictEqual(res.status, 3, `exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes('TESTPLAN_INVALID'), `stderr must carry TESTPLAN_INVALID: ${res.stderr}`);
  if (extra) assert.ok(res.stderr.includes(extra), `stderr must name "${extra}": ${res.stderr}`);
}

test('testplan check: a good plan with Automated, UI and Manual scenarios exits 0 (positive control)', () => {
  const res = testplanCheck();
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

test('testplan check: a scenario missing a field is refused TESTPLAN_INVALID naming the field', () => {
  const res = testplanCheck((i) => (i === 1 ? { omit: 'Test data' } : {}));
  assertInvalid(res, 'Test data');
});

test('testplan check: an unknown category is refused TESTPLAN_INVALID', () => {
  const res = testplanCheck((i) => (i === 0 ? { overrides: { Category: 'Integration' } } : {}));
  assertInvalid(res);
});

for (const vague of ['', 'works', 'ok']) {
  test(`testplan check: a non-specific expected result (${JSON.stringify(vague)}) is refused TESTPLAN_INVALID`, () => {
    const res = testplanCheck((i) => (i === 2 ? { overrides: { 'Expected result': vague } } : {}));
    assertInvalid(res);
  });
}

// ---------------------------------------------------------------------------
// The templates are in the format testplan check parses (A1)
// ---------------------------------------------------------------------------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// A field label line `**<Field>:**`; Expected result may read `Expected result (exact)`.
const labelRe = (field) => new RegExp(`^\\*\\*(${escapeRe(field)}(?: \\(exact\\))?):\\*\\*`);

// SCENARIO.md filled in: the template's lines are kept; its `## S-...`
// heading becomes the scenario heading, each field label line gets the
// fixture value (the template's label kept), and the template's own list
// lines under Steps are replaced by the fixture steps.
function fillScenario(template, s) {
  const out = [];
  let inSteps = false;
  for (const line of template.split(/\r?\n/)) {
    if (/^##\s+S-/.test(line)) {
      out.push(`## ${s.ID} ${s.title}`);
      inSteps = false;
      continue;
    }
    const field = SCENARIO_FIELDS.find((f) => labelRe(f).test(line));
    if (field) {
      const label = labelRe(field).exec(line)[1];
      inSteps = field === 'Steps';
      if (inSteps) {
        out.push(`**${label}:**`);
        s.Steps.forEach((step, i) => out.push(`${i + 1}. ${step}`));
      } else {
        out.push(`**${label}:** ${s[field]}`);
      }
      continue;
    }
    if (inSteps && /^\s*(\d+\.|[-*])\s/.test(line)) continue;
    inSteps = false;
    out.push(line);
  }
  return out.join('\n');
}

test('maestro-test templates are in the testplan check format: a plan filled from them exits 0', () => {
  for (const name of ['MANUAL.md', 'REPORT.md']) {
    assert.ok(readOrFail(path.join(TEMPLATES, name)).trim().length > 0, `templates/${name} must not be empty`);
  }
  const plan = readOrFail(path.join(TEMPLATES, 'TEST-PLAN.md'));
  assert.ok(plan.trim().length > 0, 'templates/TEST-PLAN.md must not be empty');
  const scenario = readOrFail(path.join(TEMPLATES, 'SCENARIO.md'));
  assert.ok(/^##\s+S-NNN\b/m.test(scenario), 'templates/SCENARIO.md must head the scenario with `## S-NNN <title>`');
  for (const field of SCENARIO_FIELDS) {
    assert.ok(
      scenario.split(/\r?\n/).some((l) => labelRe(field).test(l)),
      `templates/SCENARIO.md must have the field line **${field}:**`,
    );
  }
  // TEST-PLAN.md template up to its first scenario heading, then the three
  // scenarios filled from SCENARIO.md.
  const lines = plan.split(/\r?\n/);
  const first = lines.findIndex((l) => /^##\s+S-/.test(l));
  const preamble = (first === -1 ? lines : lines.slice(0, first)).join('\n');
  const text = `${preamble}\n\n${SCENARIOS.map((s) => fillScenario(scenario, s)).join('\n\n')}\n`;
  const res = checkPlanText(text);
  assert.strictEqual(res.status, 0, `a plan filled from the templates must pass testplan check (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

// ---------------------------------------------------------------------------
// maestro link links skills/maestro-test next to maestro (D-004)
// ---------------------------------------------------------------------------

// Host config locations a link implementation may honour; never the real ones.
const HOST_CONFIG_VARS = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME']);

// withHome's env minus the host config locations and every inherited
// npm_config_* key (under `npm test` npm exports the REAL global prefix).
// The session markers are already gone: withHome drops them with the shared
// list in tests/helpers.js, which knows the Kimi Code markers too.
function hostAndNpmFree(baseEnv) {
  const out = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase();
    if (HOST_CONFIG_VARS.has(upper) || /^npm_config_/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

// cmd.exe searches at most 8191 characters of PATH, and an agent session's
// PATH repeats itself, so the copy that reaches the test is often longer:
// npm then disappears ("not recognized as an internal or external command").
// The dedup happens in this test process only — the first occurrence of every
// PATH entry is kept, in order — and the link child inherits the shorter PATH.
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

// The skill folder as an install has it: the repo minus .git, .maestro,
// node_modules and tests.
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

test('maestro link links skills/maestro-test into the host skills folder next to maestro', { timeout: 240_000 }, (t) => {
  if (!npmAvailable()) {
    t.skip('npm is not available; cannot exercise maestro link');
    return;
  }
  withHome((maestroHome, baseEnv) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-p10-link-'));
    try {
      // The owner's layout: the real copy in ~/.agents/skills/maestro and the
      // host folder ~/.claude/skills/maestro pointing at it.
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
      const linked = path.join(skillsDir, 'maestro-test', 'SKILL.md');
      assert.ok(fs.existsSync(linked), `maestro link must make ${linked} available next to maestro`);
      assert.strictEqual(frontmatter(fs.readFileSync(linked, 'utf8')).name, 'maestro-test');
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // A locked temp dir must not fail the test.
      }
    }
  });
});
