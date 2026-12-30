'use strict';

// P26a regression tests — the `maestro link` self-check must accept equivalent
// spellings of the same folder.
//
// Bug class (found in a real install): `maestro link` runs `npm link` inside
// the skill folder, the global `maestro` command then works, but the self-check
// compares the global package path with the skill folder using two different
// spellings of the SAME folder and refuses:
//   link failed: the global <prefix>[/lib]/node_modules/maestro-skill does not
//   resolve to <skill folder>
// On Windows the spellings differ by the 8.3 short form (C:\Users\LOCALA~1
// versus C:\Users\localadmin); on POSIX by a symlinked parent (/tmp versus
// /private/tmp). `maestro update` then stops at step 2 (link).
//
// ============================================================================
// FIXED CLI CONTRACT the implementer must meet (this file is the authority)
// ============================================================================
//   * `maestro link` (no arguments) runs `npm link` inside the skill folder —
//     the folder holding the RUNNING bin/maestro.js (derived from __dirname,
//     never from the cwd) — honouring the npm environment the caller passed
//     (npm_config_prefix, npm_config_cache, ...). It then checks that the
//     global package <prefix>\node_modules\maestro-skill on Windows,
//     <prefix>/lib/node_modules/maestro-skill elsewhere (prefix = `npm
//     prefix -g`) resolves to the skill folder. THE P26 RULE: two spellings
//     that denote the same folder must PASS that check — the 8.3 short form
//     versus the long form, differences of case on Windows, a junction or
//     symlink spelling versus its target, and a symlinked parent directory.
//     Node keeps the spelling the CLI was invoked with in __dirname (8.3 and
//     symlinks are preserved there), and npm echoes npm_config_prefix
//     verbatim, so BOTH sides of the comparison arrive in whatever spelling
//     the caller used; the check, not the caller, must canonicalize.
//   * On success `maestro link` exits 0, prints one stdout line starting with
//     `maestro: linked ` that names the npm prefix bin directory (the
//     directory that receives the shim: <prefix> on Windows, <prefix>/bin
//     elsewhere), and prints nothing on stderr. The phrase `link failed`
//     appears on stderr ONLY for a genuinely broken link (exit 1) — never for
//     equivalent spellings.
//   * The npm-generated shim (<prefix>\maestro.cmd on Windows, <prefix>/bin/
//     maestro elsewhere) must run afterwards: `maestro --version` through it
//     exits 0 and prints exactly `maestro <VERSION>` — the VERSION file next
//     to the running bin/maestro.js.
//   * `maestro update --dry-run` (from the same other spelling) exits 0 and
//     prints its `step N:` list with `would` — step 1 must have a route (the
//     tests make the copied skill folder a git checkout), and no step may
//     change anything (no pull, no relink, no hook refresh).
//   * THE REDACTION RULE (the real-install cause): npm REDACTS its own output
//     — any UUID- or token-shaped path segment is printed as `***`. In the
//     failing install the skill folder lived under a UUID-named directory, so
//     `npm prefix -g` printed `...\***\scratchpad\...` even though the link
//     itself was correct (the shim worked). `maestro link` must NEVER build
//     the global package path from redacted text and must NEVER report
//     `link failed` for a redacted prefix:
//       - when npm_config_prefix is set in the environment, the value the
//         caller passed is the authoritative prefix (npm honours it verbatim;
//         only its echoed output is scrubbed) — link must succeed normally
//         (exit 0, `maestro: linked ...`, shim runs);
//       - when the prefix is configured only through npm config files (a
//         userconfig .npmrc with `prefix=<path>`), the true spelling may be
//         unknowable through npm's scrubbed output — link must still exit 0
//         with either the normal success line or a clearly worded warning
//         that says the link could not be verified because npm redacted the
//         path. The warning is recognized by the word "redact"
//         (case-insensitive) somewhere in the output.
//   * Exit codes: 0 ok · 1 runtime failure (the `link failed:` message goes to
//     stderr) · 2 usage. No gate code word is involved on these paths, so
//     every exit-0 assertion below is paired with its concrete stdout
//     discriminator and cannot pass vacuously.
//
// Test construction (per the phase brief): copy the git-tracked files into a
// temp folder, reach that same folder through a different spelling — the 8.3
// short path from `cmd.exe /d /c for %I in ("<dir>") do @echo %~sI` on Windows
// (a directory junction via fs.symlinkSync(target, link, "junction") when the
// volume has 8.3 names disabled and the short form equals the long form), a
// directory symlink on POSIX — and run `node <other spelling>/bin/maestro.js
// link` with npm_config_prefix at a temp prefix. Then the reverse: link from
// the long spelling while npm_config_prefix is given in the other spelling.
//
// These tests deviate from the runCli()-only rule by design and sandbox, like
// tests/bin-shim.test.js before them: runCli spawns the repo's own bin, which
// cannot express "run the CLI from another spelling of a copied folder". Like
// bin-shim they skip, with a message, when npm itself cannot be run.
//
// Isolation (tests/fixtures/README.md house rules): temp dirs and a temp
// MAESTRO_HOME only (withHome); a temp npm prefix and cache — never the real
// global npm; session markers stripped from every child env (helpers.js rule);
// no network (npm link of a local folder is offline).
//
// ASSUMPTIONS (design silent; simplest choice, stated per the Karpathy rules):
//   A1: no "Tests first" name list exists for this phase, so the two test
//       names below are chosen to describe the two briefed directions.
//   A2: the copied skill folder is `git init`ed (and committed) so
//       `update --dry-run` step 1 has the git route and prints `would`. The
//       brief says "copy the tracked files"; without .git, step 1 has no
//       update route and --dry-run would exit 1 for a reason unrelated to the
//       link bug under test.
//   A3: the shim is invoked through `cmd.exe /d /s /c "<shim>" --version` on
//       Windows and directly elsewhere (the tests/bin-shim.test.js pattern).
//   A4: the reverse test asserts the shim at the prefix folder itself (the
//       spelling the prefix denotes), not at the literal alternative spelling,
//       because both spellings denote the same directory.
//   A5: the redaction tests check the COMBINED stdout+stderr for `link
//       failed` although the delta brief says "stdout": the actual failure
//       text goes to stderr, so a stdout-only check would pass vacuously.
//   A6: the userconfig .npmrc writes the prefix with forward slashes (the
//       portable npmrc form; the backslash form behaves identically — both
//       were probed and both get redacted the same way).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { withHome } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const NPM_TIMEOUT_MS = 180_000;
const GIT_ID = ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test'];

