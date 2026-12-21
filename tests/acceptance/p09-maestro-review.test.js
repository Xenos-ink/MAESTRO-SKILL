'use strict';

// PHASE-07 p7t2 — acceptance tests for PHASE-09 (the maestro-review skill;
// decisions D-004, D-005 note, D-006). Written test-first: every test fails on
// the current code (no skills/maestro-review/, no `maestro findings`) and
// passes once phase 09 lands.
//
// Fixed contract under test (names, codes, headings and file names from
// PHASE-09 Scope; prose wording is not pinned):
//
//   Files       skills/maestro-review/SKILL.md opens with a `---` fenced block
//               setting `name: maestro-review` and a non-empty single-line
//               `description:` that covers Arabic requests (the word "Arabic"
//               or Arabic script). Templates skills/maestro-review/templates/
//               FINDING.md, INDEX.md, FIX-REQUEST.md.
//   Doctrine    The skill SKILL.md names the 8 review categories, file:line,
//               trigger scenario, the severity scale critical/high/medium/low,
//               read-only (never edits product code), the -d rule (subagents
//               stay native and read-only), `.maestro/review/`, INDEX.md,
//               F-NNN.md, FIX-REQUEST.md, and the hand-off to `/maestro` (the
//               command form: `/maestro` after a space, backtick or `(`, so
//               bin/maestro.js or skills/maestro/ do not count).
//   FINDING.md  template has the 10 PHASE-09 sections as `## <name>` headings:
//               Summary, Category, Severity, Where (file:line), How it happens,
//               Trigger scenario, Impact, Evidence/proof, Fix direction,
//               Verification for the fix.
//   INDEX.md    template has the table header row
//               `| id | severity | category | file:line | title |`.
//   Templates   are in the Fixture format below: a review folder filled from
//               them (FINDING.md section bodies replaced, INDEX.md table rows
//               replaced, FIX-REQUEST.md as is) passes `findings check`.
//   Validator   `maestro findings check <dir>` is stateless (no .maestro/
//               project needed, like `contract check`). Exit 0 on a good
//               folder; exit 3 with FINDING_INVALID on stderr for an F-NNN.md
//               missing a section (stderr names it), with no file:line, or a
//               severity outside the scale; exit 3 with
//               FINDINGS_INDEX_MISMATCH when INDEX.md and the F-files disagree
//               (a row without its file, a file without its row).
//   Fixture     the folder shape this file fixes (ASSUMPTION A1): one
//               `F-NNN.md` per finding, titled `# F-NNN <title>`, each of the
//               10 sections as a `## <name>` heading followed by its body;
//               the severity is the body of `## Severity`, the file:line is in
//               the body of `## Where (file:line)`; INDEX.md is a markdown
//               table `| id | severity | category | file:line | title |` with
//               one row per finding; FIX-REQUEST.md sits next to them.
//   Root skill  SKILL.md (the /maestro doctrine), section "The gated
//               lifecycle" (goal step), names `.maestro/review/` and
//               FIX-REQUEST.md; references/cli.md names `maestro findings
//               check`.
//   Link        `maestro link` (D-004) links skills/maestro-review into the
//               host skills folder next to `maestro`. Observable chosen
//               (ASSUMPTION A2): the owner's layout — the skill copy is the
//               real folder <temp HOME>/.agents/skills/maestro and the host
//               folder <temp HOME>/.claude/skills/maestro is a junction
//               (symlink on POSIX) to it. `node <copy>/bin/maestro.js link`
//               runs with a temp npm prefix and cache, and afterwards
//               <temp HOME>/.claude/skills/maestro-review/SKILL.md exists with
//               `name: maestro-review`. A link into the copy's own parent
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
const SKILL_DIR = path.join(repoRoot, 'skills', 'maestro-review');
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const TEMPLATES = path.join(SKILL_DIR, 'templates');

const FINDING_SECTIONS = [
  'Summary',
  'Category',
  'Severity',
  'Where (file:line)',
  'How it happens',
  'Trigger scenario',
  'Impact',
  'Evidence/proof',
  'Fix direction',
  'Verification for the fix',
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

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const hasSection = (text, name) => new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'm').test(text);

