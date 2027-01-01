'use strict';

// Phase 01 / p01t1 — self-tests of the isolated learning fixtures
// (tests/fixtures/learning.js). This file proves the harness the later
// tests/learning-*.test.js suites stand on; it asserts NO learning behaviour
// and contains no learning implementation.
//
// What is proved here:
//   * a sandbox is one temporary root with a sentinel, a temp MAESTRO_HOME, a
//     temp user home, a temp npm prefix/cache and a temp prefix for children;
//   * a child never inherits a session marker, the real npm prefix, a host
//     directory override (CLAUDE_CONFIG_DIR / CODEX_HOME) or an ambient owner
//     escape, and its temp files land inside the sandbox;
//   * sibling projects are isolated git repos that share one MAESTRO_HOME, and
//     every git call — the fixture's own and the ones a CLI child makes itself
//     — ignores an inherited GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE, so a
//     repository outside the sandbox stays untouched;
//   * a child never inherits an ambient MAESTRO_NPX, so the skills route of
//     `maestro update` can never run a host program with the test's arguments;
//   * the CLI is invoked as a REAL child process, with raw stdout/stderr kept
//     and an optional parsed JSON document;
//   * a fixture never builds a shell command line: an argv with spaces,
//     quotes and cmd metacharacters reaches the child unchanged;
//   * the fake install copies an untracked feature file and never host
//     configuration; the fake update and the fake relink work offline, inside
//     the sandbox, and never write into this repository;
//   * a destructive fixture operation refuses anything whose REAL path is not
//     contained in the sandbox (through `..` or through a junction that
//     points out of it) and creates or deletes nothing on refusal;
//   * the sandbox root itself can only be deleted through cleanup(), so a
//     tampered or missing sentinel blocks every route to it.
//
// Isolation (tests/fixtures/README.md house rules): every path this file
// creates is either inside a sandbox or an OS temp dir the test removes
// itself; the real home, the real global npm prefix, the network and this
// repository's own state are never written.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures/learning.js');

const repoRoot = fx.REPO_ROOT;
const repoVersion = fs.readFileSync(path.join(repoRoot, 'VERSION'), 'utf8').trim();
const isWindows = process.platform === 'win32';
const NOT_CONTAINED = (err) => err && err.code === 'LEARNING_FIXTURE_NOT_CONTAINED';

// The git keys sb.env() sets itself; every OTHER GIT_* key must be an
// explicit opt-in.
const ISOLATED_GIT_KEYS = new Set([
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CONFIG_GLOBAL',
  'GIT_TEMPLATE_DIR',
  'GIT_TERMINAL_PROMPT',
]);

// A path is "named" by a text when it appears in either separator style.
const mentions = (text, p) => String(text).includes(p) || String(text).includes(p.split(path.sep).join('/'));

// A sandbox per test, cleaned up even when the body throws. A cleanup
// refusal must not mask the assertion failure — the sentinel refusal has its
// own test below.
function withSandbox(label, fn) {
  const sb = fx.sandbox(label);
  try {
    return fn(sb);
  } finally {
    try {
      sb.cleanup();
    } catch {
      // Left for the exit hook; never deleted blindly.
    }
  }
}

// An OS temp dir OUTSIDE any sandbox, removed by the caller.
function outsideDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-${label}-`));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep me\n');
  return dir;
}

function rmOutside(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

// Every file under dir as rel -> base64 content, so a test can prove that
// nothing outside the sandbox was created or changed.
function snapshot(dir) {
  const out = {};
  const walk = (current, rel) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, childRel);
      else out[childRel] = fs.readFileSync(full).toString('base64');
    }
  };
  walk(dir, '');
  return out;
}

// git in a test-owned directory, with the same isolation rule as the fixture:
// no inherited GIT_* override, no system/global config.
function gitIn(dir, args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_/i.test(key)) delete env[key];
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(dir, 'no-such-gitconfig');
  env.GIT_TERMINAL_PROMPT = '0';
  const res = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args[0]} failed in ${dir}: ${res.stderr}`);
  return res;
}