// The session markers of lib/commands/hooks.js (OWNER_TERMINAL_REQUIRED),
// copied here because tests/helpers.js keeps them private (the
// tests/update.test.js precedent). runBin strips them from the child env;
// update runs get MAESTRO_OWNER_TERMINAL=1 explicitly instead.
const SESSION_MARKERS = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
]);

// Also drops every inherited npm_config_* key: under `npm test` npm exports
// npm_config_prefix pointing at the REAL global prefix, and a test that
// deletes the key from its own overrides would otherwise get it back here
// (the userconfig test below linked into the real prefix that way).
function stripSessionMarkers(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!SESSION_MARKERS.has(key.toUpperCase()) && !/^npm_config_/i.test(key)) out[key] = value;
  }
  return out;
}

// Run an arbitrary bin (the temp skill copy) like runCli would: node, no
// shell, session markers stripped, env overrides on top.
function runBin(bin, args, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...stripSessionMarkers(process.env), ...env },
    input: '',
    encoding: 'utf8',
    timeout: NPM_TIMEOUT_MS,
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runBin: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function tail(text, max = 400) {
  const s = String(text || '').trim();
  return s.length <= max ? s : `${s.slice(0, max)}...`;
}

function rmTemp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A locked temp dir must not fail (or mask the failure of) the test.
  }
}

// Copy every git-tracked file of the repo into dest, preserving relative
// paths — the file set a user installs (the tests/bin-shim.test.js pattern).
function copyTrackedFiles(dest) {
  const ls = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repoRoot, encoding: 'buffer' });
  assert.ok(
    ls.status === 0 && !ls.error,
    `git ls-files failed (status ${ls.status}): ${tail(ls.stderr && ls.stderr.toString())}`,
  );
  const files = [...new Set(ls.stdout.toString('utf8').split('\0').filter(Boolean))];
  assert.ok(files.length > 0, 'git ls-files listed no files to copy');
  for (const rel of files) {
    if (rel === '.maestro' || rel.startsWith('.maestro/')) continue;
    const src = path.join(repoRoot, rel);
    if (!fs.existsSync(src)) continue;
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(src, target);
  }
}