// The body of the `## <name>` section of a markdown text ('' when absent).
function sectionOf(text, name) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${escapeRe(name)}\\s*$`).test(l));
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

// ---------------------------------------------------------------------------
// Skill file and doctrine
// ---------------------------------------------------------------------------

test('skills/maestro-review/SKILL.md has frontmatter name maestro-review and a description covering Arabic', () => {
  const fm = frontmatter(readOrFail(SKILL_MD));
  assert.strictEqual(fm.name, 'maestro-review', 'frontmatter name must be maestro-review');
  assert.ok(fm.description && fm.description.length > 0, 'frontmatter description must be non-empty');
  assert.ok(/arabic|[؀-ۿ]/i.test(fm.description), `description must trigger on Arabic requests too: ${fm.description}`);
});

test('maestro-review doctrine names the 8 review categories', () => {
  const text = readOrFail(SKILL_MD);
  const categories = {
    'data leak': /data[- ]leak/i,
    'secrets / keys': /secret/i,
    'silent error': /silent error/i,
    'error exposing data': /errors? (that )?expos/i,
    security: /security/i,
    'optimization / performance': /performance/i,
    'bad practice': /bad (engineering )?practice/i,
    'logic breaking in a scenario': /logic/i,
  };
  for (const [name, re] of Object.entries(categories)) {
    assert.ok(re.test(text), `doctrine must name the category "${name}" (${re})`);
  }
});

test('maestro-review doctrine pins file:line, trigger scenario and the severity scale', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(text.includes('file:line'), 'doctrine must require file:line for every finding');
  assert.ok(/trigger scenario/i.test(text), 'doctrine must require a trigger scenario');
  for (const sev of ['critical', 'high', 'medium', 'low']) {
    assert.ok(new RegExp(`\\b${sev}\\b`).test(text), `severity scale must name ${sev}`);
  }
});

test('maestro-review doctrine is read-only and states the -d rule (subagents native, read-only)', () => {
  const text = readOrFail(SKILL_MD);
  assert.ok(/read-only/i.test(text), 'doctrine must say the review is read-only');
  assert.ok(/product code/i.test(text), 'doctrine must say it never edits product code');
  assert.ok(/(^|[\s`(])-d\b/m.test(text), 'doctrine must state the -d rule');
  assert.ok(/native/i.test(text), 'doctrine must say its subagents stay native under -d');
});

