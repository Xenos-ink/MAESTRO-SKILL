'use strict';

// P27a acceptance tests — `maestro uninstall` (remove the skill and everything
// related to it) and the project registry the command needs. Written
// test-first: the implementation does not exist — `uninstall` is an unknown
// command (exit 2) and `hooks install` writes no <MAESTRO_HOME>/projects.json
// — so every test below fails today. Exit-code assertions never rely on the
// unknown-command exit 2: every refusal pairs its exit 3 with the stderr code
// word, every success pairs exit 0 with a concrete stdout line.
//
// ============================================================================
// FIXED CLI CONTRACT the implementer must meet (this file is the authority)
// ============================================================================
// (R) PROJECT REGISTRY — <MAESTRO_HOME>/projects.json, JSON:
//         {"projects": [{"root": "<absolute project root>", "hosts": [host...]}]}
//     * every SUCCESSFUL `maestro hooks install` (also `maestro -h`, which
//       installs through the same code) records the project root with the
//       installed host added to its hosts[] — ONE entry per project and ONE
//       occurrence per host (deduplicated);
//     * `maestro hooks remove` drops that host from the project's entry, and
//       drops the whole entry when no host is left. Other projects' entries
//       are untouched.
//
// (U) `maestro uninstall [--dry-run] [--yes] [--keep-config] [--project-data]`
//     * Gate, before anything else: inside an agent session it refuses exit 3
//       OWNER_TERMINAL_REQUIRED — the SAME helper and markers as `maestro
//       hooks remove` (any NON-EMPTY CLAUDECODE, CLAUDE_CODE_ENTRYPOINT,
//       CODEX_SANDBOX, CODEX_THREAD_ID, KIMI_SESSION_ID, KIMI_CODE_SESSION_ID,
//       KIMI_CODE_WORKSPACE_ID, ZCODE_SESSION, OPENCODE,
//       MAESTRO_EXECUTOR_TOKEN); MAESTRO_OWNER_TERMINAL=1 is the
//       owner escape. On refusal NOTHING changes.
//     * Then it prints the PLAN on stdout: one line per item it will remove,
//       each line naming its item — one line per project whose MAESTRO hooks
//       will be removed (containing that project's path), one line naming the
//       global command (containing "unlink"), one line containing the skill
//       folder path, one line containing the MAESTRO_HOME path.
//     * Then the STEPS, in order, each printed as ONE line
//       `step N: <name>: ok|skipped|failed (<detail>)`:
//         1 hooks — remove the MAESTRO hooks of every project in the registry
//           that still exists on disk PLUS the current project (the union),
//           for the hosts the registry recorded for it; foreign entries are
//           untouched (re-use hooks/install.js remove — the same ownership
//           rule: a command containing maestro-hook.js and --host <id>);
//         2 unlink — exactly what `maestro unlink` does (`npm unlink -g
//           maestro-skill`, npm's environment npm_config_prefix & cache
//           honoured);
//         3 skill — if the skills lock file lists maestro (<HOME>/.agents/
//           .skill-lock.json or <HOME>/.agents/skill-lock.json; "lists
//           maestro" = a `skills` object with a maestro key, or a `skills`
//           array naming it — the same rule as lib/commands/update.js), run
//           the npx program with the EXACT argument vector
//           `-y skills remove maestro -g -y` (program `npx`, overridden by
//           env MAESTRO_NPX) and do NOT delete the skill folder in that
//           route; otherwise DELETE the skill folder that contains the
//           RUNNING bin/maestro.js — but only when that folder contains a
//           SKILL.md whose frontmatter carries `name: maestro` AND
//           bin/maestro.js; refuse exit 3 NOT_A_MAESTRO_FOLDER otherwise,
//           and NEVER delete it when it is the home directory or a
//           filesystem root;
//         4 config — delete MAESTRO_HOME; `skipped` with --keep-config;
//         5 project data — delete the CURRENT project's .maestro/ only with
//           --project-data; otherwise `skipped` with a detail saying the
//           project data was KEPT.
//     * A failed step STOPS the run: exit 1, the step line says failed, and
//       the final stdout line is `maestro: uninstall stopped at step N`.
//     * A successful run's final stdout line is `maestro: uninstalled`.
//     * `--dry-run` prints the plan lines with `would`, changes NOTHING at
//       all, and exits 0.
//     * Without `--yes`: on a terminal it asks for confirmation; with NO
//       terminal it refuses exit 3 CONFIRMATION_REQUIRED and changes nothing.
//     * Unknown arguments exit 2 (usage).
//
// Exit codes: 0 ok · 1 failed step / runtime failure · 2 usage · 3 gate
// refusal with the code word on stderr (OWNER_TERMINAL_REQUIRED,
// CONFIRMATION_REQUIRED, NOT_A_MAESTRO_FOLDER).
//
// Test isolation (house rules of tests/fixtures/README.md): temp dirs and a
// temp MAESTRO_HOME only — never the real home, never a real agent CLI, no
// network (npm link/unlink run against a temp npm prefix with a temp cache).
// The uninstall target is a COPY of the git-tracked files under a temp HOME
// (<home>/.claude/skills/maestro), linked with the temp prefix — never this
// repository. Child envs are process.env minus the agent-session markers
// (tests/helpers.js runCli rule), except where a test sets a marker on
// purpose (the OWNER_TERMINAL_REQUIRED test sets CLAUDECODE=1).
//
// ASSUMPTIONS (design silent beyond the phase contract; simplest choice,
// stated per the Karpathy rules):
//   A1: the tests run the CLI with piped stdio (no TTY), so `uninstall`
//       without --yes must take the no-terminal branch (CONFIRMATION_
//       REQUIRED); the interactive terminal prompt is not observable
//       headlessly and is not asserted.
//   A2: the skills lock file shape is JSON `{skills: {maestro: {...}}}` (the
//       landed update.test.js A2 shape); "lists maestro" follows update.js.
//   A3: step names are free-form; asserted are the `step N: ...:
//       ok|skipped|failed` prefixes, their order 1..5, the step-5 "kept"
//       detail, and the exact final line.
//   A4: plan lines are free-form beyond each naming its item (the item's
//       path as a substring, or "unlink" for the global command); the tests
//       match both separator styles of the path.
//   A5: `--dry-run` exits 0 (a successful no-op run).
//   A6: the SKILL.md check is a frontmatter line `name: maestro` (leading
//       `name:` line of the file); a folder whose SKILL.md names another
//       skill is the NOT_A_MAESTRO_FOLDER case tested here (a missing
//       SKILL.md is the same refusal).
//   A7: the registry records the resolved absolute project root; the tests
//       compare paths through realpath, case-insensitively on Windows.
//   A8: `maestro uninstall` deletes the folder of the RUNNING bin/maestro.js,
//       so these tests cannot use runCli() (which spawns THIS repository's
//       bin and would delete the repository). They spawn the temp skill
//       copy's bin directly — the same sanctioned deviation as
//       tests/update.test.js (runBin) and tests/bin-shim.test.js. The
//       registry tests (hooks install/remove) use runCli() proper.
//   A9: no mission lifecycle state is needed — `maestro init` alone creates
//       the project .maestro/ these tests assert about.
//
// RED statement: every test fails now — `uninstall` is an unknown command
// (exit 2, and no test asserts exit 2), and <MAESTRO_HOME>/projects.json is
// never written, so the registry assertions fail on the missing file.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const FOREIGN_CMD = 'node foreign-echo.js --boot';