// git in temp dirs, no shell.
function gitRun(cwd, args, label) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${label} failed (exit ${res.status}): ${tail(res.stderr)}`);
}

// The tracked files as a git checkout, so `update --dry-run` step 1 has the
// git route (ASSUMPTION A2).
function makeSkillCheckout(tmp) {
  const skill = path.join(tmp, 'skill');
  copyTrackedFiles(skill);
  gitRun(skill, ['init'], 'skill init');
  gitRun(skill, ['add', '-A'], 'skill add');
  gitRun(skill, [...GIT_ID, 'commit', '-m', 'seed'], 'skill commit');
  return skill;
}

// The 8.3 short spelling of dir via cmd's %~sI (verbatim arguments; plain
// quotes reach cmd intact that way — the tests/bin-shim.test.js spawn
// pattern). Returns '' when cmd cannot produce it.
function shortPathOf(dir) {
  const r = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
    timeout: 30_000,
  });
  if (r.error || r.status !== 0) return '';
  return (r.stdout || '').trim();
}

// A second spelling that reaches the very same directory: the 8.3 short form
// on Windows (junction fallback when the volume has 8.3 names disabled), a
// directory symlink on POSIX. Returns {spelling, via}.
function altSpellingOf(dir) {
  if (isWindows) {
    const short = shortPathOf(dir);
    if (short && short.toLowerCase() !== dir.toLowerCase()) {
      return { spelling: short, via: '8.3 short form' };
    }
    const link = `${dir}-altspell`;
    fs.symlinkSync(dir, link, 'junction');
    return { spelling: link, via: 'directory junction' };
  }
  const link = `${dir}-altspell`;
  fs.symlinkSync(dir, link, 'dir');
  return { spelling: link, via: 'directory symlink' };
}

// The child env of every run: temp HOMEs, a temp npm prefix and cache (never
// the real global npm), npm chatter off, and the owner-terminal escape so
// `update` is allowed to run (markers are stripped by runBin).
function npmEnv(home, prefix) {
  return {
    HOME: home,
    USERPROFILE: home,
    npm_config_prefix: prefix,
    npm_config_cache: path.join(path.dirname(prefix), 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    MAESTRO_OWNER_TERMINAL: '1',
  };
}

const versionOf = (skillDir) => fs.readFileSync(path.join(skillDir, 'VERSION'), 'utf8').trim();
const shimPathOf = (prefix) => (isWindows ? path.join(prefix, 'maestro.cmd') : path.join(prefix, 'bin', 'maestro'));

// Skip (with a message) when npm itself cannot be run — the bin-shim rule.
function skipWithoutNpm(t) {
  const probe = spawnSync(isWindows ? 'cmd.exe' : 'npm', isWindows ? ['/d', '/c', 'npm --version'] : ['--version'], {
    encoding: 'utf8',
    timeout: 30_000,
    ...(isWindows ? { windowsVerbatimArguments: true } : {}),
  });
  if (probe.error || probe.status !== 0) {
    t.skip(`npm is not available (${probe.error ? probe.error.message : `exit ${probe.status}`}); cannot exercise npm link`);
    return false;
  }
  return true;
}

// Run the generated shim exactly like tests/bin-shim.test.js does: through
// cmd.exe /d /s /c on Windows, directly elsewhere.
function runShim(shim, args, env) {
  const run = isWindows
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${shim}" ${args.join(' ')}`], {
        env,
        encoding: 'utf8',
        timeout: NPM_TIMEOUT_MS,
        windowsVerbatimArguments: true,
        input: '',
      })
    : spawnSync(shim, args, { env, encoding: 'utf8', timeout: NPM_TIMEOUT_MS, input: '' });
  if (run.error) {
    return { status: 1, stdout: '', stderr: `runShim: spawn failed: ${run.error.message}` };
  }
  return run;
}