// Restore an env key to the value it had (or remove it when it was unset).
function restoreEnv(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

// ============================================================================
// the module surface
// ============================================================================

test('the fixture module exports the documented harness API and nothing else', () => {
  assert.deepStrictEqual(
    Object.keys(fx).sort(),
    ['REPO_ROOT', 'SESSION_MARKERS', 'assertContained', 'cleanupAll', 'isContained', 'parseJson', 'sandbox'],
    'the fixture exposes the sandbox harness only — no learning store, writer or reader',
  );
  assert.strictEqual(fx.REPO_ROOT, repoRoot);
  assert.ok(fx.SESSION_MARKERS.has('CLAUDECODE'), 'the stripped session markers are exposed for assertions');
});

test('parseJson reports an unparsable document instead of throwing', () => {
  assert.deepStrictEqual(fx.parseJson('{"a":1}\n'), { json: { a: 1 }, parseError: null });
  assert.deepStrictEqual(fx.parseJson('  \n'), { json: null, parseError: 'empty stdout' });
  assert.strictEqual(fx.parseJson('').json, null);
  const bad = fx.parseJson('maestro 0.0.0');
  assert.strictEqual(bad.json, null);
  assert.ok(typeof bad.parseError === 'string' && bad.parseError.length > 0);
});

// ============================================================================
// the sandbox
// ============================================================================

test('sandbox() builds one temporary root with a sentinel and the standard temp dirs', () => {
  const sb = fx.sandbox('harness-root');
  const other = fx.sandbox('harness-root');
  try {
    assert.ok(path.isAbsolute(sb.root), 'the root is absolute');
    assert.ok(fx.isContained(sb.base, sb.root), 'the root is strictly inside the OS temp dir');
    assert.ok(fs.statSync(sb.root).isDirectory());
    assert.notStrictEqual(sb.root, other.root, 'every call returns a fresh root');

    const doc = JSON.parse(fs.readFileSync(sb.sentinel, 'utf8'));
    assert.strictEqual(doc.schema, 'learning-fixture.sandbox.v1');
    assert.strictEqual(doc.token, sb.token, 'the sentinel carries this sandbox token');
    assert.ok(fs.existsSync(other.sentinel) && other.token !== sb.token, 'each sandbox has its own token');

    for (const dir of [sb.home, sb.userHome, sb.tmp, sb.prefix, sb.cache]) {
      assert.ok(fs.statSync(dir).isDirectory(), `${dir} exists`);
      assert.ok(fx.isContained(sb.root, dir), `${dir} is inside the sandbox root`);
    }
    assert.notStrictEqual(sb.home, sb.userHome, 'MAESTRO_HOME and the user home are different dirs');
    assert.strictEqual(sb.cleaned, false);
  } finally {
    sb.cleanup();
    other.cleanup();
  }
});

test('a child environment never inherits a session marker, the real npm prefix or an ambient owner escape', () => {
  withSandbox('harness-env', (sb) => {
    const saved = {
      CLAUDECODE: process.env.CLAUDECODE,
      npm_config_prefix: process.env.npm_config_prefix,
    };
    const outside = outsideDir('env-real-prefix');
    try {
      // An ambient session marker and an ambient real npm prefix, exactly
      // what `npm test` and an agent session leave in process.env.
      process.env.CLAUDECODE = '1';
      process.env.npm_config_prefix = outside;

      const env = sb.env();
      for (const key of Object.keys(env)) {
        assert.ok(
          !fx.SESSION_MARKERS.has(key.toUpperCase()),
          `the child env must not carry the session marker ${key}`,
        );
      }
      assert.strictEqual(env.MAESTRO_HOME, sb.home);
      assert.strictEqual(env.HOME, sb.userHome);
      assert.strictEqual(env.USERPROFILE, sb.userHome);
      assert.strictEqual(env.TEMP, sb.tmp);
      assert.strictEqual(env.TMP, sb.tmp);
      assert.strictEqual(env.TMPDIR, sb.tmp);
      assert.strictEqual(env.npm_config_prefix, sb.prefix, 'the npm prefix is the sandbox prefix, never the real one');
      assert.strictEqual(env.npm_config_cache, sb.cache);
      assert.strictEqual(env.MAESTRO_OWNER_TERMINAL, '', 'an ambient owner escape cannot leak into a child');
      for (const [key, value] of Object.entries(env)) {
        if (!/^npm_config_/i.test(key)) continue;
        assert.ok(
          value === 'false' || fx.isContained(sb.root, value),
          `the npm key ${key} must point inside the sandbox, got ${value}`,
        );
      }
      assert.ok(
        Object.keys(env).some((key) => key.toUpperCase() === 'PATH'),
        'the child keeps PATH so node and git resolve',
      );

      // A test may set a marker, the owner escape or a host override on
      // purpose.
      const owner = sb.env({ MAESTRO_OWNER_TERMINAL: '1', CLAUDECODE: '1' });
      assert.strictEqual(owner.MAESTRO_OWNER_TERMINAL, '1');
      assert.strictEqual(owner.CLAUDECODE, '1');

      // A second, independent MAESTRO_HOME.
      const alt = sb.newHome('second');
      assert.notStrictEqual(alt, sb.home);
      assert.ok(fs.statSync(alt).isDirectory() && fx.isContained(sb.root, alt));
      assert.strictEqual(sb.env({}, { home: alt }).MAESTRO_HOME, alt);

      // The child temp prefix is real: a child's own temp dir lands inside
      // the sandbox.
      const probe = sb.write(
        'tmp-probe.js',
        [
          "'use strict';",
          "const fs = require('node:fs');",
          "const os = require('node:os');",
          "const path = require('node:path');",
          "process.stdout.write(fs.mkdtempSync(path.join(os.tmpdir(), 'child-')));",
        ].join('\n'),
      );
      const res = sb.spawn(process.execPath, [probe]);
      assert.strictEqual(res.status, 0, res.stderr);
      assert.ok(fx.isContained(sb.root, res.stdout.trim()), `a child temp dir must land inside the sandbox: ${res.stdout}`);
    } finally {
      if (saved.CLAUDECODE === undefined) delete process.env.CLAUDECODE;
      else process.env.CLAUDECODE = saved.CLAUDECODE;
      if (saved.npm_config_prefix === undefined) delete process.env.npm_config_prefix;
      else process.env.npm_config_prefix = saved.npm_config_prefix;
      rmOutside(outside);
    }
  });
});

test('sibling projects are isolated git repos that share one temporary MAESTRO_HOME', () => {
  withSandbox('harness-projects', (sb) => {
    const p1 = sb.project('one');
    const p2 = sb.project('two');

    assert.notStrictEqual(p1, p2);
    for (const proj of [p1, p2]) {
      assert.ok(fx.isContained(sb.root, proj), `${proj} is inside the sandbox`);
      assert.ok(fs.statSync(path.join(proj, '.git')).isDirectory(), `${proj} is a git repo`);
      assert.deepStrictEqual(
        fs.readdirSync(proj).filter((name) => name !== '.git'),
        [],
        `${proj} starts empty`,
      );
    }
    assert.throws(() => sb.project('one'), (err) => err.code === 'LEARNING_FIXTURE_EXISTS');

    const init = sb.run(['init'], { cwd: p1 });
    assert.strictEqual(init.status, 0, `maestro init must exit 0: ${init.stderr}`);
    assert.ok(fs.existsSync(path.join(p1, '.maestro')), 'project one is initialized');
    assert.ok(!fs.existsSync(path.join(p2, '.maestro')), 'the sibling project is untouched');

    // Both siblings resolve the same temp MAESTRO_HOME.
    assert.strictEqual(sb.env({}).MAESTRO_HOME, sb.home);
    const status = sb.run(['status'], { cwd: p1 });
    assert.strictEqual(status.status, 0, status.stderr);
    assert.ok(mentions(status.stdout, p1), `status must report project one as the root: ${status.stdout}`);
  });
});

// ============================================================================
// the real CLI child process
// ============================================================================

test('run() invokes the real CLI as a child process and keeps the raw output', () => {
  withSandbox('harness-run', (sb) => {
    const proj = sb.project('run');

    const version = sb.run(['--version'], { cwd: proj });
    assert.strictEqual(version.status, 0, version.stderr);
    assert.strictEqual(version.stdout.trim(), `maestro ${repoVersion}`);
    assert.strictEqual(typeof version.stdout, 'string', 'the raw stdout is kept');
    assert.strictEqual(typeof version.stderr, 'string', 'the raw stderr is kept');
    assert.strictEqual(version.spawnError, null);
    assert.strictEqual(version.signal, null);

    const unknown = sb.run(['nosuchcommand'], { cwd: proj });
    assert.strictEqual(unknown.status, 2);
    assert.match(unknown.stderr, /unknown command/);
    assert.strictEqual(unknown.stdout, '');

    // A missing bin is a real child failure, never a silent success.
    const missing = sb.run(['--version'], { cwd: proj, bin: path.join(sb.root, 'no-such-bin', 'maestro.js') });
    assert.notStrictEqual(missing.status, 0);
    assert.ok(missing.stderr.length > 0, 'the failure is explained on stderr');

    // The child env of a run is the isolated one.
    const probe = sb.write(
      'env-probe.js',
      [
        "'use strict';",
        "process.stdout.write(JSON.stringify({ home: process.env.HOME, maestroHome: process.env.MAESTRO_HOME, prefix: process.env.npm_config_prefix }));",
      ].join('\n'),
    );
    const seen = JSON.parse(sb.spawn(process.execPath, [probe]).stdout);
    assert.strictEqual(seen.home, sb.userHome);
    assert.strictEqual(seen.maestroHome, sb.home);
    assert.strictEqual(seen.prefix, sb.prefix);
  });
});

test('run({json:true}) sends --json first and parses one document; unparsable output is reported, never thrown', () => {
  withSandbox('harness-json', (sb) => {
    const proj = sb.project('json');
    assert.strictEqual(sb.run(['init'], { cwd: proj }).status, 0);

    const ok = sb.run(['state', 'show'], { cwd: proj, json: true });
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.strictEqual(ok.parseError, null);
    assert.ok(ok.json && typeof ok.json === 'object', 'the stdout document is parsed');
    assert.strictEqual(ok.json.state, 'initialized');
    assert.ok(ok.stdout.trim().startsWith('{'), 'the raw stdout is kept next to the parsed document');

    // A refusal prints its document on stdout and its message on stderr.
    const refusal = sb.run(['state'], { cwd: proj, json: true });
    assert.strictEqual(refusal.status, 2);
    assert.strictEqual(refusal.json.ok, false);
    assert.strictEqual(refusal.json.code, 'USAGE');
    assert.match(refusal.stderr, /usage/);

    // A command that ignores --json prints prose: reported, never thrown.
    const prose = sb.run(['--version'], { cwd: proj, json: true });
    assert.strictEqual(prose.status, 0);
    assert.strictEqual(prose.json, null);
    assert.ok(typeof prose.parseError === 'string' && prose.parseError.length > 0);
    assert.strictEqual(prose.stdout.trim(), `maestro ${repoVersion}`);

    // lib/cli/args.js parses --json only before the command, which is why the
    // fixture prepends it: the trailing spelling is a usage error for `state`.
    const trailing = sb.run(['state', 'show', '--json'], { cwd: proj });
    assert.strictEqual(trailing.status, 2);
  });
});

// ============================================================================
// fake install, update and relink
// ============================================================================

test('fakeSkill installs a tracked-file copy inside the sandbox and bumpVersion fakes an update', () => {
  withSandbox('harness-install', (sb) => {
    const repoVersionBefore = fs.readFileSync(path.join(repoRoot, 'VERSION'), 'utf8');
    const skill = sb.fakeSkill();
    const proj = sb.project('install');

    assert.ok(fx.isContained(sb.root, skill.dir), 'the fake install lives inside the sandbox');
    assert.ok(fs.existsSync(skill.bin), 'the fake install carries bin/maestro.js');
    assert.ok(fs.existsSync(path.join(skill.dir, 'SKILL.md')));
    assert.ok(
      fs.existsSync(path.join(skill.dir, 'tests', 'fixtures', 'learning.js')),
      'a product file that is not committed yet is part of the fake install too',
    );
    assert.strictEqual(
      fs.existsSync(path.join(skill.dir, '.claude')),
      false,
      'untracked host configuration is never installed',
    );
    assert.strictEqual(skill.version, repoVersion);

    const before = sb.run(['--version'], { cwd: proj, bin: skill.bin });
    assert.strictEqual(before.status, 0, before.stderr);
    assert.strictEqual(before.stdout.trim(), `maestro ${repoVersion}`, 'the fake bin reports its own VERSION');

    assert.strictEqual(sb.bumpVersion(skill, '9.9.9'), '9.9.9');
    const after = sb.run(['--version'], { cwd: proj, bin: skill.bin });
    assert.strictEqual(after.status, 0, after.stderr);
    assert.strictEqual(after.stdout.trim(), 'maestro 9.9.9', 'the fake update is visible to the fake bin');

    const second = sb.fakeSkill({ name: 'other' });
    assert.notStrictEqual(second.dir, skill.dir);
    assert.strictEqual(second.version, repoVersion, 'the second fake install is independent');

    assert.strictEqual(
      fs.readFileSync(path.join(repoRoot, 'VERSION'), 'utf8'),
      repoVersionBefore,
      'a fake install never writes into this repository',
    );
  });
});

test('fakeNpx wraps the read-only fixture, records argv inside the sandbox and can fail on demand', () => {
  withSandbox('harness-npx', (sb) => {
    const argv = ['-y', 'skills', 'update', 'maestro', '-g', '-y'];
    const npx = sb.fakeNpx();

    assert.ok(fx.isContained(sb.root, npx.program), 'the fake program lives inside the sandbox');
    assert.ok(fs.existsSync(npx.program));
    assert.ok(fs.existsSync(npx.fixture), 'the read-only fixture is reused, never copied');
    assert.strictEqual(npx.env.MAESTRO_NPX, npx.program);
    assert.strictEqual(npx.env.FAKE_NPX_OUT, npx.out);

    const run = sb.spawn(npx.program, argv, { env: npx.env });
    assert.strictEqual(run.status, 0, run.stderr);
    assert.ok(fs.existsSync(npx.out), 'the argv was recorded');
    assert.ok(fx.isContained(sb.root, npx.out));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(npx.out, 'utf8')).argv, argv);

    const failing = sb.fakeNpx({ exit: 1, name: 'remove' });
    assert.notStrictEqual(failing.program, npx.program, 'a named fake is a separate program');
    const fail = sb.spawn(failing.program, ['-y', 'skills', 'remove', 'maestro', '-g', '-y'], { env: failing.env });
    assert.strictEqual(fail.status, 1, 'the fake program exits with the requested code');
    assert.ok(fs.existsSync(failing.out), 'the argv is recorded even when the fake program fails');
  });
});