test('maestro-review doctrine names the output folder, its files and the hand-off to /maestro', () => {
  const text = readOrFail(SKILL_MD);
  for (const name of ['.maestro/review/', 'INDEX.md', 'F-NNN.md', 'FIX-REQUEST.md']) {
    assert.ok(text.includes(name), `doctrine must name ${name}`);
  }
  // The command form only: not the `/maestro` of bin/maestro.js or skills/maestro/.
  assert.ok(/(^|[\s`(])\/maestro(?![-\w./])/m.test(text), 'the hand-off must tell the user to run /maestro');
});

test('root SKILL.md reads .maestro/review/ FIX-REQUEST.md in the gated lifecycle; cli.md names findings check', () => {
  const root = readOrFail(path.join(repoRoot, 'SKILL.md'));
  const lifecycle = sectionOf(root, 'The gated lifecycle');
  assert.ok(lifecycle.length > 0, 'SKILL.md must keep its "## The gated lifecycle" section');
  assert.ok(lifecycle.includes('.maestro/review/'), 'the gated lifecycle (goal step) must name .maestro/review/');
  assert.ok(lifecycle.includes('FIX-REQUEST.md'), 'the gated lifecycle (goal step) must name FIX-REQUEST.md');
  const cli = readOrFail(path.join(repoRoot, 'references', 'cli.md'));
  assert.ok(cli.includes('maestro findings check'), 'references/cli.md must name `maestro findings check`');
});

// ---------------------------------------------------------------------------
// maestro findings check <dir>
// ---------------------------------------------------------------------------

const FINDINGS = [
  {
    id: 'F-001',
    severity: 'high',
    category: 'data leak',
    where: 'src/db.js:42',
    title: 'User rows logged in full',
  },
  {
    id: 'F-002',
    severity: 'medium',
    category: 'silent error',
    where: 'src/api.js:17',
    title: 'Write failure swallowed',
  },
];

function findingBody(f, { severity, where } = {}) {
  return {
    Summary: `${f.title}.`,
    Category: f.category,
    Severity: severity === undefined ? f.severity : severity,
    'Where (file:line)': where === undefined ? `\`${f.where}\`` : where,
    'How it happens': 'The handler passes the whole row object to console.log.',
    'Trigger scenario': 'A user signs in; the access log then holds the password hash.',
    Impact: 'Anyone with log access reads password hashes.',
    'Evidence/proof': `Line ${f.where} calls console.log(row).`,
    'Fix direction': 'Log the user id only.',
    'Verification for the fix': 'A test signs in and asserts the log holds no hash.',
  };
}

function findingText(f, { omit, severity, where } = {}) {
  const body = findingBody(f, { severity, where });
  const parts = [`# ${f.id} ${f.title}`, ''];
  for (const name of FINDING_SECTIONS) {
    if (name === omit) continue;
    parts.push(`## ${name}`, '', body[name], '');
  }
  return parts.join('\n');
}

function indexText(rows) {
  const lines = [
    '# Review findings',
    '',
    '| id | severity | category | file:line | title |',
    '|---|---|---|---|---|',
    ...rows.map((f) => `| ${f.id} | ${f.severity} | ${f.category} | ${f.where} | ${f.title} |`),
  ];
  return `${lines.join('\n')}\n`;
}

// A review folder .maestro/review/20261129-1200/ in a fresh temp project.
// mutate(files) may change the map {name: text} (delete or replace entries).
function writeReviewFolder(mutate) {
  const cwd = mkProject();
  const dir = path.join(cwd, '.maestro', 'review', '20261129-1200');
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    'INDEX.md': indexText(FINDINGS),
    'FIX-REQUEST.md': '# Fix request\n\nFix F-001 and F-002 listed in INDEX.md. Run /maestro.\n',
  };
  for (const f of FINDINGS) files[`${f.id}.md`] = findingText(f);
  if (mutate) mutate(files);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return { cwd, dir };
}

function findingsCheck(mutate) {
  const { cwd, dir } = writeReviewFolder(mutate);
  return withHome((home, env) => runCli(['findings', 'check', dir], { cwd, env }));
}

function assertRefused(res, code, extra) {
  assert.strictEqual(res.status, 3, `exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `stderr must carry ${code}: ${res.stderr}`);
  if (extra) assert.ok(res.stderr.includes(extra), `stderr must name "${extra}": ${res.stderr}`);
}

test('findings check: a good review folder exits 0 (positive control)', () => {
  const res = findingsCheck();
  assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

test('findings check: a finding missing a section is refused FINDING_INVALID naming the section', () => {
  const res = findingsCheck((files) => {
    files['F-002.md'] = findingText(FINDINGS[1], { omit: 'Trigger scenario' });
  });
  assertRefused(res, 'FINDING_INVALID', 'Trigger scenario');
});

test('findings check: a finding without a file:line is refused FINDING_INVALID', () => {
  const res = findingsCheck((files) => {
    files['F-001.md'] = findingText(FINDINGS[0], { where: 'Somewhere in the database module.' });
  });
  assertRefused(res, 'FINDING_INVALID');
});

test('findings check: a severity outside critical/high/medium/low is refused FINDING_INVALID', () => {
  const res = findingsCheck((files) => {
    files['F-001.md'] = findingText(FINDINGS[0], { severity: 'severe' });
  });
  assertRefused(res, 'FINDING_INVALID');
});

test('findings check: an INDEX.md row without its F-file is refused FINDINGS_INDEX_MISMATCH', () => {
  const res = findingsCheck((files) => {
    delete files['F-002.md'];
  });
  assertRefused(res, 'FINDINGS_INDEX_MISMATCH');
});

test('findings check: an F-file missing from INDEX.md is refused FINDINGS_INDEX_MISMATCH', () => {
  const res = findingsCheck((files) => {
    files['INDEX.md'] = indexText([FINDINGS[0]]);
  });
  assertRefused(res, 'FINDINGS_INDEX_MISMATCH');
});

// ---------------------------------------------------------------------------
// The templates are in the format findings check parses (A1)
// ---------------------------------------------------------------------------

// FINDING.md filled in: the template's lines are kept; its first `# ` line
// becomes the finding title and the body of each of the 10 `## <section>`
// headings is replaced by the fixture body.
function fillFinding(template, f) {
  const body = findingBody(f);
  const out = [];
  let skipping = false;
  let titled = false;
  for (const line of template.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      out.push(line);
      skipping = Object.prototype.hasOwnProperty.call(body, h[1]);
      if (skipping) out.push('', body[h[1]], '');
      continue;
    }
    if (skipping) continue;
    if (!titled && /^#\s/.test(line)) {
      out.push(`# ${f.id} ${f.title}`);
      titled = true;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

// INDEX.md filled in: the template's table rows after the separator line are
// replaced by one row per finding; the rest of the template is kept.
function fillIndex(template, rows) {
  const lines = template.split(/\r?\n/);
  const sep = lines.findIndex((l) => /^\|\s*:?-{3,}/.test(l));
  assert.ok(sep > 0, 'templates/INDEX.md must hold a markdown table with a |---| separator line');
  const after = lines.slice(sep + 1);
  const end = after.findIndex((l) => !/^\|/.test(l));
  return [
    ...lines.slice(0, sep + 1),
    ...rows.map((f) => `| ${f.id} | ${f.severity} | ${f.category} | ${f.where} | ${f.title} |`),
    ...(end === -1 ? [] : after.slice(end)),
  ].join('\n');
}

test('maestro-review templates are in the findings check format: a folder filled from them exits 0', () => {
  const finding = readOrFail(path.join(TEMPLATES, 'FINDING.md'));
  for (const name of FINDING_SECTIONS) {
    assert.ok(hasSection(finding, name), `templates/FINDING.md must have the heading "## ${name}"`);
  }
  const index = readOrFail(path.join(TEMPLATES, 'INDEX.md'));
  assert.ok(
    /^\|\s*id\s*\|\s*severity\s*\|\s*category\s*\|\s*file:line\s*\|\s*title\s*\|/im.test(index),
    'templates/INDEX.md must have the header row | id | severity | category | file:line | title |',
  );
  const fix = readOrFail(path.join(TEMPLATES, 'FIX-REQUEST.md'));
  assert.ok(fix.trim().length > 0, 'templates/FIX-REQUEST.md must not be empty');
  const res = findingsCheck((files) => {
    files['INDEX.md'] = fillIndex(index, FINDINGS);
    files['FIX-REQUEST.md'] = fix;
    for (const f of FINDINGS) files[`${f.id}.md`] = fillFinding(finding, f);
  });
  assert.strictEqual(res.status, 0, `a folder filled from the templates must pass findings check (stdout: ${res.stdout} stderr: ${res.stderr})`);
});

// ---------------------------------------------------------------------------
// maestro link links skills/maestro-review next to maestro (D-004)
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

test('maestro link links skills/maestro-review into the host skills folder next to maestro', { timeout: 240_000 }, (t) => {
  if (!npmAvailable()) {
    t.skip('npm is not available; cannot exercise maestro link');
    return;
  }
  withHome((maestroHome, baseEnv) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-p09-link-'));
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
      const linked = path.join(skillsDir, 'maestro-review', 'SKILL.md');
      assert.ok(fs.existsSync(linked), `maestro link must make ${linked} available next to maestro`);
      assert.strictEqual(frontmatter(fs.readFileSync(linked, 'utf8')).name, 'maestro-review');
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // A locked temp dir must not fail the test.
      }
    }
  });
});