test('maestro link from the other spelling of the skill folder passes its self-check and updates', { timeout: 240_000 }, (t) => {
  const probe = spawnSync(isWindows ? 'cmd.exe' : 'npm', isWindows ? ['/d', '/c', 'npm --version'] : ['--version'], {
    encoding: 'utf8',
    timeout: 30_000,
    ...(isWindows ? { windowsVerbatimArguments: true } : {}),
  });
  if (probe.error || probe.status !== 0) {
    t.skip(`npm is not available (${probe.error ? probe.error.message : `exit ${probe.status}`}); cannot exercise npm link`);
    return;
  }

  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-linkpaths-'));
    try {
      const skill = makeSkillCheckout(tmp);
      const prefix = path.join(tmp, 'prefix');
      const alt = altSpellingOf(skill);
      const altBin = path.join(alt.spelling, 'bin', 'maestro.js');
      assert.ok(
        fs.existsSync(altBin),
        `precondition: the alternative spelling (${alt.via}) must reach bin/maestro.js at ${altBin}`,
      );
      const childEnv = { ...env, ...npmEnv(home, prefix) };

      const link = runBin(altBin, ['link'], { cwd: tmp, env: childEnv });
      assert.strictEqual(
        link.status,
        0,
        `maestro link from the ${alt.via} spelling must exit 0 (the link itself and the maestro command work; only the self-check may fail), got ${link.status}: ${tail(link.stderr)} ${tail(link.stdout)}`,
      );
      assert.ok(
        !(link.stderr || '').includes('link failed'),
        `the self-check must accept the ${alt.via} spelling as the same folder; stderr: ${tail(link.stderr)}`,
      );
      assert.ok(
        (link.stdout || '').includes('maestro: linked'),
        `link must report success on stdout; stdout: ${tail(link.stdout)}`,
      );

      const shim = shimPathOf(prefix);
      assert.ok(fs.existsSync(shim), `npm link must create the shim at ${shim}`);
      const run = runShim(shim, ['--version'], childEnv);
      assert.strictEqual(
        run.status,
        0,
        `the shim must run --version successfully: ${tail(run.stderr)} ${tail(run.stdout)}`,
      );
      assert.strictEqual(
        (run.stdout || '').trim(),
        `maestro ${versionOf(skill)}`,
        `the shim's --version must print the skill folder's VERSION; stdout: ${JSON.stringify(tail(run.stdout))}`,
      );

      const upd = runBin(altBin, ['update', '--dry-run'], { cwd: tmp, env: childEnv });
      assert.strictEqual(
        upd.status,
        0,
        `update --dry-run from the ${alt.via} spelling must exit 0 (the real-world symptom was update stopping at step 2), got ${upd.status}: ${tail(upd.stderr)} ${tail(upd.stdout, 800)}`,
      );
      assert.ok(upd.stdout.includes('step 1:'), `the dry run prints the step list: ${tail(upd.stdout, 800)}`);
      assert.ok(upd.stdout.includes('would'), `the dry-run step list must say "would": ${tail(upd.stdout, 800)}`);
    } finally {
      rmTemp(tmp);
    }
  });
});

test('maestro link self-check accepts an npm prefix spelled the other way', { timeout: 240_000 }, (t) => {
  const probe = spawnSync(isWindows ? 'cmd.exe' : 'npm', isWindows ? ['/d', '/c', 'npm --version'] : ['--version'], {
    encoding: 'utf8',
    timeout: 30_000,
    ...(isWindows ? { windowsVerbatimArguments: true } : {}),
  });
  if (probe.error || probe.status !== 0) {
    t.skip(`npm is not available (${probe.error ? probe.error.message : `exit ${probe.status}`}); cannot exercise npm link`);
    return;
  }

  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-linkpaths-rev-'));
    try {
      const skill = makeSkillCheckout(tmp);
      const prefix = path.join(tmp, 'prefix');
      fs.mkdirSync(prefix, { recursive: true }); // must exist to spell it differently
      const altPrefix = altSpellingOf(prefix);
      const skillBin = path.join(skill, 'bin', 'maestro.js'); // the ordinary spelling
      const childEnv = { ...env, ...npmEnv(home, altPrefix.spelling) };

      const link = runBin(skillBin, ['link'], { cwd: tmp, env: childEnv });
      assert.strictEqual(
        link.status,
        0,
        `maestro link with npm_config_prefix in the ${altPrefix.via} spelling must exit 0, got ${link.status}: ${tail(link.stderr)} ${tail(link.stdout)}`,
      );
      assert.ok(
        !(link.stderr || '').includes('link failed'),
        `the self-check must accept the ${altPrefix.via} spelling of the prefix as the same folder; stderr: ${tail(link.stderr)}`,
      );
      assert.ok(
        (link.stdout || '').includes('maestro: linked'),
        `link must report success on stdout; stdout: ${tail(link.stdout)}`,
      );

      // ASSUMPTION A4: both spellings denote the same prefix folder, so the
      // shim lives at the prefix itself.
      const shim = shimPathOf(prefix);
      assert.ok(fs.existsSync(shim), `npm link must create the shim at ${shim}`);
      const run = runShim(shim, ['--version'], childEnv);
      assert.strictEqual(
        run.status,
        0,
        `the shim must run --version successfully: ${tail(run.stderr)} ${tail(run.stdout)}`,
      );
      assert.strictEqual(
        (run.stdout || '').trim(),
        `maestro ${versionOf(skill)}`,
        `the shim's --version must print the skill folder's VERSION; stdout: ${JSON.stringify(tail(run.stdout))}`,
      );
    } finally {
      rmTemp(tmp);
    }
  });
});