test('relink support links and unlinks the bundled skills in a temporary host skills folder', () => {
  withSandbox('harness-relink', (sb) => {
    const skill = sb.fakeSkill();
    const hostLink = sb.hostLink(skill);
    const hostDir = sb.hostSkillsDir();
    assert.ok(fs.existsSync(hostLink), 'the owner host layout links maestro to the fake skill');

    const linked = sb.linkSkills(skill);
    assert.ok(linked.length > 0, 'the bundled skills are linked');
    for (const entry of linked) {
      assert.ok(
        entry.state === 'linked' || entry.state === 'copied',
        `a bundled skill is linked or copied, got ${JSON.stringify(entry)}`,
      );
      assert.ok(fx.isContained(sb.root, entry.path), `${entry.path} is inside the sandbox`);
      assert.ok(fs.existsSync(path.join(entry.path, 'SKILL.md')));
    }
    const names = linked.map((entry) => entry.name).sort();
    assert.ok(names.includes('maestro-review'), `the bundled review skill is linked: ${names.join(', ')}`);

    assert.deepStrictEqual(sb.skillsState(skill).map((entry) => entry.name).sort(), names);

    const removed = sb.unlinkSkills(skill);
    assert.deepStrictEqual(removed.map((entry) => entry.name).sort(), names);
    for (const name of names) {
      assert.ok(!fs.existsSync(path.join(hostDir, name)), `${name} is unlinked`);
      assert.ok(
        fs.existsSync(path.join(skill.dir, 'skills', name, 'SKILL.md')),
        'unlink never removes the bundled source',
      );
    }
    assert.ok(fs.existsSync(hostLink), 'the host link of the skill itself is untouched');
  });
});