// The session markers of lib/commands/hooks.js (OWNER_TERMINAL_REQUIRED),
// copied here because tests/helpers.js keeps them private (the update.test.js
// pattern). runBin strips them from the child env; a test may set one on
// purpose on top (the OWNER_TERMINAL_REQUIRED test sets CLAUDECODE=1).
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

function stripSessionMarkers(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!SESSION_MARKERS.has(key.toUpperCase())) out[key] = value;
  }
  return out;
}

// Spawn `node <bin> ...args` against an arbitrary bin (the temp skill copy).
// Env rule identical to runCli: process.env minus the session markers,
// overridden by env.
function runBin(bin, args, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...stripSessionMarkers(process.env), ...env },
    input: '',
    encoding: 'utf8',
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
// paths — the file set a user installs (tests/bin-shim.test.js pattern).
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

const fwd = (p) => p.split(path.sep).join('/');
// A plan line "names" an item when it carries the item's path in either
// separator style (A4).
const lineMentions = (line, p) => line.includes(p) || line.includes(fwd(p));

// Canonical comparison form: realpath when it exists, case-folded on Windows
// (lib/core/paths.js norm pattern) — registry roots vs mkProject dirs.
function samePath(a, b) {
  const norm = (p) => {
    let out = path.resolve(p);
    try {
      out = fs.realpathSync.native(out);
    } catch {
      // Non-existent paths are compared as resolved.
    }
    return isWindows ? out.toLowerCase() : out;
  };
  return norm(a) === norm(b);
}