test('maestro link passes when the npm prefix path contains a UUID-shaped segment that npm redacts', { timeout: 240_000 }, (t) => {
  if (!skipWithoutNpm(t)) return;

  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-linkpaths-uuid-'));
    try {
      // The real-install layout: the skill folder AND the npm prefix live
      // under a UUID-named directory, so `npm prefix -g` reports the prefix
      // with the UUID segment redacted to `***`.
      const root = path.join(tmp, crypto.randomUUID());
      fs.mkdirSync(root, { recursive: true });
      const skill = path.join(root, 'skill');
      copyTrackedFiles(skill);
      const prefix = path.join(root, 'prefix');
      const skillBin = path.join(skill, 'bin', 'maestro.js');
      const childEnv = { ...env, ...npmEnv(home, prefix) };

      const link = runBin(skillBin, ['link'], { cwd: tmp, env: childEnv });
      const output = `${link.stdout || ''}\n${link.stderr || ''}`; // ASSUMPTION A5
      assert.strictEqual(
        link.status,
        0,
        `maestro link must exit 0 when npm_config_prefix contains a UUID segment that npm redacts in its own output (the link itself is correct — the shim works), got ${link.status}: ${tail(link.stderr)} ${tail(link.stdout)}`,
      );
      assert.ok(
        !output.includes('link failed'),
        `maestro link must never build the global package path from npm's redacted \`***\` text and report link failed; output: ${tail(output)}`,
      );

      const shim = shimPathOf(prefix);
      assert.ok(fs.existsSync(shim), `npm link must create the shim at ${shim}`);
      const run = runShim(shim, ['--version'], childEnv);
      assert.strictEqual(
        run.status,
        0,
        `the shim must run --version successfully: ${tail(run.stderr)} ${tail(run.stdout)}`,
      );
      assert.strictEqual(
        (run.stdout || '').trim(),
        `maestro ${versionOf(skill)}`,
        `the shim's --version must print the skill folder's VERSION; stdout: ${JSON.stringify(tail(run.stdout))}`,
      );
    } finally {
      rmTemp(tmp);
    }
  });
});

test('maestro link with a UUID-shaped prefix from an npm userconfig exits 0, never link failed', { timeout: 240_000 }, (t) => {
  if (!skipWithoutNpm(t)) return;

  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-linkpaths-npmrc-'));
    try {
      const root = path.join(tmp, crypto.randomUUID());
      fs.mkdirSync(root, { recursive: true });
      const skill = path.join(root, 'skill');
      copyTrackedFiles(skill);
      const prefix = path.join(root, 'prefix');
      const userconfig = path.join(tmp, 'userconfig.npmrc'); // ASSUMPTION A6
      fs.writeFileSync(userconfig, `prefix=${prefix.split(path.sep).join('/')}\n`);

      // npm_config_prefix deliberately NOT set: the prefix must come from the
      // userconfig alone, so no authoritative spelling is in the environment.
      // The cache still goes to a temp dir and npm chatter stays off.
      const childEnv = {
        ...env,
        HOME: home,
        USERPROFILE: home,
        npm_config_userconfig: userconfig,
        npm_config_cache: path.join(tmp, 'npm-cache'),
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
        MAESTRO_OWNER_TERMINAL: '1',
      };
      for (const key of Object.keys(childEnv)) {
        if (key.toLowerCase() === 'npm_config_prefix') delete childEnv[key];
      }

      const link = runBin(path.join(skill, 'bin', 'maestro.js'), ['link'], { cwd: tmp, env: childEnv });
      const output = `${link.stdout || ''}\n${link.stderr || ''}`; // ASSUMPTION A5
      assert.strictEqual(
        link.status,
        0,
        `maestro link with a userconfig prefix that npm redacts must still exit 0 (success or a redaction warning), got ${link.status}: ${tail(link.stderr)} ${tail(link.stdout)}`,
      );
      assert.ok(
        !output.includes('link failed'),
        `maestro link must never report link failed for a prefix npm redacted; output: ${tail(output)}`,
      );
      assert.ok(
        (link.stdout || '').includes('maestro: linked') || /redact/i.test(output),
        `the run must end in the success line or a clearly worded warning that names the redaction (the word "redact", case-insensitive); output: ${tail(output)}`,
      );
    } finally {
      rmTemp(tmp);
    }
  });
});