// ============================================================================
// containment, cleanup and the sentinel
// ============================================================================

test('remove() refuses every path outside the sandbox, including one reached through a junction, and deletes nothing', () => {
  withSandbox('harness-containment', (sb) => {
    const outside = outsideDir('containment');
    const keep = path.join(outside, 'keep.txt');
    try {
      for (const target of [outside, repoRoot, os.tmpdir(), sb.base]) {
        assert.throws(() => sb.remove(target), NOT_CONTAINED, `${target} must be refused`);
      }
      assert.throws(() => sb.path('..', 'escape'), NOT_CONTAINED, 'a relative escape is refused');

      // A junction inside the sandbox that points OUT of it: only a realpath
      // check catches it.
      const escape = path.join(sb.root, 'escape');
      fs.symlinkSync(outside, escape, isWindows ? 'junction' : 'dir');
      assert.strictEqual(fx.isContained(sb.root, escape), false, 'the junction resolves outside the sandbox');
      assert.throws(() => sb.remove(escape), NOT_CONTAINED);

      assert.strictEqual(fs.readFileSync(keep, 'utf8'), 'keep me\n', 'nothing outside the sandbox was touched');
      assert.ok(fs.existsSync(escape), 'the refused link is still in place');
      assert.ok(fs.existsSync(sb.root), 'the sandbox itself is intact');
    } finally {
      rmOutside(outside);
    }
  });
});

