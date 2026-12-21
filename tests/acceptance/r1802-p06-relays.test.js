'use strict';

// PHASE-01 p01t5 — acceptance tests for PHASE-06 (vendored relays), review
// findings F-025, F-026, F-027, F-028 and the relay part of F-003 of
// .maestro/review/20261215-1802/. Written test-first: every test case fails on
// the current code for the reason its finding states and passes once the
// finding's fix direction is implemented.
//
// Behaviour pinned (decisions, code words, exit codes and file state; not
// prose):
//   F-025  Without --out-dir every relay creates a private mkdtemp run folder
//          instead of the shared predictable os.tmpdir()/delegate-relay/<repo>-
//          <timestamp> path (POSIX: mode 0700).
//   F-026  On Windows the kimi relay rejects a 50K-character brief with a
//          structured result.json ("brief too large") instead of crashing in
//          spawn without a result file; a small brief still dispatches.
//   F-027  On Windows codex, opencode and zcode report the engine as not
//          installed (exit 127, *_unavailable) with an empty PATH without
//          relying on cmd.exe's English "not recognized" text.
//   F-028  delegate-setup rejects a zcode lane with readOnly: true and
//          permissionMode other than "plan" ("readOnly contradicts
//          permissionMode"); readOnly: true with permissionMode: "plan" stays
//          accepted.
//   F-003  On Windows the relays do not run a git.exe or engine binary planted
//          in the project root when NoDefaultCurrentDirectoryInExePath is unset.
//
// Isolation: temp projects and temp MAESTRO_HOME via tests/helpers.js; temp
// HOME/TEMP/PATH; fake engine binaries are hardlinks of the running node.exe
// (so --version succeeds without a real engine CLI); never a real engine CLI,
// the real home or this repository's .maestro/.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { mkProject, withHome } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const RELAYS = {
  claude: path.join(repoRoot, 'delegates', 'skills', 'claude-delegate', 'scripts', 'relay.mjs'),
  codex: path.join(repoRoot, 'delegates', 'skills', 'codex-delegate', 'scripts', 'relay.mjs'),
  kimi: path.join(repoRoot, 'delegates', 'skills', 'kimi-delegate', 'scripts', 'relay.mjs'),
  opencode: path.join(repoRoot, 'delegates', 'skills', 'opencode-delegate', 'scripts', 'relay.mjs'),
  zcode: path.join(repoRoot, 'delegates', 'skills', 'zcode-delegate', 'scripts', 'relay.mjs'),
};
const CONFIG_ENTRY = path.join(repoRoot, 'delegates', 'skills', 'delegate-setup', 'scripts', 'config.mjs');

const F026_SKIP = process.platform !== 'win32' && 'F-026 is the Windows 32K command-line limit';
const F027_SKIP = process.platform !== 'win32' && 'F-027 is Windows cmd.exe not-installed detection';
const F003_SKIP = process.platform !== 'win32' && 'F-003 is the Windows planted git.exe/engine lookup';

// --- small helpers ---------------------------------------------------------

// Windows env names are case-insensitive; drop every spelling of an override
// key before setting the new value, and treat null as "delete this variable".
function childEnv(base, overrides) {
  const drop = new Set(Object.keys(overrides).map((key) => key.toUpperCase()));
  const out = {};
  for (const [key, value] of Object.entries(base)) {
    if (drop.has(key.toUpperCase()) || value === undefined) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null || value === undefined) continue;
    out[key] = value;
  }
  return out;
}

function makeExe(dest) {
  try {
    fs.linkSync(process.execPath, dest);
  } catch {
    fs.copyFileSync(process.execPath, dest);
  }
}

function isolatedDirs(home) {
  const tmpBase = path.join(home, 'tmp');
  const emptyBin = path.join(home, 'empty-bin');
  const userHome = path.join(home, 'user-home');
  fs.mkdirSync(tmpBase, { recursive: true });
  fs.mkdirSync(emptyBin, { recursive: true });
  fs.mkdirSync(userHome, { recursive: true });
  return { tmpBase, emptyBin, userHome };
}