const shimPathOf = (prefix) => (isWindows ? path.join(prefix, 'maestro.cmd') : path.join(prefix, 'bin', 'maestro'));

// ---------------------------------------------------------------------------
// claude-code hook config helpers (the install.test.js ownership rule)
// ---------------------------------------------------------------------------

// Seed a foreign SessionStart entry in a project's .claude/settings.json
// BEFORE the first MAESTRO install, so the merge must keep it.
function seedForeignHooks(proj) {
  const target = path.join(proj, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    target,
    `${JSON.stringify(
      {
        permissions: { allow: ['Bash(npm test:*)'] },
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: FOREIGN_CMD, timeout: 9 }] }] },
      },
      null,
      2,
    )}\n`,
  );
}

// Every hook command string of the project's claude-code settings.
function hookCommands(proj) {
  const target = path.join(proj, '.claude', 'settings.json');
  assert.ok(fs.existsSync(target), `expected ${target} to exist`);
  const doc = JSON.parse(fs.readFileSync(target, 'utf8'));
  const commands = [];
  for (const list of Object.values(doc.hooks || {})) {
    for (const group of list || []) {
      for (const hook of group.hooks || []) {
        if (typeof hook.command === 'string') commands.push(hook.command);
      }
    }
  }
  return commands;
}

const ourCommands = (proj) => hookCommands(proj).filter((command) => command.includes('maestro-hook.js'));
const hasForeign = (proj) => hookCommands(proj).some((command) => command.includes('foreign-echo.js'));

// ---------------------------------------------------------------------------
// registry helpers
// ---------------------------------------------------------------------------