test('remove() deletes a contained path and refuses the sandbox root itself', () => {
  withSandbox('harness-remove', (sb) => {
    const file = sb.write('data/lessons.txt', 'x\n');
    assert.ok(fs.existsSync(file));
    assert.strictEqual(sb.remove(file), file);
    assert.strictEqual(fs.existsSync(file), false);

    const nested = sb.write('a/b/c.txt', 'c\n');
    sb.remove(path.join(sb.root, 'a'));
    assert.strictEqual(fs.existsSync(nested), false);

    const never = sb.path('never', 'created');
    assert.strictEqual(sb.remove(never), never, 'a contained path that does not exist is a no-op');

    assert.throws(() => sb.remove(sb.root), NOT_CONTAINED, 'the root needs the explicit cleanup path');
    assert.ok(fs.existsSync(sb.root));
    assert.strictEqual(sb.remove(sb.root, { allowRoot: true }), sb.root);
    assert.strictEqual(fs.existsSync(sb.root), false);
    assert.strictEqual(sb.cleaned, true, 'the root is only ever deleted through the verified cleanup()');
  });
});

test('remove(root, { allowRoot: true }) is blocked by a tampered or missing sentinel', () => {
  const tampered = fx.sandbox('harness-root-tamper');
  fs.writeFileSync(
    tampered.sentinel,
    `${JSON.stringify({ schema: 'learning-fixture.sandbox.v1', token: 'not-the-token' })}\n`,
  );
  assert.throws(
    () => tampered.remove(tampered.root, { allowRoot: true }),
    (err) => err.code === 'LEARNING_FIXTURE_SENTINEL_MISMATCH',
  );
  assert.ok(fs.existsSync(tampered.root), 'a tampered root is never deleted');
  fs.rmSync(tampered.root, { recursive: true, force: true });

  const missing = fx.sandbox('harness-root-missing');
  fs.rmSync(missing.sentinel);
  assert.throws(
    () => missing.remove(missing.root, { allowRoot: true }),
    (err) => err.code === 'LEARNING_FIXTURE_SENTINEL_MISSING',
  );
  assert.ok(fs.existsSync(missing.root), 'a root without its sentinel is never deleted');
  fs.rmSync(missing.root, { recursive: true, force: true });
});

test('newHome and fakeNpx refuse a name that leaves the sandbox, through .. or through a junction, and create nothing', () => {
  withSandbox('harness-escape', (sb) => {
    const outside = outsideDir('escape');
    const sep = path.sep;
    try {
      const before = snapshot(outside);
      fs.mkdirSync(path.join(sb.root, 'homes'), { recursive: true });
      fs.symlinkSync(outside, path.join(sb.root, 'homes', 'out'), isWindows ? 'junction' : 'dir');

      // `..` past the root, and a name that walks through a junction — the
      // lexical form of `out/../sub` looks contained, the filesystem resolves
      // it outside.
      for (const name of [`..${sep}..${sep}escape-home`, `out${sep}sub`, `out${sep}..${sep}sub`]) {
        assert.throws(() => sb.newHome(name), NOT_CONTAINED, `newHome(${name}) must be refused`);
      }
      // `fake-<name>` is one segment, so it needs one more `..` to leave the
      // root; a trailing dot is a name the OS rewrites and can never be
      // classified.
      for (const name of [`..${sep}..${sep}..${sep}escape-npx`, `..${sep}homes${sep}out${sep}sub`, 'trailing.']) {
        assert.throws(() => sb.fakeNpx({ name }), NOT_CONTAINED, `fakeNpx(${name}) must be refused`);
      }

      assert.deepStrictEqual(snapshot(outside), before, 'nothing outside the sandbox was created or changed');
      assert.strictEqual(fs.existsSync(path.join(sb.base, 'escape-home')), false);
      assert.strictEqual(fs.existsSync(path.join(sb.base, 'escape-npx')), false);
      assert.ok(fs.statSync(sb.newHome('plain')).isDirectory(), 'a plain name still works');
    } finally {
      rmOutside(outside);
    }
  });
});

test('git runs with an isolated environment: an inherited GIT_DIR outside the sandbox stays byte-identical', () => {
  const outside = outsideDir('git-dir');
  const saved = {
    GIT_DIR: process.env.GIT_DIR,
    GIT_WORK_TREE: process.env.GIT_WORK_TREE,
    GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
  };
  try {
    const outsideGitDir = path.join(outside, 'gitdir');
    fs.mkdirSync(outsideGitDir);
    fs.writeFileSync(path.join(outsideGitDir, 'HEAD'), 'ref: refs/heads/main\n');
    process.env.GIT_DIR = outsideGitDir;
    process.env.GIT_WORK_TREE = outside;
    process.env.GIT_INDEX_FILE = path.join(outside, 'index');
    const before = snapshot(outside);

    const sb = fx.sandbox('harness-git');
    try {
      const proj = sb.project('one');
      assert.ok(fs.statSync(path.join(proj, '.git')).isDirectory(), 'the project is a repository of its own');

      const skill = sb.fakeSkill();
      assert.ok(fs.existsSync(path.join(skill.dir, 'SKILL.md')), 'the fake install still reads THIS repository');
      assert.ok(fs.existsSync(path.join(skill.dir, 'bin', 'maestro.js')));

      assert.deepStrictEqual(
        snapshot(outside),
        before,
        'the outside GIT_DIR, work tree and index are byte-identical',
      );
    } finally {
      sb.cleanup();
    }
  } finally {
    restoreEnv(saved);
    rmOutside(outside);
  }
});

