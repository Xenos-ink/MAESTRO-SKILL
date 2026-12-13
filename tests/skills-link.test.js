'use strict';

// 09-p9t2 regressions for `maestro link` / `maestro unlink` / uninstall:
//   M2  the bundled skills are linked even when npm redacts the prefix;
//   L5  no sibling is created next to a clone outside a skills folder;
//   L6  unlinking a bundled skill removes only the link, never its target;
//   L7  relinking never loses a file a user added inside a marked copy;
//   L8  the uninstall plan names the bundled-skill links.
//
// Isolation (tests/fixtures/README.md): temp dirs, a temp HOME and a temp npm
// prefix/cache; every inherited npm_config_* key and the agent-session markers
// are stripped; no network (npm link of a local folder is offline).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const linkModule = require('../lib/commands/link.js');

const repoRoot = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `maestro-${label}-`));
}

function rmTemp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A locked temp dir must not fail the test.
  }
}

// A minimal skill folder: package.json, VERSION, SKILL.md and bin/maestro.js.
function fakeSkill(root) {
  const skill = path.join(root, 'skill');
  fs.mkdirSync(path.join(skill, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(skill, 'package.json'), `${JSON.stringify({ name: 'maestro-skill' })}\n`);
  fs.writeFileSync(path.join(skill, 'VERSION'), '0.0.0-test\n');
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: maestro\n---\n');
  fs.writeFileSync(path.join(skill, 'bin', 'maestro.js'), '#!/usr/bin/env node\n');
  return skill;
}

function fakeBundled(skill, name) {
  const dir = path.join(skill, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  fs.writeFileSync(path.join(dir, 'content.txt'), `${name} content\n`);
  return dir;
}

// <home>/.claude/skills/maestro -> skill (the owner's layout).
function hostLayout(tmp, skill) {
  const dir = path.join(tmp, 'home', '.claude', 'skills');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(skill, path.join(dir, 'maestro'), isWindows ? 'junction' : 'dir');
  return dir;
}

const envOf = (home) => ({ HOME: home, USERPROFILE: home });

// A managed copy exactly as linkOne writes it: the files plus a marker whose
// manifest records each file's sha256.
function manifestOf(root) {
  const files = {};
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, childRel);
      else if (entry.isFile()) files[childRel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(root, '');
  return files;
}

function managedCopy(source, dest) {
  fs.cpSync(source, dest, { recursive: true });
  const marker = { source, files: manifestOf(dest) };
  fs.writeFileSync(path.join(dest, '.maestro-managed'), `${JSON.stringify(marker, null, 2)}\n`);
}

test('linkSkills does not create a sibling next to a clone outside a skills folder (L5)', () => {
  const tmp = tempDir('link-l5');
  try {
    const skill = fakeSkill(path.join(tmp, 'src'));
    fakeBundled(skill, 'maestro-review');
    const dir = hostLayout(tmp, skill);
    linkModule.linkSkills(skill, envOf(path.join(tmp, 'home')), tmp);
    assert.ok(
      !fs.existsSync(path.join(tmp, 'src', 'maestro-review')),
      'the parent of ~/src/maestro must not gain a maestro-review folder',
    );
    assert.ok(fs.existsSync(path.join(dir, 'maestro-review', 'SKILL.md')), 'the host skills folder gets the link');
  } finally {
    rmTemp(tmp);
  }
});

test('a relink refuses a marked copy that holds a user file and keeps the file (L7)', () => {
  const tmp = tempDir('link-l7');
  try {
    const skill = fakeSkill(tmp);
    const target = fakeBundled(skill, 'maestro-review');
    const dir = hostLayout(tmp, skill);
    const copy = path.join(dir, 'maestro-review');
    fs.cpSync(target, copy, { recursive: true });
    fs.writeFileSync(path.join(copy, '.maestro-managed'), `${JSON.stringify({ source: target })}\n`);
    fs.writeFileSync(path.join(copy, 'user-note.md'), 'keep me\n');

    const first = linkModule.linkSkills(skill, envOf(path.join(tmp, 'home')), tmp).find((r) => r.name === 'maestro-review');
    assert.strictEqual(first.state, 'exists', `an edited managed copy must be refused: ${JSON.stringify(first)}`);
    assert.strictEqual(fs.readFileSync(path.join(copy, 'user-note.md'), 'utf8'), 'keep me\n', 'the user file survives');

    // A marked copy that is still exactly the source may be replaced.
    fs.rmSync(path.join(copy, 'user-note.md'));
    const second = linkModule.linkSkills(skill, envOf(path.join(tmp, 'home')), tmp).find((r) => r.name === 'maestro-review');
    assert.strictEqual(second.state, 'linked', `an untouched copy may become a link: ${JSON.stringify(second)}`);
    assert.ok(fs.existsSync(path.join(dir, 'maestro-review', 'SKILL.md')));
  } finally {
    rmTemp(tmp);
  }
});

test('an untouched copied skill is refreshed after its source changes (P1)', () => {
  const tmp = tempDir('link-p1');
  try {
    const skill = fakeSkill(tmp);
    const target = fakeBundled(skill, 'maestro-review');
    const dir = hostLayout(tmp, skill);
    const copy = path.join(dir, 'maestro-review');

    // Force the copy fallback: links are refused.
    const realSymlink = fs.symlinkSync;
    fs.symlinkSync = () => {
      const err = new Error('links refused');
      err.code = 'EPERM';
      throw err;
    };
    let first;
    try {
      first = linkModule.linkSkills(skill, envOf(path.join(tmp, 'home')), tmp).find((r) => r.name === 'maestro-review');
    } finally {
      fs.symlinkSync = realSymlink;
    }
    assert.strictEqual(first.state, 'copied', `the fallback must copy: ${JSON.stringify(first)}`);
    const marker = JSON.parse(fs.readFileSync(path.join(copy, '.maestro-managed'), 'utf8'));
    assert.ok(marker.files && marker.files['SKILL.md'], 'the marker must record a sha256 manifest');

    // An update changed the bundled source: the untouched copy is stale but
    // still recognisable, and the next link refreshes it.
    fs.writeFileSync(path.join(target, 'content.txt'), 'changed content\n');
    const stale = linkModule.skillsState(skill, envOf(path.join(tmp, 'home')), tmp).find((s) => s.name === 'maestro-review');
    assert.strictEqual(stale.state, 'copied (stale)', `doctor must report a stale copy: ${JSON.stringify(stale)}`);

    const second = linkModule.linkSkills(skill, envOf(path.join(tmp, 'home')), tmp).find((r) => r.name === 'maestro-review');
    assert.ok(second.state === 'linked' || second.state === 'copied', `the untouched copy may be replaced: ${JSON.stringify(second)}`);
    assert.strictEqual(fs.readFileSync(path.join(copy, 'content.txt'), 'utf8'), 'changed content\n', 'the copy must carry the new source');
  } finally {
    rmTemp(tmp);
  }
});

test('unlinkSkills keeps user files in a managed copy and removes only unchanged files (P6)', () => {
  const tmp = tempDir('link-p6');
  try {
    const skill = fakeSkill(tmp);
    const target = fakeBundled(skill, 'maestro-review');
    const dir = hostLayout(tmp, skill);
    const copy = path.join(dir, 'maestro-review');
    managedCopy(target, copy);
    fs.writeFileSync(path.join(copy, 'user-note.md'), 'keep me\n');
    fs.writeFileSync(path.join(copy, 'content.txt'), 'user changed\n');

    const results = linkModule.unlinkSkills(skill, envOf(path.join(tmp, 'home')), tmp);
    const result = results.find((r) => r.name === 'maestro-review');
    assert.strictEqual(result.state, 'kept', `a touched copy must be kept: ${JSON.stringify(result)}`);
    assert.match(result.detail, /user-note\.md/, `the report must name the kept file: ${result.detail}`);
    assert.strictEqual(fs.readFileSync(path.join(copy, 'user-note.md'), 'utf8'), 'keep me\n', 'the user file survives');
    assert.strictEqual(fs.readFileSync(path.join(copy, 'content.txt'), 'utf8'), 'user changed\n', 'the changed file survives');
    assert.ok(!fs.existsSync(path.join(copy, 'SKILL.md')), 'the unchanged managed file is removed');
  } finally {
    rmTemp(tmp);
  }
});

test('unlinkSkills removes a fully managed untouched copy (P6)', () => {
  const tmp = tempDir('link-p6-clean');
  try {
    const skill = fakeSkill(tmp);
    const target = fakeBundled(skill, 'maestro-review');
    const dir = hostLayout(tmp, skill);
    const copy = path.join(dir, 'maestro-review');
    managedCopy(target, copy);

    const result = linkModule.unlinkSkills(skill, envOf(path.join(tmp, 'home')), tmp).find((r) => r.name === 'maestro-review');
    assert.strictEqual(result.state, 'removed', `an untouched copy must be removed: ${JSON.stringify(result)}`);
    assert.ok(!fs.existsSync(copy), 'the copy is gone');
  } finally {
    rmTemp(tmp);
  }
});

test('unlinkSkills removes only the link and never the bundled skill target (L6)', () => {
  const tmp = tempDir('link-l6');
  try {
    const skill = fakeSkill(tmp);
    const target = fakeBundled(skill, 'maestro-review');
    const dir = hostLayout(tmp, skill);
    linkModule.linkSkills(skill, envOf(path.join(tmp, 'home')), tmp);
    assert.ok(fs.existsSync(path.join(dir, 'maestro-review')), 'precondition: the link exists');

    const results = linkModule.unlinkSkills(skill, envOf(path.join(tmp, 'home')), tmp);
    assert.ok(!fs.existsSync(path.join(dir, 'maestro-review')), 'the link is removed');
    assert.strictEqual(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8').includes('name: maestro-review'), true);
  } finally {
    rmTemp(tmp);
  }
});

// The M2 regression stubs lib/core/run.js in a child process: npm is replaced
// by a fake that reports a redacted global prefix, so the redacted-prefix
// branch runs deterministically without touching any real npm prefix.
test('maestro link still links the bundled skills when npm redacts the prefix (M2)', () => {
  const tmp = tempDir('link-m2');
  try {
    const skill = fakeSkill(tmp);
    fakeBundled(skill, 'maestro-review');
    fakeBundled(skill, 'maestro-test');
    const home = path.join(tmp, 'home');
    const skillsDir = hostLayout(tmp, skill);
    const runPath = path.join(repoRoot, 'lib', 'core', 'run.js');
    const linkPath = path.join(repoRoot, 'lib', 'commands', 'link.js');
    const script = [
      "'use strict';",
      `const runPath = ${JSON.stringify(runPath)};`,
      'require.cache[runPath] = {',
      '  id: runPath,',
      '  filename: runPath,',
      '  loaded: true,',
      '  exports: {',
      '    runProgram(program, args) {',
      "      if (program === 'npm' && args[0] === 'link') return { ok: true, status: 0, stdout: '', stderr: '', detail: '' };",
      "      if (program === 'npm' && args[0] === 'prefix') return { ok: true, status: 0, stdout: '/tmp/***/npm\\n', stderr: '', detail: '' };",
      "      return { ok: false, status: 1, stdout: '', stderr: '', detail: 'unexpected program' };",
      '    },',
      '  },',
      '};',
      `const { link } = require(${JSON.stringify(linkPath)});`,
      'process.stdout.write(JSON.stringify(link(process.argv[2], { HOME: process.argv[3], USERPROFILE: process.argv[3] })));',
    ].join('\n');
    const scriptFile = path.join(tmp, 'probe.js');
    fs.writeFileSync(scriptFile, `${script}\n`);
    const res = spawnSync(process.execPath, [scriptFile, skill, home], {
      cwd: tmp,
      encoding: 'utf8',
      input: '',
      timeout: 60_000,
    });
    assert.strictEqual(res.status, 0, `probe must exit 0: ${res.stderr} ${res.stdout}`);
    const result = JSON.parse(res.stdout);
    assert.strictEqual(result.ok, true, `link must succeed on the redacted-prefix path: ${res.stdout}`);
    assert.match(result.warning || '', /redact/i, `the result must warn about the redacted prefix: ${res.stdout}`);
    for (const name of ['maestro-review', 'maestro-test']) {
      const file = path.join(skillsDir, name, 'SKILL.md');
      assert.ok(fs.existsSync(file), `${name} must be linked on the redacted-prefix path (${file})`);
      assert.match(fs.readFileSync(file, 'utf8'), new RegExp(`name: ${name}`));
      assert.ok(
        (result.skills || []).some((entry) => entry.name === name && entry.state === 'linked'),
        `the result must report ${name} linked: ${res.stdout}`,
      );
    }
  } finally {
    rmTemp(tmp);
  }
});

test('maestro uninstall --dry-run names the bundled-skill links in its plan (L8)', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    const res = runCli(['uninstall', '--dry-run', '--yes'], {
      cwd,
      env: { ...env, MAESTRO_OWNER_TERMINAL: '1' },
    });
    assert.strictEqual(res.status, 0, `exit 0 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
    assert.match(res.stdout, /bundled-skill links/, `the plan must name the skill links: ${res.stdout}`);
  });
});