function readRegistry(mhome) {
  const file = path.join(mhome, 'projects.json');
  assert.ok(fs.existsSync(file), `the registry ${file} must exist`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Sorted hosts of the project's registry entry, or null when absent.
function hostsOf(mhome, proj) {
  const reg = readRegistry(mhome);
  const entry = (reg.projects || []).find((p) => p && typeof p.root === 'string' && samePath(p.root, proj));
  return entry && Array.isArray(entry.hosts) ? [...entry.hosts].sort() : null;
}

function entriesFor(mhome, proj) {
  const reg = readRegistry(mhome);
  return (reg.projects || []).filter((p) => p && typeof p.root === 'string' && samePath(p.root, proj));
}

// ---------------------------------------------------------------------------
// the installed world every uninstall test starts from
// ---------------------------------------------------------------------------

// Overwrite the SKILL.md frontmatter name (A6) — the NOT_A_MAESTRO_FOLDER case.
function renameSkill(skill, name) {
  const file = path.join(skill, 'SKILL.md');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const idx = lines.findIndex((line) => line.startsWith('name:'));
  assert.ok(idx >= 0, 'SKILL.md must carry a frontmatter name line');
  lines[idx] = `name: ${name}`;
  fs.writeFileSync(file, lines.join('\n'));
}

// The skills lock file listing maestro (A2 shape).
function writeSkillLock(home, skill) {
  fs.mkdirSync(path.join(home, '.agents'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.agents', '.skill-lock.json'),
    `${JSON.stringify({ skills: { maestro: { version: '0.0.0-test', path: skill } } }, null, 2)}\n`,
  );
}

// A fake npx PROGRAM: a platform wrapper around tests/fixtures/fake-npx/
// argv-record.js (records argv to FAKE_NPX_OUT; exits FAKE_NPX_EXIT or 0).
function makeFakeNpx(tmp) {
  const fixture = path.join(__dirname, 'fixtures', 'fake-npx', 'argv-record.js');
  const out = path.join(tmp, 'fake-npx-argv.json');
  if (isWindows) {
    const program = path.join(tmp, 'fake-npx.cmd');
    fs.writeFileSync(program, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`);
    return { program, out };
  }
  const program = path.join(tmp, 'fake-npx');
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
  fs.chmodSync(program, 0o755);
  return { program, out };
}

// Build the world the phase contract describes: the tracked files copied to
// <home>/.claude/skills/maestro, linked with the temp npm prefix, two temp
// git projects with `maestro init` + `hooks install --host claude-code`, and
// a foreign hook entry in project 1. baseEnv comes from withHome (MAESTRO_HOME
// is the temp global home — separate from `home`, the temp user HOME).
function makeWorld(tmp, baseEnv, { skillName = 'maestro' } = {}) {
  const home = path.join(tmp, 'home');
  const skill = path.join(home, '.claude', 'skills', 'maestro');
  copyTrackedFiles(skill);
  if (skillName !== 'maestro') renameSkill(skill, skillName);

  const prefix = path.join(tmp, 'prefix');
  const env = {
    ...baseEnv,
    HOME: home,
    USERPROFILE: home,
    npm_config_prefix: prefix,
    npm_config_cache: path.join(tmp, 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    MAESTRO_HOST: 'claude-code',
    MAESTRO_OWNER_TERMINAL: '1',
  };
  const skillBin = path.join(skill, 'bin', 'maestro.js');

  const p1 = mkProject();
  const p2 = mkProject();
  seedForeignHooks(p1); // before the first install, so the merge must keep it
  for (const proj of [p1, p2]) {
    const init = runBin(skillBin, ['init'], { cwd: proj, env });
    assert.strictEqual(init.status, 0, `makeWorld: maestro init failed: ${tail(init.stderr)}`);
    const install = runBin(skillBin, ['hooks', 'install', '--host', 'claude-code'], { cwd: proj, env });
    assert.strictEqual(install.status, 0, `makeWorld: maestro hooks install failed: ${tail(install.stderr)}`);
    assert.ok(ourCommands(proj).length > 0, `makeWorld: ${proj} must carry MAESTRO hook entries`);
  }

  const link = runBin(skillBin, ['link'], { cwd: p1, env });
  assert.strictEqual(link.status, 0, `makeWorld: maestro link failed: ${tail(link.stderr)} ${tail(link.stdout)}`);
  const shim = shimPathOf(prefix);
  assert.ok(fs.existsSync(shim), `makeWorld: the shim must exist at ${shim}`);

  return { home, skill, skillBin, prefix, shim, p1, p2, env };
}

// ---------------------------------------------------------------------------
// output-shape helpers
// ---------------------------------------------------------------------------

// The `step N: ...` line, asserted to exist.
function stepLine(stdout, n) {
  const line = String(stdout || '')
    .split('\n')
    .find((l) => l.startsWith(`step ${n}:`));
  assert.ok(line, `stdout must carry a "step ${n}:" line: ${tail(stdout, 800)}`);
  return line;
}

function lastLine(text) {
  const lines = String(text || '').trim().split('\n');
  return lines[lines.length - 1];
}

// The plan section: everything before the first step line.
function planOf(stdout) {
  const pos = String(stdout || '').indexOf('step 1:');
  assert.ok(pos > 0, `stdout must print a plan before the steps: ${tail(stdout, 800)}`);
  return String(stdout || '').slice(0, pos);
}

// ==================================================================================
// 1 — the full uninstall
// ==================================================================================

test('uninstall --yes removes the hooks of every registry project, unlinks, deletes the skill and MAESTRO_HOME, keeps the project data', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-main-'));
    try {
      const w = makeWorld(tmp, env);

      // A third registry project that no longer exists on disk: step 1 must
      // skip it, not fail on it.
      const p3 = mkProject();
      assert.strictEqual(runBin(w.skillBin, ['init'], { cwd: p3, env: w.env }).status, 0);
      assert.strictEqual(
        runBin(w.skillBin, ['hooks', 'install', '--host', 'claude-code'], { cwd: p3, env: w.env }).status,
        0,
      );
      fs.rmSync(p3, { recursive: true, force: true });

      const res = runBin(w.skillBin, ['uninstall', '--yes'], { cwd: w.p1, env: w.env });
      assert.strictEqual(
        res.status,
        0,
        `uninstall --yes must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );

      // The plan (before the steps) names every item (A4).
      const planLines = planOf(res.stdout).split('\n').map((l) => l.trim()).filter(Boolean);
      assert.ok(planLines.some((l) => lineMentions(l, w.p1)), `a plan line must name project 1 (${w.p1}): ${tail(planOf(res.stdout), 800)}`);
      assert.ok(planLines.some((l) => lineMentions(l, w.p2)), `a plan line must name project 2 (${w.p2}): ${tail(planOf(res.stdout), 800)}`);
      assert.ok(planLines.some((l) => lineMentions(l, w.skill)), `a plan line must name the skill folder (${w.skill}): ${tail(planOf(res.stdout), 800)}`);
      assert.ok(planLines.some((l) => lineMentions(l, mhome)), `a plan line must name MAESTRO_HOME (${mhome}): ${tail(planOf(res.stdout), 800)}`);
      assert.ok(planLines.some((l) => /unlink/i.test(l)), `a plan line must name the global command (unlink): ${tail(planOf(res.stdout), 800)}`);

      // Steps 1..4 ok, step 5 skipped (project data kept), in order, no step 6.
      const positions = [];
      for (let n = 1; n <= 5; n += 1) {
        const line = stepLine(res.stdout, n);
        positions.push(res.stdout.indexOf(`step ${n}:`));
        if (n <= 4) {
          assert.match(line, new RegExp(`^step ${n}: .+: ok`), `step ${n} must report ok: ${tail(line)}`);
        }
      }
      assert.ok(
        positions.every((p, i) => i === 0 || p > positions[i - 1]),
        `the step lines must appear in order 1..5: ${tail(res.stdout, 800)}`,
      );
      const step5 = stepLine(res.stdout, 5);
      assert.match(step5, /^step 5: .+: skipped/, `step 5 must report skipped without --project-data: ${tail(step5)}`);
      assert.match(step5, /kept/i, `the skipped step 5 must say the project data was kept: ${tail(step5)}`);
      assert.ok(!/^step 6:/m.test(res.stdout), 'there are exactly five steps');

      assert.strictEqual(lastLine(res.stdout), 'maestro: uninstalled', 'the final stdout line must be "maestro: uninstalled"');

      // Project 1: only the MAESTRO entries went; the foreign entry stayed.
      assert.strictEqual(ourCommands(w.p1).length, 0, 'project 1 must lose exactly its MAESTRO hook entries');
      assert.ok(hasForeign(w.p1), 'the foreign hook entry of project 1 must survive the uninstall');
      // Project 2 (a registry project, not the cwd): its MAESTRO hooks went too.
      assert.strictEqual(ourCommands(w.p2).length, 0, 'project 2 must lose its MAESTRO hook entries');

      assert.ok(!fs.existsSync(w.shim), `the global command shim must be gone (${w.shim})`);
      assert.ok(!fs.existsSync(w.skill), `the skill folder must be deleted (${w.skill})`);
      assert.ok(!fs.existsSync(mhome), `MAESTRO_HOME must be deleted (${mhome})`);
      assert.ok(fs.existsSync(path.join(w.p1, '.maestro')), 'the project data of project 1 must be kept without --project-data');
      assert.ok(fs.existsSync(path.join(w.p2, '.maestro')), 'the project data of project 2 must be kept');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 2 — --project-data
// ==================================================================================

test('uninstall --yes --project-data deletes the current project\'s .maestro/ only', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-projdata-'));
    try {
      const w = makeWorld(tmp, env);
      const res = runBin(w.skillBin, ['uninstall', '--yes', '--project-data'], { cwd: w.p1, env: w.env });
      assert.strictEqual(
        res.status,
        0,
        `uninstall --yes --project-data must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      assert.match(stepLine(res.stdout, 5), /^step 5: .+: ok/, `step 5 must run with --project-data: ${tail(stepLine(res.stdout, 5))}`);
      assert.strictEqual(lastLine(res.stdout), 'maestro: uninstalled');
      assert.ok(!fs.existsSync(path.join(w.p1, '.maestro')), 'the CURRENT project\'s .maestro/ must be deleted with --project-data');
      assert.ok(fs.existsSync(path.join(w.p2, '.maestro')), 'the OTHER project\'s .maestro/ must survive');
      assert.ok(!fs.existsSync(w.skill), 'the skill folder is still deleted in this variant');
      assert.strictEqual(ourCommands(w.p2).length, 0, 'the other project still loses its MAESTRO hooks');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 3 — --keep-config
// ==================================================================================

test('uninstall --yes --keep-config keeps MAESTRO_HOME', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-keep-'));
    try {
      const w = makeWorld(tmp, env);
      const res = runBin(w.skillBin, ['uninstall', '--yes', '--keep-config'], { cwd: w.p1, env: w.env });
      assert.strictEqual(
        res.status,
        0,
        `uninstall --yes --keep-config must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      assert.match(stepLine(res.stdout, 4), /^step 4: .+: skipped/, `step 4 must be skipped with --keep-config: ${tail(stepLine(res.stdout, 4))}`);
      assert.ok(fs.existsSync(mhome), `MAESTRO_HOME must survive with --keep-config (${mhome})`);
      // Everything else is still uninstalled.
      assert.ok(!fs.existsSync(w.skill), 'the skill folder is still deleted in this variant');
      assert.ok(!fs.existsSync(w.shim), 'the shim is still removed in this variant');
      assert.strictEqual(ourCommands(w.p1).length, 0, 'the hooks are still removed in this variant');
      assert.strictEqual(lastLine(res.stdout), 'maestro: uninstalled');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 4 — --dry-run
// ==================================================================================

test('uninstall --dry-run prints the plan with would and changes nothing', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-dry-'));
    try {
      const w = makeWorld(tmp, env);
      const settingsBefore = fs.readFileSync(path.join(w.p1, '.claude', 'settings.json'), 'utf8');
      const res = runBin(w.skillBin, ['uninstall', '--dry-run', '--yes'], { cwd: w.p1, env: w.env });
      assert.strictEqual(
        res.status,
        0,
        `uninstall --dry-run must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );

      const plan = planOf(res.stdout);
      assert.ok(plan.includes('would'), `the dry-run plan must say "would": ${tail(plan, 800)}`);
      assert.ok(
        plan.split('\n').some((l) => lineMentions(l.trim(), w.skill)),
        `the dry-run plan still names the skill folder: ${tail(plan, 800)}`,
      );
      for (let n = 1; n <= 5; n += 1) stepLine(res.stdout, n);

      assert.ok(fs.existsSync(w.skill), 'the dry run must not delete the skill folder');
      assert.ok(fs.existsSync(w.shim), 'the dry run must not unlink the global command');
      assert.ok(fs.existsSync(mhome), 'the dry run must not delete MAESTRO_HOME');
      assert.ok(fs.existsSync(path.join(w.p1, '.maestro')), 'the dry run must not delete the project data');
      assert.ok(ourCommands(w.p1).length > 0, 'the dry run must not remove the hooks of project 1');
      assert.ok(ourCommands(w.p2).length > 0, 'the dry run must not remove the hooks of project 2');
      assert.strictEqual(
        fs.readFileSync(path.join(w.p1, '.claude', 'settings.json'), 'utf8'),
        settingsBefore,
        'the dry run must not touch the hook config',
      );
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 5 — no --yes, no terminal
// ==================================================================================

test('uninstall without --yes and without a terminal refuses CONFIRMATION_REQUIRED and changes nothing', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-confirm-'));
    try {
      const w = makeWorld(tmp, env);
      // Owner terminal on (so the session gate passes), but no --yes and no
      // TTY (spawnSync pipes) — A1: the no-terminal branch must refuse.
      const res = runBin(w.skillBin, ['uninstall'], { cwd: w.p1, env: w.env });
      assert.strictEqual(
        res.status,
        3,
        `uninstall without --yes and without a terminal must exit 3, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout)}`,
      );
      assert.ok(
        res.stderr.includes('CONFIRMATION_REQUIRED'),
        `stderr must name CONFIRMATION_REQUIRED, got: ${tail(res.stderr)}`,
      );

      assert.ok(fs.existsSync(w.skill), 'the refusal must not delete the skill folder');
      assert.ok(fs.existsSync(w.shim), 'the refusal must not unlink the global command');
      assert.ok(fs.existsSync(mhome), 'the refusal must not delete MAESTRO_HOME');
      assert.ok(fs.existsSync(path.join(w.p1, '.maestro')), 'the refusal must not delete the project data');
      assert.ok(ourCommands(w.p1).length > 0, 'the refusal must not remove the hooks of project 1');
      assert.ok(ourCommands(w.p2).length > 0, 'the refusal must not remove the hooks of project 2');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 6 — the agent-session gate
// ==================================================================================

test('uninstall inside an agent session refuses OWNER_TERMINAL_REQUIRED and changes nothing', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-gate-'));
    try {
      const w = makeWorld(tmp, env);
      // In-session (CLAUDECODE=1, every other marker already stripped by
      // runBin) and NO owner escape — MAESTRO_OWNER_TERMINAL blanked so an
      // ambient owner escape cannot leak in (the update.test.js pattern).
      const inSession = { ...w.env, CLAUDECODE: '1', MAESTRO_OWNER_TERMINAL: '' };
      const res = runBin(w.skillBin, ['uninstall', '--yes'], { cwd: w.p1, env: inSession });
      assert.strictEqual(
        res.status,
        3,
        `uninstall inside an agent session must exit 3, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout)}`,
      );
      assert.ok(
        res.stderr.includes('OWNER_TERMINAL_REQUIRED'),
        `stderr must name OWNER_TERMINAL_REQUIRED, got: ${tail(res.stderr)}`,
      );

      assert.ok(fs.existsSync(w.skill), 'the refusal must not delete the skill folder');
      assert.ok(fs.existsSync(w.shim), 'the refusal must not unlink the global command');
      assert.ok(fs.existsSync(mhome), 'the refusal must not delete MAESTRO_HOME');
      assert.ok(ourCommands(w.p1).length > 0, 'the refusal must not remove the hooks of project 1');
      assert.ok(ourCommands(w.p2).length > 0, 'the refusal must not remove the hooks of project 2');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 7 — the skills-CLI route
// ==================================================================================

test('uninstall with maestro in the skills lock file runs -y skills remove maestro -g -y and keeps the folder', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-npx-'));
    try {
      const w = makeWorld(tmp, env);
      writeSkillLock(w.home, w.skill);
      const { program, out } = makeFakeNpx(tmp);
      const childEnv = { ...w.env, MAESTRO_NPX: program, FAKE_NPX_OUT: out };

      const res = runBin(w.skillBin, ['uninstall', '--yes'], { cwd: w.p1, env: childEnv });
      assert.strictEqual(
        res.status,
        0,
        `uninstall (skills route) must exit 0, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      assert.match(stepLine(res.stdout, 3), /^step 3: .+: ok/, `step 3 must run the skills CLI: ${tail(stepLine(res.stdout, 3))}`);
      assert.strictEqual(lastLine(res.stdout), 'maestro: uninstalled');

      assert.ok(fs.existsSync(out), `the fake npx must have run and recorded its argv to ${out}`);
      const recorded = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.deepStrictEqual(
        recorded.argv,
        ['-y', 'skills', 'remove', 'maestro', '-g', '-y'],
        'the npx program must receive exactly the argument vector `-y skills remove maestro -g -y`',
      );

      // In the lock-file route maestro itself must NOT delete the skill folder.
      assert.ok(fs.existsSync(w.skill), `the skills-CLI route must leave the skill folder in place (${w.skill})`);
      // The rest of the uninstall still ran.
      assert.ok(!fs.existsSync(mhome), 'MAESTRO_HOME is still deleted in this route');
      assert.strictEqual(ourCommands(w.p1).length, 0, 'the hooks are still removed in this route');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 8 — NOT_A_MAESTRO_FOLDER
// ==================================================================================

test('uninstall refuses NOT_A_MAESTRO_FOLDER when the running folder is not the maestro skill and deletes nothing', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-folder-'));
    try {
      // The skill copy's SKILL.md names another skill (A6), so the delete
      // route must refuse rather than rm an unrelated folder. No lock file:
      // the delete-folder route is the one taken.
      const w = makeWorld(tmp, env, { skillName: 'not-maestro' });
      const res = runBin(w.skillBin, ['uninstall', '--yes'], { cwd: w.p1, env: w.env });
      assert.strictEqual(
        res.status,
        3,
        `uninstall from a folder that is not the maestro skill must exit 3, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      assert.ok(
        res.stderr.includes('NOT_A_MAESTRO_FOLDER'),
        `stderr must name NOT_A_MAESTRO_FOLDER, got: ${tail(res.stderr)}`,
      );

      assert.ok(fs.existsSync(w.skill), 'the refusal must not delete the folder');
      assert.ok(fs.existsSync(mhome), 'the refusal must not delete MAESTRO_HOME');
    } finally {
      rmTemp(tmp);
    }
  });
});

// ==================================================================================
// 9 — the registry
// ==================================================================================

test('hooks install records the project in MAESTRO_HOME/projects.json and hooks remove prunes it', { timeout: 180_000 }, () => {
  withHome((home, env) => {
    const p1 = mkProject();
    const p2 = mkProject();

    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: p1, env }).status, 0);
    assert.deepStrictEqual(hostsOf(home, p1), ['claude-code'], 'install #1 records {root: p1, hosts: [claude-code]}');
    assert.strictEqual(entriesFor(home, p1).length, 1, 'one entry per project');

    assert.strictEqual(runCli(['hooks', 'install', '--host', 'kimi-code'], { cwd: p1, env }).status, 0);
    assert.deepStrictEqual(hostsOf(home, p1), ['claude-code', 'kimi-code'], 'a second host is added');
    assert.strictEqual(entriesFor(home, p1).length, 1, 'still one entry for the project');

    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: p1, env }).status, 0);
    assert.deepStrictEqual(hostsOf(home, p1), ['claude-code', 'kimi-code'], 're-installing a host deduplicates');
    assert.strictEqual(entriesFor(home, p1).length, 1, 'still one entry for the project');

    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: p2, env }).status, 0);
    assert.deepStrictEqual(hostsOf(home, p2), ['claude-code'], 'a second project gets its own entry');
    assert.strictEqual(entriesFor(home, p1).length, 1, 'the first project is untouched');

    // Bare `maestro -h` installs through the same code and records too.
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'config.json'),
      `${JSON.stringify({ wizard_completed: true, default_cli: 'claude' }, null, 2)}\n`,
    );
    const p3 = mkProject();
    assert.strictEqual(runCli(['-h'], { cwd: p3, env: { ...env, MAESTRO_HOST: 'claude-code' } }).status, 0);
    assert.deepStrictEqual(hostsOf(home, p3), ['claude-code'], 'bare maestro -h records the project too');

    // hooks remove drops the host, then the project when no host is left.
    assert.strictEqual(runCli(['hooks', 'remove', '--host', 'claude-code'], { cwd: p1, env }).status, 0);
    assert.deepStrictEqual(hostsOf(home, p1), ['kimi-code'], 'remove drops the host from the entry');
    assert.strictEqual(runCli(['hooks', 'remove', '--host', 'kimi-code'], { cwd: p1, env }).status, 0);
    assert.strictEqual(hostsOf(home, p1), null, 'the entry is dropped when no host is left');
    assert.deepStrictEqual(hostsOf(home, p2), ['claude-code'], 'other projects are untouched by the prune');
    assert.deepStrictEqual(hostsOf(home, p3), ['claude-code'], 'other projects are untouched by the prune');
  });
});

// ==================================================================================
// 10 — a failed step stops the run
// ==================================================================================

test('a failed uninstall step stops the run with exit 1 naming the step', { timeout: 180_000 }, () => {
  withHome((mhome, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-uninstall-fail-'));
    try {
      const w = makeWorld(tmp, env);
      writeSkillLock(w.home, w.skill);
      const { program, out } = makeFakeNpx(tmp);
      // The skills CLI "fails" (exits 1) after recording its argv: step 3
      // must fail and stop the run before the config and project steps.
      const childEnv = { ...w.env, MAESTRO_NPX: program, FAKE_NPX_OUT: out, FAKE_NPX_EXIT: '1' };

      const res = runBin(w.skillBin, ['uninstall', '--yes'], { cwd: w.p1, env: childEnv });
      assert.strictEqual(
        res.status,
        1,
        `a failed step must stop uninstall with exit 1, got ${res.status}: ${tail(res.stderr)} ${tail(res.stdout, 800)}`,
      );
      const step3 = stepLine(res.stdout, 3);
      assert.match(step3, /^step 3: .+: failed/, `step 3 must report failed: ${tail(step3)}`);
      assert.strictEqual(
        lastLine(res.stdout),
        'maestro: uninstall stopped at step 3',
        'the final stdout line must name the stopped step',
      );

      // Steps 4 and 5 never ran.
      assert.ok(fs.existsSync(mhome), 'a failed step 3 must stop the run before MAESTRO_HOME is deleted');
      assert.ok(fs.existsSync(path.join(w.p1, '.maestro')), 'a failed step 3 must stop the run before the project data step');
      assert.ok(fs.existsSync(w.skill), 'the skill folder is never deleted by maestro in the skills-CLI route');
    } finally {
      rmTemp(tmp);
    }
  });
});