test('a CLI child strips inherited GIT_*: an outside repository stays byte-identical', () => {
  const outside = outsideDir('cli-git');
  const saved = {
    GIT_DIR: process.env.GIT_DIR,
    GIT_WORK_TREE: process.env.GIT_WORK_TREE,
    GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
  };
  try {
    gitIn(outside, ['init']); // a REAL repository, outside every sandbox
    const before = snapshot(outside);

    process.env.GIT_DIR = path.join(outside, '.git');
    process.env.GIT_WORK_TREE = outside;
    process.env.GIT_INDEX_FILE = path.join(outside, 'index');

    const sb = fx.sandbox('harness-cli-git');
    try {
      const env = sb.env();
      for (const key of Object.keys(env)) {
        assert.ok(
          !/^GIT_/i.test(key) || ISOLATED_GIT_KEYS.has(key.toUpperCase()),
          `the child env must not carry the inherited ${key}`,
        );
      }
      assert.strictEqual(env.GIT_CONFIG_NOSYSTEM, '1', 'the child git reads no system config');
      assert.strictEqual(env.GIT_TERMINAL_PROMPT, '0');
      assert.ok(fx.isContained(sb.root, env.GIT_CONFIG_GLOBAL), 'the child git config is the sandbox one');
      assert.ok(fx.isContained(sb.root, env.GIT_TEMPLATE_DIR), 'the child git template dir is the sandbox one');
      assert.strictEqual(
        sb.env({ GIT_DIR: path.join(outside, '.git') }).GIT_DIR,
        path.join(outside, '.git'),
        'an explicit override is still opt-in',
      );

      // The real CLI child: `maestro init` resolves its git paths ITSELF
      // (lib/core/paths.js:84) and appends to the exclude file it resolved
      // (lib/commands/init.js:23-32). A leaked GIT_DIR would make it initialize
      // and write the OUTSIDE repository instead of the project.
      const proj = sb.project('one');
      const init = sb.run(['init'], { cwd: proj });
      assert.strictEqual(init.status, 0, `maestro init must exit 0: ${init.stderr}`);
      assert.ok(fs.existsSync(path.join(proj, '.maestro')), 'the sandbox project is the one that was initialized');
      assert.match(
        fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8'),
        /\.maestro\/evidence\//,
        'the exclude lines went into the sandbox repository',
      );
      assert.strictEqual(
        fs.existsSync(path.join(outside, '.maestro')),
        false,
        'the outside repository was never initialized',
      );
      assert.deepStrictEqual(snapshot(outside), before, 'the outside repository is byte-identical');
    } finally {
      sb.cleanup();
    }
  } finally {
    restoreEnv(saved);
    rmOutside(outside);
  }
});

test('a child never inherits an ambient MAESTRO_NPX: the outside marker program is never selected or run', () => {
  const outside = outsideDir('npx-marker');
  const markerOut = path.join(outside, 'invoked.txt');
  const saved = { MAESTRO_NPX: process.env.MAESTRO_NPX };
  try {
    // An OUTSIDE program that records its own invocation.
    const marker = path.join(outside, isWindows ? 'marker.cmd' : 'marker.sh');
    if (isWindows) fs.writeFileSync(marker, `@echo off\r\necho invoked> "${markerOut}"\r\n`);
    else {
      fs.writeFileSync(marker, `#!/bin/sh\necho invoked > "${markerOut}"\n`);
      fs.chmodSync(marker, 0o755);
    }
    process.env.MAESTRO_NPX = marker;

    const sb = fx.sandbox('harness-npx-ambient');
    try {
      for (const key of Object.keys(sb.env())) {
        assert.ok(key.toUpperCase() !== 'MAESTRO_NPX', `the child env must not carry the ambient ${key}`);
      }
      assert.strictEqual(sb.env({ MAESTRO_NPX: marker }).MAESTRO_NPX, marker, 'the fake npx env stays opt-in');

      const probe = sb.write(
        'npx-probe.js',
        [
          "'use strict';",
          'process.stdout.write(JSON.stringify({ npx: process.env.MAESTRO_NPX || null }));',
        ].join('\n'),
      );
      assert.strictEqual(JSON.parse(sb.spawn(process.execPath, [probe]).stdout).npx, null, 'the child process sees none');

      // The real CLI child on the skills route (lib/commands/update.js:135):
      // the fake install is not a git checkout and the lock file names it, so
      // a leaked MAESTRO_NPX would be the program step 1 selects.
      const skill = sb.fakeSkill();
      const proj = sb.project('update');
      fs.mkdirSync(path.join(sb.userHome, '.agents'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.userHome, '.agents', 'skill-lock.json'),
        `${JSON.stringify({ skills: { maestro: { version: skill.version, path: skill.dir } } }, null, 2)}\n`,
      );

      const dry = sb.run(['update', '--dry-run'], { cwd: proj, bin: skill.bin });
      assert.strictEqual(dry.status, 0, `maestro update --dry-run must exit 0: ${dry.stderr}`);
      assert.match(
        dry.stdout,
        /step 1: update the skill: would \(run npx /,
        `the ambient program must not be selected: ${dry.stdout}`,
      );
      assert.ok(!mentions(dry.stdout, marker), `the outside marker must not appear in the plan: ${dry.stdout}`);
      assert.strictEqual(fs.existsSync(markerOut), false, 'the outside marker program was never invoked');
    } finally {
      sb.cleanup();
    }
  } finally {
    restoreEnv(saved);
    rmOutside(outside);
  }
});

test('spawn() never uses a shell: argv survives spaces, quotes and cmd metacharacters', () => {
  withSandbox('harness-argv', (sb) => {
    const npx = sb.fakeNpx();
    const hostile = [
      'plain',
      'two words',
      'double"quote',
      "single'quote",
      'amp&and',
      'pipe|or',
      'percent%PATH%',
      'caret^up',
      'redirect>out<in',
      'paren(s)',
      'bang!bang',
      'semi;colon',
      'trailing-backslash\\',
      'line\nbreak',
    ];
    const before = fs.readdirSync(sb.root);

    const run = sb.spawn(npx.program, hostile, { env: npx.env });
    assert.strictEqual(run.status, 0, run.stderr);
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(npx.out, 'utf8')).argv,
      hostile,
      'every argument reaches the child unchanged',
    );
    assert.deepStrictEqual(
      fs.readdirSync(sb.root),
      before,
      'no redirection, pipe or command was interpreted on the way',
    );

    if (isWindows) {
      const probe = sb.write('probe.cmd', '@echo off\r\necho should-not-run\r\n');
      assert.throws(
        () => sb.spawn(probe, []),
        (err) => err.code === 'LEARNING_FIXTURE_SHELL',
        'a .cmd the fixture did not create is refused, never handed to cmd.exe',
      );
    }
  });
});