// Temp HOME/TEMP/TMP, an engine-free PATH, no engine-override variables and no
// NoDefaultCurrentDirectoryInExePath (finding F-003's parent condition).
function isolatedEnv(base, { tmpBase, emptyBin, userHome }) {
  return childEnv(base, {
    PATH: emptyBin,
    TMPDIR: tmpBase,
    TEMP: tmpBase,
    TMP: tmpBase,
    HOME: userHome,
    USERPROFILE: userHome,
    LOCALAPPDATA: path.join(userHome, 'AppData', 'Local'),
    APPDATA: path.join(userHome, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(userHome, '.config'),
    // ZCODE_CLI is read by the zcode relay; clear the same-shaped overrides
    // for the other engines too so no real CLI can be launched.
    CLAUDE_CLI: null,
    CODEX_CLI: null,
    KIMI_CLI: null,
    OPENCODE_CLI: null,
    ZCODE_CLI: null,
    NoDefaultCurrentDirectoryInExePath: null,
  });
}

function writeBrief(dir, text = 'do the task\n') {
  const file = path.join(dir, 'brief.md');
  fs.writeFileSync(file, text);
  return file;
}

function runRelay(key, args, { cwd, env, timeout = 30000 }) {
  const res = spawnSync(process.execPath, [RELAYS[key], ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error) {
    return { status: 1, stdout: '', stderr: `relay spawn failed: ${res.error.message}` };
  }
  return res;
}

function resultPathFromStdout(stdout) {
  const line = String(stdout || '')
    .split(/\r?\n/)
    .reverse()
    .find((entry) => entry.startsWith('result: '));
  assert.ok(line, `relay stdout must name the result.json path (stdout: ${String(stdout).slice(0, 400)})`);
  return line.slice('result: '.length).trim();
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function findGitDir(baseEnv) {
  const pathValue = baseEnv.PATH || baseEnv.Path || '';
  for (const rawEntry of pathValue.split(path.delimiter)) {
    const entry = rawEntry.replace(/^"(.*)"$/, '$1');
    if (!entry) continue;
    for (const name of ['git.exe', 'git.cmd', 'git']) {
      const candidate = path.join(entry, name);
      try {
        if (fs.statSync(candidate).isFile()) return path.resolve(entry);
      } catch {
        // keep looking
      }
    }
  }
  throw new Error('findGitDir: real git not found on the test PATH');
}

function plantGitExe(project) {
  // Ignore the planted binary so a real `git status --porcelain` is clean.
  fs.appendFileSync(path.join(project, '.git', 'info', 'exclude'), 'git.exe\n');
  makeExe(path.join(project, 'git.exe'));
}

// --- F-025 -------------------------------------------------------------------

test('F-025: every relay without --out-dir creates a private mkdtemp folder, not the shared delegate-relay path', () => {
  withHome((home, baseEnv) => {
    const dirs = isolatedDirs(home);
    const env = isolatedEnv(baseEnv, dirs);
    const project = mkProject();
    const brief = writeBrief(home);
    const argsFor = {
      claude: ['--brief', brief, '--cd', project],
      codex: ['--brief', brief, '--cd', project],
      kimi: ['--brief', brief, '--cd', project],
      opencode: ['--brief', brief, '--cd', project, '--model', 'provider/model'],
      zcode: ['--brief', brief, '--cd', project],
    };
    const sharedRoot = path.resolve(dirs.tmpBase, 'delegate-relay');
    // Control (runs on every platform): an explicit --out-dir still works.
    for (const key of Object.keys(RELAYS)) {
      const outDir = path.join(home, `explicit-out-${key}`);
      const res = runRelay(key, [...argsFor[key], '--out-dir', outDir], { cwd: home, env });
      const resultFile = path.join(outDir, 'result.json');
      assert.ok(
        fs.existsSync(resultFile),
        `F-025 control ${key}: an explicit --out-dir must still receive result.json (exit ${res.status}; stderr: ${String(res.stderr).slice(0, 200)})`,
      );
      assert.strictEqual(
        path.resolve(resultPathFromStdout(res.stdout)),
        path.resolve(resultFile),
        `F-025 control ${key}: the relay must report the explicit --out-dir result.json`,
      );
    }
    for (const key of Object.keys(RELAYS)) {
      const res = runRelay(key, argsFor[key], { cwd: home, env });
      const resultPath = path.resolve(resultPathFromStdout(res.stdout));
      const outDir = path.dirname(resultPath);
      const relative = path.relative(sharedRoot, outDir);
      const insideShared = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
      assert.ok(
        !insideShared,
        `F-025 ${key}: default out dir must not be under the shared predictable ${sharedRoot} (got ${outDir})`,
      );
      assert.doesNotMatch(
        path.basename(outDir),
        /\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/,
        `F-025 ${key}: default out dir must have a random suffix, not a timestamp name (got ${outDir})`,
      );
      if (process.platform !== 'win32') {
        const mode = fs.statSync(outDir).mode & 0o777;
        assert.strictEqual(
          mode,
          0o700,
          `F-025 ${key}: default out dir must be mode 0700, got 0${mode.toString(8)}`,
        );
      }
      assert.ok(
        fs.existsSync(path.join(outDir, 'result.json')),
        `F-025 ${key}: result.json must exist in the relay's default out dir ${outDir}`,
      );
    }
  });
});

// --- F-026 -------------------------------------------------------------------

test(
  'F-026: on Windows a 50K-character kimi brief yields a structured brief-too-large result.json; a small brief still dispatches',
  { skip: F026_SKIP },
  () => {
    withHome((home, baseEnv) => {
      const dirs = isolatedDirs(home);
      const bin = path.join(home, 'fake-bin');
      fs.mkdirSync(bin, { recursive: true });
      makeExe(path.join(bin, 'kimi.exe'));
      const env = childEnv(isolatedEnv(baseEnv, dirs), { PATH: bin });
      const project = mkProject();

      const largeOut = path.join(home, 'out-large');
      const largeBrief = writeBrief(home, 'x'.repeat(50000));
      const largeRes = runRelay(
        'kimi',
        ['--brief', largeBrief, '--cd', project, '--out-dir', largeOut],
        { cwd: home, env },
      );
      const largeFile = path.join(largeOut, 'result.json');
      assert.ok(
        fs.existsSync(largeFile),
        `F-026: the kimi relay must write result.json for a 50K-character brief on win32 (exit ${largeRes.status}; stderr: ${String(largeRes.stderr).slice(0, 300)})`,
      );
      const largeResult = readJson(largeFile);
      assert.notStrictEqual(
        largeResult.status,
        'completed',
        `F-026: a 50K-character brief must not complete on win32 (status ${largeResult.status})`,
      );
      assert.notStrictEqual(
        largeResult.exitCode,
        0,
        `F-026: the structured result must carry a non-zero exitCode (got ${largeResult.exitCode})`,
      );
      assert.notStrictEqual(
        largeRes.status,
        0,
        `F-026: the relay itself must exit non-zero for a 50K-character brief (got ${largeRes.status})`,
      );
      const failureDetail = largeResult.error || largeResult.code || largeResult.reason;
      assert.ok(
        typeof failureDetail === 'string' && failureDetail.trim().length > 0,
        `F-026: the structured result must record an error field (result: ${JSON.stringify(largeResult).slice(0, 400)})`,
      );

      // Negative control: a small brief still reaches dispatch and writes result.json.
      const smallOut = path.join(home, 'out-small');
      const smallBrief = writeBrief(home, 'small brief\n');
      const smallRes = runRelay(
        'kimi',
        ['--brief', smallBrief, '--cd', project, '--out-dir', smallOut],
        { cwd: home, env },
      );
      const smallFile = path.join(smallOut, 'result.json');
      assert.ok(
        fs.existsSync(smallFile),
        `F-026 control: a small brief must still write result.json (exit ${smallRes.status}; stderr: ${String(smallRes.stderr).slice(0, 200)})`,
      );
      const smallResult = readJson(smallFile);
      assert.ok(
        smallResult.kimiVersion,
        `F-026 control: the kimi version probe must run for a small brief (result: ${JSON.stringify(smallResult).slice(0, 400)})`,
      );
      assert.ok(
        !smallResult.error,
        `F-026 control: a small brief must not be refused (got error: ${smallResult.error})`,
      );
      const smallStderrPath =
        typeof smallResult.stderrPath === 'string' ? smallResult.stderrPath : path.join(smallOut, 'stderr.txt');
      const smallStderr = fs.existsSync(smallStderrPath) ? fs.readFileSync(smallStderrPath, 'utf8') : '';
      const reachedDispatch =
        smallResult.status === 'completed' ||
        smallStderr.length > 0 ||
        (Array.isArray(smallResult.stderrTail) && smallResult.stderrTail.length > 0);
      assert.ok(
        reachedDispatch,
        `F-026 control: a small brief must reach dispatch (status ${smallResult.status}, exitCode ${smallResult.exitCode}, no child stderr)`,
      );
    });
  },
);

// --- F-027 -------------------------------------------------------------------

test(
  'F-027: on Windows codex, opencode and zcode report not installed with an empty PATH without English cmd.exe text',
  { skip: F027_SKIP },
  () => {
    withHome((home, baseEnv) => {
      const dirs = isolatedDirs(home);
      // A shell that is not cmd.exe: it fails with an unrecognized option and
      // no English "not recognized as an internal or external command" text.
      const fakeShell = path.join(home, 'fake-shell.exe');
      fs.copyFileSync(
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe'),
        fakeShell,
      );
      const env = childEnv(isolatedEnv(baseEnv, dirs), { ComSpec: fakeShell });
      const brief = writeBrief(home);
      const project = mkProject();
      const cases = [
        ['codex', ['--brief', brief, '--cd', project], 'codex_unavailable'],
        ['opencode', ['--brief', brief, '--cd', project, '--model', 'provider/model'], 'opencode_unavailable'],
        ['zcode', ['--brief', brief, '--cd', project], 'zcode_unavailable'],
      ];
      for (const [key, args, expectedStatus] of cases) {
        const outDir = path.join(home, `out-f027-${key}`);
        const res = runRelay(key, [...args, '--out-dir', outDir], { cwd: home, env });
        const resultFile = path.join(outDir, 'result.json');
        assert.ok(
          fs.existsSync(resultFile),
          `F-027 ${key}: result.json must be written (exit ${res.status}; stderr: ${String(res.stderr).slice(0, 200)})`,
        );
        const result = readJson(resultFile);
        assert.strictEqual(
          result.status,
          expectedStatus,
          `F-027 ${key}: with an empty PATH the engine is not installed (got status ${JSON.stringify(result.status)}, exitCode ${result.exitCode}, exit ${res.status})`,
        );
        assert.strictEqual(
          res.status,
          127,
          `F-027 ${key}: a missing engine must exit 127 (got ${res.status})`,
        );
      }

      // Control: an installed fake engine on PATH is found (not unavailable).
      const installedBin = path.join(home, 'installed-bin');
      fs.mkdirSync(installedBin, { recursive: true });
      for (const [key] of cases) makeExe(path.join(installedBin, `${key}.exe`));
      const installedEnv = childEnv(isolatedEnv(baseEnv, dirs), { PATH: installedBin });
      for (const [key, args] of cases) {
        const outDir = path.join(home, `out-f027-installed-${key}`);
        const res = runRelay(key, [...args, '--out-dir', outDir], { cwd: home, env: installedEnv });
        const resultFile = path.join(outDir, 'result.json');
        assert.ok(
          fs.existsSync(resultFile),
          `F-027 control ${key}: result.json must be written (exit ${res.status}; stderr: ${String(res.stderr).slice(0, 200)})`,
        );
        const result = readJson(resultFile);
        assert.notStrictEqual(
          result.status,
          `${key}_unavailable`,
          `F-027 control ${key}: an installed engine on PATH must be found (got status ${JSON.stringify(result.status)})`,
        );
        assert.notStrictEqual(
          res.status,
          127,
          `F-027 control ${key}: an installed engine must not exit 127 (got ${res.status})`,
        );
      }
    });
  },
);

// --- F-028 -------------------------------------------------------------------

test('F-028: delegate-setup rejects a zcode lane with readOnly: true and permissionMode other than plan; plan stays accepted', async () => {
  const config = await import(pathToFileURL(CONFIG_ENTRY).href);
  const doc = (lane) =>
    JSON.stringify({
      version: 'delegate-fleet.v1',
      lanes: { review: { implementer: 'zcode', ...lane } },
    });

  const rejected = config.parseConfigDocument(doc({ readOnly: true, permissionMode: 'yolo' }), 'config');
  assert.strictEqual(
    rejected.ok,
    false,
    `F-028: a zcode lane with readOnly: true and permissionMode: "yolo" must be rejected (got ${JSON.stringify(rejected)})`,
  );
  assert.match(
    String(rejected.error || ''),
    /readOnly contradicts permissionMode/i,
    `F-028: error must name readOnly contradicts permissionMode (got ${rejected.error})`,
  );

  // Negative control: plan mode is the consistent read-only setting.
  const accepted = config.parseConfigDocument(doc({ readOnly: true, permissionMode: 'plan' }), 'config');
  assert.strictEqual(
    accepted.ok,
    true,
    `F-028 control: readOnly: true with permissionMode: "plan" must stay accepted (got ${JSON.stringify(accepted)})`,
  );
});

// --- F-003 (relays) ----------------------------------------------------------

test(
  'F-003: on Windows relays do not run a git.exe planted in the project root',
  { skip: F003_SKIP },
  () => {
    withHome((home, baseEnv) => {
      const dirs = isolatedDirs(home);
      const fakeBin = path.join(home, 'fake-engine-bin');
      fs.mkdirSync(fakeBin, { recursive: true });
      for (const name of ['codex', 'opencode', 'kimi', 'zcode']) {
        makeExe(path.join(fakeBin, `${name}.exe`));
      }
      const gitDir = findGitDir(baseEnv);
      const env = childEnv(isolatedEnv(baseEnv, dirs), {
        PATH: [fakeBin, gitDir, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')].join(
          path.delimiter,
        ),
      });
      const project = mkProject();
      plantGitExe(project);
      const brief = writeBrief(home);
      const argsFor = {
        claude: ['--brief', brief, '--cd', project],
        codex: ['--brief', brief, '--cd', project],
        kimi: ['--brief', brief, '--cd', project],
        opencode: ['--brief', brief, '--cd', project, '--model', 'provider/model'],
        zcode: ['--brief', brief, '--cd', project],
      };
      for (const key of Object.keys(RELAYS)) {
        const outDir = path.join(home, `out-f003-git-${key}`);
        const res = runRelay(key, [...argsFor[key], '--out-dir', outDir], { cwd: home, env });
        const resultFile = path.join(outDir, 'result.json');
        assert.ok(
          fs.existsSync(resultFile),
          `F-003 ${key}: relay must write result.json (exit ${res.status}; stderr: ${String(res.stderr).slice(0, 200)})`,
        );
        const result = readJson(resultFile);
        if (key !== 'claude') {
          assert.notStrictEqual(
            result.status,
            `${key}_unavailable`,
            `F-003 ${key}: the installed fake engine on PATH must be found (got status ${JSON.stringify(result.status)}, exit ${res.status})`,
          );
          assert.notStrictEqual(
            res.status,
            127,
            `F-003 ${key}: an installed fake engine must not exit 127 (got ${res.status})`,
          );
        }
        assert.deepStrictEqual(
          result.touchedFiles,
          [],
          `F-003 ${key}: a planted project-root git.exe must not supply touchedFiles; real git on a clean tree reports [] (got ${JSON.stringify(result.touchedFiles)})`,
        );
      }
    });
  },
);

test(
  'F-003: on Windows relays do not launch an engine binary planted in the project root',
  { skip: F003_SKIP },
  () => {
    withHome((home, baseEnv) => {
      const dirs = isolatedDirs(home);
      const env = isolatedEnv(baseEnv, dirs);
      const brief = writeBrief(home);
      const cases = [
        ['kimi', 'kimi.exe', 'kimi_unavailable', []],
        ['codex', 'codex.exe', 'codex_unavailable', []],
        ['opencode', 'opencode.exe', 'opencode_unavailable', ['--model', 'provider/model']],
      ];
      for (const [key, binary, expectedStatus, extra] of cases) {
        const project = mkProject();
        makeExe(path.join(project, binary));
        const outDir = path.join(home, `out-f003-engine-${key}`);
        const res = runRelay(key, ['--brief', brief, '--cd', project, '--out-dir', outDir, ...extra], {
          cwd: project,
          env,
        });
        const resultFile = path.join(outDir, 'result.json');
        assert.ok(
          fs.existsSync(resultFile),
          `F-003 ${key}: relay must write result.json (exit ${res.status}; stderr: ${String(res.stderr).slice(0, 200)})`,
        );
        const result = readJson(resultFile);
        assert.strictEqual(
          result.status,
          expectedStatus,
          `F-003 ${key}: a ${binary} planted in the project root must not run with no engine on PATH; expected ${expectedStatus}, got ${JSON.stringify(result.status)} (exit ${res.status})`,
        );
        assert.strictEqual(res.status, 127, `F-003 ${key}: a missing engine must exit 127 (got ${res.status})`);
      }
    });
  },
);