test('fakeSkill copies an untracked feature file of a source repository and never its host configuration', () => {
  withSandbox('harness-untracked', (sb) => {
    const source = path.join(sb.root, 'source-repo');
    fs.mkdirSync(path.join(source, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(source, 'VERSION'), '0.0.1\n');
    fs.writeFileSync(path.join(source, 'SKILL.md'), '---\nname: source\n---\n');
    fs.writeFileSync(path.join(source, 'bin', 'maestro.js'), "'use strict';\n");
    gitIn(source, ['init']);
    gitIn(source, ['add', '-A']);
    gitIn(source, ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test', 'commit', '-m', 'seed']);

    // A NEW feature that is not committed yet, and untracked host
    // configuration next to it.
    fs.mkdirSync(path.join(source, 'lib', 'learning'), { recursive: true });
    fs.writeFileSync(path.join(source, 'lib', 'learning', 'store.js'), 'module.exports = {};\n');
    fs.mkdirSync(path.join(source, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(source, '.claude', 'settings.json'), '{}\n');

    const skill = sb.fakeSkill({ name: 'from-source', source });
    assert.strictEqual(skill.version, '0.0.1');
    assert.ok(fs.existsSync(path.join(skill.dir, 'bin', 'maestro.js')), 'a tracked file is installed');
    assert.ok(
      fs.existsSync(path.join(skill.dir, 'lib', 'learning', 'store.js')),
      'an untracked feature file is installed',
    );
    assert.strictEqual(
      fs.existsSync(path.join(skill.dir, '.claude')),
      false,
      'host configuration is never installed',
    );
  });
});

test('a child env never carries CLAUDE_CONFIG_DIR or CODEX_HOME, and host folders outside stay untouched', () => {
  withSandbox('harness-hostenv', (sb) => {
    const claudeDir = outsideDir('claude-config');
    const codexDir = outsideDir('codex-home');
    const saved = {
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      CODEX_HOME: process.env.CODEX_HOME,
    };
    try {
      fs.mkdirSync(path.join(claudeDir, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(codexDir, 'skills'), { recursive: true });
      const before = { claude: snapshot(claudeDir), codex: snapshot(codexDir) };

      process.env.CLAUDE_CONFIG_DIR = claudeDir;
      process.env.CODEX_HOME = codexDir;

      for (const key of Object.keys(sb.env())) {
        assert.ok(
          !['CLAUDE_CONFIG_DIR', 'CODEX_HOME'].includes(key.toUpperCase()),
          `the child env must not carry the host override ${key}`,
        );
      }
      assert.strictEqual(sb.env({ CODEX_HOME: codexDir }).CODEX_HOME, codexDir, 'a test may set one on purpose');

      // The child process itself sees no override.
      const probe = sb.write(
        'host-probe.js',
        [
          "'use strict';",
          'process.stdout.write(JSON.stringify({ claude: process.env.CLAUDE_CONFIG_DIR || null, codex: process.env.CODEX_HOME || null }));',
        ].join('\n'),
      );
      const seen = JSON.parse(sb.spawn(process.execPath, [probe]).stdout);
      assert.strictEqual(seen.claude, null);
      assert.strictEqual(seen.codex, null);

      // The in-process relink never reaches the outside host folders.
      const skill = sb.fakeSkill();
      sb.hostLink(skill);
      sb.linkSkills(skill);
      sb.unlinkSkills(skill);

      assert.deepStrictEqual(snapshot(claudeDir), before.claude, 'the outside CLAUDE_CONFIG_DIR is untouched');
      assert.deepStrictEqual(snapshot(codexDir), before.codex, 'the outside CODEX_HOME is untouched');
    } finally {
      restoreEnv(saved);
      rmOutside(claudeDir);
      rmOutside(codexDir);
    }
  });
});

test('cleanup() verifies the sentinel, removes the whole sandbox and is idempotent', () => {
  const outside = outsideDir('cleanup');
  try {
    const sb = fx.sandbox('harness-cleanup');
    const probe = sb.write('probe.txt', 'probe\n');
    assert.strictEqual(fs.existsSync(sb.root), true);

    assert.strictEqual(sb.cleanup(), true);
    assert.strictEqual(fs.existsSync(sb.root), false, 'the whole root is gone');
    assert.strictEqual(fs.existsSync(probe), false);
    assert.strictEqual(sb.cleaned, true);
    assert.strictEqual(sb.cleanup(), false, 'a second cleanup is a no-op');

    assert.strictEqual(fs.existsSync(path.join(outside, 'keep.txt')), true, 'cleanup never reaches outside the sandbox');

    const a = fx.sandbox('harness-cleanup-all');
    const b = fx.sandbox('harness-cleanup-all');
    assert.strictEqual(fx.cleanupAll(), 2, 'cleanupAll removes every live sandbox');
    assert.strictEqual(fs.existsSync(a.root), false);
    assert.strictEqual(fs.existsSync(b.root), false);
  } finally {
    rmOutside(outside);
  }
});

test('a tampered or missing sentinel blocks cleanup and deletes nothing', () => {
  const tampered = fx.sandbox('harness-tamper');
  const probe = tampered.write('probe.txt', 'probe\n');
  fs.writeFileSync(
    tampered.sentinel,
    `${JSON.stringify({ schema: 'learning-fixture.sandbox.v1', token: 'not-the-token' })}\n`,
  );
  assert.throws(() => tampered.cleanup(), (err) => err.code === 'LEARNING_FIXTURE_SENTINEL_MISMATCH');
  assert.ok(fs.existsSync(tampered.root), 'a tampered sandbox is never deleted');
  assert.strictEqual(fs.readFileSync(probe, 'utf8'), 'probe\n');
  fs.rmSync(tampered.root, { recursive: true, force: true });

  const missing = fx.sandbox('harness-missing');
  fs.rmSync(missing.sentinel);
  assert.throws(() => missing.cleanup(), (err) => err.code === 'LEARNING_FIXTURE_SENTINEL_MISSING');
  assert.ok(fs.existsSync(missing.root), 'a sandbox without its sentinel is never deleted');
  fs.rmSync(missing.root, { recursive: true, force: true });

  const healthy = fx.sandbox('harness-healthy');
  const guarded = fx.sandbox('harness-guarded');
  fs.writeFileSync(guarded.sentinel, `${JSON.stringify({ schema: 'other' })}\n`);
  const removed = fx.cleanupAll();
  assert.ok(removed >= 1, 'the healthy sandbox is removed');
  assert.strictEqual(fs.existsSync(healthy.root), false);
  assert.strictEqual(fs.existsSync(guarded.root), true, 'cleanupAll never deletes an unverified sandbox');
  fs.rmSync(guarded.root, { recursive: true, force: true });
});

test('the process-exit hook removes a sandbox that was never cleaned up', () => {
  withSandbox('harness-exit', (sb) => {
    const probe = sb.write(
      'probe.js',
      [
        "'use strict';",
        `const fx = require(${JSON.stringify(path.join(repoRoot, 'tests', 'fixtures', 'learning.js'))});`,
        "const child = fx.sandbox('exit-hook');",
        'process.stdout.write(JSON.stringify({ root: child.root, home: child.home }));',
      ].join('\n'),
    );
    const res = sb.spawn(process.execPath, [probe]);
    assert.strictEqual(res.status, 0, res.stderr);

    const info = JSON.parse(res.stdout);
    assert.ok(fx.isContained(sb.root, info.root), 'the child sandbox uses the sandbox temp prefix');
    assert.strictEqual(fs.existsSync(info.root), false, 'the exit hook removed the sandbox the child never cleaned up');
    assert.strictEqual(fs.existsSync(info.home), false);
  });
});

test('assertContained and isContained classify a path that does not exist yet and fold case on Windows', () => {
  withSandbox('harness-classify', (sb) => {
    const future = path.join(sb.root, 'not', 'created', 'yet');
    assert.strictEqual(fx.isContained(sb.root, future), true, 'a path that does not exist yet is classified by its nearest existing ancestor');
    assert.strictEqual(fx.assertContained(sb.root, future), future, 'assertContained returns the real target path');
    assert.strictEqual(fx.isContained(sb.root, path.join(sb.root, '..', 'sibling')), false);
    assert.strictEqual(fx.isContained(sb.root, os.tmpdir()), false);
    assert.strictEqual(fx.isContained(sb.root, sb.root), false, 'the root is not strictly inside itself');
    assert.strictEqual(fx.isContained(sb.root, sb.root, { allowRoot: true }), true);
    if (isWindows) {
      assert.strictEqual(
        fx.isContained(sb.root, sb.root.toUpperCase(), { allowRoot: true }),
        true,
        'Windows paths are compared case-insensitively',
      );
    }
    assert.throws(() => fx.assertContained(sb.root, sb.base), NOT_CONTAINED);
  });
});
